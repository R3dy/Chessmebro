// Issue #61: the Effort setting reaches every provider, and spoken lines that need no planning run with reasoning off
// at "low". Request shapes are checked against a local mock endpoint; nothing here calls a paid API.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

process.env.OUTPLAYED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-effort-'));
delete process.env.OUTPLAYED_STATELESS;
const { effortFor, reasoningOptions, anthropicEffort } = await import('../server/llm/effort.js');
const { buildParams } = await import('../server/llm/anthropic.js');
const openai = await import('../server/llm/openai.js');
const { saveSettings } = await import('../server/settings.js');
const { llmStream, llmJson } = await import('../server/llm/index.js');
const { Game, deps } = await import('../server/game.js');
const { reactionWordBudget, countWords } = await import('../server/prompts.js');
const real = { ...deps };

// A mock /chat/completions endpoint: records each body; `reject(body)` returns an error text to answer 400 with.
let bodies = [], reject = () => null;
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const body = JSON.parse(raw);
    bodies.push(body);
    const err = reject(body);
    if (err) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: err } })); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const text = body.response_format ? '{"ok":true}' : 'Fine move.';
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 7, completion_tokens_details: { reasoning_tokens: 3 } } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const endpoint = `http://127.0.0.1:${server.address().port}/api/v1`;
after(() => { Object.assign(deps, real); server.close(); fs.rmSync(process.env.OUTPLAYED_DATA_DIR, { recursive: true, force: true }); });

test('spoken lines that need no planning run with reasoning off at low effort; everything else keeps the setting', () => {
  for (const k of ['reaction', 'intro', 'gameover', 'resign']) assert.equal(effortFor(k, 'low'), 'none', k);
  for (const k of ['deliberation', 'review', 'answer', undefined]) assert.equal(effortFor(k, 'low'), 'low', String(k));
  assert.equal(effortFor('reaction', 'medium'), 'medium', 'a higher setting is the player\'s choice');
  assert.equal(effortFor('reaction', 'auto'), 'auto');
});

test('OpenRouter request fields: OpenRouter\'s reasoning parameter, mapped per model', () => {
  const or = (model) => ({ provider: 'openrouter', model });
  // Claude takes effort low..max; "none" is rejected, so off is enabled:false where thinking can be disabled
  assert.deepEqual(reasoningOptions(or('anthropic/claude-haiku-5.5'), 'low'), [{ reasoning: { effort: 'low' } }, {}]);
  assert.deepEqual(reasoningOptions(or('anthropic/claude-haiku-5.5'), 'none'), [{ reasoning: { enabled: false } }, { reasoning: { effort: 'low' } }, {}]);
  // Opus 5.5 and Sonnet 5.5 cannot turn thinking off: the lowest effort instead
  assert.deepEqual(reasoningOptions(or('anthropic/claude-sonnet-5.5'), 'none'), [{ reasoning: { effort: 'low' } }, {}]);
  assert.deepEqual(reasoningOptions(or('anthropic/claude-opus-5.5'), 'none'), [{ reasoning: { effort: 'low' } }, {}]);
  assert.deepEqual(reasoningOptions(or('anthropic/claude-opus-5.5'), 'max'), [{ reasoning: { effort: 'max' } }, {}]);
  // other OpenRouter models: OpenAI-style effort, with none -> minimal -> nothing
  assert.deepEqual(reasoningOptions(or('openai/gpt-x'), 'none'), [{ reasoning: { effort: 'none' } }, { reasoning: { effort: 'minimal' } }, {}]);
  // a plain OpenAI-compatible endpoint: reasoning_effort
  assert.deepEqual(reasoningOptions({ provider: 'openai', model: 'gpt-x' }, 'high'), [{ reasoning_effort: 'high' }, {}]);
  assert.deepEqual(reasoningOptions({ provider: 'openai', model: 'gpt-x' }, 'max'), [{ reasoning_effort: 'xhigh' }, {}]);
  assert.deepEqual(reasoningOptions({ provider: 'openai', model: 'gpt-x' }, 'none'), [{ reasoning_effort: 'minimal' }, {}]);
  // auto: the provider's default, nothing sent
  assert.deepEqual(reasoningOptions(or('anthropic/claude-haiku-5.5'), 'auto'), [{}]);
});

test('Anthropic API: effort in output_config, thinking off only where the model allows it', () => {
  const p = (model, effort) => buildParams({ model }, { system: 'S', prompt: 'P', effort });
  assert.deepEqual(p('claude-opus-5-5', 'low').output_config, { effort: 'low' });
  assert.equal(p('claude-opus-5-5', 'low').thinking, undefined);
  assert.deepEqual(p('claude-opus-5-5', 'none').output_config, { effort: 'low' });
  assert.equal(p('claude-opus-5-5', 'none').thinking, undefined, 'Opus 5.5 rejects disabled thinking');
  assert.deepEqual(p('claude-haiku-5-5', 'none').thinking, { type: 'disabled' });
  assert.deepEqual(p('claude-sonnet-5-5', 'none').thinking, { type: 'between_tools' });
  assert.equal(p('claude-opus-5-5', 'auto').output_config, undefined);
  assert.deepEqual(anthropicEffort('claude-fable-5-2', 'none'), { effort: 'low' });
});

