#!/usr/bin/env node
// sfx.mjs [outDir]
// Synthesises launchcut's sound effects from scratch (no samples, no downloads), so they ship with the
// repo under its MIT licence. Writes 48 kHz 16-bit stereo WAV files:
//   whoosh  an airy, full-bodied pass for cuts (low swell + sweeping air, panned across)
//   click   a soft, tactile mouse click with a little weight under it
//   pop     a gentle rounded pop for a caption appearing
//   mark    a felt-pen stroke for an underline, circle or highlight being drawn
//   riser   a slow, deep build into the end card
//   hit     a cinematic boom with a long dark tail, when the logo lands
// Every sound gets a short room reverb so it sits inside the mix instead of on top of it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(process.argv[2] || path.join(here, "..", "sfx"));
fs.mkdirSync(outDir, { recursive: true });
const SR = 48000;

// Seeded noise so every build makes identical files.
let seed = 1234567;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
const len = (s) => Math.round(s * SR);
const smooth = (x) => x * x * (3 - 2 * x);

// State-variable filter whose centre frequency can move per sample.
function svf() {
  let low = 0, band = 0;
  return (x, f, q = 0.7) => {
    const F = 2 * Math.sin((Math.PI * Math.min(f, SR / 6)) / SR);
    low += F * band;
    const high = x - low - q * band;
    band += F * high;
    return { low, band, high };
  };
}

// Small stereo room (Schroeder: four combs and two all-passes per side, slightly different lengths).
function room(L, R, wet = 0.22, decay = 0.78, tail = 0.6) {
  const n = L.length + len(tail);
  const oL = new Float32Array(n), oR = new Float32Array(n);
  oL.set(L); oR.set(R);
  const side = (src, out, spread) => {
    const combs = [1116, 1188, 1277, 1356].map((d) => { const D = Math.round(((d + spread) * SR) / 44100) >> 1; return { d: D, b: new Float32Array(D), i: 0 }; });
    const aps = [556, 441].map((d) => { const D = Math.round(((d + spread) * SR) / 44100) >> 1; return { d: D, b: new Float32Array(D), i: 0 }; });
    let lp = 0;
    for (let k = 0; k < n; k++) {
      const x = k < src.length ? src[k] : 0;
      let y = 0;
      for (const c of combs) { const o = c.b[c.i]; lp = o * 0.7 + lp * 0.3; c.b[c.i] = x + lp * decay; c.i = (c.i + 1) % c.d; y += o; }
      for (const a of aps) { const o = a.b[a.i]; const v = y + o * 0.5; a.b[a.i] = v; y = o - v * 0.5; a.i = (a.i + 1) % a.d; }
      out[k] += y * wet * 0.25;
    }
  };
  side(L, oL, 0); side(R, oR, 23);
  return [oL, oR];
}

function wav(name, L, R, peakDb = -1) {
  let peak = 0;
  for (let i = 0; i < L.length; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const k = peak > 0 ? Math.pow(10, peakDb / 20) / peak : 1;
  const n = L.length, fade = Math.min(n, len(0.02));
  const buf = Buffer.alloc(44 + n * 4);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const f = i > n - fade ? (n - i) / fade : 1;
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * k * f)) * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * k * f)) * 32767), 46 + i * 4);
  }
  fs.writeFileSync(path.join(outDir, `${name}.wav`), buf);
  return +(n / SR).toFixed(3);
}
const lengths = {};

// whoosh: a low swell under sweeping air that pans left to right. Full, not hissy.
{
  const D = 0.8, n = len(D), L = new Float32Array(n), R = new Float32Array(n);
  const air = svf(), body = svf(), sub = svf();
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    const env = Math.pow(Math.sin(Math.PI * Math.pow(p, 0.75)), 2.2);
    const fc = 220 + 1500 * Math.sin(Math.PI * Math.min(1, p * 1.05));
    const x = rnd();
    const a = air(x, fc, 0.55).band * 0.55;
    const b = body(x, fc * 0.35 + 90, 0.8).band * 0.9;
    ph += (2 * Math.PI * (55 + 40 * Math.sin(Math.PI * p))) / SR;
    const s = sub(Math.sin(ph), 160, 0.7).low * 0.5;
    const y = (a + b + s) * env;
    const pan = -0.6 + 1.2 * smooth(p);
    L[i] = y * (1 - pan * 0.7); R[i] = y * (1 + pan * 0.7);
  }
  lengths.whoosh = wav("whoosh", ...room(L, R, 0.28, 0.8, 0.5), -2);
}

