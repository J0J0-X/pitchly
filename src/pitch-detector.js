/**
 * TunerLite — Pitch Detector
 *
 * Captures microphone audio via the Web Audio API and detects the
 * fundamental frequency using a YIN-inspired autocorrelation algorithm.
 *
 * YIN Algorithm (de Cheveigné & Kawahara, 2002):
 *  1. Compute the difference function d[τ]
 *  2. Compute the cumulative mean normalised difference d′[τ]
 *  3. Find the first dip in d′[τ] below a threshold
 *  4. Refine τ with parabolic interpolation
 *  5. Fundamental frequency = sampleRate / τ
 *
 * Key advantages over naive FFT peak-picking:
 *  - Robust against overtones / harmonic content
 *  - Works accurately on voiced consonants, bowed strings, plucked notes
 *  - Sub-Hz accuracy via parabolic interpolation
 */

// ─── Mode Profiles ──────────────────────────────────────────────────────────

/** Detection parameter sets for each input mode. */
const MODES = {
  instrument: {
    bufferSize: 2048, // smaller = faster transient response
    smoothingTime: 0.7, // AnalyserNode smoothingTimeConstant
    minFreq: 40, // Hz  — low bass (e.g. bass guitar open B)
    maxFreq: 2000, // Hz  — violin/piccolo harmonics
    yinThreshold: 0.12, // lower = stricter dip detection
    medianWindow: 5, // rolling-median sample count
    silenceGate: 0.008, // RMS amplitude below which we report silence
  },
  vocal: {
    bufferSize: 4096, // larger = better low-freq resolution
    smoothingTime: 0.85, // more smoothing to reduce vibrato jitter
    minFreq: 80, // Hz  — low bass male voice
    maxFreq: 1100, // Hz  — soprano head voice
    yinThreshold: 0.15, // slightly more lenient for breathy tones
    medianWindow: 7, // heavier smoothing window
    silenceGate: 0.01, // slightly higher — vocal breath noise
  },
};

// ─── Rolling Median ──────────────────────────────────────────────────────────

/**
 * Maintains a fixed-size circular buffer and computes the median on demand.
 * Used to smooth detected frequencies and eliminate single-sample outliers.
 */
class RollingMedian {
  constructor(size = 5) {
    this._buf = [];
    this._size = size;
  }

  /** Push a new value. Null/undefined values are skipped (silence). */
  push(val) {
    if (val == null) return;
    this._buf.push(val);
    if (this._buf.length > this._size) this._buf.shift();
  }

  /** Clear the buffer (e.g. when mode changes or listening restarts). */
  clear() {
    this._buf = [];
  }

  /** Return the median, or null if the buffer is empty. */
  get() {
    if (!this._buf.length) return null;
    const sorted = [...this._buf].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  /** How full the buffer is (0–1). Low fill = results less reliable. */
  get fill() {
    return this._buf.length / this._size;
  }
}

// ─── Core YIN Algorithm ──────────────────────────────────────────────────────

/**
 * Compute the fundamental frequency of a PCM audio buffer using the YIN
 * algorithm.
 *
 * @param {Float32Array} buffer      - PCM samples (time domain, −1 to +1)
 * @param {number}       sampleRate  - Audio context sample rate (Hz)
 * @param {object}       opts        - { threshold, minFreq, maxFreq }
 * @returns {number|null}              Detected fundamental in Hz, or null
 */
function yinPitchDetect(buffer, sampleRate, { threshold, minFreq, maxFreq }) {
  const N = buffer.length;
  const halfSize = Math.floor(N / 2);

  // τ bounds derived from the desired frequency range
  const tauMin = Math.floor(sampleRate / maxFreq); // small τ  → high freq
  const tauMax = Math.min(Math.floor(sampleRate / minFreq), halfSize - 1); // large τ → low freq

  // ── Step 1: Difference Function ──────────────────────────────────────────
  // d[τ] = Σ_{j=0}^{W−1} (x[j] − x[j+τ])²
  // We compute only the range we care about (tauMin..tauMax) for performance.

  const d = new Float32Array(halfSize);
  // d[0] = 0 by definition (zero lag = perfect match)
  for (let tau = 1; tau < halfSize; tau++) {
    let sum = 0;
    for (let j = 0; j < halfSize; j++) {
      const diff = buffer[j] - buffer[j + tau];
      sum += diff * diff;
    }
    d[tau] = sum;
  }

  // ── Step 2: Cumulative Mean Normalised Difference ────────────────────────
  // d′[0] = 1
  // d′[τ] = d[τ] / ((1/τ) × Σ_{j=1}^{τ} d[j])
  //       = d[τ] × τ / runningSum
  // This normalises d so that a true period shows up as a dip to near zero.

  const cmndf = new Float32Array(halfSize);
  cmndf[0] = 1.0;
  let runningSum = 0;
  for (let tau = 1; tau < halfSize; tau++) {
    runningSum += d[tau];
    // Guard against divide-by-zero at tau=1 when runningSum is tiny
    cmndf[tau] = runningSum > 0 ? (d[tau] * tau) / runningSum : 1.0;
  }

  // ── Step 3: Absolute Threshold + Local Minimum ───────────────────────────
  // Find the smallest τ in [tauMin, tauMax] where cmndf[τ] < threshold,
  // then walk forward to the local minimum (handles noisy dips).

  let tau = tauMin;
  let found = false;

  while (tau < tauMax) {
    if (cmndf[tau] < threshold) {
      // Descend to local minimum
      while (tau + 1 < tauMax && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      found = true;
      break;
    }
    tau++;
  }

  if (!found) return null; // No clear pitch detected

  // ── Step 4: Parabolic Interpolation ──────────────────────────────────────
  // Refine the integer τ to a sub-sample estimate using a parabola fitted
  // to the three points around the minimum:
  //   τ* = τ + (d′[τ−1] − d′[τ+1]) / (2 × (2d′[τ] − d′[τ−1] − d′[τ+1]))

  let tauFractional = tau;
  if (tau > 0 && tau < halfSize - 1) {
    const s0 = cmndf[tau - 1];
    const s1 = cmndf[tau];
    const s2 = cmndf[tau + 1];
    const denom = 2 * (2 * s1 - s0 - s2);
    if (Math.abs(denom) > 1e-10) {
      tauFractional = tau + (s0 - s2) / denom;
    }
  }

  // ── Step 5: Frequency ────────────────────────────────────────────────────
  return sampleRate / tauFractional;
}

// ─── RMS (Root Mean Square) Amplitude ────────────────────────────────────────

/**
 * Compute the RMS amplitude of a PCM buffer.
 * Used as a silence gate — no pitch detection below the threshold.
 */
function computeRMS(buffer) {
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) {
    sum += buffer[i] * buffer[i];
  }
  return Math.sqrt(sum / buffer.length);
}

// ─── PitchDetector Class ─────────────────────────────────────────────────────

export class PitchDetector {
  constructor() {
    this._ctx = null;
    this._analyser = null;
    this._source = null;
    this._stream = null;
    this._buffer = null;
    this._median = new RollingMedian(5);
    this._mode = "instrument";
    this._noiseGate = 0.008;
    this._isRunning = false;
    this._loopId = null;

    // Callbacks
    this.onPitch = null; // (freq: number) => void
    this.onSilence = null; // () => void
    this.onError = null; // (err: Error) => void
  }

