/**
 * TunerLite — Note Utilities
 *
 * Converts raw frequency (Hz) into musical note data:
 *   - Note name (C, C#/Db, D, … B) with octave number
 *   - Cents deviation from the nearest equal-tempered pitch (±50¢)
 *   - MIDI note number
 *   - Accent hue (maps note name → background hue for the dynamic gradient)
 */

// ─── Note Name Tables ────────────────────────────────────────────────────────

const NOTE_NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const NOTE_NAMES_FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

/**
 * Whether a note name contains an accidental (sharp or flat).
 * Used to apply the superscript-style accidental rendering in the UI.
 */
export function hasAccidental(name) {
  return name.includes("#") || name.includes("b");
}

// ─── Core Conversions ────────────────────────────────────────────────────────

/**
 * Convert a frequency in Hz to a fractional MIDI note number.
 * A4 (the reference pitch) = MIDI 69 = 440 Hz by default.
 *
 * Formula: midi = 12 * log2(freq / A4) + 69
 *
 * @param {number} freq   - Frequency in Hz
 * @param {number} a4     - Reference A4 frequency (default 440 Hz)
 * @returns {number}        Fractional MIDI note number
 */
export function freqToMidi(freq, a4 = 440) {
  return 12 * Math.log2(freq / a4) + 69;
}

/**
 * Convert a fractional MIDI note number to a note object.
 *
 * @param {number}  midi     - Fractional MIDI note (from freqToMidi)
 * @param {boolean} useFlat  - If true, use flat enharmonics (Gb vs F#)
 * @returns {{ name: string, octave: number, full: string }}
 */
export function midiToNote(midi, useFlat = false) {
  const names = useFlat ? NOTE_NAMES_FLAT : NOTE_NAMES_SHARP;
  const rounded = Math.round(midi);
  // MIDI 0 = C−1. Octave = floor(rounded / 12) − 1
  const octave = Math.floor(rounded / 12) - 1;
  const name = names[((rounded % 12) + 12) % 12]; // guard against negatives
  return { name, octave, full: `${name}${octave}` };
}

/**
 * Full pipeline: frequency → note object + cents deviation.
 *
 * @param {number}  freq     - Detected frequency in Hz
 * @param {number}  a4       - A4 reference (Hz)
 * @param {boolean} useFlat  - Flat vs sharp enharmonic preference
 * @returns {{ name, octave, full, cents, freq }}
 */
export function freqToNoteData(freq, a4 = 440, useFlat = false) {
  const midi = freqToMidi(freq, a4);
  const note = midiToNote(midi, useFlat);
  const cents = (midi - Math.round(midi)) * 100; // ±50¢
  return { ...note, cents, freq };
}

/**
 * Standalone cents-deviation getter (if you already have the MIDI number).
 * Returns a value in the range [−50, +50].
 *
 * Positive = sharp (above the equal-tempered pitch)
 * Negative = flat  (below the equal-tempered pitch)
 */
export function getCents(freq, a4 = 440) {
  const midi = freqToMidi(freq, a4);
  return (midi - Math.round(midi)) * 100;
}

// ─── Note → Hue Mapping ─────────────────────────────────────────────────────
//
// Maps each of the 12 chromatic pitch classes to an HSL hue (0°–360°).
// The hue is used to drive the dynamic background gradient — different notes
// produce subtly different colour atmospheres.

const NOTE_HUES = {
  C: 220,
  "C#": 232,
  Db: 232,
  D: 248,
  "D#": 264,
  Eb: 264,
  E: 278,
  F: 292,
  "F#": 308,
  Gb: 308,
  G: 322,
  "G#": 336,
  Ab: 336,
  A: 355,
  "A#": 12,
  Bb: 12,
  B: 28,
};

/**
 * Return the accent hue (degrees) for a note name.
 * Falls back to 250 (indigo) if note not found.
 */
export function noteToHue(noteName) {
  return NOTE_HUES[noteName] ?? 250;
}

// ─── Colour Helpers ──────────────────────────────────────────────────────────

/**
 * Convert a cents value (±50) to a CSS colour string.
 * Used for the tuning-meter needle and cents readout.
 *
 * ≤ |5¢|   → green (#10b981)  "in tune"
 * ≤ |15¢|  → yellow (#f59e0b) "close"
 * > |15¢|  → red   (#ef4444)  "out of tune"
 */
export function centsToColor(cents) {
  const abs = Math.abs(cents);
  if (abs <= 5) return "#10b981"; // emerald
  if (abs <= 15) return "#f59e0b"; // amber
  return "#ef4444"; // red
}

/**
 * Returns true if the frequency is "in tune" (within ±5¢).
 */
export function isInTune(cents) {
  return Math.abs(cents) <= 5;
}

// ─── Display Helpers ─────────────────────────────────────────────────────────

/**
 * Format a frequency for display (e.g. "261.6 Hz").
 * Shows 1 decimal place.
 */
export function formatFreq(freq) {
  return `${freq.toFixed(1)} Hz`;
}

/**
 * Format a cents deviation for display (e.g. "+12¢", "−3¢", "0¢").
 */
export function formatCents(cents) {
  const rounded = Math.round(cents);
  if (rounded === 0) return "0¢";
  return `${rounded > 0 ? "+" : ""}${rounded}¢`;
}
