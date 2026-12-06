#!/usr/bin/env node
// images.mjs: find and fetch openly licensed stills for image shots, and record their credits.
//
//   node scripts/images.mjs search "earth from space" [--n 12] [--licence cc0,pdm,by] [--source archive]
//   node scripts/images.mjs get <projectDir> <openverse-id | archive:<identifier>> [--as name]
//
// Sources: Openverse (indexes Wikimedia Commons, Flickr, museums, NASA and more) and the Internet Archive.
// Only CC0, public domain and CC BY (credit shown on screen) are allowed. Internet Archive licences are
// declared by the uploader and are sometimes wrong, so those are flagged "check" and never used blindly.
// Pinterest, YouTube and Google Images are inspiration only: launchcut never takes files from them.
import fs from "node:fs";
import path from "node:path";

const UA = "launchcut/0.2 (open-source launch video skill)";
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const ALLOWED = new Set(["cc0", "pdm", "by"]);
// Uploads credited to a company are rarely the uploader's to license.
const SUSPECT = /nickelodeon|disney|paramount|warner|universal|netflix|marvel|sony|nbc|cbs|abc|hbo|getty|shutterstock|adobe stock|rawpixel/i;

const get = async (url) => {
  const r = await fetch(url, { headers: { "User-Agent": UA } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r;
};
const licenceName = (l, v) => (l === "cc0" ? "CC0 1.0" : l === "pdm" ? "Public Domain Mark" : `CC ${l.toUpperCase()} ${v || ""}`.trim());

async function searchOpenverse(q, n, lic) {
  const u = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}&license=${lic}&size=large&page_size=${Math.min(40, n * 2)}`;
  const d = await (await get(u)).json();
  return (d.results || [])
    .filter((r) => ALLOWED.has(r.license) && r.width >= 1600 && r.source !== "rawpixel" && !SUSPECT.test(`${r.creator} ${r.title}`))
    .slice(0, n)
    .map((r) => ({ id: r.id, title: r.title, creator: r.creator, licence: licenceName(r.license, r.license_version), source: r.source, size: `${r.width}x${r.height}`, page: r.foreign_landing_url, check: false }));
}

async function searchArchive(q, n) {
  const query = `(${q}) AND mediatype:image AND licenseurl:(*publicdomain* OR *licenses/by/*)`;
  const u = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(query)}&fl[]=identifier&fl[]=title&fl[]=licenseurl&fl[]=creator&rows=${n * 2}&output=json`;
  const d = await (await get(u)).json();
  return d.response.docs
    .filter((x) => !SUSPECT.test(`${[].concat(x.creator || "").join(" ")} ${x.title}`))
    .slice(0, n)
    .map((x) => ({ id: `archive:${x.identifier}`, title: x.title, creator: [].concat(x.creator || "unknown").join(", "), licence: x.licenseurl, source: "internet archive", page: `https://archive.org/details/${x.identifier}`, check: true }));
}

function sniff(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) return ".jpg";
  if (buf.slice(0, 8).toString("hex") === "89504e470d0a1a0a") return ".png";
  if (buf.slice(0, 4).toString() === "RIFF" && buf.slice(8, 12).toString() === "WEBP") return ".webp";
  return null;
}

async function fetchImage(projectDir, id, name) {
  let rec;
  if (id.startsWith("archive:")) {
    const ident = id.slice(8);
    const md = await (await get(`https://archive.org/metadata/${encodeURIComponent(ident)}`)).json();
    const lic = md.metadata?.licenseurl || "";
    if (!/publicdomain|licenses\/by\//.test(lic)) throw new Error(`refused: licence "${lic}" is not public domain or CC BY`);
    const files = (md.files || []).filter((f) => /\.(jpe?g|png)$/i.test(f.name) && f.source === "original").sort((a, b) => (+b.size || 0) - (+a.size || 0));
    if (!files.length) throw new Error("no original JPEG/PNG in that item");
    rec = { url: `https://archive.org/download/${encodeURIComponent(ident)}/${encodeURIComponent(files[0].name)}`, title: md.metadata.title, creator: [].concat(md.metadata.creator || "unknown").join(", "), licence: lic, page: `https://archive.org/details/${ident}`, source: "internet archive", check: true };
  } else {
    const r = await (await get(`https://api.openverse.org/v1/images/${encodeURIComponent(id)}/`)).json();
    if (!ALLOWED.has(r.license)) throw new Error(`refused: licence ${r.license} is not allowed`);
    rec = { url: r.url, title: r.title, creator: r.creator, licence: licenceName(r.license, r.license_version), licenceUrl: r.license_url, page: r.foreign_landing_url, source: r.source, check: false, attribution: r.license === "by" };
  }
  const res = await get(rec.url);
  const len = +res.headers.get("content-length") || 0;
  if (len > 30e6) throw new Error(`refused: ${(len / 1e6).toFixed(1)} MB is over the 30 MB limit`);
  const buf = Buffer.from(await res.arrayBuffer());
  const ext = sniff(buf);
  if (!ext) throw new Error("refused: the download is not a JPEG, PNG or WebP image");
  const dir = path.join(projectDir, "images");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name || id.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}${ext}`);
  fs.writeFileSync(file, buf);
  const credit = rec.attribution ? `${rec.title} — ${rec.creator}, ${rec.licence}` : rec.creator && rec.creator !== "unknown" ? `${rec.creator} (${rec.licence})` : rec.licence;
  const credits = path.join(dir, "credits.json");
  const all = fs.existsSync(credits) ? JSON.parse(fs.readFileSync(credits, "utf8")) : {};
  all[path.basename(file)] = { ...rec, credit, bytes: buf.length, fetched: new Date().toISOString() };
  fs.writeFileSync(credits, JSON.stringify(all, null, 2));
  const rel = path.relative(projectDir, file);
  console.log(JSON.stringify({ ok: true, file: rel, bytes: buf.length, licence: rec.licence, check: rec.check, credit,
    shot: { type: "image", file: rel, duration: 2.5, move: "in", credit: rec.attribution || rec.check ? credit : "", source: rec.page, licence: rec.licence, redistribute: !rec.check } }, null, 2));
}

const [cmd, a1, a2] = args;
if (cmd === "search") {
  const n = +opt("n", 12), lic = opt("licence", "cc0,pdm,by");
  const out = opt("source") === "archive" ? await searchArchive(a1, n) : await searchOpenverse(a1, n, lic);
  console.log(JSON.stringify(out, null, 2));
} else if (cmd === "get") {
  await fetchImage(path.resolve(a1), a2, opt("as"));
} else {
  console.error("usage: images.mjs search <query> [--n 12] [--licence cc0,pdm,by] [--source archive]\n       images.mjs get <projectDir> <openverse-id | archive:<identifier>> [--as name]");
  process.exit(2);
}
