// Voss's threat record (issue #25, Arbiter at 35ad6ba):
//  - a move that gives check got no threat read at all (the null-move probe is illegal in check);
//  - "They dealt with it" was said of a threat that was still the engine's best reply (28.a4, a5+ still on).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Chess } from 'chess.js';

process.env.OUTPLAYED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-threats-'));
const { Game } = await import('../server/game.js');
const { engines } = await import('../server/engine.js');
const { describeCheck } = await import('../server/coach.js');
const { tagHumanMove } = await import('../server/chess/analysis.js');
const { humanMoveBlock } = await import('../server/prompts.js');

test('describeCheck names the checking piece', () => {
  // 1.d4 e6 2.c4 Nf6 3...Bb4+ (no Nc3, so it is check)
  const fen = 'rnbqk2r/pppp1ppp/4pn2/8/1bPP4/8/PP2PPPP/RNBQKBNR w KQkq - 2 4';
  assert.ok(new Chess(fen).inCheck());
  const t = describeCheck(fen, { ply: 6, san: 'Bb4+', uci: 'f8b4', label: '3...Bb4+' });
  assert.equal(t.check, true);
  assert.equal(t.real, true);
  assert.match(t.sentence, /^Check from the bishop on b4\. Every legal move must deal with it\.$/);
  assert.equal(describeCheck(new Chess().fen(), { ply: 0, san: 'x', uci: 'a1a1', label: 'x' }), null, 'no check, no record');
});

test('double check says only a king move answers it', () => {
  const fen2 = '4k3/8/8/8/8/3n4/8/4K2r w - - 0 1'; // Nd3 and Rh1 both give check
  assert.ok(new Chess(fen2).inCheck());
  const t = describeCheck(fen2, { ply: 10, san: 'Nd3+', uci: 'c5d3', label: '5...Nd3+' });
  assert.match(t.sentence, /^Double check from the (knight on d3 and the rook on h1|rook on h1 and the knight on d3)\. .*only a king move does\.$/);
});

test('a move that gives check records the check as the threat, without the engine', async () => {
  const fen = 'rnbqk2r/pppp1ppp/4pn2/8/1bPP4/8/PP2PPPP/RNBQKBNR w KQkq - 2 4';
  const calls = [];
  const orig = { h: engines.helper.analyze, m: engines.main.analyze };
  engines.helper.analyze = engines.main.analyze = (f) => { calls.push(f); const p = Promise.resolve(null); p.stop = () => {}; return p; };
  try {
    const events = [], dec = {};
    let saved = 0;
    const self = { fen, chess: new Chess(fen), rec: { moves: new Array(6).fill({}), aiThreats: [] }, abort: { signal: { aborted: false } }, save: () => { saved++; } };
    const lat = {};
    const read = Game.prototype.startRead.call(self, { ply: 6, san: 'Bb4+', uci: 'f8b4', label: '3...Bb4+' }, { cp: 0 }, (e) => events.push(e), () => dec, lat);
    const t = await read.threatP;
    assert.equal(t.check, true);
    assert.equal(self.rec.aiThreats.length, 1);
    assert.equal(dec.threat, t);
    assert.equal(read.threat, t);
    assert.ok(saved >= 1 && typeof lat.threatMs === 'number');
    assert.deepEqual(events.filter((e) => e.type === 'threat').map((e) => e.threat.sentence), ['Check from the bishop on b4. Every legal move must deal with it.']);
    assert.ok(!calls.some((f) => f.split(' ')[1] === 'b'), 'no null-move probe was run');
  } finally { engines.helper.analyze = orig.h; engines.main.analyze = orig.m; }
});

const tagCtx = (aiReply, aiThreatBefore) => ({ move: { san: 'a4', tags: [], captured: null, piece: 'p' }, cls: { cpLoss: 0, classification: 'best' }, bestCp: 0, playedCp: 0,
  bestSan: 'a4', bestIsForcing: false, aiReply, aiThreatBefore, phase: 'endgame', humanFullmove: 28, pawnsBefore: {}, pawnsAfter: {}, undevelopedAfter: [], castled: false, label: '28.a4' });

test('a threat that is still the best reply is not "parried"', () => {
  const threat = { san: 'a5+', uci: 'a6a5', to: 'a5', gain: 8000 };
  const still = tagHumanMove(tagCtx({ san: 'a5+', uci: 'a6a5', to: 'a5', motifs: [] }, threat));
  assert.ok(!still.some((t) => t.tag === 'parried_threat'), JSON.stringify(still));
  const gone = tagHumanMove(tagCtx({ san: 'Rb8+', uci: 'f8b8', to: 'b8', motifs: [] }, threat));
  assert.ok(gone.some((t) => t.tag === 'parried_threat'), JSON.stringify(gone));
});

test('the move facts say a still-live threat is still on', () => {
  const a = { classification: 'best', isBest: true, bestCpHuman: -9910, playedCpHuman: -9950, facts: [], changes: [], attacksNow: [], humanThreat: null,
    aiReply: { san: 'a5+', uci: 'a6a5', line: '28...a5+' }, aiThreatBefore: { san: 'a5+', uci: 'a6a5', gain: 8000 }, tags: [] };
  const text = humanMoveBlock(a);
  assert.match(text, /It is still on: a5\+ is still your best reply\./);
  assert.doesNotMatch(text, /dealt with it/);
});

test('a check record is never the next move\'s "threat before"', () => {
  const src = fs.readFileSync(new URL('../server/game.js', import.meta.url), 'utf8');
  assert.match(src, /aiThreats\.find\(\(t\) => t\.ply === m\.ply - 1 && !t\.check\)/);
});
