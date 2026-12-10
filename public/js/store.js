// Browser-side game storage, used when the server is stateless (e.g. on Vercel).
// The current and recent games are kept whole; older ones are reduced to what the player profile needs.
const PREFIX = 'outplayed.game.';
const INDEX = 'outplayed.games';
const REPORT = 'outplayed.report';
const KEEP_FULL = 4;       // most recent games kept with every decision and transcript line
const HISTORY_MAX = 100;   // games sent with a request for the profile

const ls = window.localStorage;
const read = (k) => { try { return JSON.parse(ls.getItem(k)); } catch { return null; } };

function index() { return read(INDEX) || []; }
function writeIndex(ix) { ls.setItem(INDEX, JSON.stringify(ix)); }

// What buildProfile() on the server reads from an earlier game.
export function compact(rec) {
  return {
    id: rec.id, createdAt: rec.createdAt, status: rec.status, result: rec.result, termination: rec.termination,
    humanColor: rec.humanColor, aiColor: rec.aiColor, startFen: rec.startFen, rev: rec.rev, compact: true,
    moves: [],
    humanMoves: (rec.humanMoves || []).map(({ ply, at, label, san, bestSan, cpLoss, tags, fenBefore, phase, classification }) =>
      ({ ply, at, label, san, bestSan, cpLoss, tags, fenBefore, phase, classification })),
    gameTags: rec.gameTags || [],
    decisions: (rec.decisions || []).filter((d) => d.lesson?.teach).map(({ ply, at, lesson }) => ({ ply, at, lesson })),
  };
}

function writeGame(rec) {
  const key = PREFIX + rec.id;
  const data = JSON.stringify(rec);
  for (let attempt = 0; attempt < 30; attempt++) {
    try { ls.setItem(key, data); return; } catch (e) {
      if (!freeSpace(rec.id)) throw e;
    }
  }
}

// Out of room: shrink the oldest full game, or drop the oldest game entirely.
function freeSpace(keepId) {
  const ix = index().filter((x) => x.id !== keepId);
  const full = ix.filter((x) => !x.compact);
  if (full.length) {
    const victim = full[0];
    const rec = read(PREFIX + victim.id);
    if (rec) ls.setItem(PREFIX + victim.id, JSON.stringify(compact(rec)));
    victim.compact = true;
    writeIndex(index().map((x) => (x.id === victim.id ? victim : x)));
    return true;
  }
  if (ix.length) {
    ls.removeItem(PREFIX + ix[0].id);
    writeIndex(index().filter((x) => x.id !== ix[0].id));
    return true;
  }
  return false;
}

export function get(id) { return id ? read(PREFIX + id) : null; }

// Store a record the server sent back. The copy with the higher `rev` wins; transcript lines that only the other copy
// has (e.g. an answer to a question asked while a move was being processed) are kept.
export function put(incoming, adjust) {
  if (!incoming?.id) return null;
  const local = get(incoming.id);
  let rec = incoming;
  if (local && !local.compact) {
    const newer = (incoming.rev || 0) >= (local.rev || 0) ? incoming : local;
    const older = newer === incoming ? local : incoming;
    const have = new Set((newer.transcript || []).map((t) => t.id));
    const extra = (older.transcript || []).filter((t) => t?.id && !have.has(t.id));
    if (extra.length) newer.transcript = [...(newer.transcript || []), ...extra].sort((a, b) => String(a.at).localeCompare(String(b.at)));
    rec = newer;
  }
  adjust?.(rec);
  writeGame(rec);
  const ix = index().filter((x) => x.id !== rec.id);
  ix.push({ id: rec.id, createdAt: rec.createdAt, status: rec.status, compact: false });
  ix.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  writeIndex(ix);
  // keep only the most recent few games whole
  const full = ix.filter((x) => !x.compact && x.id !== rec.id);
  for (const x of full.slice(0, Math.max(0, full.length - KEEP_FULL))) {
    const r = get(x.id);
    if (r) ls.setItem(PREFIX + x.id, JSON.stringify(compact(r)));
    x.compact = true;
  }
  writeIndex(ix);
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

// Earlier games for the server's player profile (compact form), oldest first.
export function history(excludeId) {
  return index().filter((x) => x.id !== excludeId).slice(-HISTORY_MAX)
    .map((x) => get(x.id)).filter(Boolean).map((r) => (r.compact ? r : compact(r)));
}

export function count() { return index().length; }
export function getReport() { return read(REPORT); }
export function setReport(r) { try { ls.setItem(REPORT, JSON.stringify(r)); } catch {} }