test('OpenAI-compatible provider sends the reasoning fields and records reasoning tokens', async () => {
  bodies = []; reject = () => null; openai.resetReasoningRejected();
  const cfg = { provider: 'openrouter', endpoint, apiKey: 'k', model: 'anthropic/claude-haiku-5.5' };
  const r = await openai.complete(cfg, { system: 'S', prompt: 'P', effort: 'none' });
  assert.deepEqual(bodies[0].reasoning, { enabled: false });
  assert.equal(r.meta.reasoningTokens, 3);
  assert.deepEqual(r.meta.reasoning, { enabled: false });
  await openai.complete(cfg, { system: 'S', prompt: 'P', effort: 'low' });
  assert.deepEqual(bodies[1].reasoning, { effort: 'low' });
  await openai.complete(cfg, { system: 'S', prompt: 'P', effort: 'auto' });
  assert.equal('reasoning' in bodies[2], false);
});

test('an endpoint that rejects a reasoning field is retried with the next one down, and remembered', async () => {
  bodies = []; openai.resetReasoningRejected();
  reject = (b) => (b.reasoning?.enabled === false ? 'thinking.type: disabled is not supported for this model' : null);
  const cfg = { provider: 'openrouter', endpoint, apiKey: 'k', model: 'anthropic/claude-haiku-5.5' };
  const r = await openai.complete(cfg, { system: 'S', prompt: 'P', effort: 'none' });
  assert.equal(r.text, 'Fine move.');
  assert.deepEqual(bodies.map((b) => b.reasoning), [{ enabled: false }, { effort: 'low' }]);
  await openai.complete(cfg, { system: 'S', prompt: 'P', effort: 'none' });
  assert.deepEqual(bodies[2].reasoning, { effort: 'low' }, 'the rejected field is not sent again');
  // an endpoint that knows no reasoning parameter at all: sent without it
  bodies = []; reject = (b) => (b.reasoning_effort ? 'Unrecognized request argument supplied: reasoning_effort' : null);
  await openai.complete({ provider: 'openai', endpoint, apiKey: 'k', model: 'old-model' }, { system: 'S', prompt: 'P', effort: 'low' });
  assert.deepEqual(bodies.map((b) => b.reasoning_effort), ['low', undefined]);
  // other 400s are not retried
  bodies = []; reject = () => 'context length exceeded';
  await assert.rejects(openai.complete(cfg, { system: 'S', prompt: 'P', effort: 'low' }), /400/);
  assert.equal(bodies.length, 1);
  reject = () => null;
});

test('the settings reach OpenRouter: Effort and Fast effort, by role and kind', async () => {
  bodies = []; openai.resetReasoningRejected();
  saveSettings({ provider: 'openrouter', endpoint, apiKey: 'k', model: 'anthropic/claude-sonnet-5.5', fastModel: 'anthropic/claude-haiku-5.5', effort: 'medium', fastEffort: 'low' });
  await llmStream('fast', { system: 'S', prompt: 'P', kind: 'reaction' });
  await llmStream('fast', { system: 'S', prompt: 'P', kind: 'answer' });
  await llmJson('deep', { system: 'S', prompt: 'P', schema: { type: 'object' }, kind: 'deliberation' });
  assert.deepEqual(bodies.map((b) => [b.model, b.reasoning]), [
    ['anthropic/claude-haiku-5.5', { enabled: false }],
    ['anthropic/claude-haiku-5.5', { effort: 'low' }],
    ['anthropic/claude-sonnet-5.5', { effort: 'medium' }],
  ]);
  saveSettings({ effort: 'low' });
  await llmJson('deep', { system: 'S', prompt: 'P', schema: { type: 'object' }, kind: 'deliberation' });
  await llmStream('deep', { system: 'S', prompt: 'P', kind: 'gameover' });
  assert.deepEqual(bodies.slice(3).map((b) => b.reasoning), [{ effort: 'low' }, { effort: 'low' }], 'Sonnet 5.5 cannot disable thinking');
});

test('reactions are cut at the same word budget on every model', async () => {
  assert.deepEqual([reactionWordBudget('brief'), reactionWordBudget('normal'), reactionWordBudget('major')], [12, 30, 50]);
  const g = Game.create({ humanColor: 'w', trash: 2 });
  // a Sonnet-length reaction: 3 sentences, 46 words
  const long = 'That knight hop is exactly the kind of move I was hoping you would avoid today. '
    + 'It leaves your queen side a little thin and I can already feel the pressure building there. '
    + 'Still, you have time to regroup if you find the right plan quickly.';
  assert.equal(countWords(long), 46);
  deps.llmStream = async (role, opts, { onText }) => { onText(long + ' '); return { text: long, meta: {} }; };
  const ctx = { fens: [g.rec.moves.at(-1)?.fenAfter || 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'], lines: [], history: [], past: null, voss: g.rec.aiColor };
  const events = [];
  const r = await g.speak({ kind: 'reaction', system: 's', prompt: 'p', ply: 1, emit: (e) => events.push(e), verifyCtx: ctx, wordBudget: 30 });
  assert.ok(countWords(r.text) <= 30, r.text);
  assert.equal(r.text, 'That knight hop is exactly the kind of move I was hoping you would avoid today.');
  assert.equal(events.at(-1).meta.sentencesOverBudget, 2);
  // the first sentence is always spoken, even past a brief budget
  const r2 = await g.speak({ kind: 'reaction', system: 's', prompt: 'p', ply: 1, emit: () => {}, verifyCtx: ctx, wordBudget: 12 });
  assert.equal(r2.text, 'That knight hop is exactly the kind of move I was hoping you would avoid today.');
  // no budget (intro, game over): untouched
  const r3 = await g.speak({ kind: 'intro', system: 's', prompt: 'p', ply: 0, emit: () => {}, verifyCtx: ctx });
  assert.equal(countWords(r3.text), 46);
});
