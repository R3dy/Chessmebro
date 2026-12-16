// Touch-target audit at 390 px on a recorded game (issue #40), measured the way Arbiter does: every interactive
// element's touch box (per line for inline text, width and height), then edge taps 2 px inside the top and bottom
// of every line of every sentence: does each tap open the sentence under the finger?
// Usage: node playtest/touch-targets.mjs <tag> <url> <gameId>
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { SHOTS } from './ui.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [tag = 'touch', url = 'http://localhost:3000/', gameId] = process.argv.slice(2);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text()); });
page.on('pageerror', (e) => logs.push(e.message));
await page.route('**/api/game/latest', async (r) => { const resp = await page.request.get(`${url}api/game/${gameId}`); r.fulfill({ status: 200, contentType: 'application/json', body: await resp.text() }); });
await page.route('**/api/game/*/resume', (r) => r.fulfill({ status: 200, contentType: 'text/plain', body: '' }));
await page.goto(url);
await page.waitForSelector('#transcript .sent');
await page.waitForTimeout(1000);

// every interactive element: its touch box, per line for inline text
const targets = await page.evaluate(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !e.closest('[hidden]') && (!e.closest('dialog') || e.closest('dialog').open); };
  const name = (e) => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).join('.') : ''}`;
  // a one-row bubble (short line) is tapped as a whole: its text box is the target, the nearest sentence opens
  const oneRow = (e) => { const t = e.closest('.msg .text'); return t && !t.classList.contains('rows') && getComputedStyle(t).cursor === 'pointer'; };
  const inter = [...new Set([...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, summary, [role=button], .sent, #moves .m, label, .ver, #withheld, #caption, .replay'),
    ...[...document.querySelectorAll('.msg .text')].filter((t) => t.querySelector('.sent') && oneRow(t))])].filter(vis).filter((e) => !(e.classList.contains('sent') && oneRow(e)))
    .filter((e) => !(e.tagName === 'INPUT' && ['radio', 'checkbox'].includes(e.type) && e.closest('label')));
  return inter.map((e) => {
    const r = e.getBoundingClientRect();
    const lines = [...e.getClientRects()].filter((x) => x.width > 0);
    const h = lines.length > 1 ? Math.min(...lines.map((x) => x.height)) : r.height;
    const w = lines.length > 1 ? Math.min(...lines.map((x) => x.width)) : r.width;
    return { el: name(e), text: (e.innerText || e.value || e.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 30), w: Math.round(w), h: Math.round(h), lines: lines.length };
  });
});
const groups = {};
for (const t of targets) {
  const k = t.el.replace(/\.(last|warn|part|on|active|sel)\b/g, '');
  const g = (groups[k] ||= { n: 0, minW: Infinity, minH: Infinity, small: [] });
  g.n++; g.minW = Math.min(g.minW, t.w); g.minH = Math.min(g.minH, t.h);
  if (t.w < 44 || t.h < 44) g.small.push(`${t.text} ${t.w}x${t.h}`);
}
for (const g of Object.values(groups)) g.small = g.small.slice(0, 6);

// edge taps: 2 px inside the top and bottom of each line of text, in every sentence of every Voss bubble
let tries = 0, right = 0; const misses = [];
const sents = await page.$$('#transcript .msg.ai .sent');
for (const el of sents) {
  await el.scrollIntoViewIfNeeded();
  await page.waitForTimeout(150);
  const want = await el.evaluate((n) => n.textContent.trim());
  // each line of the sentence's text (from a Range, so inline and block layouts are measured alike)
  const pts = await el.evaluate((n) => {
    const rg = document.createRange(); rg.selectNodeContents(n);
    const lines = [];
    for (const r of rg.getClientRects()) {
      if (r.width < 2) continue;
      const l = lines.find((x) => Math.abs(x.top - r.top) < 4);
      if (l) { l.left = Math.min(l.left, r.left); l.right = Math.max(l.right, r.right); l.bottom = Math.max(l.bottom, r.bottom); }
      else lines.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
    }
    return lines.flatMap((r) => [{ x: (r.left + r.right) / 2, y: r.top + 2 }, { x: (r.left + r.right) / 2, y: r.bottom - 2 }]);
  });
  for (const p of pts) {
    if (p.y < 0 || p.y > 844) continue;
    tries++;
    await page.touchscreen.tap(p.x, p.y);
    const got = await page.waitForSelector('#dlg-receipt[open]', { timeout: 1500 }).then(() => page.evaluate(() => document.querySelector('#receipt-body .rc-quote')?.textContent.replace(/^“|”$/g, '').trim())).catch(() => null);
    if (got === want) right++; else misses.push({ want: want.slice(0, 40), got: got?.slice(0, 40) ?? null });
    if (got) { await page.evaluate(() => document.getElementById('receipt-close')?.click()); await page.waitForTimeout(120); }
  }
}

// one-row bubbles (#48, #49): taps at the corners and top edge of the text box, and 1-2 px into the first line under the
// Replay and chip columns. Right = the receipt of the sentence nearest the finger opens (not Replay, not the chip).
const box = { tries: 0, right: 0, misses: [] };
const oneRows = await page.$$('#transcript .msg .text:has(.sent):not(.rows)');
for (const t of oneRows) {
  await t.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400); // the transcript scrolls smoothly: measure once it has settled
  const spots = await t.evaluate((n) => {
    const r = n.getBoundingClientRect();
    const rg = document.createRange(); rg.selectNodeContents(n);
    const first = [...rg.getClientRects()].filter((x) => x.width > 2)[0];
    const msg = n.closest('.msg');
    const col = (sel) => { const e = msg.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return b.left + b.width / 2; };
    const pts = [['top-left', r.left + 3, r.top + 1], ['top-centre', r.left + r.width / 2, r.top + 1], ['top-right', r.right - 3, r.top + 1],
      ['bottom-left', r.left + 3, r.bottom - 1], ['bottom-right', r.right - 3, r.bottom - 1]];
    for (const [name, sel] of [['replay', '.replay'], ['chip', '.ver']]) {
      const x = col(sel);
      if (x != null && first && x > r.left && x < r.right) for (const dy of [1, 2]) pts.push([`line1+${dy} under ${name}`, x, first.top + dy]);
    }
    // the sentence nearest each point
    const sents = [...n.querySelectorAll('.sent')];
    return pts.map(([name, x, y]) => {
      let best = null, bd = Infinity;
      for (const s of sents) for (const q of s.getClientRects()) {
        const dx = x < q.left ? q.left - x : x > q.right ? x - q.right : 0, dy = y < q.top ? q.top - y : y > q.bottom ? y - q.bottom : 0;
        if (dx * dx + dy * dy < bd) { bd = dx * dx + dy * dy; best = s.textContent.trim(); }
      }
      return { name, x, y, want: best };
    });
  });
  for (const p of spots) {
    if (p.y < 0 || p.y > 844) continue;
    box.tries++;
    const hit = await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? e.className || e.tagName : null; }, [p.x, p.y]);
    await page.touchscreen.tap(p.x, p.y);
    const got = await page.waitForSelector('#dlg-receipt[open], #dlg-withheld[open]', { timeout: 1200 }).then(() => page.evaluate(() => document.querySelector('#dlg-receipt[open] #receipt-body .rc-quote')?.textContent.replace(/^“|”$/g, '').trim() || 'withheld dialog')).catch(() => null);
    if (got === p.want) box.right++; else box.misses.push({ spot: p.name, hit, want: p.want.slice(0, 30), got: got?.slice(0, 30) ?? 'nothing (Replay or no target)' });
    await page.evaluate(() => { document.getElementById('receipt-close')?.click(); for (const d of document.querySelectorAll('dialog[open]')) d.close(); });
    await page.waitForTimeout(100);
  }
}

// screenshots: the move list, a bubble with a one-word sentence, the lessons toggle and the trash-talk slider
const shot = async (sel, file) => { const l = page.locator(sel).first(); if (!await l.count()) return; await l.scrollIntoViewIfNeeded(); await l.screenshot({ path: `${SHOTS}/${tag}-${file}.png` }); };
await shot('.moves-card', 'moves');
const short = page.locator('#transcript .msg.ai', { has: page.locator('.sent', { hasText: /^\s*\S+\.\s*$/ }) });
if (await short.count()) { await short.first().scrollIntoViewIfNeeded(); await short.first().screenshot({ path: `${SHOTS}/${tag}-short-sentence.png` }); }
await shot('.talk-panel .panel-head, .lessons-toggle', 'lessons');
// a one-row bubble with two sentences
const pair = page.locator('#transcript .msg.ai').filter({ has: page.locator('.sent[data-i="1"]') }).filter({ hasNot: page.locator('.sent[data-i="2"]') });
if (await pair.count()) { const m = pair.first(); await m.scrollIntoViewIfNeeded(); await m.screenshot({ path: `${SHOTS}/${tag}-pair.png` }); }
// a bubble with a check chip and several sentences, as it reads
const multi = page.locator('#transcript .msg.ai:has(.ver)').filter({ has: page.locator('.sent[data-i="2"]') });
if (await multi.count()) { const m = multi.nth(Math.min(3, (await multi.count()) - 1)); await m.scrollIntoViewIfNeeded(); await m.screenshot({ path: `${SHOTS}/${tag}-bubble.png` }); }
const trash = page.locator('#trash');
if (await trash.count()) { const box = await trash.evaluate((n) => n.closest('.card, section, div')?.id || ''); await trash.scrollIntoViewIfNeeded(); await page.locator('#trash').locator('xpath=..').screenshot({ path: `${SHOTS}/${tag}-trash.png` }); }
const res = { tag, logs, groups, edgeTaps: { tries, right, misses: misses.slice(0, 20) }, oneRowBoxTaps: { bubbles: oneRows.length, tries: box.tries, right: box.right, misses: box.misses.slice(0, 30), missCount: box.misses.length } };
fs.writeFileSync(`${SHOTS}/${tag}.json`, JSON.stringify(res, null, 1));
console.log(JSON.stringify(res, null, 1));
await browser.close();
