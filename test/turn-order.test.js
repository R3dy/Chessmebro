// Turn latency: the deliberation record streams move-first. Voss's move must reach the board as soon as
// chosen_move arrives (or at once when the engine leaves only one playable move), and his plan must be saved,
// unchangeable, before the explanation that follows it. The LLM is a scripted stream; the engines are real.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.OUTPLAYED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-turn-'));
const { Game, deps, recordCut, validRecordPrefix } = await import('../server/game.js');
const { engines, warmEngines } = await import('../server/engine.js');
const { DELIBERATION_SCHEMA } = await import('../server/persona.js');
const realLlm = deps.llmJson;

before(() => warmEngines());
after(() => {
  deps.llmJson = realLlm;
  for (const e of Object.values(engines)) e.proc?.kill?.();
  fs.rmSync(process.env.OUTPLAYED_DATA_DIR, { recursive: true, force: true });
  setTimeout(() => process.exit(0), 50).unref();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function recorder() {
  const t0 = Date.now();
  const events = [];
  return { events, emit: (ev) => events.push({ ...structuredClone(ev), at: Date.now() - t0 }), first: (pred) => events.find(pred) };
}
const firstPlayable = (prompt) => prompt.match(/^\d+\. (\S+) \| eval [^|]+\| PLAYABLE/m)[1];

test('schema order: the move, then the plan, then speech and the lesson; no after-the-fact explanation fields', () => {
  const keys = Object.keys(DELIBERATION_SCHEMA.properties);
  assert.deepEqual(keys, ['chosen_move', 'rationale', 'objectives', 'predictions', 'commentary', 'lesson']);
});

test('recordCut finds the end of the plan only once predictions are complete', () => {
  const plan = '{"chosen_move":"e5","rationale":"centre","objectives":[{"id":"new","text":"hold e5","status":"new"}],'
    + '"predictions":{"likely":[{"move":"Nf3","why":"develops"}],"hope":[],"worry":[],"developing":[],"invalidated_if":["d4 lands"]}';
  assert.equal(recordCut(plan), -1, 'no field after predictions yet');
  assert.equal(recordCut(plan.slice(0, 120)), -1);
  const acc = `${plan},"commentary":"Here we go`;
  const k = recordCut(acc);
  assert.ok(k > 0);
  const dd = JSON.parse(acc.slice(0, k).replace(/,\s*$/, '') + '}');
  assert.ok(validRecordPrefix(dd));
  assert.equal(dd.predictions.likely[0].move, 'Nf3');
  // old order (assessment first, lesson after predictions) still works
  const old = `{"assessment":{"x":"y"},"candidates":[],${plan.slice(1)},"lesson":{"teach":false}`;
  assert.ok(validRecordPrefix(JSON.parse(old.slice(0, recordCut(old)).replace(/,\s*$/, '') + '}')));
  // a prefix without the whole plan is never valid
  assert.equal(validRecordPrefix({ chosen_move: 'e5', objectives: [] }), false);
});

// A move-first stream: chosen_move at once, the plan after `planDelay`, then commentary, then the explanation.
// The final record returned at the end tries to change the plan and the move; neither may change.
function moveFirstLlm({ planDelay = 1500, explainDelay = 1500, log = {} } = {}) {
  return async (role, { prompt }, { onPartial }) => {
    const move = firstPlayable(prompt);
    log.prompt = prompt;
    const head = `{"chosen_move":"${move}","rationale":"take the centre",`;
    const plan = '"objectives":[{"id":"new","text":"control the centre","status":"new","note":"start","served_by_this_move":true}],'
      + '"predictions":{"likely":[{"move":"e5","why":"symmetry"}],"hope":[],"worry":[],"developing":[],"invalidated_if":["they strike first"]},';
    const speech = '"commentary":"Your move.","lesson":{"teach":false,"category":"none","concept":"","takeaway":""},';
    const explain = '"assessment":{"what_changed":"opening"},"key_characteristics":["open centre"],"candidates":[{"move":"' + move + '","strategic":"centre","tactical":"none"}]}';
    let acc = '';
    const send = (t) => { acc += t; onPartial?.(acc); };
    await sleep(100);
    send(head);
    log.headAt = Date.now();
    await sleep(planDelay);
    send(plan);
    log.planAt = Date.now();
    send(speech);
    await sleep(explainDelay);
    send(explain);
    const data = JSON.parse(head + plan + speech + explain);
    // a rewrite attempt in the final record: different move and different predictions
    data.chosen_move = 'a3';
    data.predictions.likely = [{ move: 'h5', why: 'rewritten' }];
    return { data, meta: { provider: 'scripted' } };
  };
}

test('the move is on the board when chosen_move streams, the plan is saved before the explanation, and neither is rewritten', { timeout: 60_000 }, async () => {
  const log = {};
  deps.llmJson = moveFirstLlm({ log });
  // Engine strength from the start position: several playable moves, so the LLM's streamed choice decides.
  const g = Game.create({ humanColor: 'b', strength: 'engine' });
  const { events, emit, first } = recorder();
  const t0 = Date.now();
  await g.aiTurn(emit);
  const move = first((e) => e.type === 'move' && e.by === 'ai');
  const decision = first((e) => e.type === 'decision');
  assert.ok(move && decision);
  const playable = g.rec.decisions[0].candidates.filter((c) => c.playable);
  if (playable.length > 1) {
    assert.equal(g.rec.latency?.at?.(-1)?.moveRevealedBy ?? 'stream', 'stream');
    assert.ok(move.at + t0 - log.headAt < 500, 'move revealed right after chosen_move streamed');
    assert.ok(move.at + t0 < log.planAt, 'move before the plan arrived');
  }
  assert.ok(decision.at + t0 >= log.planAt - 5, 'decision recorded after the plan');
  assert.ok(decision.at + t0 < log.planAt + 1000, 'decision recorded before the explanation finished');
  assert.equal(decision.decision.assessment, null, 'the explanation was not there yet when the plan was saved');

  const d = g.rec.decisions[0];
  assert.equal(d.san, move.san, 'the move on the board is the recorded move');
  assert.equal(g.rec.moves.at(-1).san, move.san);
  assert.equal(d.intent.predictions.likely[0].move, 'e5', 'predictions are the ones saved while streaming');
  assert.ok(d.issues.some((x) => /final record differs|record named|not an engine-verified candidate/.test(x)), 'the attempted move rewrite is logged');
  // the explanation is filled in afterwards
  assert.equal(d.assessment.what_changed, 'opening');
  assert.deepEqual(d.keyCharacteristics, ['open centre']);
  assert.equal(d.complete, true);
  assert.equal(g.rec.objectives.length, 1);
});

test('a single playable candidate goes on the board before the LLM writes anything', { timeout: 60_000 }, async () => {
  const log = {};
  deps.llmJson = moveFirstLlm({ log, planDelay: 800, explainDelay: 200 });
  // White to move can take a free queen: Rxd5 is the only playable move at engine strength.
  const fen = '7k/8/8/3q4/8/8/8/3RK3 w - - 0 1';
  const g = Game.create({ humanColor: 'b', strength: 'engine', fen });
  const { emit, first } = recorder();
  const t0 = Date.now();
  await g.aiTurn(emit);
  const move = first((e) => e.type === 'move' && e.by === 'ai');
  const d = g.rec.decisions[0];
  assert.equal(d.candidates.filter((c) => c.playable).length, 1);
  assert.equal(move.san, 'Rxd5');
  assert.ok(move.at + t0 < log.headAt, 'move revealed before the stream named it');
  assert.match(log.prompt, /Only one candidate is playable this turn, so your move is Rxd5/);
  assert.equal(d.san, 'Rxd5');
  assert.equal(d.intent.predictions.likely.length, 0, 'e5 is not a legal reply here, so it was dropped');
  assert.ok(d.issues.some((x) => /dropped likely prediction "e5"/.test(x)));
});

test('a record that breaks after its plan streamed keeps the move, the plan and the spoken commentary', { timeout: 60_000 }, async () => {
  deps.llmJson = async (role, { prompt }, { onPartial }) => {
    const move = firstPlayable(prompt);
    const acc = `{"chosen_move":"${move}","rationale":"centre","objectives":[{"id":"new","text":"hold the centre","status":"new","note":"","served_by_this_move":true}],`
      + '"predictions":{"likely":[{"move":"e5","why":"mirror"}],"hope":[],"worry":[],"developing":[],"invalidated_if":["d5"]},"commentary":"Centre first. Your turn.","lesson":{"teach":false';
    await sleep(50);
    onPartial(acc);
    await sleep(50);
    throw Object.assign(new Error("Expected ':' after property name in JSON"), { meta: { provider: 'scripted', outputTokens: 400 } });
  };
  const g = Game.create({ humanColor: 'b', strength: 'engine' });
  const { events, emit } = recorder();
  await g.aiTurn(emit);
  const d = g.rec.decisions[0];
  assert.equal(d.intent.predictions.likely[0].move, 'e5', 'plan saved from the stream');
  assert.equal(d.commentary, 'Centre first. Your turn.');
  assert.ok(events.some((e) => e.type === 'speech_part' && e.kind === 'move'));
  assert.ok(d.issues.some((x) => /broke after its plan was saved/.test(x)), d.issues.join(' / '));
  assert.equal(d.llmMeta.outputTokens, 400, 'the call is still accounted for');
});

test('a record that leaves "predictions" unclosed before "commentary" still parses, streamed and final', async () => {
  const { closeBeforeTopKeys } = await import('../server/llm/index.js');
  const broken = '{"chosen_move":"Nxc2","rationale":"wins the queen","objectives":[],"predictions":{"likely":[{"move":"Rxd7","why":"x"}],"hope":[],"worry":[],"developing":[],"invalidated_if":["a"],"commentary":"Thanks, \\"queen\\".","lesson":{"teach":false,"category":"none","concept":"","takeaway":""}}';
  assert.throws(() => JSON.parse(broken));
  const d = JSON.parse(closeBeforeTopKeys(broken));
  assert.equal(d.commentary, 'Thanks, "queen".');
  assert.deepEqual(d.predictions.invalidated_if, ['a']);
  assert.equal(d.lesson.teach, false);
  const ok = '{"a":{"b":[1,{"c":"commentary"}]},"commentary":"x"}';
  assert.equal(closeBeforeTopKeys(ok), ok, 'well-formed text is left alone');
});

test('the plan is saved from the stream even when "predictions" is left unclosed', { timeout: 60_000 }, async () => {
  deps.llmJson = async (role, { prompt }, { onPartial }) => {
    const move = firstPlayable(prompt);
    const text = `{"chosen_move":"${move}","rationale":"centre","objectives":[{"id":"new","text":"hold the centre","status":"new","note":"","served_by_this_move":true}],`
      + '"predictions":{"likely":[{"move":"e5","why":"symmetry"}],"hope":[],"worry":[],"developing":[],"invalidated_if":["x"],'
      + '"commentary":"Fine.","lesson":{"teach":false,"category":"none","concept":"","takeaway":""}}';
    for (let i = 20; i <= text.length; i += 20) onPartial?.(text.slice(0, i));
    onPartial?.(text);
    throw Object.assign(new Error('Model JSON broke'), { meta: { provider: 'scripted' } });
  };
  const g = Game.create({ humanColor: 'b', strength: 'engine' });
  const { emit } = recorder();
  const res = await g.aiTurn(emit);
  assert.equal(res.lat.recordedBy, 'stream');
  const d = g.rec.decisions[0];
  assert.deepEqual(d.intent.predictions.likely.map((x) => x.move), ['e5']);
  assert.equal(g.rec.objectives[0].text, 'hold the centre');
});
