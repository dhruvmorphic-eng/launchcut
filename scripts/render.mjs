#!/usr/bin/env node
// render.mjs <projectDir> [--draft]
// Builds an editable HyperFrames project in <projectDir>/edit from shotlist.json + takes/,
// renders it, and writes <projectDir>/out/launch.mp4 (1920x1080, H.264, 30 fps).
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const HF = path.join(root, "node_modules/.bin/hyperframes");
const HF_VERSION = JSON.parse(fs.readFileSync(path.join(root, "node_modules/hyperframes/package.json"), "utf8")).version;
// HyperFrames sends telemetry and updates itself unless told not to.
const ENV = {
  ...process.env,
  HYPERFRAMES_NO_TELEMETRY: "1",
  DO_NOT_TRACK: "1",
  HYPERFRAMES_NO_UPDATE_CHECK: "1",
  HYPERFRAMES_SKIP_SKILLS: "1",
  HYPERFRAMES_NO_OPTIONAL_INSTALL: "1",
};

const args = process.argv.slice(2);
const projectDir = path.resolve(args.find((a) => !a.startsWith("--")) || "");
const draft = args.includes("--draft");
const shotlist = JSON.parse(fs.readFileSync(path.join(projectDir, "shotlist.json"), "utf8"));
const W = 1920, H = 1080, FPS = shotlist.fps || 60;
// Supersampling: the composition renders at 2x (3840x2160) and is scaled down with lanczos at the end.
// HyperFrames resizes each take to the canvas size before the camera moves, so a 1080p canvas would throw
// away half the 4K recording and every zoom would upscale. At 2x the take keeps every pixel.
const SS = draft ? 1 : 2, CW = W * SS, CH = H * SS;
const brand = { bg: "#0C0C0C", ink: "#FFFFFF", muted: "#8A8A8A", accent: "#0071E3", font: "Inter", ...(shotlist.brand || {}) };

const edit = path.join(projectDir, "edit");
fs.mkdirSync(path.join(edit, "assets"), { recursive: true });
fs.mkdirSync(path.join(projectDir, "out"), { recursive: true });

const r = (n, d = 3) => +Number(n).toFixed(d);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// Camera framing: scale s about the point (cx,cy), clamped so no edge of the take shows.
function frame(cx, cy, s) {
  const x = Math.min(0, Math.max(W - s * W, W / 2 - s * cx));
  const y = Math.min(0, Math.max(H - s * H, H / 2 - s * cy));
  return { x: r(x, 1), y: r(y, 1), scale: r(s) };
}

// Base framing: crop empty margins so the content column fills the frame.
const sitePath = path.join(projectDir, "site.json");
const site = fs.existsSync(sitePath) ? JSON.parse(fs.readFileSync(sitePath, "utf8")) : null;
const column = shotlist.frame || site?.content || { x: 0, w: W };
function baseFor(shot, ev) {
  const scale = shot.base ?? Math.min(2.0, Math.max(1, W / (column.w + 240)));
  // Start where the action is: the first zoom target, else the first click, else upper middle.
  const z = ev?.zooms?.find((z) => z.box);
  const cy = shot.frameY ?? (z ? z.box.y + z.box.h / 2 : ev?.clicks?.[0]?.y ?? H * 0.45);
  return frame(column.x + column.w / 2, cy, scale);
}

// Where the camera is at time t, and whether a move is still running.
function camState(moves, base, t) {
  let state = base, busyUntil = -1;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (m.t > t) break;
    const end = Math.min(m.t + m.dur, moves[i + 1] ? moves[i + 1].t : Infinity);
    state = m.to;
    busyUntil = end;
  }
  return { state, busy: t < busyUntil };
}

// Pan (same zoom) whenever the cursor leaves the inner 76% of the frame and the camera is idle.
function followCursor(moves, base, path, D) {
  const M = 0.12, PAN = 0.7;
  for (let t = 0; t <= D; t += 0.1) {
    const p = [...path].reverse().find((q) => q.t <= t) || path[0];
    const { state: c, busy } = camState(moves, base, t);
    if (busy) continue;
    // Only follow a cursor that is going somewhere: a parked cursor must not drag the framing off the subject.
    const before = [...path].reverse().find((q) => q.t <= t - 0.3) || path[0];
    if (Math.hypot(p.x - before.x, p.y - before.y) < 12) continue;
    // A pan that another move would cut short reads as a jump: leave it to that move.
    if (moves.some((m) => m.t > t - 0.001 && m.t < t + PAN)) continue;
    const vw = W / c.scale, vh = H / c.scale, vx = -c.x / c.scale, vy = -c.y / c.scale;
    const inX = p.x >= vx + vw * M && p.x <= vx + vw * (1 - M);
    const inY = p.y >= vy + vh * M && p.y <= vy + vh * (1 - M);
    if (inX && inY) continue;
    // Move just far enough that the cursor sits a third of the way in from the edge it crossed.
    let cx = vx + vw / 2, cy = vy + vh / 2;
    if (!inX) cx = p.x < vx + vw / 2 ? p.x + vw * (0.5 - 0.33) : p.x - vw * (0.5 - 0.33);
    if (!inY) cy = p.y < vy + vh / 2 ? p.y + vh * (0.5 - 0.33) : p.y - vh * (0.5 - 0.33);
    const to = frame(cx, cy, c.scale);
    if (Math.abs(to.x - c.x) + Math.abs(to.y - c.y) < 4) continue; // already against the page edge
    moves.push({ t: r(t), dur: PAN, to, ease: "power2.inOut", follow: true });
    moves.sort((a, b) => a.t - b.t);
  }
}

// Cuts: the outgoing shot pushes in a little as it leaves, the incoming one settles from a slight
// overshoot with a brief blur. Reads as one continuous camera instead of a slideshow. "cut": "hard" turns it off.
function cuts(sel, S, D, shot) {
  if ((shot.cut || shotlist.cut || "push") === "hard") return;
  const first = S < 0.01;
  if (!first) {
    js.push(`tl.fromTo("${sel}", { scale: 1.045 }, { scale: 1, duration: 0.32, ease: "power3.out" }, ${S});`);
  }
  js.push(`tl.to("${sel}", { scale: 1.03, duration: 0.24, ease: "power2.in" }, ${r(S + D - 0.24)});`);
}

