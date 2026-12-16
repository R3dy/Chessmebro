import { readFileSync } from 'node:fs';
import { lineContext, reverifyLine } from '../server/saved-lines.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildHistory, verifyText } from '../server/verify.js';

function position(score, fen, voss = 'b') {
  const board = new Chess(fen);
  const moves = [];
  for (const san of score.split(' ').filter(Boolean)) {
    const m = board.move(san);
    moves.push({ ...m, fenBefore: m.before, uci: m.lan, label: board.moveNumber() - Number(m.color === 'b') + (m.color === 'b' ? '...' : '.') + m.san });
  }
  return { voss, history: buildHistory({ moves }), fens: [moves.at(-1)?.before, board.fen()].filter(Boolean) };
}

// A positive control must earn a receipt too.
function check(ctx, text, expected) {
  const result = verifyText(text, ctx);
  assert.equal(result.ok, expected, JSON.stringify({ text, checks: result.checked }));
  assert.ok(result.checked.length, text);
}

test('occupancy and departures refer to the stated side at the spoken turn', () => {
  const ctx = position('e4 e5 Nf3 Nc6 Bb5');
  ctx.lines = [['Nd4']];
  check(ctx, 'My knight is still parked on c6.', true);
  check(ctx, 'My knight is still parked on d4.', false);
  check(ctx, 'Your knight is still on c6.', false);
  check(ctx, 'My knight just moved from b8.', true);
  check(ctx, 'My knight just moved from g8.', false);
  check(ctx, 'Your knight just moved from g1.', false);
});

test('count the same piece for an ordinal and same-side arrivals for visits', () => {
  const ctx = position('Nf3 Nf6 Nc3 Nc6 Ng1 Ng8 Nf3');
  check(ctx, "Your knight's third outing.", true);
  check(ctx, "Your knight's fourth outing.", false);
  check(ctx, 'Two knight visits to f3.', true);
  check(ctx, 'Three knight visits to f3.', false);
  check(ctx, 'My two knight visits to f3.', false);
  check(ctx, 'Two moves later, your knight is sitting on f2.', false);
  check(ctx, 'Three moves later, your knight is sitting on f3.', true);
  check(ctx, "Four moves later it's parked on f3.", false);
});

test('exchange names both victims and requires a recapture', () => {
  const ctx = position('e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6');
  const pending = position('e4 e5 Nf3 Nc6 Bb5 a6 Bxc6');
  check(pending, 'Bishop for knight.', true);
  check(pending, 'Bishop for bishop.', false);
  check(ctx, 'Bishop for knight.', true);
  check(ctx, 'Knight for knight.', false);
  check(position('e4 d5 exd5 e6'), 'Pawn for pawn.', false);
  check(position('e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6', undefined, 'w'), 'A free knight by move four.', false);
});

test('a deadline uses the capture number, correct taker and actual answer', () => {
  const ctx = position('e4 e5 Bc4 Nc6 Ba6 bxa6 d3');
  check(ctx, 'A free bishop by move three.', true);
  check(ctx, '3.Ba6 gave me a free bishop.', true);
  check(ctx, '2.Bc4 gave me a free bishop.', false);
  check(ctx, 'A free bishop by move 2.', false);
  check(ctx, 'A free rook by move four.', false);
  check({ ...ctx, voss: 'w' }, 'A free bishop by move four.', false);
});

test('guarding nothing and plural defence require all relevant pieces', () => {
  const fen = '7k/8/8/8/2P5/2P5/8/R6K w - - 0 1';
  const bare = position('', fen.replace('R6K', 'Q6K'));
  check(bare, 'Your queen protects nothing.', false);
  check(position('', '7k/8/8/8/8/8/7K/Q7 w - - 0 1'), 'Your queen protects nothing.', true);
  check(position('', fen), 'Your doubled c-pawns are unprotected.', true);
  check(position('', fen.replace('R6K', 'R3B2K')), 'Your doubled c-pawns are unprotected.', false);
});

test('sole defender before capture and legal conditional loss after it', () => {
  const fen = '7k/8/6n1/8/5P2/8/1P6/2B4K b - - 0 1';
  const ctx = position('Nxf4', fen);
  const sole = 'Your f4 pawn was solely defended by the bishop on c1.';
  const loses = 'If you take back with the bishop, your b2 pawn loses its last defender.';
  check(ctx, sole, true);
  check(ctx, sole.replace('c1', 'e3'), false);
  check(position('Nxf4', fen.replace('2B4K', '2B2R1K')), sole, false);
  check(ctx, loses, true);
  check(ctx, loses.replace('you', 'I'), false);
  check(ctx, loses.replace('bishop', 'rook'), false);
  check(position('Nxf4', fen.replace('2B4K', '1RB4K')), loses, false);
  check(position('Nxf4', fen.replace('2B4K', 'r1B4K')), loses, false);
});

