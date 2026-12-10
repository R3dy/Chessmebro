import { launch, newGame, SHOTS } from './ui.mjs';
import { ranked, findBlunder, findQuiet, step, save } from './harness.mjs';
const BOOK = ['d4', 'c4', 'Nc3', 'Nf3'];
const { browser, page, logs } = await launch();
const log = [];
await newGame(page, { color: 'w' });
await page.waitForFunction(() => window.__outplayed.game, null, { timeout: 20000 });
await page.waitForFunction(() => [...document.querySelectorAll('#transcript .msg.ai')].some((m) => !m.classList.contains('now') && m.querySelector('.kind')?.textContent === 'Pre-game'), null, { timeout: 30000 });
console.log('INTRO:', await page.evaluate(() => document.querySelector('#transcript .msg.ai .text').innerText));
const fen = () => page.evaluate(() => window.__outplayed.chess.fen());
const legal = () => page.evaluate(() => window.__outplayed.chess.moves());
for (const pol of ['book', 'book', 'book', 'quiet', 'best', 'blunder', 'best', 'best']) {
  if (await page.evaluate(() => window.__outplayed.game.status) !== 'active') break;
  const f = await fen();
  let san = null;
  if (pol === 'book') { const L = await legal(); san = BOOK.find((b) => L.includes(b) && !log.some((x) => x.san === b)); }
  if (pol === 'quiet') san = (await findQuiet(f)).san;
  if (pol === 'blunder') san = (await findBlunder(f))?.san;
  if (!san) san = (await ranked(f, 1, 500))[0].san;
  await step(page, san, pol, log);
}
page.once('dialog', (d) => d.accept());
await page.click('#btn-resign');
await page.waitForFunction(() => window.__outplayed.game.review, null, { timeout: 180000 });
await page.waitForTimeout(1200);
await page.screenshot({ path: `${SHOTS}/g2-review.png` });
const tail = await page.evaluate(() => [...document.querySelectorAll('#transcript .msg')].slice(-3).map((m) => m.innerText.replace(/\n/g, ' ')));
const review = await page.evaluate(() => window.__outplayed.game.review);
console.log('\n=== END\n' + tail.join('\n'));
console.log('IMPROVEMENTS', JSON.stringify(review.improvements?.map((i) => ({ focus: i.focus, habit: i.habit, refs: i.refs.map((r) => r.label) })), null, 1));
log.push({ review, tail });
save('game2', log);
console.log('LOGS', logs.join('\n'));
await browser.close();
process.exit(0);
