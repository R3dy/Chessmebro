// Cold start (Arbiter, 35ad6ba): a 7.2 s cold intro held up the player's first move. The intro must never block the
// player's first move or Voss's first move. The intro here is a scripted 6 s stream; the engines are real.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.OUTPLAYED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-intro-'));
const { Game, deps } = await import('../server/game.js');
const { engines, warmEngines } = await import('../server/engine.js');
const real = { ...deps };

const INTRO_MS = 6000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
before(async () => {
  await warmEngines();
  deps.llmPrepare = () => null;
  // no deliberation: Voss plays the engine fallback at once
  deps.llmJson = async () => { await sleep(10); throw new Error('scripted: no deliberation'); };
  deps.llmStream = async (role, { kind }, { onText }) => {
    if (kind === 'intro') await sleep(INTRO_MS);
    const text = kind === 'intro' ? 'Welcome back. Same table, same result.' : 'Noted.';
    onText?.(text + ' ');
    return { text, meta: { kind } };
  };
});
after(() => {
  Object.assign(deps, real);
  for (const e of Object.values(engines)) e.proc?.kill?.();
  fs.rmSync(process.env.OUTPLAYED_DATA_DIR, { recursive: true, force: true });
  setTimeout(() => process.exit(0), 50).unref();
});

function recorder() {
  const t0 = Date.now();
  const events = [];
  return { t0, events, emit: (ev) => events.push({ type: ev.type, kind: ev.kind, by: ev.by, at: Date.now() - t0 }) };
}

test('player moves first: ready at once, and the first move is played while the intro is still talking', async () => {
  const g = Game.create({ humanColor: 'w', trash: 2 });
  const rec = recorder();
  let readyAt = null;
  const started = g.start(rec.emit, { onReady: () => { readyAt = Date.now() - rec.t0; } });
  await sleep(50);
  assert.ok(readyAt != null && readyAt < 500, `ready after ${readyAt} ms`);
  const t = Date.now();
  await g.humanMove({ from: 'e2', to: 'e4' }, rec.emit);
  const moveDone = Date.now() - rec.t0;
  const introEnd = () => rec.events.find((e) => e.type === 'speech_end' && e.kind === 'intro');
  assert.equal(introEnd(), undefined, 'the player\'s move and Voss\'s reply finished before the intro');
  assert.ok(rec.events.some((e) => e.type === 'move' && e.by === 'ai'), 'Voss replied');
  assert.ok(moveDone < INTRO_MS, `move turn took ${Date.now() - t} ms, done at ${moveDone} ms`);
  await started;
  assert.ok(introEnd(), 'the intro still finished');
  g.shutdown();
});

test('Voss moves first: his move and ready do not wait for the intro', async () => {
  const g = Game.create({ humanColor: 'b', trash: 2 });
  const rec = recorder();
  let readyAt = null;
  const started = g.start(rec.emit, { onReady: () => { readyAt = Date.now() - rec.t0; } });
  while (readyAt == null && Date.now() - rec.t0 < INTRO_MS + 2000) await sleep(20);
  const aiMove = rec.events.find((e) => e.type === 'move' && e.by === 'ai');
  assert.ok(aiMove && aiMove.at < INTRO_MS, `Voss's first move at ${aiMove?.at} ms`);
  assert.ok(readyAt != null && readyAt < INTRO_MS, `ready at ${readyAt} ms`);
  assert.equal(rec.events.find((e) => e.type === 'speech_end' && e.kind === 'intro'), undefined, 'intro still running at ready');
  await started;
  g.shutdown();
});
