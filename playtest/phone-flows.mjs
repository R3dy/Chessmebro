// Phone (390 px, touch) interaction checks: safety check in the blue lens, Inspector tap-to-draw, move-list tap.
// Usage: node playtest/phone-flows.mjs <tag> [url]
import { createRequire } from 'node:module';
import { newGame, waitSettled, SHOTS } from './ui.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const tag = process.argv[2] || 'flows';
const url = process.argv[3] || 'http://localhost:3000/';
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text()); });
page.on('pageerror', (e) => logs.push(e.message));
await page.goto(url); await page.waitForTimeout(800);
// 1.e4 e5 2.Nf3 Nc6, White to move: Nxe5 drops the knight for a pawn, so the safety check should step in
await newGame(page, { color: 'w', fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3' });
await page.waitForTimeout(2500);
const tapSq = async (sq) => {
  const box = await page.locator('#board cg-board').boundingBox(); const s = box.width / 8;
  await page.touchscreen.tap(box.x + s * (sq.charCodeAt(0) - 97) + s / 2, box.y + s * (8 - Number(sq[1])) + s / 2);
  await page.waitForTimeout(150);
};
await page.locator('#board').scrollIntoViewIfNeeded();
await tapSq('f3'); await tapSq('e5');
await page.waitForSelector('[data-act="show"]', { timeout: 15000 });
await page.tap('[data-act="show"]');
await page.waitForTimeout(300);
const coachClip = async () => page.evaluate(() => { const r = document.querySelector('.board-wrap').getBoundingClientRect(); const c = document.getElementById('coach').getBoundingClientRect(); return { x: 0, y: r.top + scrollY, width: innerWidth, height: c.bottom - r.top + 8 }; });
await page.screenshot({ path: `${SHOTS}/${tag}-safety.png`, clip: await coachClip() });
const safety = await page.evaluate(() => ({ lens: document.querySelector('#read-lenses [aria-pressed=true]')?.dataset.lens, text: document.getElementById('coach-body').innerText, shapes: window.__outplayed.cg.state.drawable.autoShapes.map((s) => `${s.orig}${s.dest}:${s.brush}`) }));
// tap the red lens while the warning is up, then come back
await page.tap('#read-lenses [data-lens="threat"]'); await page.waitForTimeout(200);
const threatDuringSafety = await page.evaluate(() => document.getElementById('coach-body').innerText);
await page.tap('#read-lenses [data-lens="you"]'); await page.waitForTimeout(200);
await page.tap('[data-act="back"]');
await page.waitForTimeout(300);
// play a sound move and let Voss answer
await tapSq('f1'); await tapSq('c4');
await waitSettled(page, 180000);
await page.waitForTimeout(800);
// move list: tap a move
await page.tap('#moves .m[data-ply]');
const moveNote = await page.evaluate(() => document.getElementById('move-note').innerText);
// Inspector: open from the menu, tap a row that names a move: it should draw on the live board
await page.tap('#btn-menu'); await page.tap('#btn-inspect');
await page.waitForTimeout(500);
await page.waitForFunction(() => window.__outplayed.decisions.length > 0, null, { timeout: 60000 });
await page.evaluate(() => document.getElementById('insp-ply').dispatchEvent(new Event('change')));
await page.waitForTimeout(300);
const inspText = await page.evaluate(() => document.getElementById('insp-body').innerText.slice(0, 200));
const row = await page.$('#insp-body [data-arrow]');
let inspector = null;
if (row) {
  await row.scrollIntoViewIfNeeded(); await row.tap(); await page.waitForTimeout(200);
  inspector = await page.evaluate(() => ({ on: document.querySelector('#insp-body [data-arrow].on')?.dataset.arrow.split('|').slice(1).join(' '), shapes: window.__outplayed.cg.state.drawable.autoShapes.map((s) => `${s.orig}${s.dest}:${s.brush}`) }));
  await page.screenshot({ path: `${SHOTS}/${tag}-inspector-tap.png` });
}
await page.tap('#insp-close');
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
console.log(JSON.stringify({ inspText, safety, threatDuringSafety, moveNote, inspector, overflow, logs }, null, 2));
await browser.close();
