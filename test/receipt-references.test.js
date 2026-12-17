import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { Chess } from 'chess.js';
import { tally, assignChecks, locateRanges } from '../public/js/receipt-checks.js';

const hooks = registerHooks({ resolve(specifier, context, next) {
  return next(specifier === '/vendor/chess.js/chess.js' ? 'chess.js' : specifier, context);
} });
const { receiptHtml } = await import('../public/js/receipts.js');
hooks.deregister();

function play(score, startFen) {
  const board = new Chess(startFen);
  const moves = score.split(' ').map((token, i) => {
    const m = board.move(token);
    return { ply: i + 1, san: m.san, uci: m.lan, label: Math.ceil((i + 1) / 2) + (m.color === 'w' ? '.' : '...') + m.san };
  });
  return { game: { startFen }, moves, humanMoves: {}, fen: board.fen() };
}

function render(state, sentence, checks, kind = 'reaction') {
  const verification = { checks: checks.map(c => ({ ...c, ok: true, shownIndex: 0 })) };
  const original = structuredClone(verification);
  const boards = [];
  const html = receiptHtml({ kind, ply: state.moves.length, sentences: [sentence], verification }, 0, state,
    spec => { boards.push(spec); return 'board'; });
  assert.deepEqual(verification, original);
  return { html, boards };
}

for (const [side, start, move, token] of [
  ['White', '7k/p7/6Q1/8/8/5R2/8/K7 w - - 0 1', 'Rg3', 'Qh6'],
  ['Black', 'k7/8/5r2/8/8/6q1/P7/7K b - - 0 1', 'Rg6', 'Qh3'],
]) {
  test(side + ' threat and earlier alternative use different boards', () => {
    const state = play(move, start);
    state.humanMoves[1] = { humanThreat: { san: token + '#' } };
    const check = { token, via: 'legal' };
    const earlier = render(state, token + '+ was an alternative.', [{ ...check, token: token + '+' }]);
    assert.equal(earlier.boards[0].fen, start);
    assert.equal(new Chess(start).move(token).san, token + '+');
    const now = render(state, token + ' mate looms.', [check]);
    assert.equal(now.boards[0].fen, state.fen.replace(/ [wb] /, ' ' + start.split(' ')[1] + ' '));
    assert.equal(new Chess(now.boards[0].fen).move(token).san, token + '#');
    assert.match(now.html, new RegExp('assuming a pass so ' + side));
    assert.match(now.html, /does not verify mate/);
    assert.doesNotMatch(now.html, /starting position/);
    assert.equal(render(state, token + ' mate looms.', [{ ...check, origin: start }]).boards[0].fen, start);
  });
}

for (const [ply, token, side, label, later] of [
  [1, 'Nf6', 'Black', '1.e4', '2...Nf6'],
  [2, 'Nf3', 'White', '1...e5', '2.Nf3'],
]) {
  test(side + ' reply belongs to its turn even when the same move is later played twice', () => {
    const score = 'e4 e5 Nf3 Nf6 Ng1 Ng8 Nf3 Nf6';
    const state = play(score);
    const reply = 'my reply is ' + token;
    const move = { token, via: 'history' };
    const effect = { token: reply, kind: 'consequence', via: 'legal reply on this turn', ply };
    const ref = render(state, label + ', ' + reply + '.', [move, effect], 'review');
    assert.deepEqual(ref.boards, [{ fen: play(score.split(' ').slice(0, ply).join(' ')).fen, san: token }]);
    assert.match(ref.html, new RegExp(side + ' can play'));
    assert.equal(ref.html.split('position after ' + label).length, 3);
    assert.ok(!ref.html.includes(later));
    assert.match(ref.html, /1 move name, 1 consequence/);
    const repeated = render(state, token + ' was played, but ' + reply + '.', [move, move, effect], 'review');
    assert.deepEqual(repeated.boards, ref.boards);
    assert.ok(repeated.html.includes(later));
    assert.equal(repeated.html.match(/via played this game/g).length, 1);
    const actual = render(state, later + ' was played.', [{ token: later, via: 'history' }], 'review');
    assert.ok(actual.html.includes('<b>' + later + '</b>'));
    assert.deepEqual(actual.boards, []);
  });
}

test('bubble and global tallies repair each interrupted capture without merging other verdicts', () => {
  const sentence = 'I took your first rook on e1 after 34.Kg2 with 34...Rxe1.';
  const checks = [0, 1].flatMap(shownIndex => {
    const time = { shownIndex, ok: true, token: '34.Kg2', span: [35, 41], kind: 'consequence', ply: 67 };
    const capture = { ...time, ply: 68, via: '34...Rxe1 is capture 1 of that type' };
    return [{ token: time.token, ok: true, via: 'history', shownIndex }, time,
      { ...capture, token: 'your first rook on e1', span: [0, 28] }, { ...capture, token: 'with 34...Rxe1', span: [42, 56] }];
  });
  const verification = { checks };
  const { shown } = assignChecks([sentence, sentence], verification);
  for (const row of shown) {
    assert.equal(row.length, 3);
    assert.deepEqual(locateRanges(sentence, row[2]), [[0, 28], [42, 56]]);
  }
  assert.equal(tally([{ verification }]).checked, 6);
  assert.equal(tally(new Map([[1, { verification }]])).checked, 6);
});
