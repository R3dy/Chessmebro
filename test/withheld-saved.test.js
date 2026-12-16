// A line whose every sentence was withheld (reaction, intro, answer, move commentary) is saved with its verification,
// so the receipts' withheld count survives a reload. It has no text, so it is never shown or quoted in a prompt.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Chess } from 'chess.js';

process.env.OUTPLAYED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-withheld-'));
const { Game, deps } = await import('../server/game.js');
const { loadGame } = await import('../server/store.js');
const { gameLogBlocks } = await import('../server/prompts.js');
const real = { ...deps };
after(() => { Object.assign(deps, real); fs.rmSync(process.env.OUTPLAYED_DATA_DIR, { recursive: true, force: true }); });

const START = new Chess().fen();
const ctx = (voss) => ({ fens: [START], lines: [], history: [], past: null, voss });

test('a fully withheld line is saved with its verification and survives a reload', async () => {
  const g = Game.create({ humanColor: 'w', trash: 2 });
  deps.llmStream = async (role, opts, { onText }) => { const text = "I'm already a whole queen up. Qxh7 is mate."; onText(text + ' '); return { text, meta: {} }; };
  const events = [];
  const res = await g.speak({ kind: 'intro', system: 's', prompt: 'p', ply: 0, emit: (e) => events.push(e), verifyCtx: ctx(g.rec.aiColor) });
  assert.equal(res.text, '');
  assert.ok(res.entry, 'the withheld line was saved');
  assert.equal(res.entry.withheld, true);
  assert.equal(res.entry.verification.removed.length, 2);
  assert.ok(!events.some((e) => e.type === 'speech_part'), 'nothing was shown');
  g.save();
  const back = loadGame(g.rec.id);
  const saved = back.transcript.find((t) => t.id === res.entry.id);
  assert.equal(saved.text, '');
  assert.equal(saved.verification.removed.length, 2);
  // never quoted back to Voss as something he said
  assert.doesNotMatch(gameLogBlocks(back, 0).join('\n'), /queen up|Qxh7/);
});

test('a line with nothing withheld and nothing said saves nothing', async () => {
  const g = Game.create({ humanColor: 'w', trash: 2 });
  deps.llmStream = async () => ({ text: '', meta: {} });
  const res = await g.speak({ kind: 'reaction', system: 's', prompt: 'p', ply: 0, emit: () => {}, verifyCtx: ctx(g.rec.aiColor) });
  assert.equal(res.entry, null);
  assert.equal(g.rec.transcript.length, 0);
});

test('a fully scrubbed review line is saved as withheld too', () => {
  const g = Game.create({ humanColor: 'w', trash: 2 });
  const events = [];
  const e = g.emitLine({ kind: 'review', text: '', ply: 0, emit: (x) => events.push(x), verification: { checks: [], removed: [{ sentence: 'x', bad: ['Qh5'] }] } });
  assert.equal(e, null);
  assert.equal(g.rec.transcript.length, 1);
  assert.equal(g.rec.transcript[0].withheld, true);
  assert.deepEqual(events.map((x) => x.type), ['speech_end']);
});

test('the client turns a saved withheld line into a hidden receipt, not a bubble', () => {
  const src = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  assert.match(src, /t\.speaker === 'ai' && !t\.text\) \{ if \(t\.verification\?\.removed\?\.length\) addHiddenReceipt\(t\.id, t\.kind, t\.ply, t\.verification\)/);
});
