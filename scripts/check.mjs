#!/usr/bin/env node
// check.mjs <projectDir> [--fix] [--rounds 3]
// M3: looks at the finished video the way a picky editor would, writes out/report.json and out/report.md,
// and (with --fix) changes the shot list and re-renders until nothing fixable is left (3 rounds at most).
//
// What it reads: out/launch.mp4 (frames and sound, via ffmpeg), edit/plan.json (what render.mjs did with
// each shot), takes/*.events.json (what happened while recording) and assets.json.
// Fixes only touch settings that need a re-render, never a re-record, and never change the words:
// on-screen text stays the site's own. Anything it cannot fix is listed for a person to decide.
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const projectDir = path.resolve(args.find((a) => !a.startsWith("--")) || "");
const FIX = args.includes("--fix");
const ROUNDS = +(args[args.indexOf("--rounds") + 1] || 3) || 3;
const W = 1920, H = 1080;
// A 16:9 video played full width on a phone held upright is about 390 points wide.
const PHONE = 390 / W;
const MIN_PHONE_PT = 9; // smaller than this and the words the shot is about can't be read on a phone

// Shot length that feels right, by style (seconds, screen shots).
const PACE = { calm: [1.5, 6], punchy: [0.8, 3.5], explainer: [2, 8] };

const read = (f) => JSON.parse(fs.readFileSync(path.join(projectDir, f), "utf8"));
const r = (n, d = 2) => +Number(n).toFixed(d);
const ff = (a) => spawnSync("ffmpeg", ["-hide_banner", "-nostats", ...a], { encoding: "utf8", maxBuffer: 64 << 20 }).stderr;

function shotAt(plan, t) {
  return plan.shots.find((s) => t >= s.start && t < s.start + s.dur) || plan.shots[plan.shots.length - 1];
}

