// Live coaching on the game screen: his threat, the safety check, and one-sentence move feedback.
// Every sentence must come from the engine or board facts.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { engines } from '../server/engine.js';
import * as B from '../server/chess/board.js';
import { describeThreat, safetyCheck, moveFeedback } from '../server/coach.js';

after(() => { for (const e of Object.values(engines)) e.proc?.kill?.(); setTimeout(() => process.exit(0), 50).unref(); });

const pos = (moves) => { const c = new Chess(); for (const m of moves) c.move(m); return c.fen(); };
const scholar = pos(['e4', 'e5', 'Qh5', 'Nc6', 'Bc4']); // Black to move; White threatens Qxf7#

test('his threat: the null-move probe names a mate threat in plain words', { timeout: 30_000 }, async () => {
  // Black (the "player") passes: what would White play?
  const nf = B.nullMoveFen(scholar);
  const r = await engines.helper.analyze(nf, { multipv: 1, movetime: 300 });
  const t = describeThreat(nf, r.lines[0], 9000);
  assert.equal(t.real, true);
  assert.equal(t.san, 'Qxf7#');
  assert.match(t.sentence, /checkmate with Qxf7#/);
  assert.deepEqual([t.from, t.to], ['h5', 'f7']);
});

test('his threat: a quiet position says there is no direct threat', () => {
  const nf = B.nullMoveFen(pos(['e4', 'e5']));
  const t = describeThreat(nf, { pv: ['b8c6'], score: { cp: 40 } }, 10);
  assert.equal(t.real, false);
  assert.match(t.sentence, /No direct threat/);
});

test('safety check: warns about allowing mate, stays quiet for a sound move', { timeout: 30_000 }, async () => {
  const threat = { real: true, uci: 'h5f7', san: 'Qxf7#' };
  const bad = await safetyCheck({ fen: scholar, from: 'g8', to: 'f6', baseCp: 0, threat });
  assert.equal(bad.warn, true);
  assert.match(bad.sentence, /checkmate in one/);
  assert.equal(bad.reply.san, 'Qxf7#');
  const ok = await safetyCheck({ fen: scholar, from: 'g7', to: 'g6', baseCp: 0, threat });
  assert.equal(ok.warn, false);
});

test('safety check: quiet once mate is already forced, and for an only move (issue #17)', { timeout: 30_000 }, async () => {
  // Club baseline game, 27.Ka1: Stockfish's top move in a position that is already mate against White
  const lost = 'r1b3k1/ppp4p/4ppp1/2P5/4p2P/4n3/PKq1P3/4R3 w - - 2 27';
  const r = await safetyCheck({ fen: lost, from: 'b2', to: 'a1', baseCp: null });
  assert.equal(r.warn, false);
  assert.equal(r.alreadyLost, true);
  // 29.Rb2 was the only legal move after 28...Qc3+
  const c = new Chess('r1b3k1/ppp4p/4ppp1/2P5/2n1p2P/8/P1q1P3/K3R3 w - - 4 28');
  c.move('Rb1'); c.move('Qc3+');
  assert.deepEqual(c.moves(), ['Rb2']);
  const only = await safetyCheck({ fen: c.fen(), from: 'b1', to: 'b2', baseCp: 0 });
  assert.equal(only.warn, false);
});

test('safety check: names the piece a move hangs', { timeout: 30_000 }, async () => {
  const fen = pos(['e4', 'e5', 'Nf3']); // Black to move
  const r = await safetyCheck({ fen, from: 'd8', to: 'g5', baseCp: -30 });
  assert.equal(r.warn, true);
  assert.match(r.sentence, /queen on g5 can be won/);
  assert.equal(r.reply.san, 'Nxg5');
});

test('move feedback: one plain sentence in threat / worry / hanging terms', () => {
  const threat = { real: true, san: 'Qxf7#', uci: 'h5f7' };
  assert.match(moveFeedback({ classification: 'blunder', aiThreatBefore: threat, aiReply: { uci: 'h5f7', san: 'Qxf7#', motifs: ['checkmate'] } }).text, /allows checkmate/);
  assert.match(moveFeedback({ classification: 'mistake', aiThreatBefore: { real: true, san: 'Nxe5', uci: 'f3e5' }, aiReply: { uci: 'f3e5', san: 'Nxe5', motifs: ['capture'] } }).text, /missed his threat: Nxe5/);
  assert.match(moveFeedback({ classification: 'blunder', aiReply: { uci: 'f3g5', san: 'Nxg5', captureSquare: 'g5', capturedName: 'queen', capturedWasHanging: true, motifs: [] } }).text, /queen on g5 hanging to Nxg5/);
  assert.match(moveFeedback({ classification: 'best', prediction: { status: 'concerned', worry: { move: 'd4', engine: { best: true } } } }).text, /afraid of/);
  // an unverified worry is never praised
  assert.doesNotMatch(moveFeedback({ classification: 'best', prediction: { status: 'concerned', worry: { move: 'd4' } } }).text, /afraid of/);
  assert.match(moveFeedback({ classification: 'good', aiThreatBefore: threat, aiReply: { uci: 'd2d4' } }).text, /dealt with his threat/);
  assert.match(moveFeedback({ classification: 'good' }).text, /Solid/);
});
