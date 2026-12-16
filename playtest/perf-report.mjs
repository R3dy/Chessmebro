// Summarise playtest/perf.mjs runs: per-stage p50/p90 and per-call-kind tokens and cost.
//   node playtest/perf-report.mjs run1.json run2.json [--label before]
import fs from 'node:fs';

const files = process.argv.slice(2).filter((f) => f.endsWith('.json'));
const runs = files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
const q = (xs, p) => { const a = xs.filter((x) => typeof x === 'number').sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(p * (a.length - 1) + 0.5))] : null; };
const s = (ms) => (ms == null ? '-' : (ms / 1000).toFixed(1));
const turns = runs.flatMap((r) => r.turns);

const stage = (label, xs) => `| ${label} | ${s(q(xs, 0.5))} | ${s(q(xs, 0.9))} | ${xs.filter((x) => typeof x === 'number').length} |`;
console.log(`Runs: ${runs.map((r) => `${r.strength} (${r.turns.length} turns, ${r.result || 'unfinished'})`).join(', ')}\n`);
console.log('| Stage, from the player\'s move | p50 s | p90 s | n |\n|---|---|---|---|');
console.log(stage('Engine search done (candidates ready)', turns.map((t) => t.lat.engineMainMs)));
console.log(stage('Prompt built, LLM call starts', turns.map((t) => t.lat.llmStartMs)));
console.log(stage('Deliberation first token (from call start)', turns.map((t) => t.lat.deliberationTtftMs)));
console.log(stage('**Voss\'s move on the board**', turns.map((t) => t.lat.aiMoveMs)));
console.log(stage('Plan recorded (board can unlock)', turns.map((t) => t.lat.intentMs)));
console.log(stage('Read: threat shown', turns.map((t) => t.threatMs)));
console.log(stage('First reaction sentence', turns.map((t) => t.reactionFirstMs)));
console.log(stage('First commentary sentence', turns.map((t) => t.commentaryFirstMs)));
console.log(stage('Deliberation finished (from call start)', turns.map((t) => t.lat.deliberationMs)));
const by = {};
for (const t of turns) by[t.lat.moveRevealedBy || '?'] = (by[t.lat.moveRevealedBy || '?'] || 0) + 1;
console.log(`\nMove revealed by: ${Object.entries(by).map(([k, v]) => `${k} ${v}`).join(', ')}`);

const calls = runs.flatMap((r) => r.calls);
const kinds = {};
for (const c of calls) {
  const k = kinds[c.kind] ||= { n: 0, cost: 0, in: 0, read: 0, write: 0, write1h: 0, out: 0, ttft: [], total: [], ttr: [], models: new Set() };
  k.n++; k.cost += c.costUsd || 0; k.in += c.inputTokens || 0; k.read += c.cacheRead || 0; k.write += c.cacheWrite || 0; k.write1h += c.cacheWrite1h || 0; k.out += c.outputTokens || 0;
  k.ttft.push(c.ttftMs); k.total.push(c.totalMs); k.ttr.push(c.timeToRequestMs); k.models.add(c.model);
}
const games = runs.length;
console.log('\n| Call kind | calls/game | model | in + cache read + cache write (1h) / call | out / call | first token p50 | total p50 | CLI start p50 | $ / call | $ / game |\n|---|---|---|---|---|---|---|---|---|---|');
let total = 0;
for (const [k, v] of Object.entries(kinds)) {
  total += v.cost;
  const per = (x) => Math.round(x / v.n);
  console.log(`| ${k} | ${(v.n / games).toFixed(1)} | ${[...v.models].join(', ')} | ${per(v.in)} + ${per(v.read)} + ${per(v.write)} (${per(v.write1h)}) | ${per(v.out)} | ${s(q(v.ttft, 0.5))} | ${s(q(v.total, 0.5))} | ${s(q(v.ttr, 0.5))} | ${(v.cost / v.n).toFixed(4)} | ${(v.cost / games).toFixed(2)} |`);
}
const tok = calls.reduce((a, c) => a + (c.inputTokens || 0) + (c.cacheRead || 0) + (c.cacheWrite || 0) + (c.outputTokens || 0), 0);
console.log(`\nPer game: $${(total / games).toFixed(2)}, ${Math.round(tok / games / 1000)}k tokens; per Voss move $${(total / Math.max(1, turns.length)).toFixed(3)}.`);
const withheld = turns.flatMap((t) => t.speech || []).reduce((a, x) => a + x.removed, 0);
console.log(`Sentences withheld by the verifier: ${withheld}. Turns with issues: ${turns.filter((t) => t.issues.length).length}/${turns.length}.`);
