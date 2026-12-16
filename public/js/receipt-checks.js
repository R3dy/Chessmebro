// Pure helpers behind the receipts (no DOM, no imports) so they can be unit-tested in node.
export const norm = (s) => String(s || '').replace(/[+#!?]/g, '');
export const SAN_RE = /^(?:\d+\.(?:\.\.)?)?(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=?[QRBN])?)[+#]?$/;
const MATERIAL_RE = /\b(?:pawn|piece|exchange|knight|bishop|rook|queen|material|up|down|ahead|behind)s?\b/i;

// Same splitting rule as the server (server/verify.js splitSentences): never breaks "12...Rd8" or "1.e4".
export function splitSentences(text) {
  const out = [];
  const re = /([.!?…]+["')\]]?)(\s+)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    const end = m.index + m[1].length;
    if (/\b\d+\.{1,3}$/.test(text.slice(last, end))) continue;
    out.push(text.slice(last, end).trim());
    last = end + m[2].length;
  }
  const rest = text.slice(last).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

export function claimKind(c) {
  if (['legal', 'line', 'history', 'earlier game record', 'piece stands there'].includes(c.via)) return 'move';
  if (c.via === 'material on the board') return 'material';
  if (c.via === 'attacks on the board') return 'relation';
  if (SAN_RE.test(String(c.token).trim())) return 'move';
  return MATERIAL_RE.test(c.token) && !/\b(?:attack|hit|guard|defend|protect|cover|check)/i.test(c.token) ? 'material' : 'relation';
}
// How many times a claim's token occurs in a sentence (move tokens as whole words, phrases as substrings).
const occurrences = (sentence, token) => {
  const t = String(token || '').trim();
  if (!t) return 0;
  const re = SAN_RE.test(t) ? new RegExp(`(^|[^A-Za-z0-9.])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'gi')
    : new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  return (sentence.match(re) || []).length;
};

// The server records one list of checks per spoken line, in sentence order, including the checks of sentences it
// withheld. Give each check back to the sentence whose text contains it, in order, and never more often than the
// token occurs there. A passing check goes to a shown sentence (else a withheld one); a failing check only ever goes
// to a withheld sentence, since a shown sentence passed every check. Returns { shown: [[check]], withheld: [[check]] }.
export function assignChecks(sentences, verification) {
  const rem = verification?.removed || [];
  const removed = rem.map((r) => r.sentence);
  const shown = sentences.map(() => []), withheld = removed.map(() => []);
  const room = (list, got, i, token) => occurrences(list[i], token) > got[i].filter((c) => c.token === token).length;
  const find = (list, got, from, token, ok = () => true) => {
    for (let i = from; i < list.length; i++) if (ok(i) && room(list, got, i, token)) return i;
    for (let i = 0; i < Math.min(from, list.length); i++) if (ok(i) && room(list, got, i, token)) return i;
    return -1;
  };
  let cs = 0, cr = 0;
  for (const c of verification?.checks || []) {
    if (c.ok) {
      const i = find(sentences, shown, cs, c.token);
      if (i >= 0) { shown[i].push(c); cs = i; continue; }
    }
    const j = find(removed, withheld, cr, c.token, (k) => c.ok || (rem[k].bad || []).includes(c.token));
    if (j >= 0) { withheld[j].push(c); cr = j; }
  }
  return { shown, withheld };
}

// Per-game totals for the "withheld" counter.
export function tally(receipts) {
  let checked = 0, withheldSentences = 0, withheldClaims = 0;
  for (const R of receipts.values()) {
    if (!R.verification) continue;
    checked += (R.verification.checks || []).filter((c) => c.ok).length;
    for (const r of R.verification.removed || []) { withheldSentences++; withheldClaims += Math.max(1, (r.bad || []).length); }
  }
  return { checked, withheldSentences, withheldClaims };
}

