/**
 * TunerLite — Main Application Controller
 *
 * Wires together:
 *  - PitchDetector (audio engine)
 *  - Visualizer (canvas animations)
 *  - Note Utilities (frequency → display data)
 *  - UI state machine (idle / listening / active / error)
 *  - Settings panel (A4 calibration, noise gate, sharp/flat, theme)
 *  - Note history log
 *  - SVG tuning meter with spring-lerp needle
 *  - PWA install prompt
 */

import { PitchDetector } from "./pitch-detector.js";
import { Visualizer } from "./visualizer.js";
import { freqToNoteData, noteToHue, centsToColor, isInTune, formatFreq, formatCents } from "./note-utils.js";

// ─── Constants ───────────────────────────────────────────────────────────────

const SVG_CX = 160; // tuning meter SVG centre X
const SVG_CY = 160; // tuning meter SVG centre Y
const NEEDLE_LENGTH = 118; // px from pivot to needle tip
const LERP_NEEDLE = 0.12; // needle interpolation speed (per frame)
const LERP_HUE = 0.06; // background hue lerp speed
const HISTORY_MAX = 8; // max note history entries
const NOTE_PERSIST_MS = 1500; // ms to keep showing a note after silence

// ─── State ───────────────────────────────────────────────────────────────────

const state = {
  appState: "idle", // 'idle' | 'listening' | 'active' | 'error'
  mode: "instrument",
  a4: 440,
  useFlat: false,
  noiseGate: 0.008,
  isDark: true,
  lastFreq: null,
  lastCents: 0,
  lastNote: null,
  isInTune: false,
  history: [], // [{ note, freq, cents, time }]
  silenceTimer: null,
};

// ─── Animation State ─────────────────────────────────────────────────────────

let currentAngle = Math.PI / 2; // needle angle (radians) — starts at 0¢ (up)
let targetAngle = Math.PI / 2;
let currentHue = 250;
let targetHue = 250;
let rafId = null;

// ─── DOM References ──────────────────────────────────────────────────────────

const $ = (id) => document.getElementById(id);

const el = {
  app: $("app"),

  // States
  idleState: $("idleState"),
  activeState: $("activeState"),
  errorState: $("errorState"),

  // Note display
  noteName: $("noteName"),
  noteOctave: $("noteOctave"),
  noteDisplay: $("noteDisplay"),

  // Tuning meter
  needle: $("needle"),
  needleGlow: $("needleGlow"),
  meterGlowRing: $("meterGlowRing"),
  centsDisplay: $("centsDisplay"),
  freqDisplay: $("freqDisplay"),
  listeningIndicator: $("listeningIndicator"),

  // Controls
  listenBtn: $("listenBtn"),
  listenLabel: $("listenLabel"),
  listenIcon: $("listenIcon"),

  // Mode
  modeInstrument: $("modeInstrument"),
  modeVocal: $("modeVocal"),

  // History
  historyList: $("historyList"),
  clearHistory: $("clearHistory"),

  // Settings
  settingsBtn: $("settingsBtn"),
  settingsPanel: $("settingsPanel"),
  settingsClose: $("settingsClose"),
  overlay: $("overlay"),
  a4Selector: $("a4Selector"),
  noiseGate: $("noiseGate"),
  noiseGateVal: $("noiseGateVal"),
  flatToggle: $("flatToggle"),
  themeToggle: $("themeToggle"),

  // PWA
  installPrompt: $("installPrompt"),
  installBtn: $("installBtn"),
  installDismiss: $("installDismiss"),

  // Visualizer
  visualizerCanvas: $("visualizer"),
};

// ─── Engine Instances ─────────────────────────────────────────────────────────

const detector = new PitchDetector();
const visualizer = new Visualizer(el.visualizerCanvas);

// ─── PWA Install Prompt ───────────────────────────────────────────────────────

let installPromptEvent = null;

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPromptEvent = e;
  // Show custom prompt after a short delay (UX — let user explore first)
  setTimeout(() => {
    el.installPrompt.classList.remove("hidden");
  }, 4000);
});

