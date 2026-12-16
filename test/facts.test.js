// The FACTS block (issue #25): every false board claim Arbiter found in the 352c5b9 games is refuted by the block
// that the speaking call now gets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { factsBlock, castledInGame } from '../server/chess/facts.js';
import { SYSTEM, DELIBERATION_SCHEMA } from '../server/persona.js';

// Replays SANs into rec.moves-like entries (san, color, label) and returns the facts after them.
function play(sans) {
  const c = new Chess();
  const moves = sans.map((san) => {
    const num = c.moveNumber(), color = c.turn();
    const m = c.move(san);
    return { san: m.san, color, label: `${num}${color === 'w' ? '.' : '...'}${m.san}` };
  });
  return { fen: c.fen(), moves };
}
const GM = ['e4', 'c5', 'h3', 'Nc6', 'Bb5', 'Nd4', 'a4', 'e6', 'Nf3', 'Nxf3+', 'Qxf3', 'Nf6', 'a5', 'a6', 'Bc6', 'dxc6', 'e5', 'Nd7', 'Qg3', 'Qc7', 'f4', 'c4', 'O-O', 'h5', 'd4', 'cxd3', 'Be3', 'c5', 'Nd2', 'h4', 'Qg6'];
const CLUB = ['e4', 'e6', 'Nf3', 'c5', 'd4', 'cxd4', 'Nxd4', 'Be7', 'Bd3', 'Nc6', 'Nxc6', 'bxc6', 'Nd2', 'Qc7', 'Bb5', 'cxb5', 'O-O', 'Nf6', 'c3', 'O-O', 'a4', 'bxa4', 'e5', 'Ne8', 'Rxa4', 'Qxe5', 'Nc4', 'Qc7', 'Re1', 'd5', 'Ra3', 'Bxa3', 'Nxa3', 'f6', 'Nc2', 'Rf7', 'Nb4', 'Bd7', 'g4', 'a5', 'g5', 'Nd6', 'Bf4', 'axb4', 'g6', 'Qc4', 'Bxd6', 'Rff8', 'Bxf8', 'Kxf8', 'gxh7', 'Qh4', 'Qc2', 'Kf7', 'cxb4', 'Rh8', 'Qc7', 'Ke7', 'Ra1', 'Rc8'];
const sideLine = (txt, side) => txt.split('\n').find((l) => l.startsWith(`- ${side} piece safety:`));

test('GM ply 31 "f7 isn\'t the only thing looking at g6": the queen on g6 has one attacker, the f7 pawn', () => {
  const { fen, moves } = play(GM);
  const f = factsBlock(fen, { moves });
  assert.match(sideLine(f, 'White'), /Qg6: attacked by f7-pawn; undefended/);
  assert.match(f, /White en prise[^\n]*Qg6/);
});

test('Club ply 31 "your knight on c4 is staring at my d5 pawn": d5 is not attacked by Nc4; d5 attacks c4', () => {
  const { fen, moves } = play(CLUB.slice(0, 31));
  const f = factsBlock(fen, { moves });
  const d5 = sideLine(f, 'Black').match(/d5-pawn: attacked by ([^;]+);/)[1];
  assert.ok(!d5.includes('Nc4'), d5);
  assert.match(sideLine(f, 'White'), /Nc4: attacked by d5-pawn/);
});

test('Club ply 16 "doubled b-pawns": after 8...cxb5 Black has one b-pawn and no doubled pawns', () => {
  const { fen, moves } = play(CLUB.slice(0, 16));
  const f = factsBlock(fen, { moves });
  const black = f.split('\n').find((l) => l.startsWith('- Black pawns:'));
  assert.equal((black.match(/\bb\d/g) || []).length, 1, black);
  assert.ok(!/doubled/.test(black.replace('none doubled', '')), black);
});

test('Club game over "my king forgot to castle (it did)": the block says Black castled on 10...O-O, even with the king on e7', () => {
  const { fen, moves } = play(CLUB);
  assert.deepEqual(castledInGame(moves), { w: '9.O-O', b: '10...O-O' });
  const f = factsBlock(fen, { moves });
  assert.match(f, /- Black: castled \(10\.\.\.O-O\), king on e7/);
});

test('an uncastled king says whether it can still castle; checks and checkmate are stated', () => {
  let { fen, moves } = play(['e4', 'e5', 'Ke2']);
  let f = factsBlock(fen, { moves });
  assert.match(f, /- White: has not castled, king on e2, no castling rights left/);
  assert.match(f, /- Black: has not castled, king on e8, can still castle either side/);
  ({ fen, moves } = play(['f3', 'e5', 'g4', 'Qh4#']));
  f = factsBlock(fen, { moves });
  assert.match(f, /White is checkmated by Qh4/);
});

test('the block is deterministic and compact', () => {
  const { fen, moves } = play(CLUB.slice(0, 31));
  assert.equal(factsBlock(fen, { moves }), factsBlock(fen, { moves }));
  assert.ok(factsBlock(fen, { moves }).length < 1600, 'speaking-call block stays under ~400 tokens');
});

test('every speaking prompt tells Voss to state only board facts from FACTS; the deliberation writes no after-the-fact fields', () => {
  for (const k of ['deliberate', 'react', 'answer', 'intro', 'resign', 'gameover']) assert.match(SYSTEM[k], /Board facts come only from the FACTS block/, k);
  for (const k of ['assessment', 'key_characteristics', 'candidates']) assert.ok(!(k in DELIBERATION_SCHEMA.properties), k);
});
