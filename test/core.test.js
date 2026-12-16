// Fast checks of the deterministic chess and verification layer (no engine, no LLM).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyText, takeSentences, pastRefs, playedRefs, splitSentences } from '../server/verify.js';
import { outcomeDetail } from '../server/profile.js';
import { classifyMove, matchPrediction } from '../server/chess/analysis.js';
import { analyzeMove } from '../server/chess/motifs.js';
import { computeFeatures } from '../server/chess/features.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('verifyText accepts legal moves and rejects invented ones', () => {
  assert.equal(verifyText('I expect Nf3 here.', { fens: [START] }).ok, true);
  const bad = verifyText('Then Qxf7 is mate.', { fens: [START] });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.bad, ['Qxf7']);
});

test('numbered references must match the game history', () => {
  const history = [{ label: '1.e4', san: 'e4', num: 1, color: 'w' }, { label: '1...e5', san: 'e5', num: 1, color: 'b' }];
  assert.equal(verifyText('Your 1.e4 was fine.', { history }).ok, true);
  assert.equal(verifyText('Your 2.e4 was fine.', { history }).ok, false);
  assert.equal(verifyText('After 1...e5 we are equal.', { history }).ok, true);
});

test('references to earlier games are accepted only as played', () => {
  const game = { moves: [{ label: '3.Nf3', san: 'Nf3', ply: 5 }, { label: '3...Bh3', san: 'Bh3', ply: 6 }, { label: '4.Qd2', san: 'Qd2', ply: 7 }] };
  // the stored text names gxh3, but nobody played it: mentioning a move is not playing it
  const past = pastRefs(playedRefs([game]), 'game 1 (2026-12-10), 3...Bh3: left the bishop on h3 en prise; best reply gxh3 wins it');
  assert.equal(verifyText('Same as 3...Bh3 last time.', { past }).ok, true);
  assert.equal(verifyText('Same as 3... Bh3 last time.', { past }).ok, true);
  assert.equal(verifyText('Same as 4...Bh3 last time.', { past }).ok, false);
  assert.equal(verifyText('Same as 3.Bh3 last time.', { past }).ok, false);
  assert.equal(verifyText('Same as 3...Bh3 against gxh3 last time.', { past }).ok, false);
  // compact records (stateless) carry only the human's moves
  const compact = { moves: [], humanMoves: [{ label: '3...Bh3', san: 'Bh3', ply: 6 }] };
  const p2 = pastRefs(playedRefs([compact]), '');
  assert.equal(verifyText('Same as 3...Bh3 last time.', { past: p2 }).ok, true);
  assert.equal(verifyText('Same as Qd2 last time.', { past: p2 }).ok, false);
});

test('earlier-game evidence never names a move nobody played', () => {
  const t = { tag: 'hung_piece', detail: '16.Qd1 left the queen on d1 en prise; best reply Rxd1 wins it' };
  const hm = { ply: 31, label: '16.Qd1', san: 'Qd1' };
  const full = [{ ply: 31, label: '16.Qd1', san: 'Qd1', uci: 'd2d1' }, { ply: 32, label: '16...Ra8', san: 'Ra8', uci: 'a1a8' }];
  assert.equal(outcomeDetail(t, hm, full, playedRefs([{ moves: full }])), '16.Qd1 left the queen on d1 en prise; I did not take it (I played 16...Ra8)');
  // compact record: the reply is unknown, so it is not named
  const compact = { moves: [], humanMoves: [hm] };
  const d = outcomeDetail(t, hm, [], playedRefs([compact]));
  assert.equal(d, '16.Qd1 left the queen on d1 en prise (my reply is not on record)');
  assert.doesNotMatch(outcomeDetail({ tag: 'missed_tactic', detail: 'Missed Nxe5 (2.3) — played 14.Bd3 instead' }, { ply: 27, label: '14.Bd3', san: 'Bd3' }, [], playedRefs([{ moves: [], humanMoves: [{ ply: 27, label: '14.Bd3', san: 'Bd3' }] }])), /Nxe5/);
  // the current move (no played set) still names the engine's reply, which the verifier has as a line
  assert.match(outcomeDetail(t, hm, []), /best reply Rxd1 would win it/);
});

test('sentence splitting keeps move numbers and whitespace intact', () => {
  assert.deepEqual(splitSentences('After 12...Rd8 I am fine. You are not.'), ['After 12...Rd8 I am fine.', 'You are not.']);
  const { ready, rest } = takeSentences('b6, freeing a6. That c4 ');
  assert.deepEqual(ready, ['b6, freeing a6.']);
  assert.equal(rest, 'That c4 ');
});

test('classification: win-chance based, with a material floor in decided positions', () => {
  assert.equal(classifyMove({ bestCp: 20, playedCp: -280, isBest: false }).classification, 'blunder');
  assert.equal(classifyMove({ bestCp: -600, playedCp: -888, isBest: false }).classification, 'mistake');
  assert.equal(classifyMove({ bestCp: 1200, playedCp: 900, isBest: false }).classification, 'okay');
  assert.equal(classifyMove({ bestCp: 584, playedCp: 584, isBest: true, secondCp: 217 }).classification, 'great');
});

test('prediction matching uses the record made before the move', () => {
  const intent = { predictions: { likely: [{ move: 'bxc3' }], hope: [{ move: 'g4' }], worry: [{ move: 'bxc3' }, { move: 'Qd2' }] }, engineExpectedReply: 'bxc3' };
  assert.equal(matchPrediction(intent, 'bxc3').status, 'expected');
  assert.equal(matchPrediction(intent, 'Qd2').status, 'concerned');
  assert.equal(matchPrediction(intent, 'g4').status, 'hoped');
  assert.equal(matchPrediction(intent, 'h3').status, 'surprise');
});

test('motifs: a knight fork is detected', () => {
  const info = analyzeMove('r3kbnr/pp3ppp/2n1b3/1N6/8/8/PPP2PPP/R1B1KBNR w KQkq - 0 1', 'Nc7+');
  assert.ok(info.tags.includes('check'));
  assert.ok(info.tags.includes('fork'), `tags: ${info.tags}`);
});

test('features: a piece left en prise is reported', () => {
  // 1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6 4.d4 exd4 5.Nbd2 Bc5 6.Ba6: bishop on a6 attacked by the b7 pawn
  const f = computeFeatures('r1bqk2r/pppp1ppp/B1n2n2/2b5/3pP3/5N2/PPPN1PPP/R1BQK2R b KQkq - 3 6');
  assert.ok(f.tactics.hanging.w.some((h) => h.square === 'a6'), JSON.stringify(f.tactics.hanging.w));
});
