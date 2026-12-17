import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildHistory, verifyText, scrubText } from '../server/verify.js';
import { checkReview } from '../server/verify-review.js';
import { consequenceChecks } from '../server/verify-consequences.js';
import { assignChecks } from '../public/js/receipt-checks.js';

function context(score, voss = 'b', fen) {
  const c = new Chess(fen);
  const moves = score.split(' ').map((san, i) => {
    const num = c.moveNumber(), m = c.move(san);
    return { ply: i + 1, color: m.color, label: num + (m.color === 'w' ? '.' : '...') + m.san,
      san: m.san, uci: m.lan, fenBefore: m.before, fenAfter: m.after };
  });
  const history = buildHistory({ moves });
  const h = history.at(-1);
  return { history, voss, fens: [h.fenBefore, h.fenAfter], past: { callbacks: { games: [], habits: [] } } };
}

function pair(ctx, yes, no) {
  for (const [sentence, ok] of [[yes, true], [no, false]]) {
    const result = verifyText(sentence, ctx);
    assert.equal(result.ok, ok, sentence + JSON.stringify(result.checked));
    assert.ok(result.checked.length, sentence);
    const item = { text: sentence + ' Keep playing.', refs: [{ ply: ctx.history.length }] };
    checkReview({ strengths: [item] }, ctx);
    assert.equal(item.text, ok ? sentence + ' Keep playing.' : 'Keep playing.');
  }
}

test('a promotion is historical even when its queen no longer survives', () => {
  const start = '8/1P5k/8/8/8/8/6K1/r2Q4 w - - 0 18';
  const first = context('b8=Q', 'w', start);
  pair(first, 'I now have two queens.', 'I now have one queen.');
  pair(first, "My b-pawn's crown has company.", "My c-pawn's crown has company.");
  const second = context('b8=Q Rxd1', 'w', start);
  pair(second, 'One queen left on the board, and she answers to me.', 'One queen left on the board, and she answers to you.');
  pair(second, '18...Rxd1 took one of my queens.', '18...Rxd1 took one of your queens.');
  pair(second, 'My b-pawn queened on b8 on move 18.', 'My b-pawn queened on b8 by move 17.');
  pair(second, 'I have one queen.', "My b-pawn's crown now has company.");
});

test('bind a pawn route and simultaneous placement to the promotion board', () => {
  const start = '5k2/5r2/8/8/8/8/1p5K/8 b - - 24 32';
  const ctx = context('b1=Q Kh3 Rf6', 'b', start);
  pair(ctx, 'My b-pawn queened on b1 while my rook was on f7.', 'My b-pawn queened on b1 while my rook was on f6.');
  pair(ctx, 'My pawn left b2 and was a queen on b1 by move 32.', 'My pawn left c2 and was a queen on b1 by move 32.');
});

test('use the actual arrival even when a pawn just left, and follow the same returning piece', () => {
  const ctx = context('Nf3 c5 g3 c4');
  pair(ctx, 'My c-pawn has been sitting on c5 since move one.', 'My c-pawn has been sitting on c5 since move two.');
  pair(context('Na3 d5 Nb1'), 'Your knight returned to b1.', 'My knight returned to b1.');
  assert.equal(verifyText('Your knight came back to b5.', context('Na3 d5 Nb5')).ok, false);
});

test('a dated escape must relieve a real attack, even when a trade is possible', () => {
  const ctx = context('e4 d5 exd5 Qxd5 Nc3 Qa5', 'w');
  pair(ctx, 'Your queen got away on move three.', 'Your queen escaped on move two.');
  const mixed = scrubText('Your queen escaped on move 3, but your queen fled on move 2. Good game.', ctx);
  assert.equal(mixed.text, 'Good game.');
  assert.deepEqual(assignChecks(['Good game.'], mixed).withheld[0].map(c => [c.ply, c.ok]), [[6, true], [4, false]]);
});

test('free central captures exclude recaptures, even in rhetorical questions', () => {
  const claim = 'You had a free shot at my centre?';
  for (const [score, ok] of [['e4 d5 a3', true], ['e4 d5 Nc3', false]]) {
    const ctx = context(score + ' a6', 'w');
    assert.equal(verifyText(claim, ctx).ok, ok);
  }
});

test('first guard differs from another guard and the original threat must have teeth', () => {
  const ctx = context('e4 Nf6 Nc3');
  pair(ctx, 'Your pawn on e4 finally has a guard.', 'Your pawn on e4 now has another guard.');
  const claim = "My knight's attack on e4 was neutralized.";
  assert.equal(verifyText(claim, ctx).ok, true);
  const extra = context('e4 Nf6 Nc3 a6 d3');
  pair(extra, 'Your pawn on e4 now has another guard.', 'Your pawn on e4 finally has a guard.');
  assert.equal(verifyText(claim, extra).ok, false);
});

