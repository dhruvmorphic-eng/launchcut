#!/usr/bin/env node
// record.mjs <projectDir> [shotId]
// Records every "screen" shot in <projectDir>/shotlist.json as a clean take:
//   takes/<id>.mp4          constant 30 fps, 2x pixels (3840x2160) so zooms stay sharp
//   takes/<id>.events.json  cursor path, clicks and zoom marks, in viewport px and shot seconds
// The cursor is NOT in the pixels; render.mjs draws it from the event log.
//
// Safety: only GET/HEAD requests leave the browser, so no form, payment, email or
// message can be sent. Clicks on risky elements are refused before they happen.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { launch, settle } from "./browser.mjs";

const [projectDir, only] = process.argv.slice(2);
if (!projectDir) {
  console.error("usage: record.mjs <projectDir> [shotId]");
  process.exit(2);
}
const shotlist = JSON.parse(fs.readFileSync(path.join(projectDir, "shotlist.json"), "utf8"));
const W = 1920, H = 1080, DPR = Number(process.env.LAUNCHCUT_DPR || 2), FPS = shotlist.fps || 60;
const takesDir = path.resolve(projectDir, "takes");
fs.mkdirSync(takesDir, { recursive: true });
const origin = new URL(shotlist.url).origin;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now() / 1000;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2); // easeInOutCubic

// Visible signs that a page is still loading: spinner/skeleton classes, aria-busy, "loading..." text.
const loadingProbe = () => {
  const vis = (el) => {
    const r = el.getBoundingClientRect(), st = getComputedStyle(el);
    return r.width > 4 && r.height > 4 && r.bottom > 0 && r.top < innerHeight && st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity) > 0.05;
  };
  const hits = [];
  for (const el of document.querySelectorAll('[aria-busy="true"],[class*="spinner" i],[class*="skeleton" i],[class*="loader" i],[class*="loading" i],progress')) {
    if (vis(el)) hits.push(el.className?.toString?.().slice(0, 40) || el.tagName);
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walker.nextNode()); ) {
    if (/^\W*(loading|please wait)\b/i.test(n.textContent.trim()) && n.parentElement && vis(n.parentElement)) hits.push(`"${n.textContent.trim().slice(0, 40)}"`);
  }
  return hits.slice(0, 3);
};

// Popups that cover the product (newsletter, cookie, chat prompts, modals) are hidden, never
// filled in or accepted. Each one hidden is logged so the user knows.
const hidePopups = (extra) => {
  const hidden = [];
  const looks = /newsletter|subscribe|popup|pop-up|modal|cookie|consent|gdpr|overlay|toast|promo|signup|sign-up|intercom|crisp|drift/i;
  const cands = new Set([...document.querySelectorAll('[role="dialog"],[aria-modal="true"],dialog[open]')]);
  for (const sel of extra || []) document.querySelectorAll(sel).forEach((e) => cands.add(e));
  for (const el of document.querySelectorAll("body *")) {
    const st = getComputedStyle(el);
    if (st.position !== "fixed" && st.position !== "sticky") continue;
    const tag = `${el.id} ${el.className?.toString?.() || ""} ${el.getAttribute("aria-label") || ""}`;
    if (looks.test(tag) || el.querySelector('input[type="email"],input[name*="email" i]')) cands.add(el);
  }
  for (const el of cands) {
    if (el.dataset.launchcutHidden) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    el.dataset.launchcutHidden = "1";
    el.style.setProperty("display", "none", "important");
    hidden.push((el.getAttribute("aria-label") || el.className?.toString?.() || el.tagName).slice(0, 40));
  }
  return hidden;
};

// Extra seconds recorded after each shot, so the edit can stretch a cut onto the next beat.
const TAIL = 0.7;
const RISKY_TEXT = /pay|checkout|buy|purchase|subscribe|delete|remove|send|submit|sign ?up|log ?in|sign ?in|register/i;

// The on-screen rectangles (one per line) of a phrase inside the target element, e.g. three words in a
// long paragraph. Used to zoom onto just those words and to underline or highlight them.
// The visible match nearest the middle of the screen. Long pages repeat text (a contents list, a summary,
// the full section), and "first" is often a copy far above or below what the camera shows.
async function onScreen(page, target) {
  const all = page.locator(target).filter({ visible: true });
  await all.first().waitFor({ state: "visible", timeout: 8000 });
  const n = Math.min(await all.count(), 12);
  if (n < 2) return all.first();
  const vh = await page.evaluate(() => window.innerHeight);
  let best = 0, bestD = Infinity;
  for (let i = 0; i < n; i++) {
    const b = await all.nth(i).boundingBox();
    if (!b) continue;
    const d = Math.abs(b.y + Math.min(b.height, 60) / 2 - vh / 2);
    if (d < bestD) { bestD = d; best = i; }
  }
  return all.nth(best);
}

