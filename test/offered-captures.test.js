import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildHistory, verifyText } from '../server/verify.js';
import { checkReview } from '../server/verify-review.js';
import { locateRanges } from '../public/js/receipt-checks.js';

// The d-pawn has already won a pawn on the e-file. It pushes past the
// second target in the game, so only the pre-move board supports taking it.
function position(fen, score, voss) {
  const board = new Chess(fen);
  const moves = score.split(' ').map((san, i) => {
    const num = board.moveNumber(), m = board.move(san);
    return { ...m, ply: i + 1, label: num + (m.color === 'w' ? '.' : '...') + m.san,
      fenBefore: m.before, fenAfter: m.after, uci: m.lan };
  });
  const history = buildHistory({ moves });
  return { history, voss, fens: [moves.at(-1).before, board.fen()], past: { callbacks: { games: [], habits: [] } } };
}

for (const [voss, score, capture, defended, loose] of [
  ['b', 'e5 dxe5 f6 e6', 'exf6', '4k1n1/4ppp1/8/8/3P4/8/8/4K3 b - - 0 4', '4k3/4pp2/8/8/3P4/8/8/4K3 b - - 0 4'],
  ['w', 'e4 dxe4 f3 e3', 'exf3', '4k3/8/8/3p4/8/8/4PPP1/4K1N1 w - - 0 4', '4k3/8/8/3p4/8/8/4PP2/4K3 w - - 0 4'],
]) {
  test('a legal alternative must earn the claimed extra material on its own ' + capture, () => {
    for (const [fen, free] of [[defended, false], [loose, true]]) {
      const ctx = position(fen, score, voss);
      const label = ctx.history.at(-1).label.replace(/e[36]$/, capture);
      const proposal = capture + ' was sitting there';
      for (const [text, expected] of [
        [proposal + '.', true], ['You could have played ' + capture + '.', true],
        [proposal + ', free pawn included.', free], [label + ' was available, free pawn included.', free],
        [capture + ' was a free pawn for you.', free], [capture + ' was a free pawn for me.', false],
        ['You missed a free pawn with ' + capture + '.', free],
        ['You could have played ' + capture + ' for a free pawn.', free],
        [capture + ' was a free bishop.', false], [capture + ' was a free pawn by move three.', false],
      ]) {
        const result = verifyText(text, ctx);
        assert.equal(result.ok, expected, text + JSON.stringify(result.checked));
        assert.ok(result.checked.length);
        for (const c of result.checked) assert.ok(locateRanges(text, c).length, c.token);
        if (text.includes('free')) assert.equal(result.checked.find(c => c.kind === 'free material')?.ok, expected);
        const review = { keyMoments: [{ ply: 4, comment: text }] };
        checkReview(review, ctx);
        assert.equal(review.keyMoments[0].comment, expected ? text : '');
      }
    }
  });
}
