// Before/after screenshots of bubble layout at 390 and 1440: the first short two-sentence bubble and the transcript around it.
// Usage: node playtest/bubble-shots.mjs <tag> <url> <gameId>
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [tag, url, gameId] = process.argv.slice(2);
const b = await chromium.launch();
for (const [w, h, mobile] of [[390, 844, true], [1440, 900, false]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  await page.route('**/api/game/latest', async (r) => { const resp = await page.request.get(`${url}api/game/${gameId}`); r.fulfill({ status: 200, contentType: 'application/json', body: await resp.text() }); });
  await page.route('**/api/game/*/resume', (r) => r.fulfill({ status: 200, body: '' }));
  await page.goto(url); await page.waitForSelector('#transcript .sent'); await page.waitForTimeout(800);
  // the first short two-sentence bubble, then a stretch of the transcript around it
  const i = await page.evaluate(() => [...document.querySelectorAll('#transcript .msg.ai')].findIndex((m) => m.querySelectorAll('.sent').length === 2 && m.querySelector('.text').textContent.split(/\s+/).length <= 12));
  const m = page.locator('#transcript .msg.ai').nth(i);
  await m.scrollIntoViewIfNeeded();
  await m.screenshot({ path: `playtest/shots/${tag}-${w}-shortpair.png` });
  const box = await m.boundingBox();
  await page.screenshot({ path: `playtest/shots/${tag}-${w}-transcript-around.png`, clip: { x: Math.max(0, box.x - 16), y: Math.max(0, box.y - 260), width: Math.min(w, box.width + 32 + (mobile ? 0 : 200)), height: 620 } });
}
await b.close();
