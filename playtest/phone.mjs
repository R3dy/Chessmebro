// Phone + desktop screenshots of the game screen with a real game (VISION v1 lines 5 and 6).
// Usage: node playtest/phone.mjs <tag> [url]   (server must be running; plays a few moves with the configured provider)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { newGame, waitSettled, SHOTS } from './ui.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const tag = process.argv[2] || 'shot';
const url = process.argv[3] || 'http://localhost:3000/';
const MOVES = ['e4', 'Nf3', 'Bc4', 'd3', 'O-O', 'c3'];
const PLIES = Number(process.env.PLIES || 3);

// tap (touch) or click a move on the board; returns false if the move did not register
async function play(page, san, touch) {
  const m = await page.evaluate((x) => { const mv = window.__outplayed.chess.moves({ verbose: true }).find((v) => v.san.replace(/[+#]/g, '') === x); return mv && { from: mv.from, to: mv.to }; }, san);
  if (!m) return false;
  const box = await page.locator('#board cg-board').boundingBox();
  const s = box.width / 8;
  const at = (sq) => ({ x: box.x + s * (sq.charCodeAt(0) - 97) + s / 2, y: box.y + s * (8 - Number(sq[1])) + s / 2 });
  const before = await page.evaluate(() => window.__outplayed.moves.length);
  for (const sq of [m.from, m.to]) {
    const p = at(sq);
    if (touch) await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(120);
  }
  // the safety check may stop the move: play it anyway
  await page.waitForFunction((n) => window.__outplayed.moves.length > n || document.querySelector('[data-act="play"]'), before, { timeout: 15000 });
  if (await page.$('[data-act="play"]')) await page.click('[data-act="play"]');
  return true;
}

const browser = await chromium.launch();
const out = { tag, viewports: {} };
for (const [name, vp, mobile] of [['390', { width: 390, height: 844 }, true], ['1440', { width: 1440, height: 900 }, false]]) {
  const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => { if (m.type() === 'error') logs.push(`[console.error] ${m.text()}`); });
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  await page.goto(url);
  await page.waitForTimeout(800);
  await newGame(page, { color: 'w' });
  await page.waitForTimeout(1500);
  let played = 0;
  for (const san of MOVES) {
    if (played >= PLIES) break;
        await page.locator('#board').scrollIntoViewIfNeeded();
    if (!await play(page, san, mobile)) continue;
    await waitSettled(page, 180000);
    played++;
  }
  await page.waitForTimeout(1200);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `${SHOTS}/${tag}-${name}.png`, fullPage: true });
  await page.screenshot({ path: `${SHOTS}/${tag}-${name}-fold.png` });
  const extra = {};
  // tap through the four lenses and open a receipt, if this build has them
  if (await page.$('#read-lenses button')) {
    for (const k of ['threat', 'fear', 'plan', 'you']) {
      const b = await page.$(`#read-lenses button[data-lens="${k}"]`);
      if (!b) continue;
      if (mobile) await b.tap(); else await b.click();
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${SHOTS}/${tag}-${name}-lens-${k}.png`, clip: await page.evaluate(() => { const r = document.querySelector('.board-wrap').getBoundingClientRect(); const c = document.getElementById('coach').getBoundingClientRect(); return { x: 0, y: r.top + scrollY, width: innerWidth, height: c.bottom - r.top + 8 }; }) });
    }
    // tapping the open lens closes it (the four lenses stay); tapping it again reopens it
    const lensBtn = await page.$('#read-lenses button[aria-pressed="true"]');
    if (lensBtn) {
      if (mobile) await lensBtn.tap(); else await lensBtn.click();
      await page.waitForTimeout(200);
      extra.lensClose = await page.evaluate(() => ({ readoutHidden: document.getElementById('readout').hidden, pressed: document.querySelectorAll('#read-lenses [aria-pressed="true"]').length, arrows: window.__outplayed.cg.state.drawable.autoShapes.length, lensesVisible: document.querySelectorAll('#read-lenses .lens').length }));
      await page.screenshot({ path: `${SHOTS}/${tag}-${name}-lens-closed.png`, clip: await page.evaluate(() => { const r = document.querySelector('.board-wrap').getBoundingClientRect(); const c = document.getElementById('coach').getBoundingClientRect(); return { x: 0, y: r.top + scrollY, width: innerWidth, height: c.bottom - r.top + 8 }; }) });
      if (mobile) await lensBtn.tap(); else await lensBtn.click();
      await page.waitForTimeout(200);
      extra.lensReopen = await page.evaluate(() => !document.getElementById('readout').hidden);
      extra.lensHeights = await page.evaluate(() => [...document.querySelectorAll('#read-lenses .lens')].map((b) => Math.round(b.getBoundingClientRect().height)));
    }
    // open receipts, latest sentence first, until one shows a checked claim with its position (else any with claims)
    const sents = (await page.$$('#transcript .msg:has(.ver) .sent')).reverse().slice(0, 14);
    let best = null;
    for (const el of sents) {
      await el.scrollIntoViewIfNeeded();
      // tap the middle of the sentence's first line of text (touch boxes of neighbouring lines overlap by design)
      const pt = await el.evaluate((n) => { const r = n.getClientRects()[0]; return { x: r.left + Math.min(r.width / 2, 30), y: (r.top + r.bottom) / 2 }; });
      if (mobile) await page.touchscreen.tap(pt.x, pt.y); else await page.mouse.click(pt.x, pt.y);
      await page.waitForSelector('#dlg-receipt[open]');
      await page.waitForTimeout(250);
      const r = await page.evaluate(() => ({ claims: document.querySelectorAll('#receipt-body .rc-claim').length, board: !!document.querySelector('#receipt-body .teach-board') }));
      if (r.claims && (r.board || !best)) {
        best = r;
        await page.screenshot({ path: `${SHOTS}/${tag}-${name}-receipt.png` });
        extra.receipt = await page.evaluate(() => document.getElementById('receipt-body')?.innerText.slice(0, 1500));
      }
      await page.click('#receipt-close');
      if (best?.board) break;
    }
    await page.click('#withheld');
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${SHOTS}/${tag}-${name}-withheld.png` });
    await page.click('#receipt-close');
    extra.withheld = await page.evaluate(() => document.getElementById('withheld')?.innerText);
  }
  out.viewports[name] = { overflow, logs, ...extra };
  await ctx.close();
}
await browser.close();
fs.writeFileSync(`${SHOTS}/${tag}.json`, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