// Marks: underline, highlight, circle or box on words in a take (recorded by the "mark" action).
// Drawn as SVG strokes inside the camera layer, so they stay locked to the words through every zoom.
function markColor(shot, m) { return m.color || shot.markColor || shotlist.markColor || brand.accent; }
function marksHtml(shot, ev) {
  return (ev.marks || []).map((m, i) => {
    const col = markColor(shot, m), id = `mk-${shot.id}-${i}`;
    const fx = m.fontPx || Math.max(12, m.lines[0].h * 0.75);
    if (m.style === "underline") {
      const th = Math.max(3, fx * 0.13);
      return m.lines.map((l, j) => {
        const bow = Math.min(6, l.w * 0.01);
        return `<svg class="mk" id="${id}-${j}" style="left:${l.x - 2}px;top:${l.y + l.h - th * 0.2}px" width="${l.w + 4}" height="${th * 3}" viewBox="0 0 ${l.w + 4} ${th * 3}"><path d="M${th / 2} ${th} Q ${(l.w + 4) / 2} ${th + bow} ${l.w + 4 - th / 2} ${th * 0.8}" fill="none" stroke="${col}" stroke-width="${th}" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/></svg>`;
      }).join("");
    }
    if (m.style === "highlight") {
      return m.lines.map((l, j) => `<div class="mk mk-hl" id="${id}-${j}" style="left:${l.x - 4}px;top:${l.y + l.h * 0.1}px;width:${l.w + 8}px;height:${l.h * 0.86}px;background:${col}"></div>`).join("");
    }
    // circle / box: one shape around all the lines.
    const x0 = Math.min(...m.lines.map((l) => l.x)) - 18, y0 = Math.min(...m.lines.map((l) => l.y)) - 12;
    const x1 = Math.max(...m.lines.map((l) => l.x + l.w)) + 18, y1 = Math.max(...m.lines.map((l) => l.y + l.h)) + 12;
    const w = x1 - x0, h = y1 - y0, sw = Math.max(3, fx * 0.14);
    const shape = m.style === "circle"
      ? `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2 - sw}" ry="${h / 2 - sw}" transform="rotate(-1.5 ${w / 2} ${h / 2})"`
      : `<rect x="${sw}" y="${sw}" width="${w - 2 * sw}" height="${h - 2 * sw}" rx="${Math.min(14, h / 4)}"`;
    return `<svg class="mk" id="${id}-0" style="left:${x0}px;top:${y0}px" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${shape} fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/></svg>`;
  }).join("\n        ");
}
function marksJs(shot, ev, S, D) {
  (ev.marks || []).forEach((m, i) => {
    const id = `#mk-${shot.id}-${i}`, n = m.style === "underline" || m.style === "highlight" ? m.lines.length : 1;
    const total = m.lines.reduce((a, l) => a + l.w, 0) || 1;
    let at = S + m.t;
    for (let j = 0; j < n; j++) {
      const dur = r(Math.max(0.12, (m.ms / 1000) * (n > 1 ? m.lines[j].w / total : 1)));
      js.push(`tl.set("${id}-${j}", { autoAlpha: 1 }, ${r(at)});`);
      if (m.style === "highlight") js.push(`tl.fromTo("${id}-${j}", { scaleX: 0 }, { scaleX: 1, duration: ${dur}, ease: "power2.inOut" }, ${r(at)});`);
      else js.push(`tl.fromTo("${id}-${j} path, ${id}-${j} ellipse, ${id}-${j} rect", { attr: { "stroke-dashoffset": 1 } }, { attr: { "stroke-dashoffset": 0 }, duration: ${dur}, ease: "power2.inOut" }, ${r(at)});`);
      const end = m.hold ? S + m.t + m.hold : S + D;
      if (m.hold) js.push(`tl.to("${id}-${j}", { autoAlpha: 0, duration: 0.25 }, ${r(end)});`);
      at += dur;
    }
    sfx("mark", S + m.t, 0.32);
  });
}

let t = 0;
const plan = []; // what each shot does, for scripts/check.mjs
const html = [];
const js = [];
const audio = []; // <audio> clips: music bed and sound effects
const assets = []; // everything the video is made of, with where it came from (written to assets.json)
let total = 0;
for (const shot of shotlist.shots) total += shot.duration;
// Voiceover: one line per shot, in <project>/vo/<shotId>.(mp3|wav) (scripts/voice.mjs or any TTS),
// starting voAt seconds into the shot. Cuts never land before a line ends.
const voFile = (sh) => {
  if (sh.voFile) return path.resolve(projectDir, sh.voFile);
  for (const ext of [".mp3", ".wav", ".m4a"]) { const f = path.join(projectDir, "vo", `${sh.id}${ext}`); if (fs.existsSync(f)) return f; }
  return null;
};
const probeLen = (f) => +execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString().trim();
const voOf = new Map();
for (const sh of shotlist.shots) { const f = voFile(sh); if (f && fs.existsSync(f)) voOf.set(sh.id, { file: f, at: sh.voAt ?? 0.3, len: probeLen(f) }); }
const takeLen = (id) => +execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path.join(projectDir, "takes", `${id}.mp4`)]).toString().trim();