test('a stopped advance must have been legal and become unavailable', () => {
  const fen = '7k/8/8/8/8/2p5/8/R6K w - - 0 1';
  check(position('Ra2', fen), 'That prevents my c2 advance.', false);
  check(position('Rc1', fen), 'That prevents my c2 advance.', false);
  check(position('Rc2', fen.replace('R6K', '2R4K')), 'That prevents my c2 advance.', true);
  check(position('Ra2', fen), 'That prevents my e2 advance.', false);
});

test('a sidestep must actually evade the named attacker', () => {
  const fen = 'r6k/8/8/8/N7/8/8/7K w - - 0 1';
  check(position('Nb6', fen), 'Nb6 dodges my rook.', true);
  check(position('a5', fen.replace('N7', 'P7')), 'a5 dodges my rook.', false);
});

test('conditional recapture binds the actor, victim and destination', () => {
  const ctx = position('Nxe3', '6k1/8/8/5n2/8/4P3/1P6/2B4K b - - 0 1');
  for (const [action, ok] of [
    ['you recapture on e3', true], ['you recapture on d4', false],
    ['your bishop recaptures my knight', true], ['your bishop recaptures my rook', false],
    ['my bishop recaptures your knight', false], ['your rook recaptures my knight', false],
    ['you take back on d4 with the bishop', false], ['you take back on e3 with the bishop', true],
  ]) check(ctx, 'If ' + action + ', your b2 pawn loses its only guard.', ok);
});

test('free material binds the recipient and deadline including numbered moves', () => {
  const ctx = position('e4 e5 Nf3 Nc6 Bc4 Nd4 Nxe5 d6', undefined, 'w');
  check(ctx, 'A free pawn for me by move four.', true);
  check(ctx, 'A free pawn for you by move four.', false);
  check(ctx, 'By move three, I got a free pawn.', false);
  check(ctx, 'By move four, I got a free pawn.', true);
  check(ctx, '4.Nxe5 got me a free pawn by move three.', false);
  check(ctx, '4.Nxe5 got me a free pawn by move four.', true);
});

test('callback scope ends when the speaker returns to this game', () => {
  const games = JSON.parse(readFileSync(new URL('./fixtures/stateless-8409103-games.json', import.meta.url))).games;
  const ctx = lineContext(games[5], { kind: 'intro', ply: 0 }, { others: games.slice(0, 5) });
  check(ctx, 'In game five after 2.h4 your pawn is still on e4.', true);
  check(ctx, 'In the prior game after 2.h4 your pawn is still on e4.', true);
  const now = position('Nf3 d5 Nd4 e5 Nb3 Nf6 e3 Be7 d3');
  check(now, 'Last game you won, but now your knight is still on b3.', true);
  check(now, 'Last game you won, but now your knight is still on f3.', false);
});

test('elapsed moves use an explicit anchor, then arrival or current occupancy', () => {
  const ctx = position('Nf3 d5 Nd4 e5 Nb3 Nf6 e3 Be7 d3');
  const start = 'On move two your knight went to d4, and ';
  check(ctx, start + 'one move later it landed on b3.', true);
  check(ctx, start + 'two moves later it landed on b3.', false);
  check(ctx, start + 'three moves later it is sitting on b3.', true);
  check(ctx, start + 'one move later it is sitting on b3.', false);
  check(ctx, start.replace('d4', 'd5') + 'one move later it landed on b3.', false);
  for (const n of ['Two', 'Four']) {
    const v = verifyText(n + ' moves later, your knight is sitting on b3.', ctx);
    assert.ok(!v.checked.some(c => c.ok && /moves later/i.test(c.token)));
    assert.ok(v.unchecked.some(c => c.kind === 'elapsed moves'));
  }
  const line = { text: 'Remember 2.Nd4? One move later it landed on b3.' };
  const saved = reverifyLine(line, ctx);
  assert.equal(saved.text, line.text);
  assert.ok(saved.verification.checks.some(c => c.ok && /move later/.test(c.token)));
  assert.equal(reverifyLine({ text: line.text.replace('One', 'Two') }, ctx).text, 'Remember 2.Nd4?');
});

