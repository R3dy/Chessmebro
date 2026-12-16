// Before/after for how Voss calls back a repeat and opens a game (Arbiter, 21b9bb5: "you keep doing this" in 7 of 8
// games, "h4 again?" twice word for word, every intro on "Game N, and I'm still thinking about last game's X...").
// Replays recorded games in order through the app's own speech path (Game.speak): each game's intro, then the
// reactions to the player's moves listed in the plan. Each line it produces replaces the recorded one, so later games
// see what this run said, as they would in play. Uses whatever provider the environment sets; for no paid calls:
//   OUTPLAYED_PROVIDER=claude-cli OUTPLAYED_MODEL=claude-opus-5-5 OUTPLAYED_EFFORT=low \
//     node scripts/callback-voice.mjs <plan.json> <out.json>
// plan.json: { "games": [{ "file": "<record.json>", "num": 1, "intro": false, "react": ["6.Nd5", ...] }, ...] } in
// the order played. It runs on a checkout without Game.introSpeech too (main before this change).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

//   node scripts/callback-voice.mjs --summary <out.json>   prints how often each phrasing repeats
const [planFile, out] = process.argv.slice(2);
if (!planFile || !out) { console.error('usage: node scripts/callback-voice.mjs <plan.json> <out.json> | --summary <out.json>'); process.exit(2); }
if (planFile === '--summary') { await summary(JSON.parse(fs.readFileSync(out, 'utf8'))); process.exit(0); }

// How often each repeat phrasing and each intro opening comes back.
async function summaryImpl(rows) {
  const { callbackPhrase } = await import('../server/voice.js');
  const count = (xs) => { const m = new Map(); for (const x of xs) m.set(x, (m.get(x) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); };
  const sents = (t) => String(t || '').split(/(?<=[.!?])\s+/).filter(Boolean);
  const re = rows.filter((r) => r.type === 'reaction'), intros = rows.filter((r) => r.type === 'intro');
  const lines = (rs) => rs.map((r) => [r.text, ...(r.withheld || [])].join(' '));
  const phr = re.flatMap((r) => lines([r]).flatMap((t) => sents(t).map((s) => callbackPhrase(s)).filter(Boolean).map((p) => p.toLowerCase().replace(/[.,;:!]+$/, ''))));
  console.log(`Repeat-blunder reactions: ${re.length}; callback phrases found: ${phr.length}`);
  for (const [p, n] of count(phr)) console.log(`  ${n}x  ${p}`);
  const stock = { 'you keep doing this': /you keep doing this/i, '"again"': /\bagain\b/i, '"another"': /\banother\b/i, '"<X> again?"': /\bagain\?/i, '"just like"': /just like/i, '"same"': /\bsame\b/i };
  for (const [k, rx] of Object.entries(stock)) {
    const per = new Set(re.filter((r) => rx.test(lines([r])[0])).map((r) => r.game));
    console.log(`  ${k}: in ${re.filter((r) => rx.test(lines([r])[0])).length} of ${re.length} reactions, ${per.size} games${k === 'you keep doing this' ? `; in intros: ${intros.filter((r) => rx.test(lines([r])[0])).length} of ${intros.length}` : ''}`);
  }
  const open = intros.map((r) => lines([r])[0].split(/\s+/).slice(0, 4).join(' '));
  console.log(`Intros: ${intros.length}`);
  for (const [p, n] of count(open.map((o) => o.toLowerCase()))) console.log(`  ${n}x  opens "${p}…"`);
  const gameN = intros.filter((r) => /^game \w+/i.test(lines([r])[0])).length;
  const still = intros.filter((r) => /still (thinking|got|remember)/i.test(lines([r])[0])).length;
  const lastGameMove = intros.filter((r) => /last game/i.test(lines([r])[0])).length;
  console.log(`  open with "Game N": ${gameN} of ${intros.length}; "still thinking/got/remember": ${still}; mention last game: ${lastGameMove}`);
}
function summary(rows) { return summaryImpl(rows); }
const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'callback-voice-'));
const GAMES = path.join(DATA, 'games');
fs.mkdirSync(GAMES);
process.env.OUTPLAYED_DATA_DIR = DATA;
delete process.env.OUTPLAYED_STATELESS;

const { Game } = await import('../server/game.js');
const P = await import('../server/prompts.js');
const { SYSTEM } = await import('../server/persona.js');
const { buildProfile, profileSummaryText } = await import('../server/profile.js');
const { callbacksText } = await import('../server/callbacks.js');
const { pastWith, playedRefs } = await import('../server/verify.js');
const { listGames } = await import('../server/store.js');