// ---- Music and beats ----------------------------------------------------------------------------
// shotlist.music = { file, offset, volume, source, licence, redistribute }. The beat grid comes from
// HyperFrames' own tracker (`hyperframes beats <file> --json`). Each cut then moves to the nearest beat,
// as long as the shot stays within its recording and keeps its clicks.
// No track named? Make launchcut's own bed (MIT), with its final chord timed to the end card.
if (!shotlist.music && shotlist.musicBed !== false) {
  const endIdx = shotlist.shots.findIndex((x) => x.type === "endcard");
  const endAt = endIdx > 0 ? shotlist.shots.slice(0, endIdx).reduce((a, x) => a + x.duration, 0) : total - 4;
  // A narrated or cinematic film gets the slow, drum-less bed; punchy gets the fast one.
  const mood = shotlist.musicMood || (shotlist.style === "punchy" ? "punchy" : voOf.size || shotlist.grade === "cinematic" ? "cinematic" : "calm");
  const res = JSON.parse(execFileSync("node", [path.join(here, "music.mjs"), path.join(projectDir, "music.wav"), "--length", String(total), "--end", String(endAt), "--mood", mood]).toString());
  shotlist.music = { file: "music.wav", source: `launchcut scripts/music.mjs (${mood}, ${res.bpm} BPM)`, licence: "MIT", redistribute: true, hit: res.end, volume: 0.7 };
}
const music = shotlist.music?.file ? { offset: 0, volume: 0.6, ...shotlist.music } : null;
// Under a voice the bed sits well back, so every word is clear.
if (music && voOf.size && shotlist.musicVolume == null) music.volume = r(Math.min(music.volume, 0.22), 2);
if (music && shotlist.musicVolume != null) music.volume = shotlist.musicVolume;
let beats = [], bpm = null;
if (music) {
  const mf = path.resolve(projectDir, music.file);
  if (!fs.existsSync(mf)) throw new Error(`music file not found: ${mf}`);
  music.asset = `assets/music${path.extname(mf)}`;
  fs.copyFileSync(mf, path.join(edit, music.asset));
  const outText = execFileSync(HF, ["beats", mf, "--json"], { env: ENV, stdio: ["ignore", "pipe", "pipe"] }).toString();
  const res = JSON.parse(outText.slice(outText.indexOf("{"), outText.lastIndexOf("}") + 1));
  bpm = res.bpm;
  beats = (res.beatTimes || []).map((b) => b - music.offset).filter((b) => b > 0.2 && b < total);
  assets.push({ kind: "music", file: music.file, source: music.source || "unknown", licence: music.licence || "unknown", redistribute: !!music.redistribute, bpm });
}
const timing = [];
if (beats.length && shotlist.snapToBeats !== false) {
  const shots = shotlist.shots;
  const maxLen = (sh) => (sh.type === "screen" ? takeLen(sh.id) - 0.05 : Infinity);
  // The cut into the end card goes first: onto the track's resolve (music.hit) if the last screen shot
  // was recorded long enough to reach it.
  const endIdx = shots.findIndex((x) => x.type === "endcard");
  let endCut = null;
  const hit = music?.hit != null ? music.hit - music.offset : null;
  if (endIdx > 0 && hit != null) {
    const planned = shots.slice(0, endIdx).reduce((a, x) => a + x.duration, 0);
    if (Math.abs(hit - planned) <= 1.0) endCut = hit;
  }
  let start = 0;
  for (let i = 0; i < shots.length - 1; i++) {
    const sh = shots[i];
    const want = start + sh.duration; // where the cut is now
    let lo = start + Math.max(1.2, sh.duration - 0.5), hi = Math.min(start + sh.duration + 0.5, start + maxLen(sh));
    if (sh.type === "screen") {
      const ev = JSON.parse(fs.readFileSync(path.join(projectDir, "takes", `${sh.id}.events.json`), "utf8"));
      for (const c of ev.clicks) lo = Math.max(lo, start + c.t + 0.35); // never cut before a click lands
    }
    const vo = voOf.get(sh.id);
    if (vo) lo = Math.max(lo, start + vo.at + vo.len + 0.25); // never cut a voiceover line short
    let pick;
    if (i + 1 === endIdx && endCut != null && endCut >= start + 1.2 && endCut <= start + maxLen(sh)) pick = endCut;
    else {
      // Leave the next shot room to reach the end-card cut.
      if (i + 2 === endIdx && endCut != null) lo = Math.max(lo, endCut - maxLen(shots[i + 1]));
      pick = beats.filter((b) => b >= lo && b <= hi).sort((a, b) => Math.abs(a - want) - Math.abs(b - want))[0];
    }
    const cut = pick ?? want;
    timing.push({ id: sh.id, planned: r(sh.duration), actual: r(cut - start), onBeat: pick !== undefined });
    sh.duration = r(cut - start);
    start = cut;
  }
  const last = shots[shots.length - 1];
  last.duration = r(total - start);
  timing.push({ id: last.id, planned: null, actual: last.duration, onBeat: false });
}

// Sound effects, synthesised by scripts/sfx.mjs (MIT, ship with the repo).
const sfxOn = shotlist.sfx !== false;
const SFX_TRACK = { click: 11, whoosh: 12, riser: 13, hit: 14, tick: 15, pop: 15, mark: 17 };
const SFX_LEN = { click: 0.34, whoosh: 1.3, riser: 2.6, hit: 3.4, tick: 0.57, pop: 0.57, mark: 0.8 };
const sfxUsed = new Set();
const SFX_GAIN = shotlist.sfxVolume ?? 1;
function sfx(name, at, volume) {
  if (!sfxOn || at < 0 || at >= total) return;
  volume = r(volume * SFX_GAIN, 2);
  sfxUsed.add(name);
  audio.push(`<audio id="sfx-${audio.length}" class="clip" src="assets/sfx/${name}.wav" data-start="${r(at)}" data-duration="${r(Math.min(SFX_LEN[name], total - at))}" data-volume="${volume}" data-track-index="${SFX_TRACK[name]}"></audio>`);
}

