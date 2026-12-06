#!/usr/bin/env node
// feedback.mjs "<note>" <projectDir> [--dry]
// Turns a plain note ("too fast, warmer, bigger text") into shot-list changes, using rules/feedback.json.
// Prints what it changed and the next command to run (render only, or record again first).
// Notes it doesn't understand are listed, not guessed at: Claude handles those by hand.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const dry = process.argv.includes("--dry");
const [note, dir] = args;
if (!note || !dir) {
  console.error('usage: feedback.mjs "<note>" <projectDir> [--dry]');
  process.exit(2);
}
const projectDir = path.resolve(dir);
const { rules } = JSON.parse(fs.readFileSync(path.join(here, "..", "rules", "feedback.json"), "utf8"));
const file = path.join(projectDir, "shotlist.json");
const shotlist = JSON.parse(fs.readFileSync(file, "utf8"));
const text = ` ${note.toLowerCase().replace(/[’']/g, "'")} `;

// Longest phrases first, and a phrase used by one rule can't also trigger another ("too slow" vs "slow").
const hits = [];
let rest = text;
const all = rules.flatMap((rule) => rule.phrases.map((p) => ({ rule, p }))).sort((a, b) => b.p.length - a.p.length);
for (const { rule, p } of all) {
  if (!rest.includes(p)) continue;
  rest = rest.split(p).join(" ".repeat(p.length));
  if (!hits.includes(rule)) hits.push(rule);
}

const changes = [];
let rerecord = false;
const r = (n) => +n.toFixed(2);
for (const rule of hits) {
  for (const [k, v] of Object.entries(rule.set || {})) {
    if (shotlist[k] !== v) { changes.push(`${k}: ${JSON.stringify(shotlist[k] ?? null)} -> ${JSON.stringify(v)}`); shotlist[k] = v; }
  }
  for (const [k, [mul, lo, hi]] of Object.entries(rule.scale || {})) {
    const cur = shotlist[k] ?? rule.default?.[k] ?? 1;
    const next = r(Math.min(hi, Math.max(lo, cur * mul)));
    if (next !== cur) { changes.push(`${k}: ${cur} -> ${next}`); shotlist[k] = next; }
  }
  if (rule.durations) {
    for (const s of shotlist.shots.filter((s) => s.type === "screen")) {
      const next = r(Math.max(1.2, s.duration * rule.durations));
      // Takes carry 0.7s of extra recording; longer than that needs a new take.
      const take = path.join(projectDir, "takes", `${s.id}.mp4`);
      const have = fs.existsSync(take) ? +execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", take]).toString() : 0;
      if (next > have - 0.05) rerecord = true;
      s.duration = next;
    }
    changes.push(`screen shot lengths x${rule.durations}`);
  }
  if (rule.rerecord) rerecord = true;
}
if (!dry && changes.length) fs.writeFileSync(file, JSON.stringify(shotlist, null, 2));

// Anything left that looks like a request but matched nothing.
const FILLER = new Set("i i'm it it's its a an the bit little lot bit make makes made can could you please also just maybe really think feel like video this that is was be more some and but so to of in on for with".split(" "));
const leftovers = rest.split(/[,.;!?\n]| and | but /).map((s) => s.trim()).filter((s) => s.split(/\s+/).some((w) => w.length > 2 && !FILLER.has(w)));
const rel = path.relative(process.cwd(), projectDir) || ".";
console.log(JSON.stringify({
  ok: true,
  dry,
  understood: hits.map((h) => ({ id: h.id, does: h.say })),
  changes,
  notUnderstood: leftovers,
  next: !changes.length ? null : rerecord ? `node scripts/record.mjs ${rel} && node scripts/render.mjs ${rel}` : `node scripts/render.mjs ${rel}`,
}, null, 2));
