// Before/after for issue #61 without calling a paid API: the OpenRouter provider from origin/main (no reasoning
// parameter) and the current one, each against a local mock of OpenRouter's Claude routes.
//
// The mock reasons the way Arbiter recorded (mooneye/openrouter-e64ff80/report.md):
// - no reasoning parameter: the probe's reasoning share of a reaction-shaped call, Haiku 5.5 106 of 165 output tokens,
//   Sonnet 5.5 362 of 420;
// - reasoning { enabled: false }: no reasoning;
// - reasoning { effort: 'low' }: not recorded. Printed for an assumed 0%, 25% and 50% of the default reasoning.
// Time to first token = base + reasoning tokens / rate. base 0.81 s is Haiku's deliberation p50 time to first token
// (mostly calls that did not reason). Rates come from the slow calls: Sonnet reactions, p50 5.37 s for ~362 reasoning
// tokens, so 362 / (5.37 - 0.81) = 79 tok/s; Haiku deliberations, ~1000 extra tokens at p90 6.76 s, so 168 tok/s.
// usage: node scripts/effort-mock.mjs [--scale 0.25]   (scale shortens every wait; the table reports unscaled times)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCALE = Number(process.argv[process.argv.indexOf('--scale') + 1]) || (process.argv.includes('--scale') ? 1 : 0.25);
const MODELS = {
  'anthropic/claude-haiku-5.5': { reasoning: 106, visible: 59, rate: 168 },
  'anthropic/claude-sonnet-5.5': { reasoning: 362, visible: 58, rate: 79 },
};
const BASE_S = 0.81, VISIBLE_RATE = 120; // visible tokens per second after the first one
let lowShare = 0.25, last = null;

const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000 * SCALE));
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', async () => {
    const body = JSON.parse(raw);
    const m = MODELS[body.model];
    const r = body.reasoning;
    const reasoning = !r ? m.reasoning : r.enabled === false || r.effort === 'none' ? 0 : r.effort === 'low' ? Math.round(m.reasoning * lowShare) : m.reasoning;
    last = { reasoning, sent: JSON.stringify(r ?? null) };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    await sleep(BASE_S + reasoning / m.rate);
    const words = Array.from({ length: m.visible }, (_, i) => (i ? ' word' : 'Word'));
    for (const w of words) { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`); await sleep(1 / VISIBLE_RATE); }
    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 5000, completion_tokens: m.visible + reasoning, completion_tokens_details: { reasoning_tokens: reasoning } } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const endpoint = `http://127.0.0.1:${server.address().port}/api/v1`;

// origin/main's provider, as it was before this change
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'effort-before-'));
for (const f of ['openai.js', 'blocks.js']) fs.writeFileSync(path.join(dir, f), execFileSync('git', ['-c', 'safe.directory=*', 'show', `origin/main:server/llm/${f}`], { cwd: ROOT }));
const before = await import(pathToFileURL(path.join(dir, 'openai.js')).href);
const after = await import('../server/llm/openai.js');
const { effortFor } = await import('../server/llm/effort.js');

async function run(impl, model, effort) {
  const t0 = Date.now();
  const r = await impl.complete({ provider: 'openrouter', endpoint, apiKey: 'mock', model }, { system: 'S', prompt: 'P', effort }, {});
  return { ttft: r.meta.ttftMs / 1000 / SCALE, out: r.meta.outputTokens, ...last, wall: (Date.now() - t0) / 1000 / SCALE };
}

const rows = [];
for (const model of Object.keys(MODELS)) {
  const effort = effortFor('reaction', 'low');
  rows.push({ model, call: 'reaction', version: 'before (origin/main)', ...(await run(before, model, effort)), note: 'no reasoning parameter' });
  // Sonnet 5.5 cannot turn thinking off, so "off" is effort low there, whose reasoning was not recorded
  for (const share of /sonnet/.test(model) ? [0, 0.25, 0.5] : [null]) {
    if (share != null) lowShare = share;
    rows.push({ model, call: 'reaction', version: 'after', ...(await run(after, model, effort)), note: share != null ? `effort low; assumed ${share * 100}% of default reasoning` : 'reasoning off' });
  }
}
server.close();
fs.rmSync(dir, { recursive: true, force: true });

console.log('| Model | Call | Version | Sent | Output tokens (reasoning) | Time to first token | Note |');
console.log('|---|---|---|---|---|---|---|');
for (const r of rows) console.log(`| ${r.model.replace('anthropic/', '')} | ${r.call} | ${r.version} | \`${r.sent === 'null' ? '(none)' : r.sent}\` | ${r.out} (${r.reasoning}) | ${r.ttft.toFixed(2)} s | ${r.note} |`);