for (const shot of shotlist.shots) {
  const S = r(t);
  const D = r(shot.duration);
  const vo = voOf.get(shot.id);
  if (vo) {
    const asset = `assets/vo-${shot.id}${path.extname(vo.file)}`;
    fs.copyFileSync(vo.file, path.join(edit, asset));
    const len = Math.min(vo.len, total - S - vo.at);
    audio.push(`<audio id="vo-${shot.id}" class="clip" src="${asset}" data-start="${r(S + vo.at)}" data-duration="${r(len)}" data-volume="${shotlist.voVolume ?? 1}" data-track-index="16"></audio>`);
  }
  if (shot.type === "screen") {
    const take = path.join(projectDir, "takes", `${shot.id}.mp4`);
    const evFile = path.join(projectDir, "takes", `${shot.id}.events.json`);
    if (!fs.existsSync(take)) throw new Error(`missing take ${take}: run record.mjs first`);
    fs.copyFileSync(take, path.join(edit, "assets", `${shot.id}.mp4`));
    const ev = JSON.parse(fs.readFileSync(evFile, "utf8"));
    if (takeLen(shot.id) + 1e-6 < shot.duration) throw new Error(`take ${shot.id} is ${takeLen(shot.id)}s but the shot is ${shot.duration}s: re-record it`);

    html.push(`
      <div class="wrap" id="w-${shot.id}"><div class="cam" id="cam-${shot.id}">
        <video id="v-${shot.id}" class="clip take" src="assets/${shot.id}.mp4" data-start="${S}" data-duration="${D}" data-media-start="0" muted playsinline></video>
        ${marksHtml(shot, ev)}
        <div class="ring" id="ring-${shot.id}"></div>
        <div class="cursor" id="cur-${shot.id}">
          <svg class="c-arrow" id="ca-${shot.id}" viewBox="0 0 28 28" width="34" height="34" aria-hidden="true"><path d="M3 2 L3 22 L8.6 17.2 L12.4 25.6 L16 24 L12.3 15.8 L19.6 15.8 Z" fill="#fff" stroke="#000" stroke-width="1.6" stroke-linejoin="round"/></svg>
          <svg class="c-hand" id="ch-${shot.id}" viewBox="0 0 28 28" width="34" height="34" aria-hidden="true"><path d="M9 3.5c0-1.1.9-2 2-2s2 .9 2 2V11h.5V8.5c0-1 .8-1.8 1.8-1.8s1.8.8 1.8 1.8V11h.4V9.6c0-1 .8-1.8 1.8-1.8s1.8.8 1.8 1.8V12h.3v-.9c0-1 .8-1.7 1.7-1.7s1.7.8 1.7 1.7v6.4c0 4.6-3.2 8.5-8 8.5h-1.3c-2.6 0-4.4-1.1-5.9-3.2L4.3 16.6c-.6-.9-.4-2 .4-2.6.8-.6 1.9-.5 2.6.2L9 16V3.5z" fill="#fff" stroke="#000" stroke-width="1.4" stroke-linejoin="round"/></svg>
        </div>
      </div></div>`);

    const cam = `#cam-${shot.id}`, cur = `#cur-${shot.id}`, ring = `#ring-${shot.id}`;
    // Visibility of this shot's overlay layers.
    const base = baseFor(shot, ev);
    const wrap = `#w-${shot.id}`;
    js.push(`tl.set("${cam}", { autoAlpha: 1, x: ${base.x}, y: ${base.y}, scale: ${base.scale} }, ${S});`);
    js.push(`tl.set("${cam}", { autoAlpha: 0 }, ${r(S + D)});`);
    cuts(wrap, S, D, shot);

    // Camera: explicit zooms + automatic zoom toward each click.
    const moves = [];
    for (const z of ev.zooms) {
      // Never zoom so far that the target itself gets cropped: it must fit with a margin.
      const fit = z.box ? Math.min(W / (z.box.w + 80), H / (z.box.h + 60)) : Infinity;
      if (z.box && z.scale > fit + 0.01) console.error(`[${shot.id}] zoom ${z.scale} would crop its target; using ${r(Math.max(1, fit), 2)}`);
      const want = z.scale * (shot.zoomScale || shotlist.zoomScale || 1);
      const to = z.box ? frame(z.box.x + z.box.w / 2, z.box.y + z.box.h / 2, Math.max(Math.min(want, fit), base.scale, 1)) : base;
      z.used = to.scale; z.fit = r(fit, 2);
      moves.push({ t: z.t, dur: z.ms / 1000, to, ease: z.ms > 1500 ? "sine.inOut" : "power3.inOut" });
    }
    // Arrow or hand, as the real browser showed it at that moment.
    for (const p of ev.pointer || []) {
      js.push(`tl.set("#ca-${shot.id}", { autoAlpha: ${p.hand ? 0 : 1} }, ${r(S + p.t)});`);
      js.push(`tl.set("#ch-${shot.id}", { autoAlpha: ${p.hand ? 1 : 0} }, ${r(S + p.t)});`);
    }
    for (const c of ev.clicks) {
      c.zoom = shot.clickZoom ?? c.zoom;
      if (!c.zoom || c.zoom <= 1) continue;
      const lead = 0.5;
      moves.push({ t: Math.max(0, c.t - lead), dur: lead, to: frame(c.x, c.y, Math.max(c.zoom, base.scale * 1.2)), ease: "power3.out" });
    }
    moves.sort((a, b) => a.t - b.t);
    // A shot with no camera move gets a slow push so nothing sits dead still.
    if (!moves.length) moves.push({ t: 0, dur: D, to: frame(column.x + column.w / 2, H * 0.45, base.scale * 1.05), ease: "none", slow: true });
    followCursor(moves, base, ev.cursor, D);
    // Never hold dead still: if the camera has nothing to do for the last stretch, it keeps drifting in.
    const lastMove = moves[moves.length - 1];
    const idleFrom = lastMove.t + lastMove.dur;
    if (shot.drift !== false && !lastMove.slow && D - idleFrom > 0.9) {
      const k = 1.035, o = lastMove.to;
      const cx = (W / 2 - o.x) / o.scale, cy = (H / 2 - o.y) / o.scale;
      moves.push({ t: r(idleFrom), dur: r(D - idleFrom), to: frame(cx, cy, o.scale * k), ease: "sine.inOut", slow: true, drift: true });
    }
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const next = moves[i + 1];
      const dur = Math.max(0.05, Math.min(m.dur, (next ? next.t : D) - m.t, D - m.t));
      js.push(`tl.to("${cam}", { x: ${m.to.x}, y: ${m.to.y}, scale: ${m.to.scale}, duration: ${r(dur)}, ease: "${m.ease}" }, ${r(S + m.t)});`);
      // A fast, big zoom gets a touch of blur at its peak speed, like a real camera.
      const from = i ? moves[i - 1].to : base;
      if (shotlist.zoomBlur && !m.slow && dur < 0.95 && Math.abs(m.to.scale - from.scale) > 0.25) {
        js.push(`tl.to("${wrap}", { filter: "blur(2.2px)", duration: ${r(dur * 0.45)}, ease: "power2.in" }, ${r(S + m.t)});`);
        js.push(`tl.to("${wrap}", { filter: "blur(0px)", duration: ${r(dur * 0.55)}, ease: "power2.out" }, ${r(S + m.t + dur * 0.45)});`);
      }
    }

    // Cursor path, thinned to ~30 samples a second.
    const pts = [];
    let lastT = -1;
    for (const p of ev.cursor) {
      if (p.t > D) break;
      if (p.t - lastT >= 1 / FPS || p === ev.cursor[0]) { pts.push(p); lastT = p.t; }
    }
    js.push(`tl.set("${cur}", { x: ${r(pts[0].x, 1)}, y: ${r(pts[0].y, 1)}, scale: 1 }, ${S});`);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      js.push(`tl.to("${cur}", { x: ${r(b.x, 1)}, y: ${r(b.y, 1)}, duration: ${r(Math.max(0.01, b.t - a.t))}, ease: "none" }, ${r(S + a.t)});`);
    }
    for (const c of ev.clicks) {
      const tc = S + c.t;
      js.push(`tl.to("${cur}", { scale: 0.82, duration: 0.07, ease: "power2.out" }, ${r(tc)});`);
      js.push(`tl.to("${cur}", { scale: 1, duration: 0.16, ease: "back.out(3)" }, ${r(tc + 0.07)});`);
      js.push(`tl.fromTo("${ring}", { x: ${r(c.x, 1)}, y: ${r(c.y, 1)}, scale: 0.2, autoAlpha: 0.9 }, { scale: 1.5, autoAlpha: 0, duration: 0.5, ease: "power2.out" }, ${r(tc)});`);
      sfx("click", tc, 0.55);
    }
    marksJs(shot, ev, S, D);
    // A whoosh under every push cut into the next shot.
    if (S > 0.01 && (shot.cut || shotlist.cut || "push") !== "hard") sfx("whoosh", S - 0.42, 0.34);
    // On-screen text: the site's own words, never invented. Sits above the picture, not zoomed with it.
    // Where the cursor and clicks are on screen (after the camera), for the checker.
    const onScreen = [];
    for (let tt = 0; tt <= D; tt += 0.1) {
      const p = [...ev.cursor].reverse().find((q) => q.t <= tt) || ev.cursor[0];
      const { state: c } = camState(moves, base, tt);
      onScreen.push({ t: r(tt, 1), x: r(p.x * c.scale + c.x, 0), y: r(p.y * c.scale + c.y, 0) });
    }
    plan.push({ id: shot.id, type: "screen", start: S, dur: D, base: base.scale, maxScale: Math.max(base.scale, ...moves.map((m) => m.to.scale)),
      zooms: ev.zooms.map((z) => ({ t: z.t, scale: z.scale, used: z.used ?? null, fit: z.fit ?? null, textPx: z.textPx ?? null, box: !!z.box })),
      clicks: ev.clicks.map((c) => ({ t: c.t, zoom: c.zoom || 0 })), cursor: onScreen,
      caption: shot.text && shotlist.captions !== false ? { text: shot.text, in: r(Math.min(0.35, D * 0.15)), out: r(D - 0.3), at: shot.captionAt || shotlist.captionAt || "bottom" } : null,
      warnings: ev.warnings || [], navigated: ev.navigated || null, path: shot.setup?.path || "/", scrollTo: shot.setup?.scrollTo ?? null });
    if (shot.text && shotlist.captions !== false) {
      html.push(`      <div class="cap${(shot.captionAt || shotlist.captionAt) === "top" ? " top" : ""}" id="cap-${shot.id}"><span>${esc(shot.text)}</span></div>`);
      const tin = S + Math.min(0.35, D * 0.15), tout = S + D - 0.3;
      js.push(`tl.fromTo("#cap-${shot.id}", { autoAlpha: 0, y: 26 }, { autoAlpha: 1, y: 0, duration: 0.45, ease: "power3.out" }, ${r(tin)});`);
      js.push(`tl.to("#cap-${shot.id}", { autoAlpha: 0, y: -10, duration: 0.25, ease: "power2.in" }, ${r(tout)});`);
      sfx("pop", tin, 0.22);
    }
  } else if (shot.type === "card") {
    plan.push({ id: shot.id, type: "card", start: S, dur: D, words: String(shot.text || "").split(/\s+/).filter(Boolean).length });
    // A full-screen text card: the brand's background, the heading font, words rising in one by one.
    const lines = String(shot.text || "").split("\n");
    let wi = 0;
    const words = lines.map((ln) => ln.split(/(\s+)/).filter(Boolean).map((w) => (/^\s+$/.test(w) ? w : `<span class="w" id="w-${shot.id}-${wi++}">${esc(w)}</span>`)).join("")).join("<br/>");
    html.push(`
      <div class="clip card ${shot.align === "left" ? "" : "center"} ${shot.tone === "dark" ? "dark" : ""}" id="card-${shot.id}" data-start="${S}" data-duration="${D}">
        ${shot.kicker ? `<div class="card-kicker" id="k-${shot.id}">${esc(shot.kicker)}</div>` : ""}
        <div class="card-text">${words}</div>
      </div>`);
    cuts(`#card-${shot.id}`, S, D, shot);
    if (S > 0.01) sfx("whoosh", S - 0.42, 0.28);
    if (shot.kicker) js.push(`tl.fromTo("#k-${shot.id}", { autoAlpha: 0, y: 12 }, { autoAlpha: 1, y: 0, duration: 0.4, ease: "power3.out" }, ${r(S + 0.12)});`);
    const step = Math.min(0.07, 0.9 / Math.max(1, wi));
    for (let k = 0; k < wi; k++) js.push(`tl.fromTo("#w-${shot.id}-${k}", { autoAlpha: 0, y: 34, filter: "blur(6px)" }, { autoAlpha: 1, y: 0, filter: "blur(0px)", duration: 0.5, ease: "power3.out" }, ${r(S + 0.22 + k * step)});`);
    sfx("pop", S + 0.22, 0.18);
  } else if (shot.type === "image") {
    plan.push({ id: shot.id, type: "image", start: S, dur: D, file: shot.file, credit: shot.credit || "", redistribute: !!shot.redistribute });
    // A licensed still (see scripts/images.mjs and assets.json) with a slow Ken Burns move.
    const src = path.resolve(projectDir, shot.file);
    if (!fs.existsSync(src)) throw new Error(`[${shot.id}] image not found: ${shot.file}`);
    const asset = `assets/img-${shot.id}${path.extname(src).toLowerCase()}`;
    fs.copyFileSync(src, path.join(edit, asset));
    html.push(`
      <div class="still-wrap" id="iw-${shot.id}">
        <img class="clip still" id="img-${shot.id}" src="${asset}" alt="" data-start="${S}" data-duration="${D}" />
        ${shot.credit ? `<div class="credit" id="cr-${shot.id}">${esc(shot.credit)}</div>` : ""}
      </div>`);
    js.push(`tl.set("#iw-${shot.id}", { autoAlpha: 1 }, ${S});`);
    js.push(`tl.set("#iw-${shot.id}", { autoAlpha: 0 }, ${r(S + D)});`);
    js.push(`tl.set("#iw-${shot.id}", { autoAlpha: 0 }, 0);`);
    const kb = shot.move || "in";
    const [from, to] = kb === "out" ? [1.12, 1.02] : [1.02, 1.12];
    js.push(`tl.fromTo("#img-${shot.id}", { scale: ${from}, xPercent: ${kb === "left" ? 2 : 0} }, { scale: ${to}, xPercent: ${kb === "left" ? -2 : 0}, duration: ${D}, ease: "none" }, ${S});`);
    cuts(`#iw-${shot.id}`, S, D, shot);
    if (S > 0.01) sfx("whoosh", S - 0.42, 0.28);
    if (shot.text && shotlist.captions !== false) {
      html.push(`      <div class="cap" id="cap-${shot.id}"><span>${esc(shot.text)}</span></div>`);
      js.push(`tl.fromTo("#cap-${shot.id}", { autoAlpha: 0, y: 26 }, { autoAlpha: 1, y: 0, duration: 0.45, ease: "power3.out" }, ${r(S + 0.35)});`);
      js.push(`tl.to("#cap-${shot.id}", { autoAlpha: 0, y: -10, duration: 0.25, ease: "power2.in" }, ${r(S + D - 0.3)});`);
    }
    assets.push({ kind: "image", file: shot.file, source: shot.source || "see images/credits.json", licence: shot.licence || "see images/credits.json", credit: shot.credit || "", redistribute: !!shot.redistribute });
  } else if (shot.type === "endcard") {
    plan.push({ id: shot.id, type: "endcard", start: S, dur: D });
    // "Name / url": split on the first " / " only, so a URL path like example.com/docs survives.
    const endText = shot.text || `${shotlist.product} / ${shotlist.cta || ""}`;
    const cut = endText.indexOf(" / ");
    const [name, url] = (cut < 0 ? [endText, ""] : [endText.slice(0, cut), endText.slice(cut + 3)]).map((s) => s.trim());
    // Behind the card: the last product frame, heavily blurred, so the ending still feels like the product.
    const lastScreen = [...shotlist.shots].reverse().find((x) => x.type === "screen");
    let bg = "";
    if (lastScreen) {
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-sseof", "-0.4", "-i", path.join(projectDir, "takes", `${lastScreen.id}.mp4`), "-frames:v", "1", "-vf", "scale=960:-1", path.join(edit, "assets", "endbg.jpg")]);
      bg = `<img class="end-bg" id="endbg-${shot.id}" src="assets/endbg.jpg" alt="" />`;
    }
    // The real logo if scout found one that carries the name; otherwise the name in the brand font.
    const useLogo = site?.logo && fs.existsSync(path.join(projectDir, site.logo.file)) && shot.logo !== false;
    let mark;
    if (useLogo) {
      fs.copyFileSync(path.join(projectDir, site.logo.file), path.join(edit, "assets", "logo.png"));
      const k = Math.min(720 / site.logo.w, 190 / site.logo.h);
      mark = `<img class="end-logo" id="name-${shot.id}" src="assets/logo.png" alt="${esc(name)}" style="width:${Math.round(site.logo.w * k)}px;height:${Math.round(site.logo.h * k)}px" />`;
    } else {
      mark = `<div class="end-name" id="name-${shot.id}">${esc(name)}</div>`;
    }
    html.push(`
      <div class="clip endcard" id="end-${shot.id}" data-start="${S}" data-duration="${D}">
        ${bg}
        <div class="end-veil"></div>
        <div class="end-stack">
          ${mark}
          ${url ? `<div class="end-url" id="url-${shot.id}"><span>${esc(url)}</span><svg viewBox="0 0 24 24" width="40" height="40" aria-hidden="true"><path d="M5 12h13M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>` : ""}
        </div>
      </div>`);
    cuts(`#end-${shot.id}`, S, D + 1, shot); // +1: the last shot never pushes out
    sfx("riser", S - 1.92, 0.3);
    sfx("hit", S + 0.04, 0.6);
    if (bg) js.push(`tl.fromTo("#endbg-${shot.id}", { scale: 1.18 }, { scale: 1.06, duration: ${D}, ease: "none" }, ${S});`);
    js.push(`tl.fromTo("#name-${shot.id}", { clipPath: "inset(0% 100% 0% 0%)", y: 10 }, { clipPath: "inset(0% 0% 0% 0%)", y: 0, duration: 0.6, ease: "power3.inOut" }, ${r(S + 0.1)});`);
    if (url) {
      js.push(`tl.fromTo("#url-${shot.id}", { autoAlpha: 0, y: 18 }, { autoAlpha: 1, y: 0, duration: 0.45, ease: "power3.out" }, ${r(S + 0.65)});`);
      js.push(`tl.fromTo("#url-${shot.id} svg", { x: -6 }, { x: 4, duration: 0.5, ease: "sine.inOut", repeat: 3, yoyo: true }, ${r(S + 1.2)});`);
    }
  }
  t += shot.duration;
}

