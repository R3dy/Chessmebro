// Headless latency + cost run: one full game against Voss with a scripted Stockfish "human", no browser.
// Each turn records the server's stage timings (rec.latency) and every LLM call by kind (OUTPLAYED_LLM_LOG).
//
//   OUTPLAYED_DATA_DIR=/tmp/perf-a OUTPLAYED_PROVIDER=claude-cli node playtest/perf.mjs --out /tmp/perf-a/run.json
//
// Options: --moves N (human moves, default 30), --strength gm|club|master|engine, --trash 0-3, --seed N,
// --ask N (ask Voss a question after every Nth move; off by default).
// Summarise one or more runs with playtest/perf-report.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { Chess } from 'chess.js';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const OUT = arg('out', path.join(process.env.OUTPLAYED_DATA_DIR || '.', 'perf-run.json'));
const MOVES = Number(arg('moves', 30));
const STRENGTH = arg('strength', 'gm');
const TRASH = Number(arg('trash', 2));
let seed = Number(arg('seed', 7));
const ASK = Number(arg('ask', 0));
const QUESTIONS = ['Why did you play that?', 'Is my king safe right now?', 'Which of my pieces is loose?', 'What are you planning next?'];
const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

process.env.OUTPLAYED_LLM_LOG ||= OUT.replace(/\.json$/, '') + '.llm.jsonl';
fs.rmSync(process.env.OUTPLAYED_LLM_LOG, { force: true });

const { Game } = await import('../server/game.js');
const { UciEngine, scoreCp } = await import('../server/engine.js');
const tester = new UciEngine({ name: 'tester', file: 'stockfish-19-single.js', threads: 1, hash: 32 });

// The "human": mostly the engine's best move, sometimes the 2nd or 3rd choice.
async function humanPick(fen) {
  const r = await tester.analyze(fen, { multipv: 3, movetime: 300 });
  const c = new Chess(fen);
  const opts = r.lines.map((l) => c.moves({ verbose: true }).find((m) => m.from + m.to + (m.promotion || '') === l.pv[0])).filter(Boolean);
  const x = rand();
  return opts[x < 0.7 ? 0 : x < 0.9 ? 1 : 2] || opts[0];
}

const g = Game.create({ humanColor: 'w', trash: TRASH, strength: STRENGTH });
const turns = [];
let cur = null;
const emit = (e) => {
  if (!cur) return;
  const t = Date.now() - cur.t0;
  if (e.type === 'move' && e.by === 'ai') cur.aiMoveClientMs ??= t;
  if (e.type === 'decision') cur.decisionMs ??= t;
  if (e.type === 'threat') cur.threatMs ??= t;
  if (e.type === 'fear') cur.fearMs ??= t;
  if (e.type === 'speech_part' && e.kind === 'reaction') cur.reactionFirstMs ??= t;
  if (e.type === 'speech_part' && e.kind === 'move') cur.commentaryFirstMs ??= t;
  if (e.type === 'speech_end') (cur.speech ||= []).push({ kind: e.kind, text: e.text, removed: e.verification?.removed?.length || 0 });
};
await g.start((e) => { if (e.type === 'speech_end') console.log(`[intro] ${e.text}`); });

for (let i = 0; i < MOVES && g.rec.status === 'active'; i++) {
  const mv = await humanPick(g.fen);
  if (!mv) break;
  await new Promise((r) => setTimeout(r, 800)); // a short think, so the previous turn's probes have settled
  cur = { t0: Date.now(), human: mv.san };
  await g.humanMove({ from: mv.from, to: mv.to, promotion: mv.promotion }, emit);
  const lat = g.rec.latency.at(-1) || {};
  const dec = g.rec.decisions.at(-1);
  const turn = { ...cur, lat, ai: g.rec.moves.at(-1)?.by === 'ai' ? g.rec.moves.at(-1).san : null, playable: dec?.candidates?.filter((c) => c.playable).length,
    issues: dec?.issues || [], significance: g.rec.humanMoves.at(-1)?.significance?.level };
  delete turn.t0;
  turns.push(turn);
  console.log(`${String(i + 1).padStart(2)} ${mv.san.padEnd(6)} ${String(turn.ai).padEnd(6)} move ${lat.aiMoveMs ?? '-'} ms (${lat.moveRevealedBy || '-'}), plan ${lat.intentMs ?? '-'} ms, playable ${turn.playable}${turn.issues.length ? ` issues: ${turn.issues.join(' / ')}` : ''}`);
  for (const s of turn.speech || []) console.log(`     ${s.kind}: ${s.text}`);
  cur = null;
  if (ASK && (i + 1) % ASK === 0 && g.rec.status === 'active') {
    const q = QUESTIONS[((i + 1) / ASK - 1) % QUESTIONS.length];
    await g.ask(q, (e) => { if (e.type === 'speech_end') console.log(`     Q: ${q}\n     answer: ${e.text}`); });
  }
}
if (g.rec.status === 'active') await g.resign(() => {});
const calls = fs.existsSync(process.env.OUTPLAYED_LLM_LOG) ? fs.readFileSync(process.env.OUTPLAYED_LLM_LOG, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
fs.writeFileSync(OUT, JSON.stringify({ gameId: g.rec.id, strength: STRENGTH, trash: TRASH, turns, calls, result: g.rec.result, termination: g.rec.termination }, null, 1));
console.log(`wrote ${OUT}: ${turns.length} turns, ${calls.length} LLM calls, $${calls.reduce((a, c) => a + (c.costUsd || 0), 0).toFixed(2)}`);
process.exit(0);
