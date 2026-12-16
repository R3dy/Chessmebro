// Outlined touch boxes at 390 (text box cyan; chip and Replay red) for a lesson bubble, for before/after screenshots.
// Usage: node playtest/box-shots.mjs <tag> <url> <gameId>
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [tag, url, gameId] = process.argv.slice(2);
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
await page.route('**/api/game/latest', async (r) => { const resp = await page.request.get(`${url}api/game/${gameId}`); r.fulfill({ status: 200, contentType: 'application/json', body: await resp.text() }); });
await page.route('**/api/game/*/resume', (r) => r.fulfill({ status: 200, body: '' }));
await page.goto(url); await page.waitForSelector('#transcript .sent'); await page.waitForTimeout(800);
// outline the touch boxes: text box (cyan), chip (yellow), Replay (red)
await page.addStyleTag({ content: '.msg .text:not(.rows) { outline: 1px solid cyan; } .msg .text.rows > .sent { outline: 1px solid cyan; } .msg .meta .ver, .msg .replay { outline: 1px solid red; }' });
const lesson = page.locator('#transcript .msg.lesson', { hasText: 'Trade pieces when' }).first();
await lesson.scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
const box = await lesson.boundingBox();
await page.screenshot({ path: `playtest/shots/${tag}-lesson-boxes.png`, clip: { x: 0, y: Math.max(0, box.y - 230), width: 390, height: 420 } });
await b.close();