// Copy the sound effects this edit uses, and log every asset with its source and licence.
if (sfxUsed.size) {
  const sfxDir = path.join(root, "sfx");
  if (!fs.existsSync(path.join(sfxDir, "mark.wav"))) execFileSync("node", [path.join(here, "sfx.mjs"), sfxDir]);
  fs.mkdirSync(path.join(edit, "assets", "sfx"), { recursive: true });
  for (const n of sfxUsed) fs.copyFileSync(path.join(sfxDir, `${n}.wav`), path.join(edit, "assets", "sfx", `${n}.wav`));
  assets.push({ kind: "sfx", files: [...sfxUsed].map((n) => `sfx/${n}.wav`), source: "synthesised by launchcut scripts/sfx.mjs", licence: "MIT", redistribute: true });
}
if (voOf.size) assets.push({ kind: "voiceover", files: [...voOf.values()].map((v) => path.relative(projectDir, v.file)), source: shotlist.voice?.source || "text-to-speech", voice: shotlist.voice?.name || "", licence: shotlist.voice?.licence || "check your TTS provider's terms", redistribute: false });
for (const sh of shotlist.shots.filter((x) => x.type === "screen"))
  assets.push({ kind: "recording", file: `takes/${sh.id}.mp4`, source: `${shotlist.url}${sh.setup?.path || ""}`, licence: "screen recording of the product's public site, made for its own launch video", redistribute: false });
