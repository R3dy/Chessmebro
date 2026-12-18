// Pure helpers behind the receipts (no DOM, no imports) so they can be unit-tested in node.
export const norm = (s) => String(s || '').replace(/[+#!?]/g, '');
export const SAN_RE = /^(?:\d+\.(?:\.\.)?)?(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=?[QRBN])?)[+#]?$/;
const MATERIAL_RE = /\b(?:pawn|piece|exchange|knight|bishop|rook|queen|material|up|down|ahead|behind)s?\b/i;

// Same splitting rule as the server (server/verify.js splitSentences): never breaks "12...Rd8" or "1.e4".
export function splitSentences(text) {
  const out = [];
  const re = /([.!?…]+["”')\]]?)(\s+)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    const end = m.index + m[1].length;
    if (/\b\d+\.{1,3}$/.test(text.slice(last, end)) && !/\b(?:ply|move)\s+\d+\.$/i.test(text.slice(last, end))) continue;
    out.push(text.slice(last, end).trim());
    last = end + m[2].length;
  }
  const rest = text.slice(last).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

// Checks of what he says about earlier games (server/verify-callbacks.js) carry a kind of their own (Arbiter, 6c04da2:
// a passed "5.Bh6 … last game" was labelled "Attack / defence / check").
const CALLBACK_KINDS = ['which game', 'count', 'earlier position', 'earlier location', 'which piece'];
export function claimKind(c) {
  if (c.kind === 'legality') return 'legality';
  if (c.prediction || c.via === 'legal recorded worry') return 'prediction';
  if (CALLBACK_KINDS.includes(c.kind)) return 'callback';
  if (['legal', 'line', 'history', 'earlier game record', 'piece stands there'].includes(c.via)) return 'move';
  if (c.via === 'material on the board') return 'material';
  if (['attacks on the board', 'defenders on the board', 'pin on the board', 'pawns on the board'].includes(c.via)) return 'relation';
  if (c.via === 'game record') return 'record';
  // engine checks (server/verify-engine.js): "Nd2: the best move" and "I'm winning"
  if (c.via === 'engine verdict' || /^\S+: (?:not )?.*\b(?:best|strongest|only|top)\b/i.test(c.token || '')) return 'best';
  if (c.via === 'engine evaluation') return 'evaluation';
  if (SAN_RE.test(String(c.token).trim())) return 'move';
  return MATERIAL_RE.test(c.token) && !/\b(?:attack|hit|guard|defend|protect|cover|check)/i.test(c.token) ? 'material' : 'relation';
}
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The words of a check as they appear in the sentence. Engine checks carry their own span and a token like
// "Re1: not the best move" (the move, then the phrase); "your knight … with zero backup" names its two ends.
const phraseOf = (c) => String(c.token || '').replace(/^[^\s:]+:\s*/, '').replace(/^not\s+/i, '').trim();
export function locateRanges(sentence, c) {
  const primary = locate(sentence, c);
  if (!primary) return [];
  const suffix = c.annotation && locate(sentence, c.annotation);
  return suffix ? [primary, suffix] : [primary];
}

export function locate(sentence, c) {
  const s = String(sentence || ''), low = s.toLowerCase();
  if (Array.isArray(c.span) && c.span[1] <= s.length) {
    const ph = phraseOf(c).toLowerCase();
    // "5.Bh6 … last game": each part lies inside the span (the words between were read too)
    const inSpan = low.slice(c.span[0], c.span[1]);
    if (!ph || ph.split(/\s*…\s*/).filter(Boolean).every((p) => inSpan.includes(p))) return [c.span[0], c.span[1]];
    return null;
  }
  const t = String(c.token || '').trim();
  if (!t) return null;
  if (t.includes('…')) {
    const parts = t.toLowerCase().split(/\s*…\s*/).filter(Boolean);
    const a = low.indexOf(parts[0]);
    if (a < 0) return null;
    const b = low.indexOf(parts.at(-1), a);
    if (b >= 0) return [a, b + parts.at(-1).length];
    // "Nf5 … My best reply": the server names the move first, whatever the word order in the sentence
    const at = parts.map((p) => [low.indexOf(p), p.length]);
    return at.some(([i]) => i < 0) ? null : [Math.min(...at.map(([i]) => i)), Math.max(...at.map(([i, n]) => i + n))];
  }
  const m = new RegExp(SAN_RE.test(t) ? `(^|[^A-Za-z0-9.])(${esc(t)})(?![A-Za-z0-9])` : `()(${esc(t)})`, 'i').exec(s);
  if (m) return [m.index + m[1].length, m.index + m[1].length + m[2].length];
  return SAN_RE.test(t) ? null : wordsInOrder(s, t) || bySquares(s, t);
}

// Last resort for tokens the server rewrote ("Bc3 is eyeing f6" checked as "the bishop on c3 is eyeing f6"): the
// stretch of the sentence from the first to the last square the token names, when the sentence names them all.
function bySquares(sentence, token) {
  const sqs = [...new Set(String(token).match(/[a-h][1-8]/g) || [])];
  if (!sqs.length) return null;
  // every place each square is named; then the tightest stretch that names them all (#45: "d5" also occurs in an
  // earlier "cxd5", which must not stretch the phrase over half the sentence)
  const at = sqs.map((q) => [...sentence.matchAll(new RegExp(`[A-Za-z]*${q}`, 'g'))].map((m) => [m.index, m.index + m[0].length]));
  if (at.some((x) => !x.length)) return null;
  let best = null;
  const walk = (i, lo, hi) => {
    if (best && hi - lo >= best[1] - best[0]) return;
    if (i === at.length) { best = [lo, hi]; return; }
    for (const [a, b] of at[i]) walk(i + 1, Math.min(lo, a), Math.max(hi, b));
  };
  walk(0, Infinity, -Infinity);
  // widen over the token's own words right next to it ("your c4 pawn … my d5 pawn" for "your pawn on c4 … d5 pawn")
  const own = new Set(String(token).toLowerCase().match(/[a-z0-9']+/g) || []);
  let [lo, hi] = best;
  for (let m; (m = /([A-Za-z0-9']+)\s+$/.exec(sentence.slice(0, lo))) && own.has(m[1].toLowerCase());) lo = m.index;
  for (let m; (m = /^\s+([A-Za-z0-9']+)/.exec(sentence.slice(hi))) && own.has(m[1].toLowerCase());) hi += m[0].length;
  return [lo, hi];
}

// Some server tokens are put together from parts of the sentence ("c5 … lost its babysitter" without the "…", or
// "Bishop 's" for "Bishop's"): find the token's words in order, close together.
function wordsInOrder(sentence, token) {
  const words = String(token).toLowerCase().replace(/[’]/g, "'").replace(/\s+'/g, "'").match(/[a-z0-9'+#=-]+/g) || [];
  if (!words.length) return null;
  const low = sentence.toLowerCase().replace(/[’]/g, "'");
  for (let start = low.indexOf(words[0]); start >= 0; start = low.indexOf(words[0], start + 1)) {
    let at = start + words[0].length, ok = true;
    for (const w of words.slice(1)) {
      const i = low.indexOf(w, at);
      if (i < 0 || i - at > 40) { ok = false; break; }
      at = i + w.length;
    }
    if (ok && at - start <= token.length * 2 + 40) return [start, at];
  }
  return null;
}

// How many times a claim's token occurs in a sentence (move tokens as whole words, phrases as substrings).
const occurrences = (sentence, check) => {
  if (Array.isArray(check.span) || String(check.token || '').includes('…')) return locate(sentence, check) ? 1 : 0;
  const t = String(check.token || '').trim();
  if (!SAN_RE.test(t) && !new RegExp(esc(t), 'i').test(sentence)) return locate(sentence, check) ? 1 : 0;
  if (!t) return 0;
  const re = SAN_RE.test(t) ? new RegExp(`(^|[^A-Za-z0-9.])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'gi')
    : new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  return (sentence.match(re) || []).length;
};

// Old interrupted captures stored a time, the victim and an attached
// citation as three consecutive checks. Only join that exact layout.
// In particular a shared ply, token or verdict alone proves nothing.
export function repairCaptureReceipts(verification) {
  const list = verification?.checks;
  if (!list) return verification;
  let checks, removed;
  for (let i = 2; i < list.length; i++) {
    const suffix = list[i];
    if (suffix.kind !== 'consequence' || !/^(?:with|by|to|at|on) /i.test(suffix.token)) continue;
    const head = list[i - 1], time = list[i - 2];
    if (head.annotation || !/^(?:my|your) /i.test(head.token) ||
        ![head, time].every(c => c.kind === 'consequence' && c.shownIndex === suffix.shownIndex &&
          c.removedIndex === suffix.removedIndex) ||
        !(head.span?.[1] < time.span?.[0] && time.span?.[1] < suffix.span?.[0]) ||
        head.ply !== suffix.ply || head.ok !== suffix.ok || head.via !== suffix.via || head.why !== suffix.why ||
        !(head.ok ? / is capture \d+ of that type$/.test(head.via) : /^capture order, date, square or players /.test(head.why))) continue;
    if (!head.ok) {
      const row = (removed || verification.removed)?.[head.removedIndex];
      const at = row?.bad?.findIndex((token, j) => token === head.token && row.bad[j + 1] === suffix.token);
      if (!(at >= 0)) continue;
      removed ??= verification.removed.slice();
      const bad = row.bad.slice();
      bad.splice(at + 1, 1);
      removed[head.removedIndex] = { ...row, bad };
    }
    checks ??= list.slice();
    checks[i - 1] = { ...head, annotation: { token: suffix.token, span: suffix.span } };
    checks[i] = null;
  }
  return checks ? { ...verification, checks: checks.filter(Boolean), removed: removed || verification.removed } : verification;
}

// The server records one list of checks per spoken line, in sentence order, including the checks of sentences it
// withheld. Give each check back to the sentence whose text contains it, in order, and never more often than the
// token occurs there. A passing check goes to a shown sentence (else a withheld one); a failing check only ever goes
// to a withheld sentence, since a shown sentence passed every check. Returns { shown: [[check]], withheld: [[check]] }.
export function assignChecks(sentences, verification) {
  verification = repairCaptureReceipts(verification);
  const rem = verification?.removed || [];
  const removed = rem.map((r) => r.sentence);
  const shown = sentences.map(() => []), withheld = removed.map(() => []);
  const room = (list, got, i, c) => occurrences(list[i], c) > got[i].filter((x) => x.token === c.token).length;
  const find = (list, got, from, c, ok = () => true) => {
    for (let i = from; i < list.length; i++) if (ok(i) && room(list, got, i, c)) return i;
    for (let i = 0; i < Math.min(from, list.length); i++) if (ok(i) && room(list, got, i, c)) return i;
    return -1;
  };
  let cs = 0, cr = 0;
  for (const c of verification?.checks || []) {
    // A sentence index is authoritative. Never recover an out-of-range
    // index by guessing from another sentence containing the same square.
    if (c.removedIndex != null) { withheld[c.removedIndex]?.push(c); continue; }
    if (c.shownIndex != null) { if (c.ok) shown[c.shownIndex]?.push(c); continue; }
    // Legacy records lack indices. An exact phrase in either list takes
    // priority over matching a square inside an unrelated move name.
    const exact = s => s.toLowerCase().includes(String(c.token).trim().toLowerCase());
    if (c.ok && !SAN_RE.test(c.token)) {
      const i = find(sentences, shown, cs, c, k => exact(sentences[k]));
      if (i >= 0) { shown[i].push(c); cs = i; continue; }
      const j = find(removed, withheld, cr, c, k => exact(removed[k]));
      if (j >= 0) { withheld[j].push(c); cr = j; continue; }
    }
    if (c.ok) {
      const i = find(sentences, shown, cs, c);
      if (i >= 0) { shown[i].push(c); cs = i; continue; }
    }
    const j = find(removed, withheld, cr, c, (k) => c.ok || (rem[k].bad || []).includes(c.token));
    if (j >= 0) { withheld[j].push(c); cr = j; continue; }
    // not found anywhere (a token the server rewrote beyond recognition): checks are recorded in sentence order, so it
    // belongs with the check before it. A failing check still only goes to a withheld sentence.
    if (!c.ok) { const k = rem.findIndex((r) => (r.bad || []).includes(c.token)); if (k >= 0) withheld[k].push(c); else if (removed.length) withheld[Math.min(cr, removed.length - 1)].push(c); }
    else if (sentences.length) shown[Math.min(cs, sentences.length - 1)].push(c);
  }
  return { shown, withheld };
}

// Per-game totals for the "withheld" counter.
export function tally(receipts) {
  let checked = 0, withheldSentences = 0, withheldClaims = 0;
  for (const R of receipts.values()) {
    if (!R.verification) continue;
    const verification = repairCaptureReceipts(R.verification);
    checked += (verification.checks || []).filter((c) => c.ok && c.removedIndex == null).length;
    for (const r of verification.removed || []) { withheldSentences++; withheldClaims += Math.max(1, (r.bad || []).length); }
  }
  return { checked, withheldSentences, withheldClaims };
}


// ---------------- what was NOT checked ----------------
// The checker only tests move names, material counts, attack / defence / check statements, the game record and the
// engine verdicts it can pin down. Everything else in a sentence is his own words. So that a receipt never reads as
// "this sentence is verified", every part of the sentence that no check covers is listed as not checked (#40):
// "Good.", "Qxe4 was juicier, though." and so on. A move check only shows the move exists, so the move name stays in
// its clause ("Qxe4 was juicier"); a clause that is nothing but checked move names is not listed.
const SPLIT_RE = /[,;:—–]|\.\s|[?!]\s|\s(?:and|but|so|while|because|which|then)\s|\u0001+/gi;
const TRIM_LEAD = /^[\s"'“”‘’.!?…()-]*/, TRIM_END = /[\s"'“”‘’.!?…()-]+$/;
const words = (t) => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’+#=-]*/gu) || []);

// Parts of the sentence no check covered, with where they sit in it.
function claimClauses(sentence, checks = []) {
  const orig = String(sentence || '');
  // Locate every check on the original sentence. Mask their union in a
  // separate buffer so a short claim cannot hide a longer overlapping one.
  const masked = orig.split('');
  // Reserve exact spans first. For checks without offsets consume one
  // literal occurrence at a time, independently for each distinct phrase.
  const lower = orig.toLowerCase(), used = new Map();
  const occurrence = (c) => {
    const key = String(c.token || '').trim().toLowerCase();
    if (!used.has(key)) used.set(key, new Set());
    const starts = used.get(key);
    if (!c.span && key && lower.includes(key)) {
      let i = lower.indexOf(key);
      while (i >= 0 && starts.has(i)) i = lower.indexOf(key, i + key.length);
      if (i < 0) return null;
      starts.add(i);
      return [i, i + key.length];
    }
    const span = locate(orig, c);
    if (span) starts.add(span[0]);
    return span;
  };
  const moveToks = new Set();
  for (const c of [...checks].sort((a, b) => Number(!!b.span) - Number(!!a.span))) {
    // A bare move check covers just SAN. An explicit legality predicate
    // has a separate verified range, just like its negative counterpart.
    if (claimKind(c) === 'move' && !c.annotation) { moveToks.add(norm(String(c.token).replace(/^\d+\.(\.\.)?/, '')).toLowerCase()); continue; }
    const ranges = c.annotation ? locateRanges(orig, c) : [occurrence(c)];
    for (const r of ranges) if (r) masked.fill('\u0001', r[0], r[1]);
  }
  const text = masked.join('');
  const parts = [];
  let from = 0;
  for (const m of [...text.matchAll(SPLIT_RE), { index: text.length, 0: '' }]) {
    const raw = text.slice(from, m.index);
    const lead = raw.match(TRIM_LEAD)[0].length;
    const cl = raw.slice(lead).replace(TRIM_END, '');
    from = m.index + m[0].length;
    const ws = words(cl);
    if (!ws.length) continue;
    // nothing but checked move names ("Rd1", "8.Ne4"): covered by the move rows
    if (ws.every((w) => moveToks.has(norm(w.replace(/^\d+\.(\.\.)?/, '')).toLowerCase()) || /^\d+$/.test(w))) continue;
    parts.push({ start: m.index - raw.length + lead, end: m.index - raw.length + lead + cl.length, n: ws.length });
  }
  // a lone word ("though", "too") joins the part next to it when nothing checked lies between them
  const joinable = (a, b) => text.slice(a.end, b.start) === orig.slice(a.end, b.start);
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].n > 1 || parts.length < 2) continue;
    const prev = parts[i - 1], next = parts[i + 1];
    if (prev && joinable(prev, parts[i])) { prev.end = parts[i].end; prev.n += 1; parts.splice(i--, 1); }
    else if (next && joinable(parts[i], next)) { next.start = parts[i].start; next.n += 1; parts.splice(i--, 1); }
  }
  return parts.map((p) => ({ text: text.slice(p.start, p.end).replace(/\s+/g, ' ').trim(), start: p.start, end: p.end }));
}
export const uncheckedClaims = (sentence, checks = []) => claimClauses(sentence, checks).map((c) => c.text);

// The "Not checked" list for one sentence: the server's own list of claims it could not check (verification.unchecked,
// from server/verify.js) merged with the clauses found above, without duplicates. Every claim the server lists
// appears (inside the clause that holds it, or as the words it covers in the sentence, which then absorb the clauses
// they overlap); nothing a check covered appears. Returns [{ text, kinds: [kind], whys: [why] }].
export function notChecked(sentence, checks = [], serverClaims = []) {
  const low = (t) => String(t || '').toLowerCase();
  const inside = (clause, claim) => low(claim.text).split(/\s*…\s*/).filter(Boolean).every((p) => low(clause).includes(p));
  const add = (it, c) => { if (c.kind && !it.kinds.includes(c.kind)) it.kinds.push(c.kind); if (c.why && !it.whys.includes(c.why)) it.whys.push(c.why); };
  let items = claimClauses(sentence, checks).map((cl) => ({ ...cl, kinds: [], whys: [] }));
  const rest = serverClaims.filter((c) => {
    const it = items.find((x) => inside(x.text, c));
    if (it) add(it, c);
    return !it;
  });
  for (const c of rest) {
    // the same words listed twice by the server (e.g. two kinds for one phrase) are one item
    const same = items.find((x) => low(x.text) === low(c.text));
    if (same) { add(same, c); continue; }
    const r = locate(sentence, { token: c.text });
    if (!r) { const it = { text: c.text, kinds: [], whys: [] }; add(it, c); items.push(it); continue; }
    // the claim's words in the sentence, widened over every clause they touch, which it replaces
    const hit = items.filter((x) => x.start != null && x.start < r[1] && x.end > r[0]);
    const start = Math.min(r[0], ...hit.map((x) => x.start)), end = Math.max(r[1], ...hit.map((x) => x.end));
    const it = { text: sentence.slice(start, end).replace(/\s+/g, ' ').trim(), start, end, kinds: [], whys: [] };
    for (const x of hit) { x.kinds.forEach((k) => add(it, { kind: k })); x.whys.forEach((w) => add(it, { why: w })); }
    add(it, c);
    items = items.filter((x) => !hit.includes(x));
    items.push(it);
  }
  return items.sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity)).map(({ text, kinds, whys }) => ({ text, kinds, whys }));
}

// The server's unchecked claims for one shown sentence (verification.unchecked is [{ sentence, claims }]).
export function serverUnchecked(verification, sentence, index) {
  const e = (verification?.unchecked || []).find(u => index != null && u.shownIndex != null
    ? u.shownIndex === index : String(u.sentence).trim() === String(sentence).trim());
  return e?.claims || [];
}

// Touch-screen layout of a bubble (#44 follow-up, design call): one sentence per row only for a long line (3 or more
// sentences, or over 20 words); a short line stays on one row so its beats read together.
export const bubbleRows = (sentences) => sentences.length >= 3 || sentences.join(' ').split(/\s+/).filter(Boolean).length > 20;
