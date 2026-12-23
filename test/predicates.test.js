import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildHistory, scrubText, sentenceVerifier } from '../server/verify.js';
import { checkReview } from '../server/verify-review.js';
import { reverifyLine, reverifyRecord } from '../server/saved-lines.js';

function play(fen, sans, voss = 'w') {
  const board = new Chess(fen);
  const moves = sans.split(' ').map((san, index) => {
    const n = board.moveNumber(), color = board.turn(), m = board.move(san);
    return { label: n + (color === 'w' ? '.' : '...') + m.san, color, ply: index + 1,
      san: m.san, uci: m.lan, fenBefore: m.before, fenAfter: m.after };
  });
  const history = buildHistory({ moves });
  const last = history.at(-1);
  return { history, voss, fens: [last.fenBefore, last.fenAfter] };
}

test('the actor and order of a pair must agree even when both moves occurred', () => {
  const ctx = { ...play(undefined, 'd4 d5 Nc3 Nf6 Bg5', 'b'), review: true };
  for (const [line, ok] of [
    ['You played 2.Nc3 before I played 2...Nf6.', true],
    ['You played 2.Nc3 after I played 2...Nf6.', false],
    ['I played 2...Nf6 before you played 2.Nc3.', false],
    ['I played 2...Nf6 after you played 2.Nc3.', true],
    ['Your knight came from b1 on 2.Nc3.', true],
    ['Your knight came from g1 on 2.Nc3.', false],
  ]) {
    assert.equal(!!scrubText(line, ctx).text, ok, line);
    const r = { summary: line, keyMoments: [{ ply: 3, comment: line }] };
    checkReview(r, ctx);
    assert.equal(!!r.summary, ok, line);
    assert.equal(!!r.keyMoments[0].comment, ok, line);
  }
});

test('grade every move inside a range and remove a backwards transition', () => {
  const ctx = { ...play(undefined, 'd4 d5 Nc3 Nf6 Bg5', 'b'), review: true };
  for (const h of ctx.history) if (h.color === 'w') h.bestCpHuman = h.playedCpHuman = 35;
  const line = 'Good fight, but your play from 1.d4 through 3.Bg5 was flawless.';
  assert.equal(scrubText(line, ctx).text, line);
  ctx.history[2].playedCpHuman = -450;
  assert.equal(scrubText(line + ' Then 2.Nc3 followed.', ctx).text, 'Good fight. 2.Nc3 followed.');
});