if (site?.logo) assets.push({ kind: "logo", file: site.logo.file, source: shotlist.url, licence: "the product's own logo, captured from its site", redistribute: false });
for (const f of new Set([brand.font, brand.headingFont].filter((f) => f && !/^(sans-serif|serif|monospace|system-ui)$/i.test(f))))
  assets.push({ kind: "font", name: f, source: "Google Fonts", licence: "SIL Open Font License (check the family's page)", redistribute: true });
for (const p of plan) { const v = voOf.get(p.id); if (v) p.vo = { at: r(v.at), len: r(v.len) }; }
fs.writeFileSync(path.join(edit, "plan.json"), JSON.stringify({ total: r(total), fps: FPS, style: shotlist.style || "calm", mode: shotlist.mode || "launch", maxLength: shotlist.maxLength ?? null, shots: plan }, null, 2));
fs.writeFileSync(path.join(projectDir, "assets.json"), JSON.stringify({ generated: new Date().toISOString(), assets }, null, 2));
if (timing.length) fs.writeFileSync(path.join(edit, "timing.json"), JSON.stringify({ bpm, beats: beats.map((b) => r(b)), shots: timing }, null, 2));

// Body/caption font and heading font: Google Fonts only (the site's own, or scout's closest match).
const GENERIC = /^(sans-serif|serif|monospace|system-ui)$/i;
const families = [...new Set([brand.font, brand.headingFont || brand.font].filter((f) => !GENERIC.test(f)))];
const fontLink = families.length
  ? `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?${families.map((f) => `family=${encodeURIComponent(f).replace(/%20/g, "+")}:wght@400;500;600;700`).join("&")}&display=block" />`
  : "";

