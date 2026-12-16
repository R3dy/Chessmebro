// Does the deployed (stateless, lite network) engine say the same thing as a deep full-network search?
// Runs the app's own threat probe (coach.js probeThreat) and safety check (coach.js safetyCheck) N times each on a fixed
// position set and compares every verdict with a deep Stockfish 19 full-network reference.
//
//   node playtest/engine-agreement.mjs reference          deep full-network reference -> test/fixtures/engine-agreement.json
//   node playtest/engine-agreement.mjs run [--runs 5]     the app's code with Vercel's engine (forces OUTPLAYED_STATELESS=1)
//   ... run --legacy                                       the same with the code before the confirmation searches
//   node playtest/engine-agreement.mjs report --from F     re-report a run saved with --save F (same exit code as run)
//
// When to run it: nightly, and on changes to the engine or the code that reads it (server/coach.js, server/engine.js,
// server/game.js startRead / checkMove, the Stockfish files). It is not a per-merge gate: it takes about 9 minutes on
// 16 cores and much longer on a small CI runner, and its searches are time-based, so a slower machine searches
// shallower (the report prints the depths reached, per kind and per failing case, so a shallow run is visible). After
// an engine or network upgrade, regenerate the reference first (`reference`, then `settle`).
//
// Exit code: 0 when no disagreement counts, 1 when one does, 2 for usage errors. A disagreement counts only when the
// same case fails in at least REPEAT (2) of its N runs (or every run when N < 2): a single run of a short search can
// flip on a position near its own cutoff, and one flip in N is reported as flaky, with its rate, not counted.
//
// Positions: the landing page line (playtest/landing-check.mjs), every Voss move and every player move in Arbiter's
// baseline games (test/fixtures/c64b42f-games.json), and for each player position up to two moves that leave a piece
// en prise by static exchange (the reference decides whether they really lose). Positions whose reference threat gain is
// near THREAT_CP are reported as near-cutoff (see threatClear below).
//
// Verdicts that must agree:
//  - threat: the Read names a threat (real) or says "No direct threat". The reference: null-move search gain >= THREAT_CP or mate.
//    A named threat the reference calls no threat is a failure in every case, near or not. A threat the reference
//    calls real but the Read misses fails only on clear cases (threatClear): measured from the cutoff the app really
//    names a threat at (coach.js threatCutoff), not from THREAT_CP, and only when the reference's first (2.5 s) search
//    is above that cutoff too. (#59: f050c7ae 22...h5, base +788 so cutoff 267; the full network's gain is 235 at
//    2.5 s and 390 at 7.5 s, so the app's quiet verdict is within what the full network itself says.)
//  - safety: the check warns or stays quiet. The reference: same rule as safetyCheck (drop >= 150 cp and win-chance drop
//    >= 0.1, or allows mate) on deep searches. A missed warning fails on clear cases (a short mate, drop >= 200 cp, the
//    landing moves); a warning on a clear no-drop (< 100 cp) fails. Both edges widen in decided games, as for threats.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, '../test/fixtures/engine-agreement.json');
const args = process.argv.slice(2);
const MODE = args[0];
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const SHARD = opt('shard', null);
const RUNS = Number(opt('runs', 5));
const REF_MS = Number(opt('ref-ms', 2500));
const ONLY = opt('only', null); // threats | safety
if (MODE === 'run') process.env.OUTPLAYED_STATELESS = '1';

const { UciEngine, engines, scoreCp, winChances, MATE_CP } = await import('../server/engine.js');
const B = await import('../server/chess/board.js');
const { THREAT_CP, threatCutoff, probeThreat, safetyCheck } = await import('../server/coach.js');
const { STATELESS } = await import('../server/runtime.js');

// ---------- the position set ----------
function hangingMoves(fen) {
  const c = new Chess(fen);
  const me = c.turn();
  const out = [];
  for (const mv of c.moves({ verbose: true })) {
    const x = new Chess(fen); x.move(mv);
    if (x.isGameOver() || x.inCheck()) continue;
    const pos = B.parseFen(x.fen());
    const gain = B.see(pos.board, B.idx(mv.to), B.other(me));
    if (gain >= 2) out.push({ uci: mv.from + mv.to + (mv.promotion || ''), san: mv.san, see: gain });
  }
  return out.sort((a, b) => b.see - a.see).slice(0, 2);
}

