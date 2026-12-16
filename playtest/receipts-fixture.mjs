// Deterministic receipts / game-over / tap-target check on a finished, recorded game (no LLM calls).
// The app only resumes unfinished games, so the recorded game is served as /api/game/latest.
// Usage: node playtest/receipts-fixture.mjs <tag> <url> <gameId> ["sentence fragment" ...]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { SHOTS } from './ui.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const [tag = 'fixture', url = 'http://localhost:3000/', gameId, ...frags] = process.argv.slice(2);
const FRAGS = frags.length ? frags : ['best move on the board', '10.e5'];
// elements a player taps on a phone; each should be at least 44 px tall
const TARGETS = { sentence: '#transcript .sent', chip: '#transcript .ver', withheld: '#withheld', replay: '#transcript .replay',
  move: '#moves .m[data-ply]', caption: '#caption', newGame: '#btn-new', menu: '#btn-menu', voice: '.voice-row .btn', voiceSelect: '.voice-row select', lens: '#read-lenses .lens' };

const browser = await chromium.launch();
const out = { tag, viewports: {} };
for (const [name, vp, mobile] of [['390', { width: 390, height: 844 }, true], ['1440', { width: 1440, height: 900 }, false]]) {
  const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text()); });
  page.on('pageerror', (e) => logs.push(e.message));
  await page.route('**/api/game/latest', async (r) => { const resp = await page.request.get(`${url}api/game/${gameId}`); r.fulfill({ status: 200, contentType: 'application/json', body: await resp.text() }); });
  await page.route('**/api/game/*/resume', (r) => r.fulfill({ status: 200, contentType: 'text/plain', body: '' }));
  await page.goto(url);
  await page.waitForSelector('#transcript .sent');
  await page.waitForTimeout(800);
  const res = { logs, receipts: {} };
  // game over box: is anything drawn over it?
  await page.locator('.board-wrap').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/${tag}-${name}-gameover.png`, clip: await page.evaluate(() => { const r = document.querySelector('.board-wrap').getBoundingClientRect(); return { x: Math.max(0, r.x - 8), y: r.y + scrollY - 8, width: Math.min(innerWidth, r.width + 16), height: r.height + 16 }; }) });
  res.gameoverCovered = await page.evaluate(() => {
    const box = document.querySelector('#gameover .box');
    if (!box) return null;
    let covered = 0;
    for (const el of box.querySelectorAll('.big, .small, .btn')) {
      const r = el.getBoundingClientRect();
      for (const [fx, fy] of [[0.2, 0.5], [0.5, 0.5], [0.8, 0.5]]) {
        const hit = document.elementFromPoint(r.x + r.width * fx, r.y + r.height * fy);
        if (hit && !box.contains(hit)) covered++;
      }
    }
    // pieces painted above the box (elementFromPoint ignores pointer-events:none pieces, so compare stacking)
    const zBox = Number(getComputedStyle(document.getElementById('gameover')).zIndex) || 0;
    const zPiece = Number(getComputedStyle(document.querySelector('cg-board piece') || document.body).zIndex) || 0;
    return { covered, zBox, zPiece, piecesAbove: zPiece >= zBox };
  });
  // the commentary panel as it reads with the line chips
  const withChips = page.locator('#transcript .msg.ai:has(.ver)');
  const nChips = await withChips.count();
  if (nChips) await withChips.nth(Math.min(2, nChips - 1)).scrollIntoViewIfNeeded();
  await page.locator('.talk-panel').screenshot({ path: `${SHOTS}/${tag}-${name}-transcript.png` });
  // tap targets
  res.targets = await page.evaluate((T) => Object.fromEntries(Object.entries(T).map(([k, sel]) => {
    const els = [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length);
    if (!els.length) return [k, null];
    const hs = els.map((e) => Math.min(...[...e.getClientRects()].map((r) => r.height)));
    return [k, { n: els.length, minHeight: Math.round(Math.min(...hs)) }];
  })), TARGETS);
  // receipts for the named sentences
  for (const frag of FRAGS) {
    const el = page.locator('#transcript .sent', { hasText: frag }).first();
    if (!await el.count()) { res.receipts[frag] = 'not found'; continue; }
    await el.scrollIntoViewIfNeeded();
    // tap the fragment's own words (not a move chip at the start of the sentence)
    const pt = await el.evaluate((n, f) => {
      const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
      for (let t; (t = w.nextNode());) {
        const i = t.data.indexOf(f.split(' ').at(-1));
        if (i < 0) continue;
        const rg = document.createRange(); rg.setStart(t, i); rg.setEnd(t, i + 1);
        const r = rg.getClientRects()[0];
        if (r) return { x: r.left + r.width / 2, y: (r.top + r.bottom) / 2 };
      }
      const r = n.getClientRects()[0]; return { x: r.left + Math.min(r.width / 2, 30), y: (r.top + r.bottom) / 2 };
    }, frag);
    if (mobile) await page.touchscreen.tap(pt.x, pt.y); else await page.mouse.click(pt.x, pt.y);
    await page.waitForSelector('#dlg-receipt[open]');
    await page.waitForTimeout(300);
    const slug = frag.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    await page.screenshot({ path: `${SHOTS}/${tag}-${name}-receipt-${slug}.png` });
    res.receipts[frag] = await page.evaluate(() => document.getElementById('receipt-body').innerText);
    res.opened ||= {}; res.opened[frag] = res.receipts[frag].includes(frag);
    await page.click('#receipt-close');
  }
  // tap accuracy: tap the centre of each line of text of each sentence in the first 10 bubbles; does it open that sentence?
  let tries = 0, right = 0;
  for (const msg of (await page.$$('#transcript .msg.ai')).slice(0, 10)) {
    for (const el of await msg.$$('.sent')) {
      await el.scrollIntoViewIfNeeded();
      const pts = await el.evaluate((n) => { const pad = parseFloat(getComputedStyle(n).paddingTop) || 0; return [...n.getClientRects()].map((r) => ({ x: r.left + r.width / 2, y: (r.top + r.bottom) / 2, h: r.height - 2 * pad })).filter((p) => p.h > 4); });
      const want = await el.evaluate((n) => n.textContent.trim());
      for (const p of pts) {
        tries++;
        if (mobile) await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y);
        await page.waitForSelector('#dlg-receipt[open]', { timeout: 3000 }).catch(() => {});
        const got = await page.evaluate(() => document.querySelector('#receipt-body .rc-quote')?.textContent || '');
        if (got.includes(want.slice(0, 40))) right++;
        if (await page.$('#dlg-receipt[open]')) await page.click('#receipt-close');
      }
    }
  }
  res.tapAccuracy = `${right}/${tries}`;
  // chips on the bubbles: their texts
  res.chips = await page.evaluate(() => [...new Set([...document.querySelectorAll('#transcript .ver')].map((c) => c.textContent))]);
  res.overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  out.viewports[name] = res;
  await ctx.close();
}
await browser.close();
fs.writeFileSync(`${SHOTS}/${tag}.json`, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