const index = `<!doctype html>
<html lang="en" data-resolution="landscape">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${CW}, height=${CH}" />
    <!-- Generated by launchcut render.mjs from shotlist.json. Safe to edit by hand. -->
    ${fontLink}
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>
      :root { --bg: ${brand.bg}; --ink: ${brand.ink}; --muted: ${brand.muted}; --accent: ${brand.accent}; --font: "${brand.font}", ui-sans-serif, sans-serif; --hfont: "${brand.headingFont || brand.font}", "${brand.font}", serif; }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: ${CW}px; height: ${CH}px; overflow: hidden; background: var(--bg); }
      #root { position: relative; width: 100%; height: 100%; overflow: hidden; font-family: var(--font); }
      #stage { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; transform-origin: 0 0; transform: scale(${SS}); overflow: hidden; }
      .wrap { position: absolute; inset: 0; transform-origin: 50% 50%; }
      .cam { position: absolute; inset: 0; width: ${W}px; height: ${H}px; transform-origin: 0 0; visibility: hidden; }
      .take { position: absolute; inset: 0; width: ${W}px; height: ${H}px; object-fit: cover; }
      .cursor svg { width: ${Math.round(34 * (shotlist.cursorScale || 1))}px; height: ${Math.round(34 * (shotlist.cursorScale || 1))}px; }
      .cursor { position: absolute; left: 0; top: 0; width: 0; height: 0; transform-origin: 0 0; filter: drop-shadow(0 2px 3px rgba(0,0,0,.45)); }
      .c-arrow { position: absolute; left: -4px; top: -3px; }
      .c-hand { position: absolute; left: -13px; top: -2px; visibility: hidden; }
      .mk { position: absolute; overflow: visible; visibility: hidden; pointer-events: none; }
      .mk-hl { opacity: .34; mix-blend-mode: multiply; border-radius: 6px; transform-origin: 0 50%; }
      .ring { position: absolute; left: -36px; top: -36px; width: 72px; height: 72px; border-radius: 50%; border: 3px solid var(--accent); visibility: hidden; }
      .card { position: absolute; inset: 0; background: var(--bg); display: flex; flex-direction: column; justify-content: center; padding: 0 220px; overflow: hidden; }
      .card.center { align-items: center; text-align: center; }
      .card.dark { background: var(--ink); }
      .card.dark .card-text { color: var(--bg); }
      .card-kicker { font-family: var(--font); color: var(--accent); font-size: 30px; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase; margin-bottom: 34px; }
      .card.dark .card-kicker { color: var(--bg); opacity: 0.7; }
      .card-text { font-family: var(--hfont); color: var(--ink); font-size: 104px; font-weight: 500; line-height: 1.06; letter-spacing: -0.025em; max-width: 1480px; }
      .card-text .w { display: inline-block; white-space: pre; }
      .still-wrap { position: absolute; inset: 0; overflow: hidden; background: #000; }
      .still { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transform-origin: 50% 50%; }
      .credit { position: absolute; right: 28px; bottom: 20px; font-family: var(--font); font-size: 17px; color: rgba(255,255,255,.78); text-shadow: 0 1px 3px rgba(0,0,0,.6); }
      .cap { position: absolute; left: 0; right: 0; bottom: 84px; display: flex; justify-content: center; visibility: hidden; pointer-events: none; }
      .cap.top { bottom: auto; top: 84px; }
      .cap span { max-width: 1400px; padding: 22px 38px; border-radius: 22px; background: var(--bg); color: var(--ink); font-size: ${Math.round(50 * (shotlist.captionScale || 1))}px; font-weight: 600; letter-spacing: -0.015em; line-height: 1.15; text-align: center; box-shadow: 0 18px 50px rgba(0,0,0,.18), 0 0 0 1px rgba(0,0,0,.06); }
      .endcard { position: absolute; inset: 0; background: var(--bg); overflow: hidden; transform-origin: 50% 50%; }
      .end-bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; filter: blur(28px) saturate(0.9); opacity: 0.22; }
      .end-veil { position: absolute; inset: 0; background: radial-gradient(ellipse at center, transparent 0%, var(--bg) 78%); }
      .end-stack { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 56px; }
      .end-name { font-family: var(--hfont); color: var(--ink); font-size: 150px; font-weight: 500; letter-spacing: -0.03em; line-height: 1; }
      .end-logo { display: block; }
      .end-url { display: flex; align-items: center; gap: 16px; color: var(--ink); font-size: 46px; padding: 18px 30px 18px 40px; border: 3px solid var(--accent); border-radius: 999px; }
      .end-url svg { color: var(--accent); }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${r(total)}" data-width="${CW}" data-height="${CH}" data-fps="${FPS}">
      <div id="stage">
${html.join("\n")}
      </div>
      ${music ? `<audio id="music" class="clip" src="${music.asset}" data-start="0" data-duration="${r(total)}" data-media-start="${music.offset}" data-volume="${music.volume}" data-fade-in="0.3" data-fade-out="1.6" data-timeline-role="music" data-track-index="10"></audio>` : ""}
      ${audio.join("\n      ")}
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      ${js.join("\n      ")}
      window.__timelines = window.__timelines || {};
      window.__timelines["main"] = tl;
      tl.seek(0);
    </script>
  </body>
</html>
`;
fs.writeFileSync(path.join(edit, "index.html"), index);
fs.writeFileSync(path.join(edit, "meta.json"), JSON.stringify({ id: "launch", name: `${shotlist.product} launch` }, null, 2));
fs.writeFileSync(
  path.join(edit, "hyperframes.json"),
  JSON.stringify({ $schema: "https://hyperframes.heygen.com/schema/hyperframes.json", paths: { assets: "assets" }, media: { autoProxy: false } }, null, 2),
);
fs.writeFileSync(
  path.join(edit, "package.json"),
  JSON.stringify(
    {
      name: "launch-edit",
      private: true,
      type: "module",
      scripts: {
        dev: `HYPERFRAMES_NO_TELEMETRY=1 npx --yes hyperframes@${HF_VERSION} preview`,
        check: `HYPERFRAMES_NO_TELEMETRY=1 npx --yes hyperframes@${HF_VERSION} check`,
        render: `HYPERFRAMES_NO_TELEMETRY=1 npx --yes hyperframes@${HF_VERSION} render`,
      },
    },
    null,
    2,
  ),
);