export function buildCases() {
  const threats = [], safety = [];
  const after = (sans) => { const c = new Chess(); for (const s of sans) c.move(s); return c.fen(); };
  const LINE = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'Ng5', 'd5', 'exd5', 'Na5'];
  for (const n of [5, 7, 9]) threats.push({ id: `landing-${LINE[n - 1]}`, fenBefore: after(LINE.slice(0, n - 1)), san: LINE[n - 1], fen: after(LINE.slice(0, n)) });
  const g4 = after(LINE.slice(0, 7));
  for (const san of ['Nxe4', 'd5', 'Bc5', 'h6']) { const m = new Chess(g4).move(san); safety.push({ id: `landing-4...${san}`, fen: g4, uci: m.from + m.to, san, kind: 'landing' }); }
  { const f = after(LINE.slice(0, 5)); const m = new Chess(f).move('Nf6'); safety.push({ id: 'landing-3...Nf6', fen: f, uci: 'g8f6', san: 'Nf6', kind: 'landing' }); void m; }
  const games = JSON.parse(fs.readFileSync(path.join(HERE, '../test/fixtures/c64b42f-games.json'), 'utf8')).games;
  for (const g of games) {
    const gid = g.id.slice(-8);
    for (const m of g.moves) {
      if (m.by === 'ai') {
        const c = new Chess(m.fenAfter);
        if (c.isGameOver() || c.inCheck()) continue;
        threats.push({ id: `${gid}-${m.label}`, fenBefore: m.fenBefore, san: m.san, fen: m.fenAfter });
      } else {
        const c = new Chess(m.fenBefore);
        if (c.isGameOver() || c.moves().length <= 1) continue;
        safety.push({ id: `${gid}-${m.label}`, fen: m.fenBefore, uci: m.uci, san: m.san, kind: 'played' });
        for (const h of hangingMoves(m.fenBefore)) if (h.uci !== m.uci) safety.push({ id: `${gid}-${m.label}?${h.san}`, fen: m.fenBefore, uci: h.uci, san: h.san, kind: 'hangs' });
      }
    }
  }
  return { threats, safety };
}

// ---------- sharding ----------
async function sharded(mode, extra) {
  const k = Math.max(1, Math.min(Number(opt('jobs', mode === 'reference' ? 5 : 6)), os.availableParallelism?.() || 4));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agree-'));
  await Promise.all([...Array(k)].map((_, i) => new Promise((res, rej) => {
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), mode, '--shard', `${i}/${k}`, '--out', path.join(tmp, `${i}.json`), ...extra], { stdio: ['ignore', 'inherit', 'inherit'] });
    p.on('exit', (code) => (code ? rej(new Error(`shard ${i} exited ${code}`)) : res()));
  })));
  const parts = [...Array(k)].map((_, i) => JSON.parse(fs.readFileSync(path.join(tmp, `${i}.json`), 'utf8')));
  return { threats: parts.flatMap((p) => p.threats), safety: parts.flatMap((p) => p.safety) };
}
function mine(list) {
  if (!SHARD) return list;
  const [i, k] = SHARD.split('/').map(Number);
  return list.filter((_, j) => j % k === i);
}
const done = (o) => { fs.writeFileSync(opt('out'), JSON.stringify(o)); engines.main.stopAll(); engines.helper.stopAll(); process.exit(0); };

