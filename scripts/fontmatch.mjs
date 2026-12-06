// fontmatch.mjs: find the Google Font that looks most like a site's own typeface.
// If the site already uses a Google Font, that font is returned as an exact match. Otherwise each
// candidate draws the same words as the site's font, in the same page, and the one whose letter shapes
// overlap best (and whose width is closest) wins. The site's font files are never copied.

export const CANDIDATES = {
  sans: ["Inter", "Inter Tight", "Instrument Sans", "DM Sans", "Manrope", "Plus Jakarta Sans", "Work Sans", "IBM Plex Sans", "Space Grotesk", "Geist", "Figtree", "Outfit", "Public Sans", "Schibsted Grotesk", "Hanken Grotesk", "Onest", "Albert Sans", "Archivo", "Rubik", "Poppins", "Mona Sans", "Roboto", "Open Sans", "Lato", "Source Sans 3", "Nunito Sans", "Karla", "Sora", "Lexend", "Montserrat", "Raleway", "Urbanist", "Be Vietnam Pro", "Red Hat Display", "Libre Franklin"],
  serif: ["Source Serif 4", "Newsreader", "Fraunces", "Lora", "Libre Caslon Text", "EB Garamond", "Crimson Pro", "Instrument Serif", "Playfair Display", "Literata", "Spectral", "Merriweather", "Libre Baskerville", "PT Serif", "Young Serif", "Gelasio", "Besley", "Bitter", "Cormorant Garamond", "DM Serif Display", "Noto Serif", "Roboto Serif"],
  mono: ["JetBrains Mono", "IBM Plex Mono", "Fira Code", "Space Mono", "Geist Mono", "DM Mono", "Roboto Mono", "Source Code Pro", "Fira Mono", "Inconsolata"],
};
const ALL = new Set(Object.values(CANDIDATES).flat());

// Is this family on Google Fonts? A css2 request for an unknown family answers 400.
async function isGoogleFont(family) {
  if (ALL.has(family)) return true;
  try {
    const r = await fetch(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}`, { method: "GET" });
    return r.ok;
  } catch {
    return false;
  }
}

// selector: the element whose font to match (e.g. "h1", "p"). Returns { site, google, exact, score, category, weight }.
export async function matchFont(page, selector) {
  const info = await page.evaluate((sel) => {
    const el = [...document.querySelectorAll(sel)].find((e) => { const r = e.getBoundingClientRect(); return r.width > 20 && r.height > 8; });
    if (!el) return null;
    const cs = getComputedStyle(el);
    const fams = cs.fontFamily.split(",").map((f) => f.trim().replace(/^["']|["']$/g, ""));
    const generic = fams.find((f) => /^(serif|sans-serif|monospace|system-ui|ui-serif|ui-sans-serif|ui-monospace)$/i.test(f)) || "";
    return { family: fams[0], fams, generic, weight: +cs.fontWeight || 400, style: cs.fontStyle };
  }, selector);
  if (!info) return null;
  const weight = Math.min(800, Math.max(300, Math.round(info.weight / 100) * 100));
  if (await isGoogleFont(info.family)) return { site: info.family, google: info.family, exact: true, score: 1, weight };

  // Guess the category from the fallback list and from glyph widths.
  const mono = await page.evaluate((f) => {
    const c = document.createElement("canvas").getContext("2d");
    c.font = `64px "${f}"`;
    return Math.abs(c.measureText("iiiiii").width - c.measureText("MMMMMM").width) < 2;
  }, info.family);
  const category = mono || /mono/i.test(info.generic) ? "mono" : /serif/i.test(info.generic) && !/sans/i.test(info.generic) ? "serif" : /serif/i.test(info.family) && !/sans/i.test(info.family) ? "serif" : "sans";
  const cands = CANDIDATES[category];

  const results = await page.evaluate(
    async ({ site, cands, weight }) => {
      const href = "https://fonts.googleapis.com/css2?" + cands.map((f) => `family=${encodeURIComponent(f).replace(/%20/g, "+")}:wght@${weight}`).join("&") + "&display=block";
      await new Promise((res) => {
        const l = document.createElement("link");
        l.rel = "stylesheet"; l.href = href; l.onload = res; l.onerror = res;
        document.head.appendChild(l);
      });
      await Promise.all(cands.map((f) => document.fonts.load(`${weight} 64px "${f}"`).catch(() => null)));
      await document.fonts.load(`${weight} 64px "${site}"`).catch(() => null);
      const TEXT = "Hamburgefontsiv Rag 0123";
      const NW = 640, NH = 64;
      // Draw the words, crop to the ink, scale into a fixed box, return the mask and natural width.
      const mask = (fam) => {
        const c = document.createElement("canvas"); c.width = 1600; c.height = 120;
        const g = c.getContext("2d");
        g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
        g.fillStyle = "#000"; g.font = `${weight} 64px "${fam}"`; g.textBaseline = "alphabetic";
        g.fillText(TEXT, 10, 88);
        const width = g.measureText(TEXT).width, xh = g.measureText("x").actualBoundingBoxAscent;
        const d = g.getImageData(0, 0, c.width, c.height).data;
        let x0 = c.width, x1 = 0, y0 = c.height, y1 = 0;
        for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (d[(y * c.width + x) * 4] < 128) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        const n = document.createElement("canvas"); n.width = NW; n.height = NH;
        const ng = n.getContext("2d");
        ng.fillStyle = "#fff"; ng.fillRect(0, 0, NW, NH);
        ng.drawImage(c, x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0), 0, 0, NW, NH);
        const nd = ng.getImageData(0, 0, NW, NH).data;
        const m = new Uint8Array(NW * NH);
        for (let i = 0; i < m.length; i++) m[i] = nd[i * 4] < 128 ? 1 : 0;
        return { m, width, xh };
      };
      const ref = mask(site);
      return cands.map((f) => {
        const k = mask(f);
        let inter = 0, uni = 0;
        for (let i = 0; i < ref.m.length; i++) { inter += ref.m[i] & k.m[i]; uni += ref.m[i] | k.m[i]; }
        const iou = uni ? inter / uni : 0;
        const wr = Math.abs(Math.log(k.width / ref.width));
        const xr = ref.xh && k.xh ? Math.abs(Math.log(k.xh / ref.xh)) : 0;
        return { font: f, iou: +iou.toFixed(3), score: +(iou - 0.6 * wr - 0.6 * xr).toFixed(3) };
      }).sort((a, b) => b.score - a.score);
    },
    { site: info.family, cands, weight },
  );
  return { site: info.family, google: results[0].font, exact: false, score: results[0].score, category, weight, runnersUp: results.slice(1, 4).map((x) => x.font) };
}
