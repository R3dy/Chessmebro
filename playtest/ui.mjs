// Playwright driver for OUTPLAYED playtests.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

export const SHOTS = new URL('./shots', import.meta.url).pathname;
import fs from 'node:fs';
fs.mkdirSync(SHOTS, { recursive: true });

export async function launch({ url = 'http://localhost:3000/', scale = 1 } = {}) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: scale });
  const logs = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  await page.goto(url);
  await page.waitForTimeout(800);
  return { browser, page, logs };
}

export async function newGame(page, { color = 'w', fen = '' } = {}) {
  const oldId = await page.evaluate(() => window.__outplayed.game?.id || null);
  await page.click('#btn-new');
  await page.click(`#color-seg label:has(input[value=${color}]) span`);
  await page.evaluate((f) => { const d = document.querySelector('#dlg-new details'); d.open = !!f; document.getElementById('fen-input').value = f; }, fen);
  await page.click('#new-go');
  await page.waitForFunction((id) => window.__outplayed.game && window.__outplayed.game.id !== id, oldId, { timeout: 30000 });
}

async function squareCenter(page, sq) {
  const box = await page.locator('#board cg-board').boundingBox();
  const orient = await page.evaluate(() => window.__outplayed.game?.humanColor || 'w');
  const file = sq.charCodeAt(0) - 97, rank = Number(sq[1]) - 1;
  const s = box.width / 8;
  const x = orient === 'w' ? file : 7 - file;
  const y = orient === 'w' ? 7 - rank : rank;
  return { x: box.x + s * x + s / 2, y: box.y + s * y + s / 2 };
}

export async function move(page, uciOrSan) {
  // accept "e2e4" or SAN (resolved against the client's chess.js)
  let from, to, promo;
  if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uciOrSan)) { from = uciOrSan.slice(0, 2); to = uciOrSan.slice(2, 4); promo = uciOrSan[4]; }
  else {
    const m = await page.evaluate((san) => { const c = window.__outplayed.chess; const mv = c.moves({ verbose: true }).find((x) => x.san.replace(/[+#]/g, '') === san.replace(/[+#]/g, '')); return mv ? { from: mv.from, to: mv.to, promotion: mv.promotion } : null; }, uciOrSan);
    if (!m) throw new Error(`illegal/unknown move ${uciOrSan}`);
    ({ from, to } = m); promo = m.promotion;
  }
  const before = await page.evaluate(() => window.__outplayed.moves.length);
  const a = await squareCenter(page, from), b = await squareCenter(page, to);
  await page.mouse.click(a.x, a.y);
  await page.waitForTimeout(60);
  await page.mouse.click(b.x, b.y);
  if (promo) {
    await page.waitForSelector('#dlg-promo[open]', { timeout: 3000 });
    await page.click(`#dlg-promo button[value=${promo}]`);
  }
  await page.waitForFunction((n) => window.__outplayed.moves.length > n, before, { timeout: 5000 });
  return { from, to };
}

// wait until it's the human's turn again (AI has moved) or game over
export async function waitTurn(page, timeout = 120000) {
  await page.waitForFunction(() => {
    const S = window.__outplayed;
    if (!S.game) return false;
    if (S.game.status !== 'active') return true;
    return S.chess.turn() === S.game.humanColor && !S.thinking;
  }, null, { timeout, polling: 200 });
}

// wait for the move stream to complete (latency event or game over) - lets speech + commentary land
export async function waitSettled(page, timeout = 120000) {
  await page.waitForFunction(() => {
    const S = window.__outplayed;
    return S.game && (S.game.status !== 'active' || (S.chess.turn() === S.game.humanColor && !S.thinking && (!S.pending || S.latency.some((l) => l.ply === S.pending.ply))));
  }, null, { timeout, polling: 250 });
  await page.waitForTimeout(300);
}

export async function transcript(page) {
  return page.evaluate(() => [...document.querySelectorAll('#transcript .msg')].map((m) => `${m.querySelector('.meta')?.innerText.replace(/\n/g, ' ') || ''} :: ${m.querySelector('.text')?.innerText || m.innerText}`));
}

export async function state(page) {
  return page.evaluate(() => {
    const S = window.__outplayed;
    return { moves: S.moves.map((m) => m.label), fen: S.chess.fen(), status: S.game?.status, id: S.game?.id };
  });
}