el.installBtn?.addEventListener("click", async () => {
  if (!installPromptEvent) return;
  installPromptEvent.prompt();
  const { outcome } = await installPromptEvent.userChoice;
  if (outcome === "accepted") installPromptEvent = null;
  el.installPrompt.classList.add("hidden");
});

el.installDismiss?.addEventListener("click", () => {
  el.installPrompt.classList.add("hidden");
});

window.addEventListener("appinstalled", () => {
  el.installPrompt.classList.add("hidden");
  installPromptEvent = null;
});

// ─── Service Worker Registration ──────────────────────────────────────────────

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(console.error);
  });
}

// ─── App State Machine ────────────────────────────────────────────────────────

/**
 * Transition to a named app state, showing/hiding the appropriate panels.
 * States: 'idle' | 'listening' | 'active' | 'error'
 */
function setState(newState) {
  state.appState = newState;

  const isActive = newState === "active";
  const isListening = newState === "listening" || newState === "active";

  // Panel visibility
  el.idleState.classList.toggle("hidden", isListening || newState === "error");
  el.activeState.classList.toggle("hidden", !isListening);
  el.errorState.classList.toggle("hidden", newState !== "error");

  // Listening indicator (no-pitch-yet spinner inside active state)
  el.listeningIndicator.classList.toggle("hidden", newState === "active");

  // Button
  el.listenLabel.textContent = isListening ? "Stop Listening" : "Start Listening";
  el.listenBtn.classList.toggle("listening", isListening);
  el.listenIcon.textContent = isListening ? "⏹" : "🎤";

  // Visualizer
  visualizer.setState(isListening ? "listening" : "idle");
}

// ─── Start / Stop Listening ───────────────────────────────────────────────────

async function startListening() {
  setState("listening");

  detector.onPitch = handlePitch;
  detector.onSilence = handleSilence;
  detector.onError = handleError;
  detector.setMode(state.mode);
  detector.setNoiseGate(state.noiseGate);

  await detector.start();

  // Wire up visualizer with the analyser node from the detector
  if (detector._analyser) {
    visualizer.setAnalyser(detector._analyser);
  }
  visualizer.start();
}

function stopListening() {
  detector.stop();
  visualizer.clearAnalyser();
  clearSilenceTimer();
  setState("idle");

  // Reset needle to centre
  targetAngle = Math.PI / 2;
  targetHue = 250;

  el.noteName.textContent = "—";
  el.noteOctave.textContent = "";
  el.centsDisplay.textContent = "0¢";
  el.freqDisplay.textContent = "— Hz";
}

el.listenBtn.addEventListener("click", () => {
  if (detector.isRunning) {
    stopListening();
  } else {
    startListening();
  }
});

// Tap on idle state also starts listening
el.idleState.addEventListener("click", () => {
  if (!detector.isRunning) startListening();
});

// ─── Pitch / Silence Handlers ─────────────────────────────────────────────────

function handlePitch(freq) {
  clearSilenceTimer();

  const data = freqToNoteData(freq, state.a4, state.useFlat);

  // Update state
  state.lastFreq = freq;
  state.lastCents = data.cents;
  state.lastNote = data;
  state.isInTune = isInTune(data.cents);

  // Update note display
  updateNoteDisplay(data);

  // Push to history (debounced: only if note changed or >1s since last)
  pushToHistory(data);

  // Animate needle & background
  targetAngle = centsToAngle(data.cents);
  targetHue = noteToHue(data.name);
  visualizer.setHue(targetHue);

  if (state.appState !== "active") setState("active");
}

function handleSilence() {
  if (state.appState === "active") {
    // Keep showing the last note for a moment before clearing (avoids flicker)
    if (!state.silenceTimer) {
      state.silenceTimer = setTimeout(() => {
        setState("listening");
        state.silenceTimer = null;
      }, NOTE_PERSIST_MS);
    }
  }
}

