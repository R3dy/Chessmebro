// Before/after for spoken reaction length (Arbiter 4db1ad1): replays recorded player moves of one significance level
// through the app's own reaction path (Game.speak) and prints each reaction with its word count and what the server
// dropped. Uses whatever provider the environment sets; run it with the Claude Code CLI provider for no paid calls:
//   OUTPLAYED_PROVIDER=claude-cli OUTPLAYED_MODEL=claude-sonnet-5-5 \
//     node scripts/reaction-length.mjs <games dir> <game id> [level=normal] [n=10] [out.json]
// It runs on a checkout without Game.reactionSpeech too (main before this change), building the same call by hand.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [dir, id, level = 'normal', n = '10', out] = process.argv.slice(2);
if (!dir || !id) { console.error('usage: node scripts/reaction-length.mjs <games dir> <game id> [level] [n] [out.json]'); process.exit(2); }
const all = fs.readdirSync(dir).filter((f) => /^g_.*\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
const rec = all.find((g) => g.id === id);
// a scratch data dir holding the games played before this one (profile and callbacks), set before the server loads
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'reaction-length-'));
fs.mkdirSync(path.join(DATA, 'games'));
for (const g of all) if (g.createdAt < rec.createdAt) fs.writeFileSync(path.join(DATA, 'games', `${g.id}.json`), JSON.stringify(g));
process.env.OUTPLAYED_DATA_DIR = DATA;
delete process.env.OUTPLAYED_STATELESS;

const { Game } = await import('../server/game.js');
const P = await import('../server/prompts.js');
const { SYSTEM } = await import('../server/persona.js');
const { buildHistory, pastWith, playedRefs } = await import('../server/verify.js');
const { enginePosFromHuman } = await import('../server/verify-engine.js');
const { listGames } = await import('../server/store.js');

// the game as it stood when the player's move `a` had just been played
function gameAt(a) {
  const r = structuredClone(rec);
  r.moves = r.moves.filter((m) => m.ply <= a.ply);
  r.humanMoves = r.humanMoves.filter((h) => h.ply < a.ply);
  r.decisions = r.decisions.filter((d) => d.ply < a.ply);
  r.transcript = r.transcript.filter((t) => t.ply < a.ply);
  r.evals = r.evals.filter((e) => e.ply < a.ply);
  r.aiThreats = r.aiThreats.filter((t) => t.ply < a.ply);
  r.objectives = r.objectives.filter((o) => o.createdPly < a.ply);
  r.latency = []; r.review = null; r.status = 'active'; r.result = null; r.termination = null;
  return new Game(r);
}

function speechArgs(g, a) {
  const m = g.rec.moves.at(-1);
  if (g.reactionSpeech) return g.reactionSpeech(a, { fenBefore: m.fenBefore, fenAfter: m.fenAfter });
  // main before this change: the reaction call as Game.handleHumanMove made it
  return {
    kind: 'reaction', system: SYSTEM.react, ...g.reactionPrompt(a), wordBudget: P.reactionWordBudget(a.significance.level),
    verifyCtx: { fens: [m.fenBefore, m.fenAfter], lines: [a.aiReply?.sans || [], a.bestLineSans || [], a.humanThreat?.sans || []], history: buildHistory(g.rec), voss: g.rec.aiColor,
      engine: { positions: [enginePosFromHuman(a)].filter(Boolean), evalVoss: -a.playedCpHuman, subject: a.san, subjectOwner: 'your' },
      past: pastWith(g.callbacks(g.liveOpts(a)), playedRefs(listGames().filter((x) => x.id !== g.rec.id)), P.tendencyText(a.tendency), ...a.tendency.flatMap((t) => t.instances.map((i) => i.where))) },
  };
}

const moves = rec.humanMoves.filter((h) => h.significance?.level === level).slice(0, Number(n));
const rows = [];
for (const a of moves) {
  const g = gameAt(a);
  const events = [];
  const r = await g.speak({ ...speechArgs(g, a), ply: a.ply, emit: (e) => events.push(e) });
  const end = events.find((e) => e.type === 'speech_end') || {};
  // before: only a count of dropped sentences survives (meta.sentencesOverBudget); after: the sentences themselves
  const dropped = r.dropped?.length ?? end.meta?.sentencesOverBudget ?? 0;
  const row = { ply: a.ply, label: a.label, level, words: P.countWords(r.text), dropped, droppedText: (r.dropped || []).map((d) => d.sentence),
    withheld: end.verification?.removed?.length || 0, text: r.text, error: r.error || null };
  rows.push(row);
  console.log(`${row.label.padEnd(10)} ${String(row.words).padStart(3)} words, ${row.dropped} dropped${row.withheld ? `, ${row.withheld} withheld` : ''} | ${row.text}${row.droppedText.length ? `  [dropped: ${row.droppedText.join(' ')}]` : ''}${row.error ? ` ERROR ${row.error}` : ''}`);
  g.shutdown();
}
const words = rows.map((r) => r.words);
console.log(`n ${rows.length}, words mean ${(words.reduce((s, x) => s + x, 0) / rows.length).toFixed(1)}, max ${Math.max(...words)}; reactions cut ${rows.filter((r) => r.dropped).length}, sentences dropped ${rows.reduce((s, r) => s + r.dropped, 0)}`);
if (out) fs.writeFileSync(out, JSON.stringify(rows, null, 2));
fs.rmSync(DATA, { recursive: true, force: true });
process.exit(0);
