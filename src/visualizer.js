/**
 * TunerLite — Canvas Visualizer
 *
 * Two visual modes drawn onto a single <canvas>:
 *  1. Waveform (oscilloscope) — drawn when listening
 *  2. Breathing idle animation — drawn when silent / not listening
 *
 * The visualizer runs its own RAF loop, independent of pitch detection.
 */

// ─── Visualizer Class ────────────────────────────────────────────────────────

export class Visualizer {
  /**
   * @param {HTMLCanvasElement} canvas  - Target canvas element
   * @param {AnalyserNode}      analyser - Web Audio AnalyserNode (may be null initially)
   */
  constructor(canvas) {
    this._canvas = canvas;
    this._ctx = canvas.getContext("2d");
    this._analyser = null;
    this._dataBuffer = null;
    this._isRunning = false;
    this._rafId = null;
    this._idlePhase = 0; // phase accumulator for idle breathing
    this._amplitude = 0; // lerped RMS amplitude (0–1)
    this._accentHue = 250; // hue for the waveform stroke (driven by detected note)
    this._state = "idle"; // 'idle' | 'listening' | 'active'

    this._resize();
    window.addEventListener("resize", () => this._resize());
  }

  // ── Configuration ──────────────────────────────────────────────────────────

  /** Attach an AnalyserNode. Call after audio starts. */
  setAnalyser(analyser) {
    this._analyser = analyser;
    this._dataBuffer = new Float32Array(analyser.fftSize);
  }

  /** Detach the analyser (e.g. when audio stops). */
  clearAnalyser() {
    this._analyser = null;
    this._dataBuffer = null;
    this._amplitude = 0;
  }

  /** Update the accent hue (0–360) to match the current detected note. */
  setHue(hue) {
    this._accentHue = hue;
  }

  /** Set the display state. */
  setState(state) {
    this._state = state; // 'idle' | 'listening' | 'active'
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  start() {
    if (this._isRunning) return;
    this._isRunning = true;
    this._loop();
  }

  stop() {
    this._isRunning = false;
    if (this._rafId) cancelAnimationFrame(this._rafId);
    this._rafId = null;
    this._clear();
  }

  // ── Internal ───────────────────────────────────────────────────────────────

  _resize() {
    const dpr = window.devicePixelRatio || 1;
    const rect = this._canvas.getBoundingClientRect();
    this._canvas.width = rect.width * dpr;
    this._canvas.height = rect.height * dpr;
    this._ctx.scale(dpr, dpr);
    this._logicalW = rect.width;
    this._logicalH = rect.height;
  }

  _clear() {
    this._ctx.clearRect(0, 0, this._logicalW, this._logicalH);
  }

  _loop() {
    if (!this._isRunning) return;
    this._rafId = requestAnimationFrame(() => this._loop());

    this._resize(); // keep canvas sharp on resize
    this._clear();

    if (this._state === "idle") {
      this._drawIdle();
    } else if (this._analyser && this._dataBuffer) {
      this._drawWaveform();
    } else {
      this._drawListeningBars();
    }
  }

  // ── Waveform ───────────────────────────────────────────────────────────────

  _drawWaveform() {
    const { _ctx: ctx, _analyser: analyser, _dataBuffer: data } = this;
    const W = this._logicalW;
    const H = this._logicalH;

    analyser.getFloatTimeDomainData(data);

    // Compute instant RMS for amplitude-driven glow
    let rmsSum = 0;
    for (let i = 0; i < data.length; i++) rmsSum += data[i] * data[i];
    const rms = Math.sqrt(rmsSum / data.length);
    this._amplitude += (Math.min(rms * 8, 1) - this._amplitude) * 0.15; // lerp

    const hue = this._accentHue;
    const alpha = 0.7 + this._amplitude * 0.3;

    // Glow pass (thick, low-alpha)
    ctx.beginPath();
    ctx.lineWidth = 4 + this._amplitude * 6;
    ctx.strokeStyle = `hsla(${hue}, 80%, 70%, ${alpha * 0.2})`;
    ctx.lineJoin = "round";
    this._tracePath(data, W, H);
    ctx.stroke();

    // Sharp pass (thin, bright)
    ctx.beginPath();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = `hsla(${hue}, 90%, 75%, ${alpha})`;
    this._tracePath(data, W, H);
    ctx.stroke();
  }

  _tracePath(data, W, H) {
    const ctx = this._ctx;
    const sliceW = W / data.length;
    let x = 0;
    ctx.moveTo(0, H / 2);
    for (let i = 0; i < data.length; i++) {
      const y = ((1 - data[i]) * H) / 2; // map [−1,+1] → [H,0] then center
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      x += sliceW;
    }
  }

  // ── Idle Breathing ─────────────────────────────────────────────────────────

  _drawIdle() {
    const { _ctx: ctx } = this;
    const W = this._logicalW;
    const H = this._logicalH;

    this._idlePhase += 0.018; // speed of breathing cycle
    const breathe = (Math.sin(this._idlePhase) + 1) / 2; // 0→1 cycle

    // Draw a soft horizontal sine-ish wave centred on H/2
    const amp = 4 + breathe * 8; // amplitude breathes 4–12 px
    const hue = this._accentHue;

    ctx.beginPath();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = `hsla(${hue}, 60%, 65%, ${0.25 + breathe * 0.25})`;

    const steps = W;
    for (let i = 0; i <= steps; i++) {
      const x = (i / steps) * W;
      const y = H / 2 + Math.sin((i / steps) * Math.PI * 6 + this._idlePhase) * amp;
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // ── Listening Bars (no pitch yet) ──────────────────────────────────────────

  _drawListeningBars() {
    const { _ctx: ctx } = this;
    const W = this._logicalW;
    const H = this._logicalH;
    const hue = this._accentHue;

    // If we have an analyser, draw frequency bars
    if (this._analyser && this._dataBuffer) {
      this._analyser.getFloatTimeDomainData(this._dataBuffer);

      let rmsSum = 0;
      for (let i = 0; i < this._dataBuffer.length; i++) rmsSum += this._dataBuffer[i] ** 2;
      const rms = Math.sqrt(rmsSum / this._dataBuffer.length);
      this._amplitude += (Math.min(rms * 8, 1) - this._amplitude) * 0.15;
    }

    const barCount = 32;
    const barW = (W / barCount) * 0.6;
    const gap = (W / barCount) * 0.4;

    for (let i = 0; i < barCount; i++) {
      const phase = (i / barCount) * Math.PI * 2 + this._idlePhase;
      const height = (0.15 + 0.15 * Math.sin(phase)) * H * (0.3 + this._amplitude * 0.7);
      const x = i * (barW + gap) + gap / 2;
      const y = (H - height) / 2;
      const alpha = 0.35 + 0.35 * Math.abs(Math.sin(phase));

      ctx.fillStyle = `hsla(${hue}, 80%, 70%, ${alpha})`;
      ctx.beginPath();
      ctx.roundRect(x, y, barW, height, barW / 2);
      ctx.fill();
    }

    this._idlePhase += 0.04;
  }
}
