// Prompt caching per provider: the static system prompt (persona + task, ~1-2k tokens, above Opus 5.5's 512-token
// minimum) is the cache breakpoint; the per-turn prompt is never marked, so it is not written to the cache.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildParams } from '../server/llm/anthropic.js';
import { systemContent } from '../server/llm/openai.js';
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