function handleError(err) {
  console.error("[TunerLite] Audio error:", err);
  detector.stop();
  visualizer.clearAnalyser();
  visualizer.stop();
  setState("error");
}

function clearSilenceTimer() {
  if (state.silenceTimer) {
    clearTimeout(state.silenceTimer);
    state.silenceTimer = null;
  }
}

// ─── Note Display Update ──────────────────────────────────────────────────────

function updateNoteDisplay({ name, octave, cents, freq }) {
  el.noteName.textContent = name;
  el.noteOctave.textContent = octave;
  el.centsDisplay.textContent = formatCents(cents);
  el.centsDisplay.style.color = centsToColor(cents);
  el.freqDisplay.textContent = formatFreq(freq);

  // In-tune celebration glow
  el.noteDisplay.classList.toggle("in-tune", isInTune(cents));
}

// ─── Cents → Needle Angle ─────────────────────────────────────────────────────

/**
 * Map cents deviation (−50 to +50) → angle in radians.
 * −50¢ = π (180°, pointing left)
 *   0¢ = π/2 (90°, pointing straight up)
 * +50¢ = 0 (0°, pointing right)
 */
function centsToAngle(cents) {
  return Math.PI - ((cents + 50) / 100) * Math.PI;
}

// ─── SVG Needle Update ────────────────────────────────────────────────────────

function updateNeedle(angleRad) {
  const nx = SVG_CX + NEEDLE_LENGTH * Math.cos(angleRad);
  const ny = SVG_CY - NEEDLE_LENGTH * Math.sin(angleRad);
  const nxS = nx.toFixed(2);
  const nyS = ny.toFixed(2);

  el.needle.setAttribute("x2", nxS);
  el.needle.setAttribute("y2", nyS);
  if (el.needleGlow) {
    el.needleGlow.setAttribute("x2", nxS);
    el.needleGlow.setAttribute("y2", nyS);
  }

  // Colour the needle tip based on cents deviation
  const cents = ((Math.PI - angleRad) / Math.PI) * 100 - 50;
  const color = centsToColor(cents);
  el.needle.setAttribute("stroke", color);
}

// ─── Main Animation Loop ──────────────────────────────────────────────────────

function animationLoop() {
  // Spring-lerp needle angle
  currentAngle += (targetAngle - currentAngle) * LERP_NEEDLE;
  updateNeedle(currentAngle);

  // Lerp background hue
  currentHue += (targetHue - currentHue) * LERP_HUE;
  document.documentElement.style.setProperty("--note-hue", Math.round(currentHue));

  rafId = requestAnimationFrame(animationLoop);
}

// ─── Mode Toggle ──────────────────────────────────────────────────────────────

function setMode(mode) {
  state.mode = mode;
  el.modeInstrument.classList.toggle("active", mode === "instrument");
  el.modeVocal.classList.toggle("active", mode === "vocal");
  el.modeInstrument.setAttribute("aria-pressed", mode === "instrument");
  el.modeVocal.setAttribute("aria-pressed", mode === "vocal");
  detector.setMode(mode);

  // Pulse the mode button to acknowledge the change
  const btn = mode === "instrument" ? el.modeInstrument : el.modeVocal;
  btn.classList.add("mode-activated");
  setTimeout(() => btn.classList.remove("mode-activated"), 400);
}

el.modeInstrument.addEventListener("click", () => setMode("instrument"));
el.modeVocal.addEventListener("click", () => setMode("vocal"));

// ─── Settings Panel ───────────────────────────────────────────────────────────

function openSettings() {
  el.settingsPanel.classList.add("open");
  el.overlay.classList.add("visible");
  el.settingsPanel.setAttribute("aria-hidden", "false");
}

function closeSettings() {
  el.settingsPanel.classList.remove("open");
  el.overlay.classList.remove("visible");
  el.settingsPanel.setAttribute("aria-hidden", "true");
}

el.settingsBtn.addEventListener("click", openSettings);
el.settingsClose.addEventListener("click", closeSettings);
el.overlay.addEventListener("click", closeSettings);

