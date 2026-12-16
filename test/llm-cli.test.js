// The Claude CLI provider, against a fake `claude` binary: JSON comes back as plain text in one turn (no
// --json-schema), cache writes use the 5-minute TTL, and a prepared process is reused for the real call.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-fakecli-'));
const fake = path.join(dir, 'claude');
const seen = path.join(dir, 'seen.jsonl');
fs.writeFileSync(fake, `#!/usr/bin/env node
const fs = require('fs');
let input = '';
const started = Date.now();
process.stdin.on('data', (d) => input += d).on('end', () => {
  const msg = JSON.parse(input).message;
  const text = msg.content.map((b) => b.text).join('');
  fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ pid: process.pid, args: process.argv.slice(2), ttl: process.env.CLAUDE_CODE_PROMPT_CACHE_TTL, waitedMs: Date.now() - started, input, msg }) + '\\n');
  const out = text.includes('JSON') ? '{"chosen_move":"e4","n":1}' : 'Nice move.';
  for (const ch of [out.slice(0, 5), out.slice(5)]) console.log(JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: ch } } }));
  console.log(JSON.stringify({ type: 'result', is_error: false, result: out, num_turns: 1, usage: { input_tokens: 3, output_tokens: 9 }, total_cost_usd: 0.001, modelUsage: { 'claude-opus-5-5': { outputTokens: 9 } } }));
});
`, { mode: 0o755 });
process.env.OUTPLAYED_CLAUDE_BIN = fake;
delete process.env.CLAUDE_CODE_PROMPT_CACHE_TTL;
const cli = await import('../server/llm/claudeCli.js');
const { schemaErrors } = await import('../server/llm/index.js');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const cfg = { model: 'claude-opus-5-5' };
const schema = { type: 'object', properties: { chosen_move: { type: 'string' }, n: { type: 'integer' } }, required: ['chosen_move', 'n'], additionalProperties: false };
const calls = () => fs.readFileSync(seen, 'utf8').trim().split('\n').map(JSON.parse);

test('structured output is plain streamed JSON in one turn, with the schema in the system prompt and a 5-minute cache', async () => {
  let streamed = '';
  const r = await cli.complete(cfg, { system: 'SYS', prompt: 'Return JSON please', schema, effort: 'low' }, { onText: (t) => { streamed += t; } });
  assert.equal(r.text, '{"chosen_move":"e4","n":1}');
  assert.equal(streamed, r.text, 'the JSON streams as it is written');
  const c = calls().at(-1);
  assert.ok(!c.args.includes('--json-schema'), 'no CLI schema mode (it costs a second turn)');
  assert.equal(c.ttl, '5m');
  const sys = fs.readFileSync(c.args[c.args.indexOf('--system-prompt-file') + 1], 'utf8');
  assert.ok(sys.startsWith('SYS'));
  assert.ok(sys.includes(JSON.stringify(schema)), 'schema in the cached system prompt');
  assert.equal(r.meta.costUsd, 0.001);
});

test('a prepared process waits for the prompt and is reused by the matching call', async () => {
  const req = { system: 'SYS2', prompt: 'React', effort: 'low' };
  const h = cli.prepare(cfg, { system: req.system, effort: 'low' });
  await new Promise((r) => setTimeout(r, 600));
  const r = await cli.complete(cfg, req, { prepared: h });
  assert.equal(r.text, 'Nice move.');
  assert.equal(r.meta.prewarmed, true);
  const c = calls().at(-1);
  assert.equal(c.pid, h.st.p.pid, 'the call ran in the prepared process');
  assert.ok(c.waitedMs >= 100, `the process was up before the prompt arrived (${c.waitedMs} ms)`);
  h.cancel(); // no-op once used
});

test('a prepared process for different settings is discarded, not reused', async () => {
  const h = cli.prepare(cfg, { system: 'OTHER', effort: 'low' });
  const r = await cli.complete(cfg, { system: 'SYS3', prompt: 'React', effort: 'low' }, { prepared: h });
  assert.equal(r.meta.prewarmed, false);
  assert.notEqual(calls().at(-1).pid, h.st.p.pid);
});

test('schemaErrors catches missing fields, wrong types and bad enums', () => {
  assert.deepEqual(schemaErrors(schema, { chosen_move: 'e4', n: 1 }), []);
  assert.ok(schemaErrors(schema, { chosen_move: 'e4' }).some((e) => /n missing/.test(e)));
  assert.ok(schemaErrors(schema, { chosen_move: 4, n: 1 }).length);
  assert.ok(schemaErrors({ type: 'string', enum: ['a'] }, 'b').length);
});

test('the prompt goes in as a stream-json user message; a game log gets a breakpoint on its last block', async () => {
  await cli.complete(cfg, { system: 'SYS3', prompt: 'plain', effort: 'low' });
  let c = calls().at(-1);
  assert.ok(c.args.join(' ').includes('--input-format stream-json'));
  assert.deepEqual(c.msg, { role: 'user', content: [{ type: 'text', text: 'plain' }] });
  const log = ['## THIS GAME\n', '1.e4 (them)\n'];
  await cli.complete(cfg, { system: 'SYS3', prompt: `${log.join('')}## NOW\nreact`, cachePrefix: log, effort: 'low' });
  c = calls().at(-1);
  assert.deepEqual(c.msg.content.map((b) => !!b.cache_control), [false, true, false]);
  assert.deepEqual(c.msg.content[1].cache_control, { type: 'ephemeral' }, 'same 5-minute TTL as the CLI\'s own breakpoints');
  assert.equal(c.ttl, '5m');
});
