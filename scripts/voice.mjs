#!/usr/bin/env node
// voice.mjs <projectDir> [--voice <id>] [--model eleven_multilingual_v2] [--only s01,s02] [--dry]
// Makes one voiceover line per shot from each shot's "vo" text, as <projectDir>/vo/<shotId>.mp3, using the
// ElevenLabs text-to-speech API with your own key (ELEVENLABS_API_KEY). Inside Claude, the ElevenLabs
// connector can make the same files instead; render.mjs only cares that vo/<shotId>.mp3 exists.
// --dry prints the lines and the character count (what it will cost) without calling the API.
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const projectDir = path.resolve(args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1]?.startsWith("--") !== true) || "");
const shotlist = JSON.parse(fs.readFileSync(path.join(projectDir, "shotlist.json"), "utf8"));
const voice = opt("voice", shotlist.voice?.id);
const model = opt("model", shotlist.voice?.model || "eleven_multilingual_v2");
const only = opt("only") ? new Set(opt("only").split(",")) : null;
const lines = shotlist.shots.filter((s) => s.vo && (!only || only.has(s.id)));
const chars = lines.reduce((a, s) => a + s.vo.length, 0);

if (args.includes("--dry") || !lines.length) {
  console.log(JSON.stringify({ lines: lines.map((s) => ({ id: s.id, vo: s.vo })), characters: chars, voice, model }, null, 2));
  process.exit(0);
}
const key = process.env.ELEVENLABS_API_KEY;
if (!key) { console.error("set ELEVENLABS_API_KEY (or make vo/<shotId>.mp3 another way)"); process.exit(2); }
if (!voice) { console.error("no voice: set shotlist.voice.id or pass --voice"); process.exit(2); }
fs.mkdirSync(path.join(projectDir, "vo"), { recursive: true });
const out = [];
for (const s of lines) {
  // POST /v1/text-to-speech/{voice_id}: returns audio in the requested output_format.
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify({ text: s.vo, model_id: model }),
  });
  if (!res.ok) { console.error(`[${s.id}] ${res.status} ${await res.text()}`); process.exit(1); }
  const file = path.join(projectDir, "vo", `${s.id}.mp3`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  out.push(path.relative(projectDir, file));
}
console.log(JSON.stringify({ ok: true, files: out, characters: chars, voice, model }));
