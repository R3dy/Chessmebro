import { launch, newGame, waitSettled, SHOTS } from './ui.mjs';
import { eng, ranked, findBlunder, findQuiet, findSurprise, step, save, aiIntent } from './harness.mjs';
const BOOK = ['e4', 'Nf3', 'Bc4', 'd3', 'c3', 'O-O', 'Nc3', 'Bb5'];
const { browser, page, logs } = await launch();
const log = [];
await newGame(page, { color: 'w' });
await page.waitForFunction(() => window.__outplayed.game, null, { timeout: 20000 });
await page.waitForTimeout(2500);
const fen = () => page.evaluate(() => window.__outplayed.chess.fen());
const legal = () => page.evaluate(() => window.__outplayed.chess.moves());
const plan = ['book', 'book', 'book', 'quiet', 'surprise', 'blunder', 'best', 'best', 'ASK', 'blunder', 'best', 'best'];
for (const pol of plan) {
  if (await page.evaluate(() => window.__outplayed.game.status) !== 'active') break;
  const f = await fen();
  let san = null;
  if (pol === 'ASK') {
    const d = await page.evaluate(() => window.__outplayed.decisions.at(-1));
    const alt = d.candidates.find((c) => c.san !== d.san)?.san;
    const q = `Why did you play ${d.san} instead of ${alt}? And what is your plan now?`;
    console.log('\n=== ASK:', q);
    const n0 = await page.evaluate(() => document.querySelectorAll('#transcript .msg').length);
    await page.fill('#ask-input', q);
    await page.click('#ask-form button');
    await page.waitForFunction((n) => { const m = [...document.querySelectorAll('#transcript .msg.ai')]; const last = m.at(-1); return document.querySelectorAll('#transcript .msg').length > n + 1 && last && !last.classList.contains('now'); }, n0, { timeout: 90000 });
    const out = await page.evaluate((n) => [...document.querySelectorAll('#transcript .msg')].slice(n).map((m) => m.innerText.replace(/\n/g, ' ')), n0);
    console.log(out.join('\n'));
    log.push({ policy: 'ask', q, out });
    continue;
  }
  if (pol === 'book') { const L = await legal(); san = BOOK.find((b) => L.includes(b) && !log.some((x) => x.san === b)); }
  if (pol === 'quiet') san = (await findQuiet(f)).san;
  if (pol === 'surprise') { const it = await aiIntent(page); const pred = it ? [...it.predictions.likely, ...it.predictions.hope, ...it.predictions.worry].map((x) => x.move).concat(it.engineExpectedReply || []) : []; san = (await findSurprise(f, pred))?.san; }
  if (pol === 'blunder') san = (await findBlunder(f))?.san;
  if (!san) san = (await ranked(f, 1, 500))[0].san;
  await step(page, san, pol, log);
}
await page.screenshot({ path: `${SHOTS}/g1-before-resign.png` });
// resign and wait for the review
page.once('dialog', (d) => d.accept());
await page.click('#btn-resign');
await page.waitForFunction(() => window.__outplayed.game.review, null, { timeout: 180000 });
await page.waitForTimeout(1500);
await page.screenshot({ path: `${SHOTS}/g1-review.png` });
const review = await page.evaluate(() => window.__outplayed.game.review);
const tail = await page.evaluate(() => [...document.querySelectorAll('#transcript .msg')].slice(-3).map((m) => m.innerText.replace(/\n/g, ' ')));
console.log('\n=== END', tail.join('\n'));
console.log('REVIEW', JSON.stringify(review, null, 1));
log.push({ review, tail });
save('game1', log);
console.log('LOGS', logs.join('\n'));
await browser.close();
process.exit(0);
