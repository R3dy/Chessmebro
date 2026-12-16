// Issue #29: "Allowed a forced mate" was tagged on the best (or only) move once mate was already forced, with an
// empty "()" detail, and reached Voss's prompts through the profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Chess } from 'chess.js';

process.env.OUTPLAYED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-matetag-'));
const { Game } = await import('../server/game.js');
const { saveGame } = await import('../server/store.js');
const { buildProfile } = await import('../server/profile.js');

// 1.f3 e5 2.g4?? Qh4#: White (the player) plays 2.g4, the engine's reply is mate in one.
function analyse({ bestPv, bestScore, played = 'g4' }) {
  const c = new Chess();
  c.move('f3'); c.move('e5');
  const fenBefore = c.fen();
  const mv = c.move(played);
  const m = { ply: 3, san: mv.san, uci: mv.from + mv.to, label: `2.${mv.san}` };
  const self = {
    chess: c,
    rec: { id: 'g_test', humanColor: 'w', moves: [{ uci: 'f2f3', color: 'w' }, { uci: 'e7e5', color: 'b' }, { uci: m.uci, color: 'w' }],
      aiThreats: [], decisions: [], evals: [], objectives: [] },
    describeReply: Game.prototype.describeReply,
  };
  return Game.prototype.analyseHumanMove.call(self, {
    mv, m, fenBefore, fenAfter: c.fen(), over: false,
    ponder: { lines: [{ pv: bestPv, score: bestScore }, { pv: ['a2a3'], score: { cp: -40 } }] },
    quick: { lines: [{ pv: ['d8h4'], score: { mate: 1 } }] }, threat: null,
  });
}
const mateTag = (a) => a.tags.find((t) => t.tag === 'allowed_mate');

test('a move that throws away a playable position is tagged, with the mating line', () => {
  const a = analyse({ bestPv: ['b1c3'], bestScore: { cp: -30 } });
  const t = mateTag(a);
  assert.ok(t, JSON.stringify(a.tags));
  assert.doesNotMatch(t.detail, /\(\)/);
  assert.match(t.detail, /Qh4/);
});

test('the best move is not tagged when mate was already forced', () => {
  assert.equal(mateTag(analyse({ bestPv: ['g2g4'], bestScore: { mate: -1 } })), undefined);
});

test('no move is tagged once the best line already ends in mate', () => {
  assert.equal(mateTag(analyse({ bestPv: ['b1c3'], bestScore: { mate: -4 } })), undefined);
});

test('the only legal move is not tagged', () => {
  // White king on h1 in check from the a1 rook with g2/h2 pawns gone: Kh2 is the only move; the engine then mates
  const fenBefore = '6k1/8/8/8/8/8/6q1/r6K w - - 0 1';
  const c = new Chess(fenBefore);
  assert.equal(c.moves().length, 1);
  const mv = c.move(c.moves()[0]);
  const m = { ply: 1, san: mv.san, uci: mv.from + mv.to, label: `1.${mv.san}` };
  const self = { chess: c, rec: { id: 'g_test2', humanColor: 'w', moves: [{ uci: m.uci, color: 'w' }], aiThreats: [], decisions: [], evals: [], objectives: [] },
    describeReply: Game.prototype.describeReply };
  const reply = new Chess(c.fen()).moves({ verbose: true })[0];
  const a = Game.prototype.analyseHumanMove.call(self, {
    mv, m, fenBefore, fenAfter: c.fen(), over: false,
    ponder: { lines: [{ pv: ['a1a1'], score: { cp: -900 } }] }, // a bad line from the engine: still only one legal move
    quick: { lines: [{ pv: [reply.from + reply.to], score: { mate: 2 } }] }, threat: null,
  });
  assert.equal(mateTag(a), undefined, JSON.stringify(a.tags));
});

test('old saved tags on the best move are left out of the profile', () => {
  const hm = (ply, extra) => ({ ply, label: `${ply}.x`, san: 'x', bestSan: 'x', cpLoss: 0, fenBefore: new Chess().fen(), at: '2026-12-16T00:00:00Z',
    tags: [{ tag: 'allowed_mate', detail: 'allowed a forced mate ()' }], ...extra });
  saveGame({ id: 'g_20261216000000_matetag', createdAt: '2026-12-16T00:00:00Z', status: 'over', humanColor: 'w', moves: [], transcript: [],
    humanMoves: [hm(1, { classification: 'best', isBest: true, bestCpHuman: -9990 }), hm(3, { classification: 'blunder', isBest: false, bestCpHuman: 20, cpLoss: 9000 })] });
  const p = buildProfile();
  const t = p.tags.find((x) => x.tag === 'allowed_mate');
  assert.equal(t?.count, 1, JSON.stringify(p.tags));
});
