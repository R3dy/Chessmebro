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

test('a pinned guard cannot recapture and a rook can defend across empty squares', () => {
  for (const [rank, count] of [['1r2k3', 'one'], ['1r4k1', 'two']]) {
    const ctx = play(rank + '/4n3/2p5/8/8/8/8/2R1R1K1 b - - 0 1', 'Rc8', 'b');
    for (const n of ['one', 'two']) {
      const line = 'c6 has ' + n + ' guards.';
      assert.equal(!!scrubText(line, ctx).text, n === count, line);
    }
  }
  for (const [move, guarded] of [['Ra2',true], ['Ra3',false]]) {
    const ctx = play('7k/8/8/8/8/8/8/R6K w - - 0 1', move);
    assert.equal(!!scrubText("Nobody's guarding d2.", ctx).text, !guarded);
  }
});

test('an immediate attack and a clear file need their own witnesses', () => {
  for (const [rank, safe] of [['3n4', false], ['7n', true]]) {
    const ctx = play('7k/' + rank + '/8/8/8/8/8/1B5K w - - 0 1', 'Bd3');
    const line = 'Bishop to d3, out of range of your knight.';
    assert.equal(scrubText(line, ctx).text, safe ? line : 'Bishop to d3.');
  }
  for (const [king, aligned] of [['2k5',true], ['4k3',false]]) {
    const ctx = play(king + '/8/8/8/R1p5/8/8/7K w - - 0 1', 'Rxc4');
    const line = 'Rook takes c4, and the c-file runs to your king.';
    assert.equal(scrubText(line, ctx).text, aligned ? line : 'Rook takes c4.');
  }
});

test('promotion on the recorded square need not be the only possibility', () => {
  for (const [rank, unique] of [['2R4K', false], ['1BR4K', true]]) {
    const ctx = play('7k/8/8/8/8/8/2p5/' + rank + ' w - - 0 1', 'Rd1 cxd1=Q', 'b');
    const line = '1.Rd1 left your rook on the only square that allowed the pawn to capture and promote.';
    assert.equal(scrubText(line, ctx).text, unique ? line : line.replace('the only', 'a'));
  }
});

test('material after a hypothetical recapture is measured after paying its cost', () => {
  for (const [rank, up] of [['R1R4K',true], ['2R4K',false]]) {
    const ctx = play('2r4k/2B5/8/8/8/8/8/' + rank + ' w - - 0 1', 'Kg2');
    const line = 'If you take my c7 bishop, I am a rook up.';
    assert.equal(!!scrubText(line, ctx).text, up);
    assert.equal(scrubText(line.replace('my', 'your'), ctx).text, '');
  }
});