// ---------- reference: Stockfish 19 full network, deep ----------
async function reference() {
  const ref = new UciEngine({ name: 'ref', file: 'stockfish-19.js', threads: 3, hash: 256 });
  const { threats, safety } = buildCases();
  const out = { threats: [], safety: [] };
  const evalCache = new Map();
  const evalOf = async (fen, ms = REF_MS) => {
    const key = `${ms} ${fen}`;
    if (!evalCache.has(key)) evalCache.set(key, await ref.analyze(fen, { multipv: 1, movetime: ms }));
    return evalCache.get(key);
  };
  // Results near a cutoff are searched again three times as long, and the deeper result is the reference.
  const DEEP_MS = REF_MS * 3;
  const probe = async (t, ms) => {
    const real = await evalOf(t.fen, ms);
    const baseCp = -scoreCp(real.lines[0].score); // Voss's side
    const r = await ref.analyze(B.nullMoveFen(t.fen), { multipv: 3, movetime: ms });
    const moves = r.lines.map((l) => ({ uci: l.pv[0], gain: Math.round(scoreCp(l.score) - baseCp), mate: l.score.mate > 0 ? l.score.mate : null }));
    return { baseCp, depth: r.depth, ms, gain: moves[0].gain, mate: moves[0].mate, uci: moves[0].uci, real: !!moves[0].mate || moves[0].gain >= THREAT_CP, moves };
  };
  for (const t of mine(threats)) {
    let p = await probe(t, REF_MS);
    if (!p.mate && Math.abs(p.gain - THREAT_CP) < 150) p = { ...(await probe(t, DEEP_MS)), first: { gain: p.gain, uci: p.uci, depth: p.depth } };
    out.threats.push({ ...t, ref: p });
    const top = p;
    console.log(`ref threat ${t.id}: gain ${Math.round(top.gain)} ${top.uci}`);
  }
  for (const s of mine(safety)) {
    const c = new Chess(s.fen); c.move({ from: s.uci.slice(0, 2), to: s.uci.slice(2, 4), promotion: s.uci[4] || 'q' });
    if (c.isGameOver()) { out.safety.push({ ...s, ref: { warn: false, skip: 'game over' } }); continue; }
    const before = await evalOf(s.fen);
    const baseCp = -scoreCp(before.lines[0].score);
    if (baseCp >= MATE_CP - 1000) { out.safety.push({ ...s, ref: { warn: false, skip: 'already lost' } }); continue; }
    const judge = async (ms) => {
      const b = -scoreCp((await evalOf(s.fen, ms)).lines[0].score);
      const a = await evalOf(c.fen(), ms);
      const replyCp = scoreCp(a.lines[0].score);
      const drop = replyCp - b, wcDrop = winChances(replyCp) - winChances(b), allowsMate = a.lines[0].score.mate > 0;
      return { baseCp: b, replyCp, drop, wcDrop: +wcDrop.toFixed(3), allowsMate, reply: a.lines[0].pv[0], depth: a.depth, ms, warn: allowsMate || (drop >= 150 && wcDrop >= 0.1) };
    };
    let j = await judge(REF_MS);
    if (!j.allowsMate && j.drop >= 50 && j.drop < 300 && j.wcDrop >= 0.05) j = { ...(await judge(DEEP_MS)), first: { drop: j.drop, wcDrop: j.wcDrop } };
    const drop = j.drop;
    out.safety.push({ ...s, ref: j });
    console.log(`ref safety ${s.id}: drop ${drop}`);
  }
  ref.stopAll();
  done(out);
}

// Settle: a threat verdict that flips between the 2.5 s and 7.5 s searches is searched once more, 20 s on 14 threads.
async function settle(threats) {
  const deep = new UciEngine({ name: 'settle', file: 'stockfish-19.js', threads: Math.max(1, Math.min(14, (os.availableParallelism?.() || 4) - 2)), hash: 1024 });
  for (const t of threats) {
    if (t.ref.settled || t.ref.mate || !t.ref.first || (t.ref.first.gain >= THREAT_CP) === t.ref.real) continue;
    const real = await deep.analyze(t.fen, { multipv: 1, movetime: 20000 });
    const n = await deep.analyze(B.nullMoveFen(t.fen), { multipv: 3, movetime: 20000 });
    const baseCp = -scoreCp(real.lines[0].score);
    const moves = n.lines.map((l) => ({ uci: l.pv[0], gain: Math.round(scoreCp(l.score) - baseCp), mate: l.score.mate > 0 ? l.score.mate : null }));
    t.ref = { baseCp, depth: n.depth, ms: 20000, gain: moves[0].gain, mate: moves[0].mate, uci: moves[0].uci, real: !!moves[0].mate || moves[0].gain >= THREAT_CP, moves,
      first: t.ref.first, second: { gain: t.ref.gain, uci: t.ref.uci, depth: t.ref.depth }, settled: true };
    console.log(`settled ${t.id}: ${t.ref.second.gain} -> ${t.ref.gain} (depth ${n.depth})`);
  }
  deep.stopAll();
}

