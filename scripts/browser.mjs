// Launch the system Chrome so nothing extra is downloaded.
// Set LAUNCHCUT_CHANNEL=chromium to use Playwright's bundled browser instead.
import { chromium } from "playwright";
export function launch(opts = {}) {
  const channel = process.env.LAUNCHCUT_CHANNEL || "chrome";
  return chromium.launch({ ...(channel === "chromium" ? {} : { channel }), ...opts });
}

// Wait until the visible layout stops moving: intro animations, fade-ups, logos that morph on load.
// Samples the position and opacity of what is on screen every 200 ms; done when two samples match.
export async function settle(page, maxMs = 5000) {
  const sig = () =>
    [...document.querySelectorAll("h1,h2,h3,p,a,img,svg,video,button")]
      .filter((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0; })
      .slice(0, 80)
      .map((el) => { const r = el.getBoundingClientRect(); return `${r.x | 0},${r.y | 0},${r.width | 0},${(+getComputedStyle(el).opacity).toFixed(2)}`; })
      .join(";");
  const t0 = Date.now();
  let last = await page.evaluate(sig);
  while (Date.now() - t0 < maxMs) {
    await page.waitForTimeout(200);
    const now = await page.evaluate(sig);
    if (now === last) return true;
    last = now;
  }
  return false;
}
