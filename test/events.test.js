import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildHistory } from '../server/verify.js';
import { consequenceChecks } from '../server/verify-consequences.js';

function play(score, fen) {
  const board = new Chess(fen);
  return buildHistory({ moves: score.split(' ').map((san, i) => {
    const m = board.move(san);
    return { san, ply: i + 1, label: Math.ceil((i + 1) / 2) + (i % 2 ? '...' : '.') + san,
      uci: m.lan, color: m.color, fenBefore: m.before, fenAfter: m.after };
  }) });
}

function expect(text, ctx, ok) {
  for (const written of [false, true]) {
    const checks = consequenceChecks(text, { ...ctx, subject: ctx.history.at(-1), written });
    assert.ok(checks.length, text);
    assert.equal(checks.every(c => c.ok), ok, JSON.stringify(checks));
  }
}

test('a swing needs both adjacent scores, and each cited lead needs its own score', () => {
  const history = play('e4 e5 Nf3 Nc6');
  for (const voss of ['w', 'b']) {
    const swing = 'After 1...e5 the evaluation flipped from me being better to you being completely winning.';
    for (const first of [90, -90, null]) {
      const engine = { evals: [first, -400, 0, -55].map((cpVoss, i) => ({ ply: i + 1, cpVoss })) };
      expect(swing, { history, engine, voss }, first === 90);
      expect('After 1...e5 you were close to four pawns up in evaluation.', { history, engine, voss }, true);
      expect('After 1...e5 and 2...Nc6 you were close to four pawns up in evaluation.', { history, engine, voss }, false);
    }
  }
});