// ---------- the app's code, stateless ----------
// Every run starts from an empty hash, as on a fresh serverless instance (and so that repeated runs are not flattered).
const coldStart = () => { for (const e of [engines.main, engines.helper]) e.send('ucinewgame'); };
// The depth each helper search reached, recorded per run: searches are time-based, so the depth is what makes two
// machines' runs comparable. depths() starts a new record and returns it; the helper's searches append to it.
let depthLog = null;
const depths = () => (depthLog = []);
{
  const orig = engines.helper.analyze.bind(engines.helper);
  engines.helper.analyze = (fen, o) => {
    const log = depthLog;
    const p = orig(fen, o);
    const q = p.then((r) => { if (log && r) log.push(r.depth); return r; });
    q.stop = p.stop; q.job = p.job;
    return q;
  };
}
// --legacy: the probe and the safety check as they were before the confirmation searches (origin/main 0fed5ee), for the
// before/after comparison: one 300 ms null-move search judged against his decision's evaluation at THREAT_CP, and one
// 300 ms search after the move.
const LEGACY = args.includes('--legacy');
const { describeThreat } = await import('../server/coach.js');
const { uciLineToSan } = await import('../server/chess/motifs.js');
async function legacyProbe({ fen, baseCp }) {
  const nf = B.nullMoveFen(fen);
  const t = await engines.helper.analyze(nf, { multipv: 1, movetime: 300 });
  const l = t.lines[0];
  const gain = scoreCp(l.score) - baseCp;
  const c = describeThreat(nf, l, gain);
  return { uci: l.pv[0], gain: Math.round(gain), real: !!c?.real, sentence: c?.sentence, san: uciLineToSan(nf, l.pv, 1)[0] };
}
async function legacySafety({ fen, from, to, promotion, baseCp }) {
  const c = new Chess(fen);
  const mv = c.move({ from, to, promotion: promotion || 'q' });
  if (c.isGameOver() || baseCp >= MATE_CP - 1000) return { warn: false };
  const l = (await engines.helper.analyze(c.fen(), { multipv: 1, movetime: 300 })).lines[0];
  const replyCp = scoreCp(l.score), drop = replyCp - baseCp, wcDrop = winChances(replyCp) - winChances(baseCp);
  const warn = l.score.mate > 0 || (drop >= 150 && wcDrop >= 0.1);
  return { warn, sentence: warn ? `(legacy) ${mv.san} drops ${drop} cp` : null, reply: warn ? { uci: l.pv[0] } : null };
}

async function run() {
  if (!STATELESS) throw new Error('run mode must be stateless');
  const { threats, safety } = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const out = { threats: [], safety: [] };
  for (const t of ONLY === 'safety' ? [] : mine(threats)) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
      coldStart();
      // pick.cp: the candidate's evaluation from Voss's decision search (game.js aiTurn: main engine, multipv 5, engineMs)
      const mv = new Chess(t.fenBefore).move(t.san);
      const uci = mv.from + mv.to + (mv.promotion || '');
      const dec = await engines.main.analyze(t.fenBefore, { multipv: 5, movetime: 1400 });
      let line = dec.lines.find((l) => l.pv[0] === uci);
      if (!line) line = (await engines.main.analyze(t.fenBefore, { multipv: 1, movetime: 1400, searchmoves: [uci] })).lines[0];
      // as game.js startRead: the probe, then the Read's top-3 search queued behind it on the helper (stateless)
      const t0 = Date.now();
      let topP = null;
      const d = depths();
      const pp = (LEGACY ? legacyProbe : probeThreat)({ fen: t.fen, baseCp: scoreCp(line.score), top: () => topP });
      topP = engines.helper.analyze(t.fen, { multipv: 3, movetime: 250 });
      const p = await pp;
      const threatMs = Date.now() - t0;
      await topP;
      // depth: the null-move search's (the first helper search of the probe)
      runs.push({ real: !!p?.real, uci: p?.uci, gain: p?.gain, sentence: p?.sentence, threatMs, readMs: Date.now() - t0, depth: d[0] ?? null });
    }
    out.threats.push({ id: t.id, runs });
    console.log(`threat ${t.id}: ${runs.map((r) => (r.real ? r.uci : '-')).join(' ')}`);
  }
  // The threat the Read showed for the position (the reference's, as when the Read is right), for the safety check.
  const threatAt = new Map(threats.filter((t) => t.ref.real).map((t) => [t.fen, { real: true, uci: t.ref.uci }]));
  for (const s of ONLY === 'threats' ? [] : mine(safety)) {
    if (s.ref.skip) continue;
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
      coldStart();
      // baseCp as game.js checkMove passes it: the prediction check's best (the Read's multipv-3 helper search)
      const top = await engines.helper.analyze(s.fen, { multipv: 3, movetime: 250 });
      const baseCp = -scoreCp(top.lines[0].score);
      const t0 = Date.now();
      const d = depths();
      const r = await (LEGACY ? legacySafety : safetyCheck)({ fen: s.fen, from: s.uci.slice(0, 2), to: s.uci.slice(2, 4), promotion: s.uci[4], baseCp, threat: threatAt.get(s.fen) || null });
      runs.push({ warn: !!r.warn, sentence: r.sentence || null, reply: r.reply?.uci || null, recheck: r.recheck || null, ms: Date.now() - t0, depth: d[0] ?? null });
    }
    out.safety.push({ id: s.id, runs });
    console.log(`safety ${s.id}: ${runs.map((r) => (r.warn ? 'W' : '.')).join('')}`);
  }
  done(out);
}

