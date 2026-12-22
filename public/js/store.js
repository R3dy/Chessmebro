// Browser-side game storage, used when the server is stateless (e.g. on Vercel).
// The current and recent games are kept whole; older ones are reduced to what the player profile needs.
//
// Never lose history (#56): at the browser's localStorage quota the newest game was left out of the index, and after
// a restart the profile's whole localStorage was empty. So:
//  - our keys stay under a budget well below every browser's quota; to make room the oldest full game is compacted
//    first, then the oldest games are dropped, never the game being saved;
//  - a game is written first and indexed second, each key in one setItem; and on load the index is rebuilt from the
//    game keys when the two disagree (a game without an index entry is re-indexed, an entry without a game dropped,
//    an unreadable index rebuilt), so a write cut short by a crash or a full disk loses nothing that was stored.
// Game numbers (`num`) count the player's own games in this browser in the order they were played; a game keeps its
// number when older games are compacted, dropped or not sent (Arbiter 8586496: the first game read as "game 97").
const PREFIX = 'outplayed.game.';
const INDEX = 'outplayed.games';
const REPORT = 'outplayed.report';
const SEQ = 'outplayed.gameSeq';   // the highest game number given to a game with a move in it
const KEEP_FULL = 4;               // most recent games kept with every decision and transcript line
const HISTORY_MAX = 100;           // games sent with a request for the profile
// Characters our game keys and index may use. Chrome and Firefox allow about 5.2M characters per origin, Safari about
// half that; staying under it means a save never meets the browser's quota.
export const BUDGET = 2_400_000;

const store = () => globalThis.window?.localStorage || globalThis.localStorage;
const read = (k) => { try { return JSON.parse(store().getItem(k)); } catch { return null; } };
const sortIx = (ix) => ix.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
const isPlayed = (rec) => (rec?.humanMoves?.length || 0) > 0;
const entryOf = (rec, size) => ({ id: rec.id, createdAt: rec.createdAt, status: rec.status, compact: !!rec.compact, num: rec.num, played: isPlayed(rec), size });

// A full store, as browsers report it (only that is answered by making room; any other failure is passed on).
const isQuota = (e) => e?.name === 'QuotaExceededError' || e?.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e?.code === 22 || e?.code === 1014 || /quota/i.test(String(e?.message));

function index() { const ix = read(INDEX); return Array.isArray(ix) ? ix.filter((x) => x?.id) : []; }
const used = (ix) => ix.reduce((s, x) => s + (x.size || 0) + PREFIX.length + x.id.length, 0) + JSON.stringify(ix).length;

// The index is written after the games it lists; when it cannot be written, older games make room for it.
function writeIndex(ix, keep) {
  for (let i = 0; i < 200; i++) {
    try { store().setItem(INDEX, JSON.stringify(ix)); return; } catch (e) {
      if (!isQuota(e) || !freeSpace(ix, keep)) throw e;
    }
  }
}

// Out of room: shrink the oldest full game, or drop the oldest game entirely. `keep`: ids never touched (the game
// being saved). Changes `ix` in place; the caller writes it. False when nothing is left to free.
function freeSpace(ix, keep = new Set()) {
  const full = ix.filter((x) => !x.compact && !keep.has(x.id));
  if (full.length) {
    const victim = full[0];
    const rec = read(PREFIX + victim.id);
    if (rec) {
      const data = JSON.stringify(compact(rec));
      try { store().setItem(PREFIX + victim.id, data); victim.size = data.length; } catch { store().removeItem(PREFIX + victim.id); ix.splice(ix.indexOf(victim), 1); return true; }
    }
    victim.compact = true;
    return true;
  }
  const old = ix.find((x) => !keep.has(x.id));
  if (old) {
    store().removeItem(PREFIX + old.id);
    ix.splice(ix.indexOf(old), 1);
    return true;
  }
  return false;
}

// Rebuild the index from the stored games where they disagree, and number games stored before numbering.
export function recover() {
  const ls = store();
  if (!ls) return [];
  const raw = read(INDEX);
  let changed = !Array.isArray(raw);
  const byId = new Map((Array.isArray(raw) ? raw : []).filter((x) => x?.id).map((x) => [x.id, x]));
  const present = new Set();
  const keys = [];
  for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k && k.startsWith(PREFIX)) keys.push(k); }
  for (const k of keys) {
    const id = k.slice(PREFIX.length);
    const data = ls.getItem(k) || '';
    let e = byId.get(id);
    if (!e || e.played === undefined || e.size == null) {
      let rec = null;
      try { rec = JSON.parse(data); } catch {}
      if (!rec || rec.id !== id) { ls.removeItem(k); byId.delete(id); changed = true; continue; }
      e = { ...entryOf(rec, data.length), ...(e?.num ? { num: e.num } : {}) };
      byId.set(id, e);
      changed = true;
    }
    present.add(id);
  }
  for (const id of [...byId.keys()]) if (!present.has(id)) { byId.delete(id); changed = true; }
  const ix = sortIx([...byId.values()]);
  if (number(ix)) changed = true;
  if (changed) { try { writeIndex(ix, new Set()); } catch {} }
  return ix;
}

