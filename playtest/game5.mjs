import { launch, newGame, SHOTS } from './ui.mjs';
import { ranked, findBlunder, findQuiet, step, save } from './harness.mjs';
const BOOK = ['e4', 'Nf3', 'Bb5', 'O-O'];
const { browser, page, logs } = await launch();
const log = [];
await newGame(page, { color: 'w' });
await page.waitForFunction(() => [...document.querySelectorAll('#transcript .msg.ai')].some((m) => !m.classList.contains('now') && m.querySelector('.kind')?.textContent === 'Pre-game'), null, { timeout: 60000 });
console.log('INTRO:', await page.evaluate(() => document.querySelector('#transcript .msg.ai .text').innerText));
const fen = () => page.evaluate(() => window.__outplayed.chess.fen());
const legal = () => page.evaluate(() => window.__outplayed.chess.moves());
for (const pol of ['book', 'book', 'book', 'quiet', 'blunder', 'best', 'best']) {
  if (await page.evaluate(() => window.__outplayed.game.status) !== 'active') break;
  const f = await fen();
  let san = null;
  if (pol === 'book') { const L = await legal(); san = BOOK.find((b) => L.includes(b) && !log.some((x) => x.san === b)); }
  if (pol === 'quiet') san = (await findQuiet(f)).san;
  if (pol === 'blunder') san = (await findBlunder(f))?.san;
  if (!san) san = (await ranked(f, 1, 500))[0].san;
  await step(page, san, pol, log);
  const l = log.at(-1);
  console.log('  LAT', JSON.stringify({ c: l.client && { verdict: l.client.verdict, first: l.client.firstText, ai: l.client.aiMove }, s: l.latency && { intent: l.latency.intentMs, by: l.latency.recordedBy, cf: l.latency.commentaryFirstMs, delib: l.latency.deliberationMs } }));
  if (l.ai?.lesson?.teach) console.log('  LESSON:', l.ai.lesson.concept, '—', l.ai.lesson.takeaway);
}
await page.click('#btn-inspect');
await page.waitForTimeout(400);
await page.screenshot({ path: `${SHOTS}/g5-inspector.png` });
await page.click('#insp-tabs button[data-tab=intent]');
await page.waitForTimeout(300);
await page.screenshot({ path: `${SHOTS}/g5-intent.png` });
await page.click('#insp-close');
await page.screenshot({ path: `${SHOTS}/g5-board.png` });
save('game5', log);
console.log('LOGS', logs.join('\n'));
await browser.close();
process.exit(0);