// A4 segmented selector
el.a4Selector.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-value]");
  if (!btn) return;
  const val = parseInt(btn.dataset.value, 10);
  state.a4 = val;
  el.a4Selector.querySelectorAll("button").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
});

// Noise gate slider
el.noiseGate.addEventListener("input", () => {
  const val = parseFloat(el.noiseGate.value);
  state.noiseGate = val;
  detector.setNoiseGate(val);

  // Human-friendly label
  const labels = ["Very Low", "Low", "Medium", "High", "Very High"];
  const pct = (val - 0.001) / (0.05 - 0.001);
  el.noiseGateVal.textContent = labels[Math.round(pct * (labels.length - 1))];
});

// Sharp / Flat toggle
el.flatToggle.addEventListener("change", () => {
  state.useFlat = el.flatToggle.checked;
});

// Theme toggle
el.themeToggle.addEventListener("change", () => {
  state.isDark = !el.themeToggle.checked;
  document.documentElement.setAttribute("data-theme", state.isDark ? "dark" : "light");
});

// ─── Retry Permission ─────────────────────────────────────────────────────────

$("retryPermission")?.addEventListener("click", () => {
  setState("idle");
  startListening();
});

// ─── Note History ─────────────────────────────────────────────────────────────

let lastHistoryNote = null;
let lastHistoryTime = 0;

function pushToHistory({ name, octave, cents, freq }) {
  const now = Date.now();
  const full = `${name}${octave}`;

  // Debounce: only push if note changed or >800ms since last push
  if (full === lastHistoryNote && now - lastHistoryTime < 800) return;
  lastHistoryNote = full;
  lastHistoryTime = now;

  const entry = { name, octave, full, cents, freq, time: now };
  state.history.unshift(entry); // newest first
  if (state.history.length > HISTORY_MAX) state.history.pop();

  renderHistory();
}

function renderHistory() {
  if (!state.history.length) {
    el.historyList.innerHTML = '<div class="history-empty">No notes detected yet</div>';
    return;
  }

  el.historyList.innerHTML = state.history
    .map((e) => {
      const ago = formatAgo(e.time);
      const color = centsToColor(e.cents);
      const centsStr = formatCents(e.cents);

      return `
      <div class="history-item" aria-label="${e.full}, ${centsStr}, ${ago}">
        <span class="history-note">${e.full}</span>
        <span class="history-freq">${e.freq.toFixed(1)} Hz</span>
        <span class="history-cents" style="color:${color}">${centsStr}</span>
        <span class="history-time">${ago}</span>
      </div>
    `;
    })
    .join("");
}

function formatAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 2) return "now";
  if (s < 60) return `${s}s ago`;
  return `${Math.round(s / 60)}m ago`;
}

// Refresh timestamps every 5 seconds
setInterval(() => {
  if (state.history.length) renderHistory();
}, 5000);

el.clearHistory.addEventListener("click", () => {
  state.history = [];
  lastHistoryNote = null;
  renderHistory();
});

// ─── URL Params ───────────────────────────────────────────────────────────────

// Support ?mode=vocal / ?mode=instrument shortcut from manifest shortcuts
const urlParams = new URLSearchParams(location.search);
const urlMode = urlParams.get("mode");
if (urlMode === "vocal" || urlMode === "instrument") {
  setMode(urlMode);
}

// ─── Init ─────────────────────────────────────────────────────────────────────

// Start visualizer and animation loop immediately (idle animations run before mic access)
visualizer.start();
animationLoop();

// Apply saved theme preference
const savedTheme = localStorage.getItem("pf-theme") || "dark";
state.isDark = savedTheme === "dark";
document.documentElement.setAttribute("data-theme", savedTheme);
el.themeToggle.checked = !state.isDark;

// Save theme preference on toggle
el.themeToggle.addEventListener("change", () => {
  localStorage.setItem("pf-theme", state.isDark ? "dark" : "light");
});

// Render empty history
renderHistory();

console.log('[TunerLite] Initialised. Tap "Start Listening" to begin.');
