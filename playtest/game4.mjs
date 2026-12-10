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
// ---- Game 4: Voss has a fork (he moves first)
const log4 = [];
await newGame(page, { color: 'w', fen: 'r3k2r/ppp2ppp/8/8/3n4/4B3/PP3PPP/R3K2R b KQkq - 0 1' });
await page.waitForFunction(() => window.__outplayed.moves.length >= 1 && !window.__outplayed.intentPending, null, { timeout: 90000 });
await page.waitForTimeout(6000);
const first = await page.evaluate(() => ({ move: window.__outplayed.moves[0].label, d: window.__outplayed.decisions[0], msgs: [...document.querySelectorAll('#transcript .msg')].map((m) => m.innerText.replace(/\n/g, ' ')) }));
console.log('\nG4 first move', first.move, 'engine best', first.d.engineBest, 'rationale:', first.d.rationale);
console.log(first.msgs.join('\n'));
await page.screenshot({ path: `${SHOTS}/g4-fork.png` });
for (const pol of ['best', 'best']) {
  const f = await fen();
  await step(page, (await ranked(f, 1, 800))[0].san, pol, log4);
}
// ask about the fork
const n0 = await page.evaluate(() => document.querySelectorAll('#transcript .msg').length);
await page.fill('#ask-input', 'Why was Nc2+ so strong? Could I have avoided losing material after it?');
await page.click('#ask-form button');
await page.waitForFunction((n) => { const m = [...document.querySelectorAll('#transcript .msg.ai')]; return document.querySelectorAll('#transcript .msg').length > n + 1 && !m.at(-1).classList.contains('now'); }, n0, { timeout: 90000 });
console.log('\nG4 ASK:', (await page.evaluate((n) => [...document.querySelectorAll('#transcript .msg')].slice(n).map((m) => m.innerText.replace(/\n/g, ' ')), n0)).join('\n'));
await resignAndReview('G4');
save('game4', log4);
// ---- scouting report
await page.click('#btn-report');
await page.click('#report-gen');
await page.waitForFunction(() => document.querySelector('#report-body .summary'), null, { timeout: 180000 });
await page.waitForTimeout(500);
await page.screenshot({ path: `${SHOTS}/report.png`, fullPage: false });
console.log('\nREPORT:', await page.evaluate(() => document.querySelector('#report-body').innerText.slice(0, 4000)));
console.log('LOGS', logs.join('\n'));
await browser.close();
process.exit(0);
