// The tendency record must not call a trade a hung piece (Arbiter, 35ad6ba: "28.Rd1 left the rook on d1 en prise",
// which Voss then quoted as history in the next game).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Chess } from 'chess.js';

process.env.OUTPLAYED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-tendency-'));
const { Game } = await import('../server/game.js');
const { tagHumanMove } = await import('../server/chess/analysis.js');
const { analyzeMove, exchangeOnSquare } = await import('../server/chess/motifs.js');

const toUci = (fen, sans) => { const c = new Chess(fen); return sans.map((s) => { const m = c.move(s); return m.from + m.to + (m.promotion || ''); }); };
function tagsFor(fenBefore, san, replySans, cpLoss = 157) {
  const c = new Chess(fenBefore); c.move(san);
  const fenAfter = c.fen();
  const aiReply = Game.prototype.describeReply.call(null, fenAfter, toUci(fenAfter, replySans));
  const move = { ...analyzeMove(fenBefore, san) };
  const tags = tagHumanMove({ move, cls: { cpLoss, classification: 'mistake' }, bestCp: 0, playedCp: -cpLoss, bestSan: 'x', bestIsForcing: false,
    aiReply, aiThreatBefore: null, phase: 'endgame', humanFullmove: 28, pawnsBefore: {}, pawnsAfter: {}, undevelopedAfter: [], castled: true, label: `28.${san}` });
  return { aiReply, tags };
}

// The real position from Arbiter's GM game at 35ad6ba, before 28.Rd1.
const RD1 = '2br2k1/1p2bppp/8/4p3/6P1/4PB1P/1r3P2/5RK1 w - - 3 28';

test('28.Rd1 offering a defended rook trade is not "left the rook en prise"', () => {
  const { aiReply, tags } = tagsFor(RD1, 'Rd1', ['Rxd1+', 'Bxd1', 'Rb1', 'g5', 'Rxd1+', 'Kg2']);
  assert.equal(aiReply.capturedWasHanging, false, 'Rxd1+ Bxd1 is a trade');
  assert.ok(!tags.some((t) => t.tag === 'hung_piece'), JSON.stringify(tags));
  // the loss is real, but it is the pin that follows, recorded as such
  assert.ok(tags.some((t) => t.tag === 'walked_into_tactic' && /a few moves later/.test(t.detail)), JSON.stringify(tags));
});

test('a piece that really is en prise is still recorded as hung', () => {
  const fen2 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
  const r2 = tagsFor(fen2, 'Qh4', ['Nxh4'], 900);
  assert.equal(r2.aiReply.capturedWasHanging, true);
  assert.ok(r2.tags.some((t) => t.tag === 'hung_piece' && /queen on h4/.test(t.detail)), JSON.stringify(r2.tags));
});

test('exchangeOnSquare counts only the captures on the first square', () => {
  const fen = '2br2k1/1p2bppp/8/4p3/6P1/4PB1P/1r6/3R2K1 b - - 4 28';
  assert.equal(exchangeOnSquare(fen, ['Rxd1+', 'Bxd1', 'Rb1', 'g5', 'Rxd1+']), 0);
  assert.equal(exchangeOnSquare('rnb1kbnr/pppp1ppp/8/4p3/4P2q/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', ['Nxh4']), 9);
});