// HyperFrames caches every extracted frame (PNG) in the system temp folder and never trims it: a few 4K
// renders filled 12 GB. Keep the cache inside the project and delete it after each render.
const cacheDir = path.join(projectDir, ".hf-cache");
ENV.HYPERFRAMES_EXTRACT_CACHE_DIR = cacheDir;
process.on("exit", () => { fs.rmSync(cacheDir, { recursive: true, force: true }); fs.rmSync(path.join(projectDir, "out", "raw.mp4"), { force: true }); });
const run = (argv) => execFileSync(HF, argv, { cwd: edit, env: ENV, stdio: ["ignore", "pipe", "pipe"] }).toString();
try {
  run(["lint"]);
} catch (e) {
  console.error((e.stdout || "").toString() + (e.stderr || "").toString());
  process.exit(1);
}
const raw = path.join(projectDir, "out", "raw.mp4");
// With several workers HyperFrames stores every captured frame in the temp folder (about 3.2 MB per
// 4K frame); with one worker it streams frames into the encoder. Use 4 workers only when the frames
// fit in the free space with room to spare (a 58 s 60 fps render needs ~11 GB).
const tmpFree = (() => { try { const st = fs.statfsSync(os.tmpdir()); return st.bavail * st.bsize; } catch { return Infinity; } })();
const frameNeed = Math.ceil(total * FPS) * (draft ? 0.8e6 : 3.2e6);
const workers = frameNeed < tmpFree * 0.45 ? 4 : 1;
console.error(`rendering ${r(total)}s with HyperFrames ${HF_VERSION}${draft ? " (draft)" : ""}, ${workers} worker${workers > 1 ? "s" : " (streaming: not enough free disk for stored frames)"}...`);
const hfRender = (w) => run(["render", "-o", raw, "--fps", String(FPS), "--quality", draft ? "draft" : "delivery", "--video-frame-format", draft ? "jpg" : "png", "--workers", String(w)]);
try {
  try { hfRender(workers); }
  catch (e) {
    // Frame extraction eats temp space before capture starts, so the estimate above can still be short.
    const msg = (e.stdout || "").toString() + (e.stderr || "").toString();
    if (workers === 1 || !/Disk capture may need/.test(msg)) throw e;
    console.error("not enough free disk for stored frames; rendering again on 1 streaming worker...");
    hfRender(1);
  }
} catch (e) {
  console.error((e.stdout || "").toString().slice(-3000) + (e.stderr || "").toString().slice(-3000));
  process.exit(1);
}

// Final encode: exact size, rate and length, phone-friendly H.264.
const out = path.join(projectDir, "out", "launch.mp4");
// Colour grade, chosen from the brief (shotlist.grade). Applied to the whole film after the 4K -> 1080p
// downscale, with a light sharpen so small text stays crisp. Grades move colours, so keep them gentle on
// product footage: the brand's own colours should still read as themselves.
const SHARPEN = "unsharp=5:5:0.35:5:5:0";
const GRADES = {
  none: [],
  clean: ["eq=contrast=1.02:saturation=1.03", SHARPEN],
  warm: ["colorbalance=rs=0.03:gs=0.01:bs=-0.03:rm=0.03:gm=0.005:bm=-0.03:rh=0.02:bh=-0.02", "eq=contrast=1.03:saturation=1.05", SHARPEN],
  cool: ["colorbalance=rs=-0.03:bs=0.04:rm=-0.02:bm=0.03", "eq=contrast=1.03:saturation=0.98", SHARPEN],
  punchy: ["eq=contrast=1.08:saturation=1.15:gamma=0.98", SHARPEN],
  mono: ["hue=s=0", "eq=contrast=1.08", SHARPEN],
  cinematic: [
    "curves=all='0/0.03 0.25/0.21 0.5/0.5 0.75/0.8 1/0.97'",
    "colorbalance=rs=-0.04:gs=0.0:bs=0.05:rh=0.05:gh=0.01:bh=-0.04",
    "eq=saturation=0.9",
    "vignette=angle=PI/9:mode=forward",
    SHARPEN,
    "noise=alls=3:allf=t",
  ],
};
const gradeName = shotlist.grade || "clean";
if (!GRADES[gradeName]) throw new Error(`unknown grade "${gradeName}": use one of ${Object.keys(GRADES).join(", ")}`);
const vf = [`scale=${W}:${H}:flags=lanczos`, ...GRADES[gradeName], `fps=${FPS}`, "format=yuv420p"].join(",");
const hasAudio = execFileSync("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", raw]).toString().trim() !== "";
// Audio: loudness-normalised to -14 LUFS with a -1 dBTP ceiling, the level most social platforms play at.
const aArgs = hasAudio ? ["-af", "loudnorm=I=-14:TP=-1.5:LRA=11,alimiter=limit=0.89:level=false", "-c:a", "aac", "-b:a", "192k", "-ar", "48000"] : ["-an"];
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", raw, "-vf", vf, "-t", String(r(total)), "-c:v", "libx264", "-preset", "slow", "-crf", "15", "-profile:v", "high", ...aArgs, "-movflags", "+faststart", out]);
// Optional 4K master: the film is already rendered at 4K, so this is one more encode.
if (args.includes("--4k") || shotlist.export4k) {
  const vf4 = vf.replace(`scale=${W}:${H}:flags=lanczos`, `scale=${W * 2}:${H * 2}:flags=lanczos`).replace(SHARPEN, "unsharp=5:5:0.2:5:5:0");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", raw, "-vf", vf4, "-t", String(r(total)), "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-profile:v", "high", "-level", "5.2", ...aArgs, "-movflags", "+faststart", path.join(projectDir, "out", "launch-4k.mp4")]);
}
const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate:format=duration", "-of", "json", out]).toString());
const s = probe.streams[0];
console.log(JSON.stringify({ ok: true, out: path.relative(process.cwd(), out), width: s.width, height: s.height, fps: s.r_frame_rate, duration: +(+probe.format.duration).toFixed(2), audio: hasAudio, bpm, grade: gradeName, edit: path.relative(process.cwd(), edit) }));