  // ── Configuration ──────────────────────────────────────────────────────────

  /** Set the detection mode ('instrument' | 'vocal'). Rebuilds analyser. */
  setMode(mode) {
    this._mode = mode in MODES ? mode : "instrument";
    this._median.clear();
    if (this._isRunning) {
      this._rebuildAnalyser();
    }
  }

  /** Set the minimum RMS amplitude to attempt pitch detection. */
  setNoiseGate(value) {
    this._noiseGate = Math.max(0, value);
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  /**
   * Request microphone access and start the detection loop.
   * Must be called from a user-gesture handler (button click) so that
   * iOS Safari will allow AudioContext creation.
   */
  async start() {
    if (this._isRunning) return;

    try {
      // ── 1. Get mic stream ────────────────────────────────────────────────
      this._stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false, // we want the raw signal
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      });

      // ── 2. Create AudioContext ────────────────────────────────────────────
      // AudioContext must be created AFTER the user gesture (iOS Safari rule).
      this._ctx = new (window.AudioContext || window.webkitAudioContext)();

      // Resume context if it was suspended (browser policy)
      if (this._ctx.state === "suspended") {
        await this._ctx.resume();
      }

      this._source = this._ctx.createMediaStreamSource(this._stream);
      this._buildAnalyser();
      this._isRunning = true;
      this._runLoop();
    } catch (err) {
      this.onError?.(err);
    }
  }

  /** Stop detection and release all audio resources. */
  stop() {
    this._isRunning = false;
    if (this._loopId) {
      clearTimeout(this._loopId);
      this._loopId = null;
    }
    this._stream?.getTracks().forEach((t) => t.stop());
    this._ctx?.close();
    this._ctx = null;
    this._analyser = null;
    this._source = null;
    this._stream = null;
    this._median.clear();
  }

  get isRunning() {
    return this._isRunning;
  }

  // ── Internal ───────────────────────────────────────────────────────────────

  _buildAnalyser() {
    const params = MODES[this._mode];
    this._analyser = this._ctx.createAnalyser();
    this._analyser.fftSize = params.bufferSize;
    this._analyser.smoothingTimeConstant = params.smoothingTime;
    this._source.connect(this._analyser);
    this._buffer = new Float32Array(params.bufferSize);
  }

  _rebuildAnalyser() {
    if (!this._ctx || !this._source) return;
    this._source.disconnect();
    this._buildAnalyser();
  }

  _runLoop() {
    if (!this._isRunning) return;

    const params = MODES[this._mode];
    this._analyser.getFloatTimeDomainData(this._buffer);

    // ── Silence gate ─────────────────────────────────────────────────────────
    const rms = computeRMS(this._buffer);
    if (rms < (this._noiseGate || params.silenceGate)) {
      this._median.clear(); // reset smoothing on silence
      this.onSilence?.();
    } else {
      // ── Pitch detection ───────────────────────────────────────────────────
      const rawFreq = yinPitchDetect(this._buffer, this._ctx.sampleRate, {
        threshold: params.yinThreshold,
        minFreq: params.minFreq,
        maxFreq: params.maxFreq,
      });

      if (rawFreq !== null) {
        this._median.push(rawFreq);
      }

      // Only report a pitch once the median buffer has some data
      const smoothed = this._median.get();
      if (smoothed !== null) {
        this.onPitch?.(smoothed);
      } else {
        this.onSilence?.();
      }
    }

    // Schedule next detection — 50 ms ≈ 20 fps pitch updates
    // (separate from the 60 fps animation loop)
    this._loopId = setTimeout(() => this._runLoop(), 50);
  }
}