// ---------- report ----------
// Which reference verdicts are clear. Centipawn scores from two searches, let alone two networks, drift apart as the
// evaluation grows (the lite network's +6.5 is the full network's +8), and the full network itself moved by up to
// 70 cp between its 2.5 s and 7.5 s searches near the threat cutoff. So the near band is NEAR_BAND cp on each side of a
// cutoff in a level position, widened by a quarter of the evaluation beyond 3 pawns (widen()). A threat verdict is
// also not clear when the full network's 2.5 s and 7.5 s searches disagree about it, or when it is a mate longer than
// 3 moves in a game already decided by 5 pawns.
// A real threat is clearly real only above the cutoff the app names threats at (threatCutoff: THREAT_CP plus a margin
// that grows with the evaluation), by MISS_BAND, and only when the reference's first search was above that cutoff too:
// a gain the full network itself puts under the app's cutoff at 2.5 s is not a clear miss (#59).
const NEAR_BAND = 75;
const MISS_BAND = 30;
const widen = (baseCp) => 0.25 * Math.max(0, Math.abs(baseCp ?? 0) - 300);
function threatClear(ref) {
  if (ref.mate) return ref.mate <= 3 || Math.abs(ref.baseCp) < 500;
  if (ref.settled || (ref.first && (ref.first.gain >= THREAT_CP) !== ref.real)) return false;
  if (!ref.real) return THREAT_CP - ref.gain >= NEAR_BAND + widen(ref.baseCp);
  const cutoff = threatCutoff(-ref.baseCp); // ref.baseCp is from Voss's side; threatCutoff only uses its size
  return ref.gain >= cutoff + MISS_BAND && (!ref.first || ref.first.gain >= cutoff);
}
// A case's disagreement counts when it happens in at least REPEAT of its runs (every run when there are fewer).
const REPEAT = 2;
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : 'n/a');
const quant = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
function report(fixture, res) {
  const T = new Map(fixture.threats.map((t) => [t.id, t])), S = new Map(fixture.safety.map((s) => [s.id, s]));
  const fails = [], flaky = [];
  // Per case: each kind of disagreement with how many of its runs show it, and the depths those runs reached.
  let caseFails = null;
  const fail = (key, msg, r) => { const f = caseFails.get(key) || { msg, n: 0, depths: [] }; f.n++; f.depths.push(r.depth ?? '?'); caseFails.set(key, f); };
  const closeCase = (n) => {
    for (const f of caseFails.values()) {
      const at = `${f.n}/${n} runs, depth ${f.depths.join(' ')}`;
      if (f.n >= Math.min(REPEAT, n)) fails.push(`${f.msg} (${at})`); else flaky.push(`${f.msg} (${at})`);
    }
  };
  const tDepth = [], sDepth = [];
  const depthText = (a) => { const d = a.filter((x) => x != null); return d.length ? `median ${quant(d, 0.5)}, p5 ${quant(d, 0.05)}, min ${Math.min(...d)}` : 'not recorded'; };
  let clearN = 0, clearOk = 0, nearN = 0, nearOk = 0, falseThreat = 0, wrongMove = 0, strictN = 0, strictOk = 0;
  const unverified = new Set();
  const tms = [], rms = [];
  const mx = (a) => (a.length ? Math.max(...a) : 'n/a');
  for (const { id, runs } of res.threats) {
    const ref = T.get(id).ref;
    const clear = threatClear(ref);
    caseFails = new Map();
    for (const r of runs) {
      tms.push(r.threatMs); rms.push(r.readMs); tDepth.push(r.depth ?? null);
      const ok = r.real === ref.real;
      if (clear) { clearN++; clearOk += ok; } else { nearN++; nearOk += ok; }
      if (ref.mate || Math.abs(ref.gain - THREAT_CP) >= 50) { strictN++; strictOk += ok; }
      if (r.real && !ref.real) { falseThreat++; fail('false', `threat ${id}: named ${r.sentence} (gain ${r.gain}); reference: no threat (gain ${ref.gain})`, r); }
      else if (!r.real && ref.real && clear) fail('missed', `threat ${id}: missed; reference ${ref.uci} gain ${ref.gain}${ref.mate ? ` mate ${ref.mate}` : ''}`, r);
      else if (r.real && ref.real) {
        const m = ref.moves.find((x) => x.uci === r.uci);
        if (!m) unverified.add(`${id} ${r.uci}`);
        else if (!m.mate && m.gain < THREAT_CP) { wrongMove++; fail(`wrong ${r.uci}`, `threat ${id}: named ${r.uci}, reference gain for it ${m.gain}`, r); }
      }
    }
    closeCase(runs.length);
  }
  let sClearN = 0, sClearOk = 0, sNearN = 0, sNearOk = 0, missed = 0, falseWarn = 0, sStrictN = 0, sStrictOk = 0, rescued = 0;
  const sms = [];
  for (const { id, runs } of res.safety) {
    const ref = S.get(id).ref;
    // Clear warn: allows a short mate (<= 3 moves), allows any mate from a position that was not already decided, or
    // drops >= 200 cp and >= 0.15 win chance. Clear quiet: drops < 100 cp. The rest (100-200 cp, or a long mate or a
    // big drop in a game already decided by 5+ pawns, where the win chance barely moves) can go either way.
    const shortMate = ref.allowsMate && ref.replyCp >= MATE_CP - 30;
    const w = widen(ref.baseCp);
    const clearWarn = S.get(id).kind === 'landing' ? ref.warn : shortMate || (ref.allowsMate && Math.abs(ref.baseCp) < 500) || (ref.drop >= 200 + w && ref.wcDrop >= 0.15);
    const clearQuiet = S.get(id).kind === 'landing' ? !ref.warn : !ref.allowsMate && ref.drop < 100 - w;
    const clear = clearWarn || clearQuiet;
    caseFails = new Map();
    for (const r of runs) {
      sms.push(r.ms); sDepth.push(r.depth ?? null);
      const ok = r.warn === ref.warn;
      if (clear) { sClearN++; sClearOk += ok; } else { sNearN++; sNearOk += ok; }
      if (ref.allowsMate || ref.drop >= 200 || ref.drop < 100) { sStrictN++; sStrictOk += ok; }
      if (r.recheck && r.warn) rescued++;
      if (!ok && clear) {
        if (clearWarn) { missed++; fail('missed', `safety ${id} (${S.get(id).kind}): no warning; reference drop ${ref.drop} cp, reply ${ref.reply}`, r); }
        else { falseWarn++; fail('false', `safety ${id}: warned "${r.sentence}"; reference drop ${ref.drop} cp`, r); }
      }
    }
    closeCase(runs.length);
  }
  const runsPer = res.threats[0]?.runs.length ?? res.safety[0]?.runs.length ?? RUNS;
  const lines = [
    `engine: stateless (lite network, single thread), empty hash each run${LEGACY ? ', LEGACY code (before the fix)' : ''}; ${runsPer} runs per case (a disagreement counts in ${Math.min(REPEAT, runsPer)}+ of them); reference: full network ${REF_MS} ms (near a cutoff ${REF_MS * 3} ms), 3 threads`,
    `threat probe: ${fixture.threats.length} positions (${fixture.threats.filter((t) => t.ref.real).length} with a real threat by the reference)`,
    `  clear cases agree: ${clearOk}/${clearN} (${pct(clearOk, clearN)}); near the cutoff or unstable in the reference agree: ${nearOk}/${nearN} (${pct(nearOk, nearN)})`,
    `  with a fixed band instead (|gain-${THREAT_CP}| >= 50 cp or mate, every game): ${strictOk}/${strictN} (${pct(strictOk, strictN)})`,
    `  named threat the reference calls no threat: ${falseThreat}; named move the reference says gains < ${THREAT_CP}: ${wrongMove}; named move outside the reference's top 3: ${[...unverified].join(', ') || 'none'}`,
    `  threat probe ms: median ${quant(tms, 0.5)}, p95 ${quant(tms, 0.95)}, max ${mx(tms)}; whole engine Read (probe + top-3): median ${quant(rms, 0.5)}, p95 ${quant(rms, 0.95)}, max ${mx(rms)}`,
    `  threat probe depth (null-move search): ${depthText(tDepth)}`,
    `safety check: ${res.safety.length} moves (${fixture.safety.filter((s) => s.ref.warn).length} the reference warns on)`,
    `  clear cases agree: ${sClearOk}/${sClearN} (${pct(sClearOk, sClearN)}); the rest (either answer acceptable) agree: ${sNearOk}/${sNearN} (${pct(sNearOk, sNearN)})`,
    `  with a fixed band instead (drop >= 200 or < 100 cp, or mate, every game): ${sStrictOk}/${sStrictN} (${pct(sStrictOk, sStrictN)})`,
    `  missed warnings (clear): ${missed}; false warnings (clear): ${falseWarn}; warnings found only by the confirmation search: ${rescued}`,
    `  safety check ms: median ${quant(sms, 0.5)}, p95 ${quant(sms, 0.95)}, max ${mx(sms)}`,
    `  safety check depth (first search): ${depthText(sDepth)}`,
  ];
  return { lines, fails, flaky };
}