async function phraseRects(page, target, phrase) {
  const loc = await onScreen(page, target);
  const rects = await loc.evaluate((el, phrase) => {
    const norm = (s) => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u00A0/g, " ").toLowerCase();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = []; let text = "";
    for (let n = walker.nextNode(); n; n = walker.nextNode()) { nodes.push({ n, at: text.length }); text += n.data; }
    const i = norm(text).indexOf(norm(phrase));
    if (i < 0) return null;
    const find = (pos) => { let k = nodes.length - 1; while (k > 0 && nodes[k].at > pos) k--; return { node: nodes[k].n, off: pos - nodes[k].at }; };
    const a = find(i), b = find(i + phrase.length);
    const range = document.createRange();
    range.setStart(a.node, a.off); range.setEnd(b.node, Math.min(b.off, b.node.data.length));
    // Merge the fragments on each line into one rectangle per line.
    const lines = [];
    for (const r of range.getClientRects()) {
      if (r.width < 1 || r.height < 1) continue;
      const l = lines.find((q) => Math.abs(q.y + q.h / 2 - (r.top + r.height / 2)) < r.height * 0.5);
      if (l) { const x1 = Math.max(l.x + l.w, r.right); l.x = Math.min(l.x, r.left); l.w = x1 - l.x; l.y = Math.min(l.y, r.top); l.h = Math.max(l.h, r.height); }
      else lines.push({ x: r.left, y: r.top, w: r.width, h: r.height });
    }
    return { lines, fontPx: parseFloat(getComputedStyle(a.node.parentElement).fontSize) };
  }, phrase);
  if (!rects || !rects.lines.length) throw new Error(`phrase "${phrase}" not found in ${target}`);
  return rects;
}

async function resolveBox(page, target, phrase) {
  if (phrase && typeof target === "string") {
    const { lines } = await phraseRects(page, target, phrase);
    const x0 = Math.min(...lines.map((l) => l.x)), y0 = Math.min(...lines.map((l) => l.y));
    const x1 = Math.max(...lines.map((l) => l.x + l.w)), y1 = Math.max(...lines.map((l) => l.y + l.h));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, cx: lines[0].x + lines[0].w / 2, cy: lines[0].y + lines[0].h / 2 };
  }
  if (target && typeof target === "object" && "x" in target) {
    // A box in DOCUMENT coordinates (for things with no selector, like a canvas or background image).
    const sy = await page.evaluate(() => window.scrollY);
    const w = target.w || 0, h = target.h || 0, y = target.y - sy;
    return { x: target.x, y, w, h, cx: target.x + w / 2, cy: y + h / 2 };
  }
  // Only what a viewer could see: sites often keep hidden copies of links (mobile menus, carousels).
  const loc = await onScreen(page, target);
  const b = await loc.boundingBox();
  if (!b) throw new Error(`target not visible: ${target}`);
  // Screen-reader-only copies (1x1 px, clipped) count as "visible" to Playwright but not to a viewer.
  if (b.width < 8 || b.height < 8) throw new Error(`target ${target} is ${Math.round(b.width)}x${Math.round(b.height)} px: hidden from view (screen-reader only?). Pick the visible element, or a box.`);
  // A link that wraps onto two lines has empty space at its box centre: aim at its first line.
  const first = await loc.evaluate((el) => {
    const rs = [...el.getClientRects()].filter((r) => r.width > 2 && r.height > 2);
    return rs.length > 1 ? { x: rs[0].left, y: rs[0].top, w: rs[0].width, h: rs[0].height } : null;
  });
  const aim = first || { x: b.x, y: b.y, w: b.width, h: b.height };
  // What the eye sees: the union of the text's own rectangles (a full-width h1 holding short centred
  // text has a box far wider than its words). Falls back to the element box for images and icons.
  const ink = await loc.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const rs = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
    if (!rs.length) return null;
    const x0 = Math.min(...rs.map((r) => r.left)), y0 = Math.min(...rs.map((r) => r.top));
    const x1 = Math.max(...rs.map((r) => r.right)), y1 = Math.max(...rs.map((r) => r.bottom));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  });
  const v = ink && ink.w > 4 ? ink : { x: b.x, y: b.y, w: b.width, h: b.height };
  return { x: v.x, y: v.y, w: v.w, h: v.h, cx: aim.x + aim.w / 2, cy: aim.y + aim.h / 2 };
}