test('a new en passant capture is a defense, a remote move is not', () => {
  const fen = '6k1/8/8/8/4p3/8/3P4/6K1 b - - 0 25';
  for (const [san, ok] of [['e3', false], ['Kh8', false]]) {
    const ctx = context(san, 'w', fen);
    ctx.history[0].threat = 'd4';
    assert.equal(verifyText('You stopped my d4.', ctx).ok, ok);
  }
  const ctx = context('e4', 'w', fen.replace('8/4p3','4p3/8'));
  ctx.history[0].threat = 'd4';
  pair(ctx, 'You defused my d4.', 'You made d4 illegal.');
});

test('future drills leave historical count limits intact', () => {
  const ctx = context('e4 c5');
  assert.ok(verifyText('Practice this in your next twelve games.', ctx).ok);
  assert.ok(!verifyText('Practice this in your next twelve games, but you lost seven games.', ctx).ok);
});

test('a reliable improvement needs a matching turn and separated scores', () => {
  const ctx = context('a3 e5');
  const h = ctx.history.at(-1);
  ctx.engine = { positions: [{ fen: h.fenBefore, top: ['d5'] }] };
  Object.assign(h, { bestCpHuman: 170, playedCpHuman: -50 });
  const check = () => consequenceChecks('1...d5 was far stronger.', ctx)[0].ok;
  assert.equal(check(), true);
  h.playedCpHuman = 140;
  assert.equal(check(), false);
  Object.assign(h, { bestCpHuman: 9500, playedCpHuman: 1200 });
  assert.equal(check(), false);
});

test('a landing beside the opponent and a blocked corner both depend on the actual squares', () => {
  const fen = '6k1/8/8/5q2/8/8/8/K2Q4 w - - 0 16';
  const yes = context('Qe2', 'w', fen.replace('5q2/8/8', '8/8/5q2'));
  const no = context('Qe2', 'w', fen);
  const claim = 'My queen lands beside yours.';
  assert.ok(verifyText(claim, yes).ok);
  assert.ok(!verifyText(claim, no).ok);
  const corner = 'Your bishop on c1 is trapped.';
  assert.ok(verifyText(corner, context('e4')).ok);
  assert.ok(!verifyText(corner, context('d4')).ok);
});

test('prevention has its own board comparison and never needs a departure', () => {
  const ctx = context('a3 e5 d3');
  pair(ctx, 'You kept my pawn off e4.', 'My pawn just stepped off e4.');
});

test('a first-time aside is not a date for a distant move', () => {
  const ctx = context('Nf3 d5 Ng5');
  assert.ok(verifyText('Ng5, and for the first time in ages I feel nervous.', ctx).ok);
  assert.ok(!verifyText('Ng5 for the first time.', ctx).ok);
});

test('use the named worry and the continuation independently', () => {
  const ctx = context('e4 e5 Nf3');
  ctx.history.at(-1).worries = ['Nc3'];
  const res = verifyText('I was braced for Nc3, but you took the sting out of my Nc6 idea.', ctx);
  assert.deepEqual(res.checked.filter(c => c.kind === 'consequence').map(c => c.ok), [true, false]);
  assert.ok(!verifyText('I was worried about d3.', ctx).ok);
});

test('a recorded interposition must actually thwart the checking capture on this branch', () => {
  const ctx = context('Rc4', 'b', '6kq/8/8/8/5R2/8/1P6/1K6 w - - 0 14');
  const h = ctx.history[0];
  h.threat = 'Qf6';
  const stopped = () => consequenceChecks('My Qf6 idea died.', ctx)[0].ok;
  assert.equal(stopped(), false);
  ctx.lines = [['Rc3', 'Qxc3', 'bxa3']];
  assert.equal(stopped(), false);
  ctx.lines = [['Rc3', 'Qxc3', 'bxc3']];
  assert.equal(stopped(), true);
  h.threat = 'Qg7';
  assert.equal(stopped(), false);
});

test('two promotions can leave one queen, including after an underpromotion', () => {
  const fen = '8/1P4Pk/8/8/8/8/6K1/1r6 w - - 0 18';
  const ctx = context('b8=Q Rxb8 g8=Q', 'w', fen);
  pair(ctx, 'I queened twice, but I have one queen.', 'I queened twice, but I have two queens.');
  pair(ctx, 'My b-pawn queened on b8, then my g-pawn queened on g8.',
    'My g-pawn queened on g8, then my b-pawn queened on b8.');
  const under = context('b8=N Rxb8 g8=Q', 'b', fen);
  pair(under, 'You promoted twice, but you queened once.', 'You promoted twice, but you queened twice.');
});
