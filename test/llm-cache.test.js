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

test('fast model: Sonnet 5.5 by default when the main model is Opus 5.5; an explicit choice always wins', () => {
  assert.equal(fastModelFor({ model: 'claude-opus-5-5', fastModel: '' }), 'claude-sonnet-5-5');
  assert.equal(fastModelFor({ model: 'anthropic/claude-opus-5.5', fastModel: '' }), 'anthropic/claude-sonnet-5.5');
  assert.equal(fastModelFor({ model: 'claude-opus-5-5', fastModel: 'claude-opus-5-5' }), 'claude-opus-5-5');
  assert.equal(fastModelFor({ model: 'my-local-model', fastModel: '' }), 'my-local-model');
});
