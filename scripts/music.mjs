#!/usr/bin/env node
// music.mjs <out.wav> [--length 30] [--bpm 104] [--end 25.4] [--mood calm|punchy|cinematic]
// cinematic: 72 BPM, warm low pads, a sub drone and sparse long piano notes, no drums but a soft pulse;
// made to sit under a voiceover.
// launchcut's built-in music bed, synthesised from scratch (no samples), so it ships under the repo's MIT
// licence and works offline. Felt-style plucked arpeggio, soft pad, sub bass, kick, hats and a clap,
// building in three sections and resolving on a held chord at --end (snapped to the nearest bar line),
// which is where the end card should land. Any licensed track can replace it via shotlist.music.
import fs from "node:fs";

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith("--"));
if (!out) { console.error("usage: music.mjs <out.wav> [--length 30] [--bpm 104] [--end 25] [--mood calm|punchy]"); process.exit(2); }
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const mood = opt("mood", "calm");
const CINE = mood === "cinematic";
const BPM = +opt("bpm", mood === "punchy" ? 118 : CINE ? 72 : 104);
const LEN = +opt("length", 30) + 1.5;
const SR = 48000, N = Math.round(LEN * SR);
const SPB = 60 / BPM, BAR = SPB * 4;
const END = Math.round(+opt("end", LEN - 5) / BAR) * BAR; // the final chord sits on a bar line

let seed = 99;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const L = new Float32Array(N), R = new Float32Array(N), SEND = new Float32Array(N), DUCK = new Float32Array(N).fill(1);
const at = (t) => Math.round(t * SR);
const add = (i, l, r, send = 0) => { if (i >= 0 && i < N) { L[i] += l; R[i] += r; SEND[i] += send; } };

// Dmaj7 – Bm7 – Gmaj7 – A6sus: warm, unresolved until the end.
const CHORDS = [[50, 54, 57, 61], [47, 50, 54, 57], [43, 47, 50, 54], [45, 50, 52, 57]];
const ROOTS = [38, 35, 31, 33];
const FINAL = [38, 50, 54, 57, 61, 64]; // Dmaj9

const intro = END * 0.28, build = END * 0.56;
const bars = Math.ceil(END / BAR);

// Karplus-Strong pluck: a soft, felt-piano-like note.
function pluck(t0, midi, vel, decay = 0.996, pan = 0) {
  const f = hz(midi), p = Math.max(2, Math.round(SR / f));
  const buf = new Float32Array(p);
  for (let i = 0; i < p; i++) buf[i] = rnd() * 0.5;
  // Soften the attack: a few passes of averaging make it felt, not plastic.
  for (let k = 0; k < 3; k++) for (let i = 1; i < p; i++) buf[i] = (buf[i] + buf[i - 1]) * 0.5;
  const n = Math.round(SR * 2.2), s0 = at(t0);
  let idx = 0, last = 0;
  for (let i = 0; i < n; i++) {
    const v = buf[idx];
    const nv = decay * 0.5 * (v + last);
    last = v; buf[idx] = nv; idx = (idx + 1) % p;
    const env = Math.min(1, i / 40);
    const x = v * vel * env;
    add(s0 + i, x * (1 - pan) * 0.9, x * (1 + pan) * 0.9, x * 0.55);
  }
}

// Pad: detuned saws through a slowly opening low-pass filter, swelling with each chord.
function pad(t0, dur, notes, vel, cutoff = 1400) {
  const s0 = at(t0), n = at(dur);
  const osc = notes.flatMap((m) => [-7, 0, 7].map((c) => ({ f: hz(m + 12) * Math.pow(2, c / 1200), ph: Math.random() })));
  let lp1 = 0, lp2 = 0;
  for (let i = 0; i < n; i++) {
    let x = 0;
    for (const o of osc) { o.ph += o.f / SR; o.ph -= Math.floor(o.ph); x += 2 * o.ph - 1; }
    x /= osc.length;
    const fc = cutoff * (0.6 + 0.4 * Math.sin((Math.PI * i) / n));
    const a = 1 - Math.exp((-2 * Math.PI * fc) / SR);
    lp1 += a * (x - lp1); lp2 += a * (lp1 - lp2);
    const env = Math.min(1, i / (SR * 0.6)) * Math.min(1, (n - i) / (SR * 0.5));
    const y = lp2 * vel * env * DUCK[Math.min(N - 1, s0 + i)];
    add(s0 + i, y, y, y * 0.6);
  }
}