const recs = plan.games.map((p) => ({ ...p, rec: { ...JSON.parse(fs.readFileSync(p.file, 'utf8')), num: p.num } }));
const save = (r) => fs.writeFileSync(path.join(GAMES, `${r.id}.json`), JSON.stringify(r));

function cut(rec, ply, { human = ply } = {}) {
  const r = structuredClone(rec);
  r.moves = r.moves.filter((m) => m.ply <= ply);
  r.humanMoves = r.humanMoves.filter((h) => h.ply < human);
  r.decisions = r.decisions.filter((d) => d.ply < ply);
  r.transcript = r.transcript.filter((t) => t.ply < ply);
  r.evals = r.evals.filter((e) => e.ply < ply);
  r.aiThreats = r.aiThreats.filter((t) => t.ply < ply);
  r.objectives = r.objectives.filter((o) => o.createdPly < ply);
  r.latency = []; r.review = null; r.status = 'active'; r.result = null; r.termination = null;
  return r;
}

// main before this change: the intro call as Game.start made it
function introArgs(g) {
  if (g.introSpeech) return g.introSpeech();
  const history = profileSummaryText(buildProfile(), g.rec.id);
  const cb = g.callbacks({ ply: 0 });
  const prompt = [
    `You play ${P.C[g.rec.aiColor]}; your opponent plays ${P.C[g.rec.humanColor]}.`, P.trashLine(g.rec.trash),
    `This is game number ${cb.current.num} you have recorded against this player.`,
    '## PLAYER HISTORY (recorded evidence)', history, '## CALLBACKS (the only earlier-game facts you may cite)', callbacksText(cb),
    'Rules for what you say about earlier games: a piece was won only where the evidence says "I took it"; "en prise" means it could have been taken, and "I did not take it" means it was not. Quote only moves written in CALLBACKS, with the game and count written there.',
  ].join('\n');
  return { kind: 'intro', system: SYSTEM.intro, prompt, verifyCtx: { fens: [g.fen], lines: [], history: [], past: pastWith(cb, playedRefs(listGames().filter((x) => x.id !== g.rec.id)), history), voss: g.rec.aiColor } };
}

// put a produced line in the record in place of the recorded one at that ply and kind
function replaceLine(rec, ply, kind, text) {
  const at = rec.transcript.findIndex((t) => t.ply === ply && t.kind === kind && t.speaker === 'ai');
  const line = { id: `cv_${kind}_${ply}`, at: new Date().toISOString(), speaker: 'ai', kind, ply, text };
  if (at >= 0) rec.transcript[at] = line; else rec.transcript.push(line);
}

const rows = [];
async function run(g, args, ply) {
  const events = [];
  const r = await g.speak({ ...args, ply, emit: (e) => events.push(e) });
  const end = events.find((e) => e.type === 'speech_end') || {};
  g.shutdown();
  return { text: r?.text || '', withheld: (end.verification?.removed || []).map((x) => x.sentence || x.text || String(x)), error: r?.error || null };
}

for (const p of recs) {
  const rec = p.rec;
  if (p.intro) {
    const g = new Game(cut(rec, 0, { human: 0 }));
    const r = await run(g, introArgs(g), 0);
    replaceLine(rec, 0, 'intro', r.text);
    rows.push({ type: 'intro', game: p.num, label: null, ...r });
    console.log(`G${p.num} intro | ${r.text}${r.withheld.length ? `  [withheld: ${r.withheld.join(' ')}]` : ''}`);
  }
  for (const label of p.react || []) {
    const a = rec.humanMoves.find((h) => h.label === label);
    if (!a) { console.error(`no move ${label} in game ${p.num}`); continue; }
    const g = new Game(cut(rec, a.ply));
    const m = g.rec.moves.at(-1);
    const r = await run(g, g.reactionSpeech(a, { fenBefore: m.fenBefore, fenAfter: m.fenAfter }), a.ply);
    replaceLine(rec, a.ply, 'reaction', r.text);
    rows.push({ type: 'reaction', game: p.num, label, tags: a.tags.map((t) => t.tag), ...r });
    console.log(`G${p.num} ${label.padEnd(7)} | ${r.text}${r.withheld.length ? `  [withheld: ${r.withheld.join(' ')}]` : ''}`);
  }
  save(rec);
}
fs.writeFileSync(out, JSON.stringify(rows, null, 2));
await summary(rows);
fs.rmSync(DATA, { recursive: true, force: true });
process.exit(0);
