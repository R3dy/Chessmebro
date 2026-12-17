// Issue #38 (Arbiter, c64b42f): evidence said "left the queen on d1 en prise; best reply Rxd1 wins it", and Voss
// later said "16.Qd1 handed me a queen" when he had played 16...Ra8. Evidence now says what actually happened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.OUTPLAYED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-evidence-'));
const { outcomeDetail } = await import('../server/profile.js');
const { humanMoveBlock } = await import('../server/prompts.js');
const { enginePosFromHuman } = await import('../server/verify-engine.js');

const hung = { tag: 'hung_piece', detail: '16.Qd1 left the queen on d1 en prise; best reply Rxd1 wins it' };
const moves = (reply) => [{ ply: 31, san: 'Qd1', uci: 'd2d1', label: '16.Qd1' }, { ply: 32, ...reply }];

test('evidence says the piece was not taken, without naming the move I did not play', () => {
  const d = outcomeDetail(hung, { ply: 31 }, moves({ san: 'Ra8', uci: 'a1a8', label: '16...Ra8' }));
  assert.equal(d, '16.Qd1 left the queen on d1 en prise; I did not take it (I played 16...Ra8)');
  assert.doesNotMatch(d, /Rxd1/);
});

test('evidence says the piece was taken, with the capture', () => {
  assert.equal(outcomeDetail(hung, { ply: 31 }, moves({ san: 'Rxd1', uci: 'a1d1', label: '16...Rxd1' })),
    '16.Qd1 left the queen on d1 en prise; I took it with 16...Rxd1');
});

test('before I reply, the engine move is what I could play, not what happened', () => {
  const d = outcomeDetail(hung, { ply: 31 }, []);
  assert.match(d, /would win it/);
  const block = humanMoveBlock({ classification: 'blunder', isBest: false, bestSan: 'Qe2', san: 'Qd1', bestCpHuman: 0, playedCpHuman: -900, facts: [], changes: [], attacksNow: [],
    humanThreat: null, aiReply: null, aiThreatBefore: null, tags: [{ ...hung, label: 'Left a piece en prise' }] });
  assert.match(block, /would win it/);
  assert.doesNotMatch(block, /wins it/);
});

test('a tactic that I did not play is not named as played', () => {
  const t = { tag: 'walked_into_tactic', detail: '23.a3 allowed d4 (pin)' };
  assert.equal(outcomeDetail(t, { ply: 45 }, [{ ply: 46, san: 'Qe2', uci: 'd3e2', label: '23...Qe2' }]), '23.a3 allowed a pin; I did not play it (I played 23...Qe2)');
});

test('"best move" is passed only from the final grade', () => {
  const a = { fenBefore: '8/8/8/8/8/8/8/K6k w - - 0 1', san: 'Nc4', bestSan: 'Qe4', isBest: false, cpLoss: 4, bestCpHuman: 0, playedCpHuman: -4, playedInPonder: true };
  assert.deepEqual(enginePosFromHuman(a).top, ['Qe4'], 'a quick-look tie is not enough');
  assert.deepEqual(enginePosFromHuman({ ...a, refined: true }).top, ['Qe4', 'Nc4'], 'a tie in the final grade counts');
});

test('the review prompt labels the evaluation trajectory by move, gives FACTS and the capture rule', () => {
  const src = fs.readFileSync(new URL('../server/game.js', import.meta.url), 'utf8');
  assert.match(src, /after \$\{labelOf\(e\.ply\)\}/);
  assert.match(src, /## FACTS \(computed from the final position\)', this\.facts\(\)/);
  assert.match(src, /"en prise" means it could have been taken, not that it was/);
});

test('a capped loss cannot make a newly allowed forced mate an engine tie', () => {
  const a = { fenBefore: '8/4r2k/pp3qpp/5n2/P4R2/5NPP/2P2PK1/4r3 w - - 0 35',
    san: 'Rd4', bestSan: 'h4', isBest: false, refined: true, cpLoss: 0, bestCpHuman: -1549, playedCpHuman: -9960 };
  assert.deepEqual(enginePosFromHuman(a).top, ['h4']);
  assert.deepEqual(enginePosFromHuman({ ...a, bestCpHuman: -9960 }).top, ['h4', 'Rd4']);
});
