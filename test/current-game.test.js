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