// Give a number to every played game that has none, in the order played. True when anything changed.
function number(ix) {
  let top = Math.max(Number(store().getItem(SEQ)) || 0, ...ix.filter((x) => x.played && x.num > 0).map((x) => x.num));
  let changed = false;
  for (const x of ix) if (x.played && !(x.num > 0)) { x.num = ++top; changed = true; }
  if (top > (Number(store().getItem(SEQ)) || 0)) { try { store().setItem(SEQ, String(top)); } catch {} }
  return changed;
}

// The number the next new game gets.
export function nextNum() {
  const ix = index();
  return 1 + Math.max(Number(store().getItem(SEQ)) || 0, 0, ...ix.filter((x) => x.played && x.num > 0).map((x) => x.num));
}

// What buildProfile() on the server reads from an earlier game. Voss's reply to each tagged move is kept, so a
// callback can say what happened next ("I took it with 9...dxe3").
export function compact(rec) {
  const byPly = new Map((rec.moves || []).map((m) => [m.ply, m]));
  return {
    id: rec.id, createdAt: rec.createdAt, status: rec.status, result: rec.result, termination: rec.termination,
    humanColor: rec.humanColor, aiColor: rec.aiColor, startFen: rec.startFen, rev: rec.rev, num: rec.num, compact: true,
    // Legacy compact histories omitted empty tag lists. A missing list
    // in a newly compacted record instead means a grade was unavailable.
    explicitTags: !rec.compact || rec.explicitTags,
    // The grade list can end early. Preserve the independent length
    // of the played score, including a final move without a grade.
    scorePlies: rec.compact ? rec.scorePlies : rec.moves?.length,
    moves: [],
    humanMoves: (rec.humanMoves || []).map(({ ply, at, label, san, uci, bestSan, cpLoss, tags, tagsUnknown, fenBefore, phase, classification, reply, isBest, refined, bestCpHuman, playedCpHuman }) => {
      const next = reply || byPly.get(ply + 1) || null;
      return { ply, at, label, san, uci: uci || byPly.get(ply)?.uci, bestSan, cpLoss, tags, tagsUnknown, fenBefore, phase, classification,
        // Preserve the inputs to enginePosFromHuman's tie rule. The
        // recorded first choice alone does not determine a tied grade.
        ...(isBest && { isBest }), ...(typeof refined === 'boolean' && { refined }),
        ...(cpLoss <= 10 && { bestCpHuman, playedCpHuman }),
        ...(next ? { reply: { san: next.san, uci: next.uci, label: next.label } } : {}) };
    }),
    gameTags: rec.gameTags || [],
    decisions: (rec.decisions || []).filter((d) => d.lesson?.teach).map(({ ply, at, lesson }) => ({ ply, at, lesson })),
  };
}

function writeGame(rec, keepIds = []) {
  const key = PREFIX + rec.id;
  const data = JSON.stringify(rec);
  const ix = index();
  const keep = new Set([rec.id, ...keepIds]);
  const old = ix.find((x) => x.id === rec.id);
  // stay under the budget: make room before writing
  while (used(ix) - (old?.size || 0) + data.length > BUDGET && freeSpace(ix, keep)) { /* freed one */ }
  for (let attempt = 0; ; attempt++) {
    try { store().setItem(key, data); break; } catch (e) {
      if (!isQuota(e) || attempt > 200 || !freeSpace(ix, keep)) { try { writeIndex(ix, keep); } catch {} throw e; }
    }
  }
  const e = { ...entryOf(rec, data.length), num: rec.num ?? old?.num };
  const at = ix.findIndex((x) => x.id === rec.id);
  if (at >= 0) ix[at] = e; else ix.push(e);
  sortIx(ix);
  number(ix);
  writeIndex(ix, keep);
  return e;
}

// A stored game, with its number from the index when the record was saved before numbering.
export function get(id) {
  const r = id ? read(PREFIX + id) : null;
  if (r && r.num == null) { const x = index().find((g) => g.id === id); if (x?.num) r.num = x.num; }
  return r;
}