test('dated and negated trades check the right pair of captures', () => {
  const ctx = position('e4 d5 exd5 Qxd5 Nc3');
  check(ctx, 'On move two you traded a pawn for a pawn.', true);
  check(ctx, 'On move two you traded a bishop for a pawn.', false);
  check(ctx, 'On move three you traded a pawn for a pawn.', false);
  check(ctx, 'I never traded a knight for a pawn.', true);
  check(ctx, 'I never traded a pawn for a pawn.', false);
  check(ctx, "I didn't trade a bishop for a pawn.", true);
  check(ctx, "I didn't trade a pawn for a pawn.", false);
});

test('both halves of castling count as departures and visits', () => {
  const ctx = position('e4 e5 Nf3 Nc6 Bc4 Nf6 O-O');
  check(ctx, 'Your rook just left h1.', true);
  check(ctx, 'Your rook just left a1.', false);
  check(ctx, 'Your king just left e1.', true);
  check(ctx, 'One rook visit to f1.', true);
  check(ctx, 'Two rook visits to f1.', false);
  check(ctx, 'One rook visit to g1.', false);
});

test('combined visits count both players without changing owned counts', () => {
  const ctx = position('Nf3 Nf6 Ng5 Ne4 Nc3 Nxg5 Nd5 Nf3+');
  check(ctx, 'Between us, two knight visits to f3.', true);
  check(ctx, 'Between us, one knight visit to f3.', false);
  check(ctx, 'Two knight visits to f3 combined.', true);
  check(ctx, 'Three knight visits to f3 combined.', false);
  check(ctx, 'My one knight visit to f3.', true);
  check(ctx, 'Your two knight visits to f3.', false);
});

test('recent trades keep the named trader and require the current exchange', () => {
  const score = 'e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6';
  const now = position(score), later = position(score + ' Nxe5');
  check(now, 'You just traded a bishop for a knight.', true);
  check(now, 'You just traded a knight for a bishop.', false);
  check(now, 'I just traded a knight for a bishop.', true);
  check(now, 'I just traded a bishop for a knight.', false);
  check(later, 'You just traded a bishop for a knight.', false);
  check(later, 'You just traded a knight for a bishop.', false);
  check(later, 'I just traded a bishop for a knight.', false);
  check(later, 'You traded a bishop for a knight.', true);
  check(later, 'I traded a knight for a bishop on move four.', true);
});

test('free material keeps its beneficiary on either side of the deadline', () => {
  const ctx = position('e4 e5 Nf3 Nc6 Bc4 Nd4 Nxe5 d6', undefined, 'w');
  check(ctx, 'A free pawn by move four for me.', true);
  check(ctx, 'A free pawn by move four for you.', false);
  check(ctx, 'You get a free pawn by move four.', false);
  check(ctx, 'I get a free pawn by move four.', true);
  check(ctx, 'By move four, you get a free pawn.', false);
  check(ctx, 'White gets a free pawn by move four.', true);
  check(ctx, 'Black gets a free pawn by move four.', false);
});

test('a historical landing belongs to the anchored piece on the claimed turn', () => {
  const start = 'On move one your knight went to f3, and ';
  for (const score of ['Nf3 d5 Nd4 e5 Nb3 Nf6 e3 Be7 d3', 'Nf3 d5 Nd4 e5 Nb3 Nf6 Nd4 Be7 d3']) {
    const ctx = position(score);
    check(ctx, start + 'one move later it landed on d4.', true);
    check(ctx, start + 'two moves later it landed on d4.', false);
    check(ctx, start + 'three moves later it landed on d4.', score.includes('Nf6 Nd4'));
    check(ctx, start + 'four moves later it is sitting on d4.', score.includes('Nf6 Nd4'));
  }
  const twins = position('Ngf3 Kh7 Nh4 Kh8 Ndf3', '7k/8/8/8/8/8/3N4/K5N1 w - - 0 1');
  check(twins, start + 'one move later it landed on h4.', true);
  check(twins, start + 'two moves later it landed on f3.', false);
});

test('the recapture may name a source, a destination, or both', () => {
  const ctx = position('Nxe3', '6k1/8/8/5n2/8/4P3/1P6/2B4K b - - 0 1');
  for (const [squares, ok] of [['from c1', true], ['from d2', false], ['from c1 on e3', true],
    ['from c1 on d4', false], ['on e3 from c1', true], ['on e3 from d2', false]]) {
    check(ctx, 'If you recapture ' + squares + ', your b2 pawn loses its last guard.', ok);
  }
});