function kick(t0, vel) {
  const s0 = at(t0), n = at(0.45);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (2 * Math.PI * (46 + 95 * Math.exp(-t * 32))) / SR;
    const y = Math.sin(ph) * Math.exp(-t * 7.5) * vel + (i < 90 ? rnd() * 0.08 * vel : 0);
    add(s0 + i, y, y);
  }
  // Sidechain: everything melodic ducks under the kick and breathes back.
  for (let i = 0; i < at(SPB); i++) if (s0 + i < N) DUCK[s0 + i] = Math.min(DUCK[s0 + i], 0.55 + 0.45 * Math.min(1, i / (SR * SPB * 0.7)));
}

function bass(t0, dur, midi, vel) {
  const s0 = at(t0), n = at(dur), f = hz(midi);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    ph += (2 * Math.PI * f) / SR;
    const env = Math.min(1, i / 300) * Math.exp((-i / SR) * 2.2);
    const x = Math.tanh((Math.sin(ph) + 0.3 * Math.sin(2 * ph)) * 1.4) * vel * env * DUCK[Math.min(N - 1, s0 + i)];
    add(s0 + i, x, x);
  }
}

function hat(t0, vel, pan) {
  const s0 = at(t0), n = at(0.06);
  let hp = 0, prev = 0;
  for (let i = 0; i < n; i++) {
    const x = rnd();
    hp = 0.86 * (hp + x - prev); prev = x;
    const y = hp * Math.exp((-i / SR) * 70) * vel;
    add(s0 + i, y * (1 - pan), y * (1 + pan), y * 0.2);
  }
}

function clap(t0, vel) {
  const s0 = at(t0), n = at(0.22);
  let b = 0, l = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const burst = t < 0.03 ? (Math.floor(t / 0.01) % 2 === 0 ? 1 : 0.4) : 1;
    const x = rnd();
    const F = 2 * Math.sin((Math.PI * 1500) / SR);
    l += F * b; const h = x - l - 0.9 * b; b += F * h;
    const y = b * burst * Math.exp(-t * 16) * vel;
    add(s0 + i, y, y, y * 0.7);
  }
}