function analyse() {
  const shotlist = read("shotlist.json");
  const plan = read("edit/plan.json");
  const video = path.join(projectDir, "out", "launch.mp4");
  if (!fs.existsSync(video)) throw new Error("no out/launch.mp4: run render.mjs first");
  const issues = [];
  const add = (severity, code, shot, msg, fix) => issues.push({ severity, code, shot: shot ?? null, msg, ...(fix ? { fix } : {}) });
  const style = shotlist.mode === "explainer" ? "explainer" : PACE[shotlist.style] ? shotlist.style : "calm";

  // ---- The file itself ------------------------------------------------------------------------------
  const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", video]).toString());
  const v = probe.streams.find((s) => s.codec_type === "video");
  const a = probe.streams.find((s) => s.codec_type === "audio");
  const dur = +probe.format.duration;
  if (v.width !== W || v.height !== H) add("error", "size", null, `video is ${v.width}x${v.height}, not ${W}x${H}`);
  if (Math.abs(dur - plan.total) > 0.15) add("error", "length", null, `video is ${r(dur)}s but the edit is ${plan.total}s`);
  if (shotlist.mode !== "explainer" && dur > (plan.maxLength || 31)) add("warn", "length", null, `${r(dur)}s is long for a launch video; 30s or less plays best in feeds`);

  // ---- Black frames (an empty take, a missing image, a late load) -----------------------------------
  for (const m of ff(["-i", video, "-vf", "blackdetect=d=0.15:pix_th=0.08", "-an", "-f", "null", "-"]).matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)) {
    const s = shotAt(plan, +m[1]);
    add("error", "black", s.id, `black picture from ${r(+m[1])}s to ${r(+m[2])}s`);
  }

  // ---- Frozen picture: nothing moves for too long ----------------------------------------------------
  for (const m of ff(["-i", video, "-vf", "scale=480:-1,freezedetect=n=0.001:d=1.3", "-an", "-f", "null", "-"]).matchAll(/freeze_start: ([\d.]+)[\s\S]*?freeze_duration: ([\d.]+)/g)) {
    const t0 = +m[1], d = +m[2];
    const s = shotAt(plan, t0);
    if (s.type === "endcard" || s.type === "card") continue; // a held title is fine
    const sh = shotlist.shots.find((x) => x.id === s.id);
    // Drift is on by default; if it is on and the picture still holds, a person has to add a move.
    add("warn", "freeze", s.id, `picture holds still for ${r(d)}s at ${r(t0)}s${sh?.drift === false ? "" : ": add a move or shorten the shot"}`, sh?.drift === false ? { set: { [`shots.${s.id}.drift`]: true } } : null);
  }

  // ---- Sound --------------------------------------------------------------------------------------
  if (!a) add(shotlist.musicBed === false && !shotlist.music ? "info" : "warn", "audio", null, "the video has no sound");
  else {
    const t = ff(["-i", video, "-af", "ebur128=peak=true", "-vn", "-f", "null", "-"]);
    const I = +(t.match(/I:\s+(-?[\d.]+) LUFS(?![\s\S]*I:)/) || [])[1];
    const peaks = [...t.matchAll(/Peak:\s+(-?[\d.]+) dBFS/g)].map((m) => +m[1]);
    const tp = peaks.length ? peaks[peaks.length - 1] : null;
    if (Number.isFinite(I) && (I < -17 || I > -11)) add("warn", "loudness", null, `loudness is ${I} LUFS; social video sits near -14`);
    if (tp != null && tp > -0.3) add("warn", "clipping", null, `true peak ${tp} dBFS: risk of clipping`);
    const sil = [...ff(["-i", video, "-af", "silencedetect=n=-45dB:d=1.5", "-vn", "-f", "null", "-"]).matchAll(/silence_start: ([\d.]+)/g)].map((m) => +m[1]).filter((x) => x < plan.total - 2);
    if (sil.length) add("info", "silence", shotAt(plan, sil[0]).id, `${sil.length} silent stretch(es), first at ${r(sil[0])}s`);
  }

  // ---- Per shot -----------------------------------------------------------------------------------
  const screens = plan.shots.filter((s) => s.type === "screen");
  for (const s of plan.shots) {
    if (s.type === "screen") {
      const [lo, hi0] = PACE[style];
      // A narrated shot is paced by its line: it may run as long as the line needs.
      const hi = s.vo ? Math.max(hi0, s.vo.at + s.vo.len + 1) : hi0;
      if (s.dur > hi + 0.6) add("warn", "pace", s.id, `${r(s.dur)}s is long for a ${style} cut (aim ${lo}-${hi}s)`);
      if (s.dur < lo - 0.3 && !s.clicks.length) add("warn", "pace", s.id, `${r(s.dur)}s is too short to read (aim ${lo}-${hi}s)`);

      // Recording problems.
      for (const w of s.warnings) {
        if (/^hid popup/.test(w)) continue;
        add(/did not|not a link|failed|still moving/.test(w) ? "warn" : "info", "take", s.id, w);
      }

      // Words the shot zooms onto must be readable on a phone.
      for (const z of s.zooms) {
        if (!z.textPx || !z.used) continue;
        const pt = z.textPx * z.used * PHONE;
        if (pt >= MIN_PHONE_PT) continue;
        const need = (MIN_PHONE_PT / PHONE) / z.textPx;
        const can = z.fit ? Math.min(need, z.fit) : need;
        if (can > z.used + 0.05) add("warn", "small-text", s.id, `zoomed text is ${r(pt, 1)}pt on a phone (want ${MIN_PHONE_PT}+)`, { set: { [`shots.${s.id}.zoomScale`]: r(Math.min(can, z.scale * 1.6) / z.scale, 2) } });
        else add("info", "small-text", s.id, `zoomed text is ${r(pt, 1)}pt on a phone; a tighter zoom would crop it, so pick a shorter line to zoom on`);
      }

      // A click the viewer can't see happen.
      for (const c of s.clicks) if (!c.zoom || c.zoom < 1.3) add("warn", "click-zoom", s.id, `click at ${r(c.t)}s has no push-in, so it's hard to see`, { set: { [`shots.${s.id}.clickZoom`]: 1.6 } });

      // Caption over the cursor.
      if (s.caption) {
        const capTop = s.caption.at === "top";
        const half = Math.min(700, s.caption.text.length * 13 + 40);
        const hits = s.cursor.filter((p) => p.t >= s.caption.in && p.t <= s.caption.out && p.x > W / 2 - half && p.x < W / 2 + half && (capTop ? p.y < 84 + 130 : p.y > H - 84 - 130));
        if (hits.length >= 3) add("warn", "caption-cursor", s.id, `caption covers the cursor for about ${r(hits.length / 10, 1)}s`, capTop ? null : { set: { [`shots.${s.id}.captionAt`]: "top" } });
      }
    }
    // Enough time to read the words: about 0.3 s a word, plus a beat to notice them.
    if (s.type === "card" && s.dur < 1.2 + 0.3 * s.words) add("warn", "read-time", s.id, `${s.words} words need about ${r(1.2 + 0.3 * s.words, 1)}s; the card is ${r(s.dur)}s`);
    if (s.type === "screen" && s.caption) {
      const words = s.caption.text.split(/\s+/).length, shown = s.caption.out - s.caption.in;
      if (shown < 0.8 + 0.3 * words) add("warn", "read-time", s.id, `caption (${words} words) is up for ${r(shown, 1)}s; it needs about ${r(0.8 + 0.3 * words, 1)}s, or fewer words`);
    }
    if (s.vo && s.vo.at + s.vo.len > s.dur + 0.05) add("warn", "vo-overrun", s.id, `voiceover runs ${r(s.vo.at + s.vo.len - s.dur, 1)}s past the cut: lengthen the shot (and re-record it) or shorten the line`);
    if (s.type === "image" && !s.redistribute) add("info", "licence", s.id, `image ${s.file} is not marked redistributable: check images/credits.json before publishing`);
  }

  // Two shots in a row that look the same.
  for (let i = 1; i < screens.length; i++) {
    const a1 = screens[i - 1], b = screens[i];
    if (a1.path === b.path && a1.scrollTo === b.scrollTo && !a1.clicks.length && !b.clicks.length && Math.abs(a1.maxScale - b.maxScale) < 0.2)
      add("warn", "repeat", b.id, `looks like ${a1.id} (same page, same spot, same zoom)`);
  }

  // ---- Structure ----------------------------------------------------------------------------------
  const first = plan.shots[0];
  if (shotlist.mode !== "explainer" && first && first.type !== "screen" && first.dur > 2.5) add("warn", "hook", first.id, "the product isn't on screen in the first 3 seconds");
  if (!plan.shots.some((s) => s.type === "endcard")) add("warn", "endcard", null, "no end card: viewers don't see where to go", { addEndcard: true });
  if (!screens.length) add("error", "no-product", null, "no screen recordings: the video never shows the product");

  // ---- Assets -------------------------------------------------------------------------------------
  if (fs.existsSync(path.join(projectDir, "images", "credits.json"))) {
    for (const [f, c] of Object.entries(read("images/credits.json"))) if (c.check) add("warn", "licence", null, `${f} comes from the Internet Archive, whose licences are set by uploaders: confirm it at ${c.page}`);
  }
  return { issues, style };
}

