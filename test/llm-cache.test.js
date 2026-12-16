// Prompt caching per provider: the static system prompt (persona + task, ~1-2k tokens, above Opus 5.5's 512-token
// minimum) is one cache breakpoint; the game log at the head of the user prompt (one block per ply) is the second.
// The per-move part after the log is never marked, so it is not written to the cache.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildParams } from '../server/llm/anthropic.js';
import { systemContent, userContent } from '../server/llm/openai.js';
import { userBlocks } from '../server/llm/blocks.js';
import { gameLogBlocks, objectivesText } from '../server/prompts.js';
import { SYSTEM, DELIBERATION_SCHEMA } from '../server/persona.js';
import { fastModelFor } from '../server/llm/index.js';

test('Anthropic API: system prompt carries the cache breakpoint, the user prompt does not', () => {
  const p = buildParams({ model: 'claude-opus-5-5' }, { system: SYSTEM.deliberate, prompt: 'turn data', schema: DELIBERATION_SCHEMA, effort: 'low' });
  assert.deepEqual(p.system[0].cache_control, { type: 'ephemeral' });
  assert.equal(typeof p.messages[0].content, 'string');
  assert.ok(SYSTEM.deliberate.length / 4 > 512, 'long enough to be cached');
  assert.ok(SYSTEM.react.length / 4 > 512, 'reaction system prompt long enough to be cached');
});

test('OpenRouter: Anthropic models get an explicit breakpoint on the system prompt; other endpoints get plain text', () => {
  const c = systemContent({ provider: 'openrouter', model: 'anthropic/claude-opus-5.5' }, 'SYS');
  assert.deepEqual(c, [{ type: 'text', text: 'SYS', cache_control: { type: 'ephemeral' } }]);
  assert.equal(systemContent({ provider: 'openrouter', model: 'openai/gpt-x' }, 'SYS'), 'SYS');
  assert.equal(systemContent({ provider: 'openai', model: 'anthropic/claude-opus-5.5' }, 'SYS'), 'SYS');
});

test('fast model: the main model by default; an explicit choice always wins', () => {
  assert.equal(fastModelFor({ model: 'claude-opus-5-5', fastModel: '' }), 'claude-opus-5-5');
  assert.equal(fastModelFor({ model: 'anthropic/claude-opus-5.5', fastModel: '' }), 'anthropic/claude-opus-5.5');
  assert.equal(fastModelFor({ model: 'claude-opus-5-5', fastModel: 'claude-sonnet-5-5' }), 'claude-sonnet-5-5');
  assert.equal(fastModelFor({ model: 'my-local-model', fastModel: '' }), 'my-local-model');
});

test('OUTPLAYED_FAST_MODEL still sets the fast model', async () => {
  const { execFileSync } = await import('node:child_process');
  const os = await import('node:os');
  const fs = await import('node:fs');
  const dir = fs.mkdtempSync(`${os.tmpdir()}/outplayed-fast-`);
  const out = execFileSync(process.execPath, ['--input-type=module', '-e',
    "const { getSettings } = await import('./server/settings.js'); const { fastModelFor } = await import('./server/llm/index.js'); console.log(fastModelFor(getSettings()));"],
  { env: { ...process.env, OUTPLAYED_DATA_DIR: dir, OUTPLAYED_FAST_MODEL: 'claude-sonnet-5-5', OUTPLAYED_MODEL: 'claude-opus-5-5' }, encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(out.trim(), 'claude-sonnet-5-5');
});

test('the game log is append-only: each turn\'s blocks start with the previous turn\'s blocks', () => {
  const rec = { aiColor: 'b', humanColor: 'w', customStart: false, moves: [], transcript: [] };
  const sans = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6'];
  sans.forEach((san, i) => rec.moves.push({ ply: i + 1, san, label: i % 2 ? `${(i + 1) / 2}...${san}` : `${i / 2 + 1}.${san}`, by: i % 2 ? 'ai' : 'human', color: i % 2 ? 'b' : 'w' }));
  rec.transcript.push({ speaker: 'ai', ply: 0, text: 'Welcome back.' }, { speaker: 'ai', ply: 1, text: 'The king pawn. Brave.' },
    { speaker: 'ai', ply: 2, text: 'Mirror.' }, { speaker: 'system', ply: 2, text: 'lesson' }, { speaker: 'ai', ply: 4, text: 'Knight out.' });
  const t1 = gameLogBlocks(rec, 2), t2 = gameLogBlocks(rec, 4), t3 = gameLogBlocks(rec, 6);
  assert.deepEqual(t2.slice(0, t1.length), t1);
  assert.deepEqual(t3.slice(0, t2.length), t2);
  assert.equal(t3.length - t2.length, 2, 'two blocks a turn, far inside the 20-block lookback');
  assert.match(t1.join(''), /You play Black/);
  assert.match(t1[1], /Before the first move you said: "Welcome back\."/);
  assert.match(t1[2], /^1\.e4 \(them\) — you said: "The king pawn\. Brave\."\n$/);
  assert.ok(!t3.join('').includes('lesson'), 'only Voss\'s own lines');
});

test('Anthropic API and OpenRouter: the last game-log block carries the second breakpoint, the per-move part none', () => {
  const log = ['## THIS GAME\n', '1.e4 (them)\n', '1...e5 (you)\n'];
  const prompt = log.join('') + '## NOW\nper move';
  const p = buildParams({ model: 'claude-opus-5-5' }, { system: SYSTEM.react, prompt, cachePrefix: log });
  const c = p.messages[0].content;
  assert.equal(c.length, 4);
  assert.deepEqual(c[2].cache_control, { type: 'ephemeral' });
  assert.ok(!c[0].cache_control && !c[1].cache_control && !c[3].cache_control);
  assert.equal(c.map((b) => b.text).join(''), prompt, 'the model sees the same text');
  assert.deepEqual(userContent({ provider: 'openrouter', model: 'anthropic/claude-opus-5.5' }, prompt, log), c);
  assert.equal(userContent({ provider: 'openai', model: 'gpt-x' }, prompt, log), prompt);
  // a prefix that does not match the prompt is ignored
  assert.equal(userBlocks('other text', log), null);
  assert.equal(typeof buildParams({ model: 'm' }, { system: 'S', prompt: 'x' }).messages[0].content, 'string');
});

// Arbiter (6f28db3): the deliberation's per-move part grew. What is fixed for the game is read from the cache: the
// trash-talk level in the game log's head, and the strength note and record instructions in the system prompt.
test('per-game constants are in the cached part; objectives list only their latest moves', () => {
  const rec = { aiColor: 'b', humanColor: 'w', trash: 3, customStart: false, moves: [], transcript: [] };
  assert.match(gameLogBlocks(rec, 0)[0], /Trash-talk intensity: 3/);
  const o = { id: 'O1', status: 'active', createdLabel: '3...Nf6', text: 'Pile up on d5', history: [], linkedMoves: ['3...Nf6', '4...Be7', '5...O-O', '6...c6', '7...Re8', '8...Nbd7'] };
  const full = objectivesText({ objectives: [o] }), short = objectivesText({ objectives: [o] }, { recentMoves: 4 });
  assert.match(full, /3\.\.\.Nf6, 4\.\.\.Be7, 5\.\.\.O-O, 6\.\.\.c6, 7\.\.\.Re8, 8\.\.\.Nbd7\./);
  assert.match(short, /since 3\.\.\.Nf6\]: Pile up on d5\. Moves that served it: 5\.\.\.O-O, 6\.\.\.c6, 7\.\.\.Re8, 8\.\.\.Nbd7 \(and 2 earlier\)\./);
});