// ---- Arrangement ---------------------------------------------------------------------------------
for (let bar = 0; bar < bars; bar++) {
  const t = bar * BAR;
  if (t >= END - 0.01) break;
  const ch = CHORDS[bar % 4];
  const sec = t < intro ? 0 : t < build ? 1 : 2;
  const lastBar = t + BAR > END - 0.01;
  for (let b = 0; b < 4; b++) {
    const tb = t + b * SPB;
    // A one-beat breath before the final chord.
    if (lastBar && b === 3) continue;
    if (CINE) {
      // A soft heartbeat on the one in the last section, and a long sub note per bar.
      if (sec === 2 && b === 0) kick(tb, 0.3);
      if (sec >= 1 && b === 0) bass(tb, BAR, ROOTS[bar % 4], 0.3);
      continue;
    }
    if (sec >= 1) kick(tb, sec === 2 ? 0.62 : 0.48);
    if (sec >= 1 && b % 2 === 0) bass(tb, SPB * 2, ROOTS[bar % 4], 0.38);
    if (sec >= 2) {
      hat(tb + SPB / 2, 0.14, 0.25);
      if (mood === "punchy") hat(tb + SPB / 4, 0.1, -0.25);
      if (b === 1 || b === 3) clap(tb, 0.17);
    }
  }
}
// Pads (after kicks, so the sidechain is in place), then the arpeggio.
for (let bar = 0; bar < bars; bar++) {
  const t = bar * BAR;
  if (t >= END - 0.01) break;
  if (CINE) {
    // Two pad layers (low and warm, then a quiet octave shimmer) and a few long piano notes.
    pad(t, Math.min(BAR + 0.8, END - t), CHORDS[bar % 4], 0.36, t < build ? 800 : 1100);
    pad(t, Math.min(BAR + 0.8, END - t), CHORDS[bar % 4].map((m) => m + 12), 0.08, 2200);
    const ch = CHORDS[bar % 4].map((m) => m + 24), notes = t < intro ? [[0, 0]] : [[0, 0], [2, 2], [3, 3]];
    for (const [beat, k] of notes) {
      const tk = t + beat * SPB;
      if (tk < END - SPB) pluck(tk, ch[[0, 2, 1, 3][k]], 0.42, 0.9988, k % 2 ? 0.25 : -0.25);
    }
    continue;
  }
  pad(t, Math.min(BAR + 0.4, END - t), CHORDS[bar % 4], t < intro ? 0.3 : 0.28, t < build ? 1300 : 1800);
  const ch = CHORDS[bar % 4].map((m) => m + 24);
  const seq = [0, 1, 2, 3, 2, 1, 2, 3];
  for (let k = 0; k < 8; k++) {
    const tk = t + (k * SPB) / 2;
    if (tk >= END - SPB) break;
    const v = (k % 2 === 0 ? 0.75 : 0.55) * (t < intro ? 1.1 : 1);
    pluck(tk, ch[seq[k]], v, 0.9965, k % 2 ? 0.3 : -0.3);
  }
}
// The resolve: a strummed Dmaj9, a low boom, a long pad.
FINAL.forEach((m, i) => pluck(END + i * (CINE ? 0.07 : 0.035), m + 12, CINE ? 0.38 : 0.5, 0.9985, (i / FINAL.length - 0.5) * 0.6));
kick(END, CINE ? 0.45 : 0.7);
bass(END, 3, 38, 0.5);
pad(END, LEN - END, [50, 54, 57, 61, 64], 0.24, 1500);

// ---- Reverb (Schroeder: four combs, two all-passes) on the send, then a gentle master. -------------
const combs = [1557, 1617, 1491, 1422].map((d) => ({ d: Math.round((d * SR) / 44100), buf: null, i: 0 }));
combs.forEach((c) => (c.buf = new Float32Array(c.d)));
const aps = [225, 556].map((d) => ({ d: Math.round((d * SR) / 44100), buf: null, i: 0 }));
aps.forEach((a) => (a.buf = new Float32Array(a.d)));
for (let n = 0; n < N; n++) {
  const x = SEND[n] * 0.25;
  let y = 0;
  for (const c of combs) { const o = c.buf[c.i]; c.buf[c.i] = x + o * 0.84; c.i = (c.i + 1) % c.d; y += o; }
  for (const a of aps) { const o = a.buf[a.i]; const v = y + o * 0.5; a.buf[a.i] = v; y = o - v * 0.5; a.i = (a.i + 1) % a.d; }
  L[n] += y * 0.9; R[n] += y * 0.85;
}
let peak = 0;
for (let n = 0; n < N; n++) peak = Math.max(peak, Math.abs(L[n]), Math.abs(R[n]));
const g = 0.92 / (peak || 1);
const buf = Buffer.alloc(44 + N * 4);
buf.write("RIFF", 0); buf.writeUInt32LE(36 + N * 4, 4); buf.write("WAVE", 8);
buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
buf.write("data", 36); buf.writeUInt32LE(N * 4, 40);
const fadeIn = SR * 0.05, fadeOut = SR * 1.2;
for (let n = 0; n < N; n++) {
  const f = Math.min(1, n / fadeIn) * Math.min(1, (N - n) / fadeOut);
  buf.writeInt16LE(Math.round(Math.tanh(L[n] * g * 1.1) * f * 32000), 44 + n * 4);
  buf.writeInt16LE(Math.round(Math.tanh(R[n] * g * 1.1) * f * 32000), 46 + n * 4);
}
fs.writeFileSync(out, buf);
console.log(JSON.stringify({ ok: true, out, bpm: BPM, bar: +BAR.toFixed(4), end: +END.toFixed(3), length: LEN, licence: "MIT (synthesised by launchcut)" }));