// Fields the server does not read, left out of the copy of the current game a request carries (see forRequest), and
// put back from the browser's copy when the server's updated record comes back.
const DECISION_KEEP = ['ply', 'at', 'label', 'san', 'fenBefore', 'evalCp', 'evalMate', 'engineDepth', 'engineBest', 'deviatedFromEngine', 'strength', 'lesson', 'complete', 'error'];
const HUMAN_KEEP = ['ply', 'at', 'san', 'uci', 'label', 'fenBefore', 'fenAfter', 'phase', 'classification', 'cpLoss', 'wcLoss', 'isBest', 'onlyMoveGap', 'bestSan', 'bestLine', 'bestLineSans', 'bestCpHuman', 'playedCpHuman', 'refined', 'tags'];
const LINE_KEEP = ['id', 'at', 'speaker', 'kind', 'ply', 'text', 'withheld', 'category', 'resultKnown'];
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

// The copy of the current game a request carries (issue 5 of Arbiter 8586496: about 300 KB by move 30, sent twice
// per move). `kind`:
//  - 'check' (the safety check while a move is picked): the moves and Voss's last plan only; nothing is saved.
//  - 'turn': everything the server reads for a move, an answer or the end of the game: the last 3 decisions and last
//    2 analysed moves whole, older ones without the engine candidates, feature lists and model metadata; transcript
//    lines without their verification, which the browser already has.
// A game last checked by another verifier (`verifier` differs) goes whole: the server re-checks its saved lines (#44)
// and needs everything they were checked against.
export function forRequest(rec, kind, verifier) {
  if (!rec) return rec;
  if (kind === 'check') {
    const ply = rec.moves.length;
    return {
      id: rec.id, createdAt: rec.createdAt, startFen: rec.startFen, customStart: rec.customStart, humanColor: rec.humanColor, aiColor: rec.aiColor,
      trash: rec.trash, strength: rec.strength, status: rec.status, result: rec.result, termination: rec.termination, num: rec.num, rev: rec.rev,
      verifiedWith: rec.verifiedWith, moves: rec.moves, humanMoves: [], transcript: [], objectives: [], evals: [], gameTags: [], latency: [],
      decisions: rec.decisions.filter((d) => d.ply === ply).map((d) => ({ ...pick(d, DECISION_KEEP), intent: d.intent })),
      aiThreats: (rec.aiThreats || []).filter((t) => t.ply === ply), lite: 'check',
    };
  }
  if (verifier && rec.verifiedWith !== verifier) return rec;
  const d = rec.decisions || [], h = rec.humanMoves || [];
  return {
    ...rec, lite: 'turn', latency: [],
    decisions: d.map((x, i) => (i >= d.length - 3 ? x : pick(x, DECISION_KEEP))),
    humanMoves: h.map((x, i) => (i >= h.length - 2 ? x : pick(x, HUMAN_KEEP))),
    transcript: (rec.transcript || []).map((t) => pick(t, LINE_KEEP)),
  };
}

// Put back what forRequest left out: fields the server's copy lacks are taken from the browser's copy.
function restore(rec, local) {
  delete rec.lite;
  if (!local) return rec;
  const fill = (arr, old, key) => {
    const by = new Map((old || []).map((x) => [x?.[key], x]));
    for (const x of arr || []) { const o = by.get(x?.[key]); if (o && o !== x) for (const k of Object.keys(o)) if (!(k in x)) x[k] = o[k]; }
  };
  fill(rec.decisions, local.decisions, 'ply');
  fill(rec.humanMoves, local.humanMoves, 'ply');
  fill(rec.transcript, local.transcript, 'id');
  rec.latency = [...(local.latency || []), ...(rec.latency || [])];
  return rec;
}

