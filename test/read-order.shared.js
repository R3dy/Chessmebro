// Issue #16: the engine half of the player's Read (his threat, what he fears) must reach the browser right after
// Voss's move, before his LLM decision record unlocks the board, not after his commentary.
// The LLM is replaced by a scripted stream with realistic gaps; the engines are real.
// Shared by read-order.test.js (local server) and read-order-stateless.test.js (Vercel mode); each sets the
// environment before this module loads the server.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.OUTPLAYED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-read-'));
const { Game, deps } = await import('../server/game.js');
const { engines, warmEngines } = await import('../server/engine.js');
const { STATELESS, runWithContext } = await import('../server/runtime.js');
const realLlm = deps.llmJson;

before(() => warmEngines());
after(() => {
  deps.llmJson = realLlm;
  for (const e of Object.values(engines)) e.proc?.kill?.();
  fs.rmSync(process.env.OUTPLAYED_DATA_DIR, { recursive: true, force: true });
  setTimeout(() => process.exit(0), 50).unref();
});

// Stateless: every game action runs inside a request context that holds the record.
const inRequest = (fn) => (STATELESS ? runWithContext({ games: new Map(), saved: new Set(), settings: null }, fn) : fn());
const mode = STATELESS ? 'stateless' : 'local';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A deliberation that names its move at once, takes `recordDelay` ms to reach the plan, then streams commentary.
function scriptedLlm({ recordDelay, commentaryDelay = 300 }) {
  return async (role, { prompt }, { onPartial }) => {
    const move = prompt.match(/^\d+\. (\S+) \| eval [^|]+\| PLAYABLE/m)[1];
    const head = `{"assessment":{"summary":"open game"},"candidates":[],"chosen_move":"${move}",`;
    const plan = '"objectives":[{"id":"new","text":"control the centre","status":"new"}],'
      + '"predictions":{"likely":[],"hope":[],"worry":[],"developing":[],"invalidated_if":["you take the centre first"]},';
    const tail = '"lesson":{"teach":false},"commentary":"Your move."}';
    let acc = '';
    const send = (t) => { acc += t; onPartial?.(acc); };
    await sleep(50);
    send(head);
    await sleep(recordDelay);
    send(plan);
    send('"lesson":{"teach":false},"commentary":"');
    await sleep(commentaryDelay);
    send('Your move."}');
    return { data: JSON.parse(head + plan + tail), meta: { provider: 'scripted' } };
  };
}

function recorder() {
  const t0 = Date.now();
  const events = [];
  const emit = (ev) => events.push({ ...ev, at: Date.now() - t0 });
  const first = (pred) => events.findIndex(pred);
  return { events, emit, first };
}

test(`${mode}: the threat and the fear arrive within 1 s of his move and before his plan unlocks the board`, { timeout: 60_000 }, async () => {
  deps.llmJson = scriptedLlm({ recordDelay: 2500 });
  const { g, events, first } = await inRequest(async () => {
    const g = Game.create({ humanColor: 'b', strength: 'engine' });
    const { events, emit, first } = recorder();
    await g.aiTurn(emit);
    return { g, events, first };
  });

  const iMove = first((e) => e.type === 'move' && e.by === 'ai');
  const iThreat = first((e) => e.type === 'threat');
  const iFear = first((e) => e.type === 'fear');
  const iDecision = first((e) => e.type === 'decision');
  assert.ok(iMove >= 0 && iThreat >= 0 && iFear >= 0 && iDecision >= 0, events.map((e) => e.type).join(','));
  assert.equal(events[iMove].intentPending, true);
  if (process.env.READ_ORDER_DEBUG) console.log(events.filter((e) => e.type !== 'speech_part').map((e) => `${e.at}ms ${e.type}`).join('\n'));
  const move = events[iMove];
  assert.ok(iMove < iThreat && iThreat < iDecision, 'threat after his move, before the decision record');
  assert.ok(iMove < iFear && iFear < iDecision, 'fear after his move, before the decision record');
  assert.ok(events[iThreat].at - move.at < 1000, `threat ${events[iThreat].at - move.at} ms after his move`);
  assert.ok(events[iFear].at - move.at < 1000, `fear ${events[iFear].at - move.at} ms after his move`);

  // engine-honest: the threat is the null-move probe of the position on the board, the fear the engine's best reply
  const { threat } = events[iThreat];
  const { fear } = events[iFear];
  assert.equal(threat.ply, move.ply);
  assert.equal(typeof threat.sentence, 'string');
  assert.equal(fear.source, 'engine');
  assert.equal(fear.engine.best, true);
  assert.ok(g.chess.moves().includes(fear.move), `${fear.move} is a legal reply`);

  // the record carries the same threat; the audit reused the early search and filled the empty worry with it
  const d = g.rec.decisions.at(-1);
  assert.deepEqual(d.threat, threat);
  assert.equal(g.rec.aiThreats.length, 1);
  assert.ok(d.intent.predictionCheck);
  assert.equal(d.intent.predictions.worry[0].move, fear.move);
  assert.equal(events.filter((e) => e.type === 'threat').length, 1);
});

test(`${mode}: when the LLM fails, the fallback move still gets an engine Read`, { timeout: 60_000 }, async () => {
  deps.llmJson = async () => { await sleep(20); throw new Error('provider down'); };
  const { g, events } = await inRequest(async () => {
    const g = Game.create({ humanColor: 'b', strength: 'engine' });
    const { events, emit } = recorder();
    await g.aiTurn(emit);
    return { g, events };
  });
  assert.ok(events.some((e) => e.type === 'threat'));
  const d = g.rec.decisions.at(-1);
  assert.ok(d.threat, 'threat stored on the record before the turn ends');
  assert.equal(d.intent.predictions.worry[0].source, 'engine');
});
