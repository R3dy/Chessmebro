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

for (const [fen, pushed, passed, san, side, color, opponent] of [
  ['4k3/5p2/8/4P3/8/8/8/4K3 b - - 0 6', 'f6', 'e6', 'exf6', 'w', 'White', 'Black'],
  ['4k3/8/8/8/4p3/8/5P2/4K3 w - - 0 7', 'f3', 'e3', 'exf3', 'b', 'Black', 'White'],
]) {
  test('the same ' + san + ' is available after the push and missed on the following turn', () => {
    const label = (side === 'w' ? '7.' : '7...') + san;
    const wrongSide = (side === 'b' ? '7.' : '7...') + san;
    for (const voss of ['w', 'b']) for (const missed of [false, true]) {
      const ctx = position(fen, missed ? pushed + ' ' + passed : pushed, voss);
      const [actor, other] = side === voss ? ['I', 'You'] : ['You', 'I'];
      const verb = missed ? 'missed' : 'have';
      const claim = verb + ' a free pawn with ';
      const text = actor + ' ' + claim;
      const available = missed ? ' was available' : ' is available';
      for (const [line, expected] of [
        [label + available, true], [wrongSide + available, false],
        [text + label, true], [other + ' ' + claim + san, false],
        [color + (missed ? ' had' : ' has') + ' a free pawn with ' + san, true],
        [opponent + (missed ? ' had' : ' has') + ' a free pawn with ' + san, false],
        [text + wrongSide, false], [text + label.replace('7', '6'), false],
        ['On move seven, ' + text + san, true], ['On move six, ' + text + label, false],
        ['At ply two ' + text + san, true], ['At ply one ' + text + san, false],
        [text + label + ' on ply 2', true], [text + label + ' on ply 3', false],
        [text + san + ' by move eight', true], [text + san + ' on move eight', false],
        [text + san + ' by move six', false],
        [actor + ' missed a free pawn with ' + san, missed],
        ['Now ' + san + ' wins a free pawn', !missed],
        [actor + ' can play ' + san + ' for a free pawn', !missed],
      ]) {
        const sentence = line + '.';
        const result = verifyText(sentence, ctx);
        assert.equal(result.ok, expected, sentence + JSON.stringify(result.checked));
        const move = result.checked.find(c => c.token.includes(san) && !c.kind);
        assert.equal(move?.ok, expected, sentence);
        if (line.includes('free')) assert.equal(result.checked.find(c => c.kind === 'free material')?.ok, expected, sentence);
        for (const c of result.checked) assert.ok(locateRanges(sentence, c).length, c.token);
        const item = { text: sentence, refs: [{ ply: ctx.history.length }] };
        checkReview({ strengths: [item] }, ctx);
        assert.equal(item.text, expected ? sentence : '', sentence);
      }
    }
  });
}

test('an earlier game cannot supply or suppress the gain from a current alternative', () => {
  const past = position(new Chess().fen(), 'd4 d5', 'b');
  const aside = 'Last game you played 1.d4';
  for (const [fen, free] of [['4k1n1/5p2/8/4P3/8/8/8/4K3 b - - 0 6', false],
    ['4k3/5p2/8/4P3/8/8/8/4K3 b - - 0 6', true]]) {
    const ctx = position(fen, 'f6 e6', 'b');
    const moves = past.history.map(h => ({ ...h, human: h.color === 'w' }));
    ctx.past.labels = new Set(moves.map(h => h.label));
    ctx.past.callbacks.games.push({ num: 1, ago: 1, humanColor: 'w',
      rec: { status: 'over', startFen: new Chess().fen(), moves },
      moves: new Map(moves.map(h => [h.label, h])) });
    for (const phrase of ['exf6 was sitting there', 'exf6 was sitting there, free pawn included']) {
      for (const text of [aside + ', but now ' + phrase + '.', phrase + ', but ' + aside + '.']) {
        const result = verifyText(text, ctx);
        const expected = free || !phrase.includes('free');
        assert.equal(result.ok, expected, text + JSON.stringify(result.checked));
        if (phrase.includes('free')) assert.equal(result.checked.find(c => c.kind === 'free material')?.ok, free);
        const item = { ply: 2, comment: text };
        checkReview({ keyMoments: [item] }, ctx);
        assert.equal(item.comment, expected ? text : '', text);
        const saved = { summary: text };
        checkReview(saved, { ...ctx, review: true, fens: ctx.fens.slice(-1) });
        assert.equal(saved.summary, expected ? text : '', text);
      }
    }
  }
});