// Store a record the server sent back. The copy with the higher `rev` wins; transcript lines that only the other copy
// has (e.g. an answer to a question asked while a move was being processed) are kept.
export function put(incoming, adjust) {
  if (!incoming?.id) return null;
  const local = get(incoming.id);
  let rec = incoming;
  if (incoming.lite) restore(incoming, local && !local.compact ? local : null);
  if (local && !local.compact) {
    const newer = (incoming.rev || 0) >= (local.rev || 0) ? incoming : local;
    const older = newer === incoming ? local : incoming;
    const have = new Set((newer.transcript || []).map((t) => t.id));
    const extra = (older.transcript || []).filter((t) => t?.id && !have.has(t.id));
    if (extra.length) newer.transcript = [...(newer.transcript || []), ...extra].sort((a, b) => String(a.at).localeCompare(String(b.at)));
    rec = newer;
  }
  if (rec.num == null && local?.num != null) rec.num = local.num;
  // a record from elsewhere (an import, a copy from another browser) may carry a number another game here already has:
  // it gets the next free one instead, so no two games share a number (#68: an import made games 1, 2, 3, 2)
  if (rec.num != null && index().some((x) => x.id !== rec.id && x.num === rec.num)) delete rec.num;
  adjust?.(rec);
  // keep only the most recent few games whole (before writing, so the room is there)
  const ix = index();
  const full = ix.filter((x) => !x.compact && x.id !== rec.id);
  let shrunk = false;
  for (const x of full.slice(0, Math.max(0, full.length - KEEP_FULL))) {
    const r = get(x.id);
    if (r) { const data = JSON.stringify(compact(r)); try { store().setItem(PREFIX + x.id, data); x.size = data.length; } catch {} }
    x.compact = true;
    shrunk = true;
  }
  if (shrunk) writeIndex(ix, new Set([rec.id]));
  const e = writeGame(rec);
  if (rec.num == null && e.num != null) rec.num = e.num;
  return rec;
}

export function update(id, fn) {
  const rec = get(id);
  if (!rec) return;
  fn(rec);
  writeGame(rec);
}

export function latestActive() {
  const x = index().filter((g) => g.status === 'active' && !g.compact).at(-1);
  return x ? get(x.id) : null;
}

// A saved rank can involve a quiet, untagged move. Carry its actual
// grade and board for the cited turns only. The verifier resolves game,
// actor and SAN, including conflicting rows for the same ply.
function rankedTurns(rec) {
  const turns = new Set();
  function collect(text) {
    if (!text || !/\b(?:best|top|first)\b/i.test(text)) return;
    for (const [, n, black] of text.matchAll(/\b(\d+)\.(\.\.)?\s*(?=[KQRBNOa-h])/g)) {
      turns.add(2 * n - (black ? 0 : 1));
    }
  }
  for (const line of rec?.transcript || []) collect(line.text);
  if (rec?.review) collect(JSON.stringify(rec.review));
  return turns;
}

// An untagged move that cost a hung piece's worth keeps its position
// even without a rank, so the server can reconstruct the tag (#72).
function slim(r, turns) {
  // Keep an explicit empty grade distinct from a missing or malformed one.
  const valid = tags => Array.isArray(tags) && tags.every(t => typeof t?.tag === 'string' && t.tag);
  const unknown = m => m.tagsUnknown || (!valid(m.tags) && (r.explicitTags || m.tags !== undefined));
  const tagOf = (t) => ({ tag: t.tag, detail: t.detail });
  return { ...r, humanMoves: (r.humanMoves || []).map((m) => (valid(m.tags) && m.tags.length ? { ...m, tags: m.tags.map(tagOf) }
    : { ply: m.ply, at: m.at, label: m.label, san: m.san, cpLoss: m.cpLoss, phase: m.phase, classification: m.classification,
      // Untagged moves can repeat a piece or answer a delayed capture. Old compact records lack UCI.
      uci: m.uci, reply: m.reply, tags: valid(m.tags) ? [] : undefined,
      // JSON drops undefined. Keep corrupt grades distinct even when
      // sending an old compact game without the explicitTags flag.
      ...(unknown(m) && { tagsUnknown: true }),
      ...(turns.has(m.ply) && { bestSan: m.bestSan, isBest: m.isBest, refined: m.refined,
        bestCpHuman: m.bestCpHuman, playedCpHuman: m.playedCpHuman }),
      ...((turns.has(m.ply) || m.cpLoss >= 150 || !m.uci || m.ply === 2 || /^O-O/.test(m.san)) && m.fenBefore ? { fenBefore: m.fenBefore } : {}) })),
    gameTags: (r.gameTags || []).map((t) => ({ ...t, label: undefined, category: undefined })) };
}

// Earlier games for the server's player profile (compact form), oldest first, each with its game number.
export function history(excludeId, rec = excludeId && read(PREFIX + excludeId)) {
  const turns = rankedTurns(rec);
  const ix = index();
  return ix.filter((x) => x.id !== excludeId).slice(-HISTORY_MAX)
    .map((x) => { const r = read(PREFIX + x.id); return r ? { ...(r.compact ? r : compact(r)), num: r.num ?? x.num } : null; })
    .filter(Boolean).map(r => slim(r, turns));
}

export function count() { return index().length; }
export function getReport() { return read(REPORT); }
export function setReport(r) { try { store().setItem(REPORT, JSON.stringify(r)); } catch {} }

if (store()?.setItem) { try { recover(); } catch {} }