// click: soft and tactile. A low thump with a rounded, filtered tick on top.
{
  const n = len(0.09), L = new Float32Array(n), R = new Float32Array(n), f = svf();
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (2 * Math.PI * (150 * Math.exp(-t * 40) + 90)) / SR;
    const thump = Math.sin(ph) * Math.exp(-t * 60) * 0.8;
    const tick = f(rnd(), 1700, 1.0).band * (Math.exp(-t * 260) + 0.35 * (t > 0.018 ? Math.exp(-(t - 0.018) * 320) : 0));
    L[i] = R[i] = thump + tick * 0.9;
  }
  lengths.click = wav("click", ...room(L, R, 0.12, 0.7, 0.25), -3);
}

// pop: a warm rounded pop (a falling sine with a breath of air), for a caption arriving.
{
  const n = len(0.22), L = new Float32Array(n), R = new Float32Array(n), f = svf();
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (2 * Math.PI * (620 + 260 * Math.exp(-t * 45))) / SR;
    const tone = Math.sin(ph) * Math.min(1, t / 0.003) * Math.exp(-t * 30);
    const air = f(rnd(), 3000, 0.8).band * Math.exp(-t * 90) * 0.25;
    L[i] = R[i] = tone + air;
  }
  lengths.pop = wav("pop", ...room(L, R, 0.25, 0.75, 0.35), -4);
}

// mark: a felt-pen stroke. Textured, band-limited noise with a gentle rise and release.
{
  const D = 0.5, n = len(D), L = new Float32Array(n), R = new Float32Array(n), f = svf(), g = svf();
  for (let i = 0; i < n; i++) {
    const p = i / n;
    const env = smooth(Math.min(1, p / 0.12)) * Math.pow(1 - p, 1.4);
    const grain = 0.65 + 0.35 * Math.sin(2 * Math.PI * 38 * p * D * (1 + 0.3 * rnd()));
    const x = rnd();
    const y = (f(x, 2300 + 900 * p, 1.1).band * 0.8 + g(x, 900, 1.2).band * 0.35) * env * grain;
    L[i] = y * 1.05; R[i] = y * 0.95;
  }
  lengths.mark = wav("mark", ...room(L, R, 0.15, 0.7, 0.3), -5);
}

// riser: a slow, deep build. Rising filtered noise over a swelling low drone a fifth apart.
{
  const D = 2.0, n = len(D), L = new Float32Array(n), R = new Float32Array(n), f = svf(), h = svf();
  let p1 = 0, p2 = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    const env = Math.pow(p, 2.2) * (p > 0.96 ? (1 - p) / 0.04 : 1);
    const fc = 300 + 4200 * p * p;
    const x = rnd();
    const noise = f(x, fc, 0.6).band * 0.7 + h(x, fc * 0.4, 0.9).band * 0.35;
    p1 += (2 * Math.PI * (55 + 55 * p * p)) / SR; p2 += (2 * Math.PI * (82.5 + 82.5 * p * p)) / SR;
    const drone = (Math.sin(p1) * 0.5 + Math.sin(p2) * 0.3) * smooth(p);
    L[i] = (noise * 1.05 + drone) * env; R[i] = (noise * 0.95 + drone) * env;
  }
  lengths.riser = wav("riser", ...room(L, R, 0.3, 0.82, 0.6), -2);
}

// hit: a cinematic boom. Deep sine drop, a dark noise body, and a long tail.
{
  const D = 2.6, n = len(D), L = new Float32Array(n), R = new Float32Array(n), f = svf(), g = svf();
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (2 * Math.PI * (38 + 60 * Math.exp(-t * 14))) / SR;
    const boom = Math.tanh(Math.sin(ph) * 1.6) * Math.exp(-t * 1.9);
    const x = rnd();
    const body = f(x, 420, 0.8).low * Math.exp(-t * 9) * 0.7;
    const tail = g(x, 180, 0.9).low * Math.exp(-t * 2.4) * 0.35;
    L[i] = boom + body + tail * 1.1; R[i] = boom + body + tail * 0.9;
  }
  lengths.hit = wav("hit", ...room(L, R, 0.35, 0.85, 0.8), -1.5);
}

// tick is kept as an alias of pop, for older edits that still ask for it.
fs.copyFileSync(path.join(outDir, "pop.wav"), path.join(outDir, "tick.wav"));
lengths.tick = lengths.pop;

console.log(JSON.stringify({ ok: true, dir: outDir, lengths }));