async function assertSafeClick(page, target) {
  // A click must land on a real link or control, never on a guessed point of the page.
  if (typeof target !== "string") throw new Error(`refused click: give a selector or "href", not a box`);
  const info = await page.locator(target).filter({ visible: true }).first().evaluate((el) => {
    const a = el.closest("a[href]");
    const control = el.closest("a[href],button,[role=button],[role=tab],[role=link],summary,label,select,input[type=checkbox],input[type=radio]");
    const href = a?.getAttribute("href") || "";
    const btn = el.closest("button,input[type=submit]");
    return {
      text: (el.innerText || el.value || "").trim().slice(0, 80),
      href,
      abs: a ? a.href : "",
      control: !!control,
      inForm: !!el.closest("form"),
      submit: !!btn && (btn.type === "submit" || btn.getAttribute("type") === null) && !!el.closest("form"),
    };
  });
  const why =
    (!info.control && "not a link or button") ||
    (/^(mailto:|tel:|sms:|javascript:)/i.test(info.href) && "contact/script link") ||
    (info.abs && !info.abs.startsWith(origin) && "leaves the site") ||
    (info.submit && "submits a form") ||
    (RISKY_TEXT.test(info.text) && `risky label "${info.text}"`);
  if (why) throw new Error(`refused click on ${target}: ${why}`);
  return info;
}

// Pages that mean "a bot wall stopped us". We stop at once and never try to get past it.
const WALL = /security checkpoint|just a moment|verify (that )?you are human|attention required|access denied|captcha/i;

