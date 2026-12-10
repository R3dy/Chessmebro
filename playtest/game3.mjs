import { launch, newGame, SHOTS } from './ui.mjs';
import { ranked, findBlunder, step, save } from './harness.mjs';
const { browser, page, logs } = await launch();
const fen = () => page.evaluate(() => window.__outplayed.chess.fen());
const waitIntro = () => page.waitForFunction(() => [...document.querySelectorAll('#transcript .msg.ai')].some((m) => !m.classList.contains('now') && m.querySelector('.kind')?.textContent === 'Pre-game'), null, { timeout: 60000 });
const resignAndReview = async (name) => {
  page.once('dialog', (d) => d.accept());
  await page.click('#btn-resign');
  await page.waitForFunction(() => window.__outplayed.game.review, null, { timeout: 180000 });
  await page.waitForTimeout(1000);
  await page.keyboard.press('Escape');
  const tail = await page.evaluate(() => [...document.querySelectorAll('#transcript .msg')].slice(-2).map((m) => m.innerText.replace(/\n/g, ' ')));
  console.log(`\n=== ${name} END\n` + tail.join('\n'));
};
// ---- Game 3: the human has a winning fork
const log3 = [];
await newGame(page, { color: 'w', fen: 'r3kbnr/pp3ppp/2n1b3/1N6/8/8/PPP2PPP/R1B1KBNR w KQkq - 0 1' });
await waitIntro();
console.log('G3 INTRO:', await page.evaluate(() => document.querySelector('#transcript .msg.ai .text').innerText));
for (const pol of ['best', 'best', 'blunder', 'best']) {
  if (await page.evaluate(() => window.__outplayed.game.status) !== 'active') break;
  const f = await fen();
  let san = pol === 'blunder' ? (await findBlunder(f))?.san : null;
  if (!san) san = (await ranked(f, 1, 800))[0].san;
  await step(page, san, pol, log3);
}
await page.screenshot({ path: `${SHOTS}/g3.png` });
await resignAndReview('G3');
save('game3', log3);
console.log('LOGS', logs.join('\n'));
await browser.close();
process.exit(0);