function setPath(shotlist, key, value) {
  const [, id, field] = key.split(".");
  const shot = shotlist.shots.find((s) => s.id === id);
  if (!shot) return false;
  if (shot[field] === value) return false;
  shot[field] = value;
  return true;
}

function applyFixes(issues) {
  const p = path.join(projectDir, "shotlist.json");
  const shotlist = JSON.parse(fs.readFileSync(p, "utf8"));
  const backup = path.join(projectDir, "shotlist.before-check.json");
  if (!fs.existsSync(backup)) fs.writeFileSync(backup, JSON.stringify(shotlist, null, 2));
  const done = [];
  for (const i of issues) {
    if (!i.fix) continue;
    if (i.fix.set) for (const [k, val] of Object.entries(i.fix.set)) if (setPath(shotlist, k, val)) done.push(`${k} = ${JSON.stringify(val)} (${i.code})`);
    if (i.fix.addEndcard && !shotlist.shots.some((s) => s.type === "endcard")) {
      shotlist.shots.push({ id: "end", type: "endcard", duration: 4, screen: "End card", text: `${shotlist.product} / ${shotlist.cta || ""}` });
      done.push("added an end card");
    }
  }
  if (done.length) fs.writeFileSync(p, JSON.stringify(shotlist, null, 2));
  return done;
}

function writeReport(rounds, final) {
  const out = path.join(projectDir, "out");
  fs.writeFileSync(path.join(out, "report.json"), JSON.stringify({ checked: new Date().toISOString(), rounds, issues: final.issues }, null, 2));
  const icon = { error: "✗", warn: "!", info: "·" };
  const lines = [`# launchcut check`, "", `Style: ${final.style}. Rounds: ${rounds.length}.`, ""];
  for (const [n, rd] of rounds.entries()) if (rd.fixed.length) lines.push(`Round ${n + 1} fixed: ${rd.fixed.join("; ")}`);
  lines.push("", final.issues.length ? "## Still open" : "## Nothing left to fix", "");
  for (const i of final.issues) lines.push(`- ${icon[i.severity]} ${i.severity}${i.shot ? ` [${i.shot}]` : ""} ${i.code}: ${i.msg}`);
  fs.writeFileSync(path.join(out, "report.md"), lines.join("\n") + "\n");
}

const rounds = [];
let res = analyse();
for (let n = 0; FIX && n < ROUNDS; n++) {
  const fixable = res.issues.filter((i) => i.fix);
  if (!fixable.length) break;
  const fixed = applyFixes(fixable);
  rounds.push({ found: res.issues.length, fixed });
  if (!fixed.length) break; // the same fix again would change nothing
  console.error(`check round ${n + 1}: ${fixed.join("; ")}; re-rendering...`);
  execFileSync("node", [path.join(here, "render.mjs"), projectDir, ...args.filter((x) => x === "--draft" || x === "--4k")], { stdio: ["ignore", "ignore", "inherit"] });
  res = analyse();
}
if (!rounds.length) rounds.push({ found: res.issues.length, fixed: [] });
writeReport(rounds, res);
const count = (s) => res.issues.filter((i) => i.severity === s).length;
console.log(JSON.stringify({ ok: count("error") === 0, errors: count("error"), warnings: count("warn"), info: count("info"), rounds: rounds.length, fixed: rounds.flatMap((x) => x.fixed), report: path.relative(process.cwd(), path.join(projectDir, "out", "report.md")) }));
process.exit(count("error") ? 1 : 0);