async function recordShot(ctx, shot) {
  const page = await ctx.newPage();
  // Network guard: nothing but reads.
  await page.route("**/*", (route) => {
    const m = route.request().method();
    return m === "GET" || m === "HEAD" ? route.continue() : route.abort();
  });
  const setup = shot.setup || {};
  const resp = await page.goto(new URL(setup.path || "/", shotlist.url).href, { waitUntil: "networkidle", timeout: 60000 }).catch(() => null);
  await page.waitForLoadState("load");
  const status = resp?.status() ?? 0;
  if (status === 403 || status === 429 || WALL.test(await page.title())) {
    console.error(`[${shot.id}] stopped: the site answered ${status} "${await page.title()}". It is blocking automated browsers.`);
    console.error("Do not retry. Ask the site owner for an official bypass (e.g. a Vercel protection-bypass token) or record a staging copy.");
    process.exit(3);
  }
  await page.evaluate(() => document.fonts && document.fonts.ready);
  // Warm lazy content so nothing pops in while recording.
  await page.evaluate(async () => {
    const h = document.documentElement.scrollHeight;
    for (let y = 0; y < h; y += 800) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); }
    window.scrollTo(0, 0);
  });
  await page.addStyleTag({ content: "html{scroll-behavior:auto !important}" });
  if (setup.scrollTo !== undefined) {
    if (typeof setup.scrollTo === "number") await page.evaluate((y) => window.scrollTo(0, y), setup.scrollTo);
    else {
      const b = await resolveBox(page, setup.scrollTo).catch((e) => {
        console.error(`[${shot.id}] setup.scrollTo not found: ${JSON.stringify(setup.scrollTo)}. Use a selector from site.json (text that wraps onto two lines will not match "text=").`);
        process.exit(1);
      });
      const offset = setup.offset ?? 0.35; // put the target this far down the viewport
      await page.evaluate(({ dy }) => window.scrollTo(0, window.scrollY + dy), { dy: b.y - H * offset });
    }
  }
  const ev0 = [];
  const hiddenLog = [];
  hiddenLog.push(...(await page.evaluate(hidePopups, setup.hide || [])));
  // Do not start filming until nothing on screen says it is still loading (up to 6 s).
  let busy = [];
  for (let i = 0; i < 30; i++) {
    busy = await page.evaluate(loadingProbe);
    if (!busy.length) break;
    await sleep(200);
  }
  // And until intro animations have finished, so zoom targets are measured where they come to rest.
  if (!(await settle(page))) ev0.push("page was still moving after 5 s of waiting");
  await sleep(300);

  let cursor = setup.cursor || { x: W * 0.62, y: H * 0.72 };
  await page.mouse.move(cursor.x, cursor.y);
  await sleep(300);

  // ---- start capture
  const cdp = await ctx.newCDPSession(page);
  const frames = [];
  const frameDir = fs.mkdtempSync(path.join(takesDir, `.${shot.id}-`));
  let n = 0;
  const writes = [];
  cdp.on("Page.screencastFrame", (f) => {
    // Ack first: Chrome sends no new frame until the last one is acknowledged, so any work done before
    // the ack (decoding, disk writes) directly lowers the frame rate. Write in the background.
    cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    const file = path.join(frameDir, `f${String(n++).padStart(5, "0")}.jpg`);
    frames.push({ t: f.metadata.timestamp, file, sy: f.metadata.scrollOffsetY });
    writes.push(fs.promises.writeFile(file, Buffer.from(f.data, "base64")));
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 97, maxWidth: W * DPR, maxHeight: H * DPR, everyNthFrame: 1 });
  // Nudge one repaint so the first frame arrives even on a still page.
  await page.evaluate(() => { document.body.style.outline = "0px solid transparent"; });
  for (let i = 0; i < 40 && frames.length === 0; i++) await sleep(50);
  await sleep(150);

  const t0 = now();
  // Popups often arrive on a timer: keep watching while filming.
  const popupTimer = setInterval(() => {
    page.evaluate(hidePopups, setup.hide || []).then((h) => hiddenLog.push(...h.map((x) => `${x} (at ${T().toFixed(1)}s)`))).catch(() => {});
    // What the real cursor would look like here: the hand over links and buttons, the arrow elsewhere.
    const tq = T();
    page.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); return !!el && getComputedStyle(el).cursor === "pointer"; }, cursor)
      .then((hand) => { if (!ev.pointer.length || ev.pointer.at(-1).hand !== hand) ev.pointer.push({ t: +tq.toFixed(2), hand }); }).catch(() => {});
  }, 100);
  const evBusy = busy.length ? [`page still looked busy when filming began: ${busy.join(", ")}`] : [];
  const ev = { id: shot.id, dpr: DPR, width: W, height: H, duration: shot.duration, cursor: [{ t: 0, ...cursor }], clicks: [], zooms: [], marks: [], pointer: [], warnings: [...ev0, ...evBusy] };
  const T = () => now() - t0;

  async function moveTo(x, y, ms) {
    const from = { ...cursor };
    // Slight arc so it reads as a hand, not a robot.
    const dx = x - from.x, dy = y - from.y;
    const bend = Math.min(80, Math.hypot(dx, dy) * 0.12);
    const ctrl = { x: from.x + dx / 2 - (dy / (Math.hypot(dx, dy) || 1)) * bend, y: from.y + dy / 2 + (dx / (Math.hypot(dx, dy) || 1)) * bend };
    const start = now();
    for (;;) {
      const p = Math.min(1, (now() - start) / (ms / 1000));
      const e = ease(p);
      const px = (1 - e) * (1 - e) * from.x + 2 * (1 - e) * e * ctrl.x + e * e * x;
      const py = (1 - e) * (1 - e) * from.y + 2 * (1 - e) * e * ctrl.y + e * e * y;
      await page.mouse.move(px, py);
      cursor = { x: px, y: py };
      ev.cursor.push({ t: +T().toFixed(3), x: +px.toFixed(1), y: +py.toFixed(1) });
      if (p >= 1) break;
      await sleep(16);
    }
  }

  // Hover effects can move the target after the cursor lands (menus open, rows spread out).
  // Measure again and glide the last few pixels so the hand ends on the thing.
  async function reaim(a) {
    if (typeof a.target !== "string") return;
    await sleep(140);
    const b = await resolveBox(page, a.target).catch(() => null);
    if (!b) return;
    const x = b.cx + (a.dx || 0), y = b.cy + (a.dy || 0);
    if (Math.hypot(x - cursor.x, y - cursor.y) > 8) await moveTo(x, y, 260);
  }

  async function smoothScroll(toY, ms) {
    await page.evaluate(
      ({ toY, ms }) =>
        new Promise((res) => {
          const from = window.scrollY, max = document.documentElement.scrollHeight - innerHeight;
          const to = Math.max(0, Math.min(max, toY)), t0 = performance.now();
          const e = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
          const step = () => {
            const p = Math.min(1, (performance.now() - t0) / ms);
            window.scrollTo(0, from + (to - from) * e(p));
            p < 1 ? requestAnimationFrame(step) : res();
          };
          requestAnimationFrame(step);
        }),
      { toY, ms },
    );
  }

  // Actions start at their own "at" time and overlap freely (a scroll can run under a zoom).
  // Cursor actions (move, hover, click) queue behind each other so the hand never jumps.
  async function runAction(a) {
    const wait = (a.at ?? 0) - T();
    if (wait > 0) await sleep(wait * 1000);
    else if (wait < -0.15) ev.warnings.push(`action ${a.do} at ${a.at}s started late by ${(-wait).toFixed(2)}s`);
    try {
      if (a.do === "move" || a.do === "hover") {
        const b = await resolveBox(page, a.target, a.phrase);
        await moveTo(b.cx + (a.dx || 0), b.cy + (a.dy || 0), a.ms ?? 800);
        await reaim(a);
      } else if (a.do === "click") {
        if (a.href && !a.target) a.target = `a[href="${a.href}"]`;
        const info = await assertSafeClick(page, a.target);
        const before = page.url();
        const b = await resolveBox(page, a.target);
        const tx = b.cx + (a.dx || 0), ty = b.cy + (a.dy || 0);
        if (Math.hypot(tx - cursor.x, ty - cursor.y) > 3) await moveTo(tx, ty, a.ms ?? 700);
        await reaim(a);
        await sleep(120);
        const tc = T();
        const [cx, cy] = [cursor.x, cursor.y];
        await page.mouse.down();
        await sleep(70);
        await page.mouse.up();
        ev.clicks.push({ t: +tc.toFixed(3), x: +cx.toFixed(1), y: +cy.toFixed(1), zoom: a.zoom ?? shot.clickZoom ?? 1.45 });
        // A link must open the page it points to. Check, and say so if it did not.
        if (info.abs && !info.abs.includes("#")) {
          const want = new URL(info.abs);
          const ok = await page.waitForURL((u) => u.pathname === want.pathname, { timeout: 4000 }).then(() => true, () => false);
          if (ok) ev.navigated = page.url();
          else ev.warnings.push(`click on ${a.target} did not open ${want.pathname} (still on ${new URL(page.url()).pathname})`);
        } else if (page.url() !== before) ev.navigated = page.url();
      } else if (a.do === "scroll") {
        let y;
        if (typeof a.to === "number") y = a.to;
        else {
          const b = await resolveBox(page, a.to);
          const sy = await page.evaluate(() => window.scrollY);
          y = sy + b.y - H * (a.offset ?? 0.3);
        }
        await smoothScroll(y, a.ms ?? 1200);
      } else if (a.do === "zoom") {
        const b = await resolveBox(page, a.target, a.phrase);
        // The size of the text being zoomed onto, so the checker can tell if it reads on a phone.
        const textPx = typeof a.target === "string" ? await page.locator(a.target).filter({ visible: true }).first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize)).catch(() => null) : null;
        ev.zooms.push({ t: +T().toFixed(3), box: { x: b.x, y: b.y, w: b.w, h: b.h }, scale: a.scale ?? 1.5, ms: a.ms ?? 700, textPx });
      } else if (a.do === "mark") {
        // Underline, highlight, circle or box a phrase (or a whole element). Drawn later, over the take.
        let lines, fontPx = null;
        if (a.phrase) ({ lines, fontPx } = await phraseRects(page, a.target, a.phrase));
        else { const b = await resolveBox(page, a.target); lines = [{ x: b.x, y: b.y, w: b.w, h: b.h }]; }
        ev.marks.push({ t: +T().toFixed(3), style: a.style || "underline", ms: a.ms ?? 600, hold: a.hold ?? null, lines: lines.map((l) => ({ x: Math.round(l.x), y: Math.round(l.y), w: Math.round(l.w), h: Math.round(l.h) })), fontPx, color: a.color || null });
      } else if (a.do === "unzoom") {
        ev.zooms.push({ t: +T().toFixed(3), box: null, scale: 1, ms: a.ms ?? 600 });
      } else if (a.do === "wait") {
        await sleep(a.ms ?? 500);
      } else {
        ev.warnings.push(`unknown action ${a.do}`);
      }
    } catch (err) {
      ev.warnings.push(String(err.message || err));
      console.error(`[${shot.id}] ${err.message || err}`);
    }
  }
  let cursorChain = Promise.resolve();
  const jobs = [];
  for (const a of shot.actions || []) {
    if (["move", "hover", "click"].includes(a.do)) {
      cursorChain = cursorChain.then(() => runAction(a));
      jobs.push(cursorChain);
    } else jobs.push(runAction(a));
  }
  await Promise.all(jobs);
  // Sample for loading states while the rest of the shot plays out (e.g. after a click navigates).
  for (let k = 0; T() < shot.duration && k < 20; k++) {
    const b = await page.evaluate(loadingProbe).catch(() => []);
    if (b.length) { ev.warnings.push(`loading state on screen at ${T().toFixed(1)}s: ${b.join(", ")} — cut earlier or start the next shot on the loaded page`); break; }
    await sleep(150);
  }
  const remain = shot.duration + 0.3 - T();
  if (remain > 0) await sleep(remain * 1000);
  clearInterval(popupTimer);
  if (hiddenLog.length) ev.warnings.push(`hid popup(s): ${hiddenLog.join("; ")}`);
  // Keep the screencast alive at the end with a no-op repaint.
  await page.evaluate(() => { document.body.style.outline = "0px solid rgba(0,0,0,0)"; });
  await cdp.send("Page.stopScreencast");
  await Promise.all(writes);
  await page.close();

  // ---- frames -> constant-rate video aligned to t0
  if (!frames.length) throw new Error(`[${shot.id}] no frames captured`);
  frames.sort((a, b) => a.t - b.t);
  const list = [];
  const end = t0 + shot.duration + TAIL + 0.05;
  // Pick, for each output frame time, the latest captured frame at or before it.
  let j = 0;
  const total = Math.round((shot.duration + TAIL + 0.05) * FPS);
  let last = frames[0].file, lastSy = frames[0].sy;
  const pickedScroll = [];
  for (let i = 0; i < total; i++) {
    const tt = t0 + i / FPS;
    while (j < frames.length && frames[j].t <= tt) { last = frames[j].file; lastSy = frames[j].sy; j++; }
    list.push(last);
    pickedScroll.push(+(lastSy ?? 0).toFixed(1));
  }
  const concat = path.join(frameDir, "list.txt");
  fs.writeFileSync(concat, list.map((f) => `file '${f}'\nduration ${1 / FPS}`).join("\n") + `\nfile '${list.at(-1)}'\n`);
  const out = path.join(takesDir, `${shot.id}.mp4`);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", concat, "-vf", `scale=${W * DPR}:${H * DPR}:flags=lanczos,format=yuv420p`, "-r", String(FPS), "-c:v", "libx264", "-preset", "medium", "-crf", "14", "-t", String(shot.duration + TAIL), "-movflags", "+faststart", out]);
  const captured = frames.filter((f) => f.t >= t0 && f.t <= end).length;
  // Frame timing, so stutter can be found later (gaps over 50 ms show as dropped frames).
  ev.frameTimes = frames.map((f) => +(f.t - t0).toFixed(3)).filter((x) => x >= 0 && x <= shot.duration);
  ev.pickedScroll = pickedScroll;
  ev.captureFps = +(captured / (shot.duration + TAIL + 0.05)).toFixed(1);
  fs.writeFileSync(path.join(takesDir, `${shot.id}.events.json`), JSON.stringify(ev, null, 1));
  fs.rmSync(frameDir, { recursive: true, force: true });
  console.log(JSON.stringify({ shot: shot.id, out: path.relative(projectDir, out), captureFps: ev.captureFps, clicks: ev.clicks.length, zooms: ev.zooms.length, warnings: ev.warnings }));
}

const browser = await launch();
// One context for every shot: images, fonts and scripts come from cache after the first load,
// so the site sees a handful of page requests, not a burst of hundreds.
// LAUNCHCUT_HEADERS='{"x-vercel-protection-bypass":"..."}' passes an OFFICIAL bypass the site owner issued.
const extraHTTPHeaders = process.env.LAUNCHCUT_HEADERS ? JSON.parse(process.env.LAUNCHCUT_HEADERS) : undefined;
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DPR, reducedMotion: "no-preference", extraHTTPHeaders });
for (const shot of shotlist.shots) {
  if (shot.type !== "screen") continue;
  if (only && shot.id !== only) continue;
  await recordShot(ctx, shot);
  await sleep(800);
}
await browser.close();