// Prints the report; returns the exit code.
function printReport({ lines, fails, flaky }) {
  console.log('\n' + lines.join('\n'));
  if (flaky.length) console.log(`\n${flaky.length} disagreements in a single run of a case (flaky, not counted):\n  ${flaky.join('\n  ')}`);
  if (fails.length) console.log(`\n${fails.length} disagreements that count:\n  ${fails.join('\n  ')}`);
  else console.log('\nno disagreements that count');
  return fails.length ? 1 : 0;
}

if (MODE === 'reference') {
  if (SHARD) await reference();
  else {
    const r = await sharded('reference', ['--ref-ms', String(REF_MS)]);
    const order = buildCases();
    const byId = (list) => new Map(list.map((x) => [x.id, x]));
    await settle(r.threats);
    const ti = byId(r.threats), si = byId(r.safety);
    fs.writeFileSync(FIXTURE, JSON.stringify({ about: `Engine agreement set (playtest/engine-agreement.mjs): reference = Stockfish 19 full network, ${REF_MS} ms, 3 threads; results near a cutoff searched again for ${REF_MS * 3} ms; threat verdicts that flipped between the two searched for 20 s on 14 threads (settled).`,
      threats: order.threats.map((t) => ti.get(t.id)), safety: order.safety.map((s) => si.get(s.id)) }, null, 1) + '\n');
    console.log(`wrote ${FIXTURE}: ${r.threats.length} threat positions, ${r.safety.length} safety moves`);
    process.exit(0);
  }
} else if (MODE === 'run') {
  if (SHARD) await run();
  else {
    const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    const res = await sharded('run', ['--runs', String(RUNS), ...(ONLY ? ['--only', ONLY] : []), ...(LEGACY ? ['--legacy'] : [])]);
    if (opt('save')) fs.writeFileSync(opt('save'), JSON.stringify(res));
    process.exit(printReport(report(fixture, res)));
  }
} else if (MODE === 'settle') {
  const f = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  await settle(f.threats);
  f.about = f.about.replace(/;? ?threat verdicts that flipped.*$/, '') + '; threat verdicts that flipped between the two searched for 20 s on 14 threads (settled).';
  fs.writeFileSync(FIXTURE, JSON.stringify(f, null, 1) + '\n');
  process.exit(0);
} else if (MODE === 'report') {
  process.exit(printReport(report(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')), JSON.parse(fs.readFileSync(opt('from'), 'utf8')))));
} else {
  console.log('usage: node playtest/engine-agreement.mjs reference | settle | run [--runs N] [--jobs K] [--only threats|safety] [--legacy] [--save file] | report --from file');
  process.exit(2);
}
