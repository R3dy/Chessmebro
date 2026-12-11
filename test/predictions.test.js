// The engine audits Voss's "worried about" / "hoped for" predictions (a worried-about move must be strong for
// the student, a hoped-for move a real mistake).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { Game } from '../server/game.js';
import { engines } from '../server/engine.js';

after(() => { for (const e of Object.values(engines)) e.proc?.kill?.(); setTimeout(() => process.exit(0), 50).unref(); });

test('weak worried-about and non-mistake hoped-for moves are dropped; engine best fills the worry', { timeout: 60_000 }, async () => {
  const c = new Chess();
  for (const m of ['e4', 'e5', 'Nc3', 'Nf6', 'f4', 'd5']) c.move(m);
  const decision = { issues: [], intent: { fenAfter: c.fen(), predictions: {
    likely: [{ move: 'fxe5', why: 'natural' }], worry: [{ move: 'd3', why: 'solid support' }],
    hope: [{ move: 'exd5', why: 'opens lines' }, { move: 'Qh5', why: 'greedy queen' }] } } };
  assert.equal(await Game.prototype.checkPredictions.call({}, decision), true);
  const p = decision.intent.predictions;
  assert.ok(!p.worry.some((x) => x.move === 'd3'), '4.d3 is a real concession, not a worry');
  assert.equal(p.worry.length, 1);
  assert.ok(p.worry[0].engine.best);
  assert.deepEqual(p.hope.map((x) => x.move), ['Qh5']);
  assert.ok(p.hope[0].engine.loss >= 300);
  assert.deepEqual(decision.intent.predictionCheck.rejected.map((x) => x.move).sort(), ['d3', 'exd5']);
});
