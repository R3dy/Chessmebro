// Fact-checking of generated speech: every move token must be legal somewhere relevant,
// appear in a verified line, or exist in the game history (with the right move number),
// every stated material balance must match the board (see verifyMaterial below), and every stated
// attack, defence or check must hold on the board (see verifyRelations below).
import { Chess } from 'chess.js';
import { extractSanTokens } from './chess/motifs.js';

const norm = (s) => (s || '').replace(/[+#!?]/g, '');

// Is a piece of the SAN letter's kind (either colour) on the token's square, e.g. "Bc3"?
function standsOn(fen, token) {
  const p = boardOf(fen)[token.slice(1)];
  return !!p && p.type === token[0].toLowerCase();
}

export function buildHistory(rec) {
  return rec.moves.map((m) => ({ label: m.label, san: norm(m.san), num: Number(m.label.match(/^(\d+)/)[1]), color: m.color }));
}

// past: move references taken from recorded evidence of earlier games ({ labels, sans } sets).
export function verifyText(text, { fens = [], lines = [], history = [], past = null, voss = null }) {
  const legal = new Set();
  for (const f of fens) {
    try { for (const m of new Chess(f).moves()) legal.add(norm(m)); } catch {}
  }
  const inLines = new Set(lines.flat().map(norm));
  const hist = new Set(history.map((h) => h.san));
  const checked = [], bad = [];
  for (const t of extractSanTokens(text)) {
    const san = norm(t.token);
    if (t.numbered) {
      const m = t.raw.match(/^(\d+)\.(\.\.)?/);
      const num = Number(m[1]), color = m[2] ? 'b' : 'w';
      const inHist = history.some((h) => h.num === num && h.color === color && h.san === san);
      // numbered references may also point into a verified future line (e.g. "after 15.Nd5 Qxd5")
      const inLine = inLines.has(san);
      const inPast = !!past?.labels.has(norm(t.raw));
      const ok = inHist || inLine || inPast;
      checked.push({ token: t.raw, ok, via: inHist ? 'history' : inLine ? 'line' : inPast ? 'earlier game record' : null });
      if (!ok) bad.push(t.raw);
      continue;
    }
    if (t.bareSquare) continue; // "the f7 square" is not a move claim
    const inPast = !!past?.sans.has(san);
    // "now Bc3 is eyeing f6": a piece letter and square naming where that piece already stands is a location
    const here = !legal.has(san) && /^[KQRBN][a-h][1-8]$/.test(t.token) && fens.some((f) => standsOn(f, t.token));
    const ok = legal.has(san) || inLines.has(san) || hist.has(san) || inPast || here;
    checked.push({ token: t.token, ok, via: legal.has(san) ? 'legal' : inLines.has(san) ? 'line' : hist.has(san) ? 'history' : inPast ? 'earlier game record' : here ? 'piece stands there' : null });
    if (!ok) bad.push(t.token);
  }
  const mat = verifyMaterial(text, { fens, lines, voss });
  checked.push(...mat.checked); bad.push(...mat.bad);
  const rel = verifyRelations(text, { fens, lines, voss });
  checked.push(...rel.checked); bad.push(...rel.bad);
  return { checked, bad, ok: bad.length === 0 };
}

// Split into sentences without breaking "12...Rd8" or "1.e4".
export function splitSentences(text) {
  const out = [];
  let buf = '';
  const re = /([.!?…]+["')\]]?)(\s+)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    const end = m.index + m[1].length;
    const piece = text.slice(last, end);
    // don't split after a move number like "12." or "12..."
    if (/\b\d+\.{1,3}$/.test(piece)) continue;
    buf += piece;
    out.push(buf.trim()); buf = '';
    last = end + m[2].length;
  }
  const rest = text.slice(last).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

// Remove sentences that contain unverifiable move claims.
export function scrubText(text, ctx) {
  const kept = [], removed = [], checks = [];
  for (const s of splitSentences(text)) {
    const v = verifyText(s, ctx);
    checks.push(...v.checked);
    if (v.ok) kept.push(s); else removed.push({ sentence: s, bad: v.bad });
  }
  return { text: kept.join(' '), removed, checks };
}

// Split a growing buffer into complete sentences; `rest` is the untouched tail (whitespace preserved).
export function takeSentences(text, final = false) {
  const ready = [];
  const re = /([.!?…]+["')\]]?)(\s+)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    const end = m.index + m[1].length;
    if (/\b\d+\.{1,3}$/.test(text.slice(last, end))) continue; // "12." or "12..." is a move number
    const sentence = text.slice(last, end).trim();
    if (sentence) ready.push(sentence);
    last = end + m[2].length;
  }
  let rest = text.slice(last);
  if (final) { if (rest.trim()) ready.push(rest.trim()); rest = ''; }
  return { ready, rest };
}

// Move references that appear in recorded evidence text (earlier games), usable by verifyText.
export function pastRefs(...texts) {
  const labels = new Set(), sans = new Set();
  for (const t of texts) for (const tok of extractSanTokens(String(t || ''))) {
    if (tok.numbered) labels.add(norm(tok.raw));
    sans.add(norm(tok.token));
  }
  return { labels, sans };
}

// ---- Material claims -------------------------------------------------------------------------
// A sentence that states a material count or balance ("a piece down", "up the exchange", "three
// pawns up", "my extra queen") is checked against the board (P=1, N=B=3, R=5, Q=9). A claim that
// does not match the balance in any position of the context is a failed check, like an
// unverifiable move. `voss` is the speaker's colour ('w' or 'b'); without it claims cannot be
// attributed, so they are not checked.

const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9 };
function fenMaterial(fen) {
  const counts = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const ch of String(fen).split(' ')[0]) {
    const t = ch.toLowerCase();
    if (t in VAL) counts[ch === t ? 'b' : 'w'][t]++;
  }
  const pts = (c) => Object.entries(counts[c]).reduce((s, [t, n]) => s + VAL[t] * n, 0);
  return { counts, points: { w: pts('w'), b: pts('b') } };
}

const NUMS = { a: 1, an: 1, one: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const NOUN = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', piece: 'piece', 'minor piece': 'piece', exchange: 'x', point: 'pt' };
const NUM_RE = `(?:a|an|one|single|two|three|four|five|six|seven|eight|nine|ten|\\d+)`;
const NOUN_RE = `(?:minor\\s+piece|pawn|knight|bishop|rook|queen|piece|exchange|point)(?:s'|'s|s)?`;
const UNIT_RE = `(?:(?:${NUM_RE}|the)\\s+)?(?:(?:full|whole|clean|entire|extra)\\s+)?${NOUN_RE}`;
// "a piece and a pawn", "a rook and change", "two queens' worth", "the exchange and a pawn"
const AMT_RE = `${UNIT_RE}(?:\\s+(?:and|plus)\\s+${UNIT_RE})*(?:\\s+worth)?(?:\\s+(?:and|plus)\\s+(?:some\\s+)?change)?(?:\\s+of\\s+material)?`;
const BE = `(?:i'm|im|i\\s+am|you're|youre|you\\s+are|we're|white's|black's|white\\s+is|black\\s+is|is|are|was|were|be|been|being|stay|stays|remain|remains|still|now|already|just|only|even|clearly|easily|i|you)`;
const UP = `(?:up|ahead|down|behind)`;
const CLAIM_RES = [
  // "I'm up a piece", "still down a rook and change", "Up a queen, I trade."
  { re: new RegExp(`(?:^|\\b${BE}\\s+)(?:(?:by|a\\s+full|fully)\\s+)?(${UP})\\s+(?:by\\s+)?(${AMT_RE})`, 'gi'), dir: 1, amt: 2 },
  // "a piece and pawn up", "you're still a bishop down", "A queen down and ..."
  { re: new RegExp(`(?:^|\\b${BE}\\s+)(${AMT_RE})\\s+(${UP})(?=\\s*$|\\s*[,;:.!?…—-]|\\s+(?:and|now|here|already|still|in\\s+material|on\\s+material)\\b)`, 'gi'), dir: 2, amt: 1 },
  // "my extra queen", "an extra piece"
  { re: new RegExp(`\\b(extra|spare)\\s+(${NOUN_RE})`, 'gi'), dir: 1, amt: 2, extra: true },
];

function parseAmount(s) {
  const t = s.toLowerCase().replace(/[’]/g, "'");
  const change = /\b(?:and|plus)\s+(?:some\s+)?change\b/.test(t);
  let value = 0, pawnsOnly = true, exchange = false, units = 0;
  const unitRe = new RegExp(`(?:(${NUM_RE}|the)\\s+)?(?:(?:full|whole|clean|entire|extra)\\s+)?(minor\\s+piece|pawn|knight|bishop|rook|queen|piece|exchange|point)`, 'g');
  let m;
  while ((m = unitRe.exec(t))) {
    const n = m[1] && m[1] !== 'the' ? (NUMS[m[1]] ?? Number(m[1])) : 1;
    const k = NOUN[m[2].replace(/\s+/g, ' ')];
    units++;
    if (k === 'x') { exchange = true; value += 2 * n; pawnsOnly = false; continue; }
    if (k === 'pt') { value += n; continue; } // points are counted exactly
    if (k !== 'p') pawnsOnly = false;
    value += (k === 'piece' ? 3 : VAL[k]) * n;
  }
  if (!units) return null;
  const pointsOnly = /\bpoints?\b/.test(t) && !/\b(?:pawn|knight|bishop|rook|queen|piece|exchange)/.test(t);
  // accepted balance range for the claimant: exact for pawns and points, an understatement of at most
  // one pawn for pieces, one to three pawns more for "and change", and ±1 for "the exchange".
  // Queen-sized amounts (9 or more) are rough: "a queen up" means at least 8 and "two queens' worth"
  // at least 17. Smaller amounts stay exact below, so +3 is not "a piece and a pawn" and +4 not "a rook".
  let lo = value, hi = value;
  if (change) { lo = value + 1; hi = value + 3; }
  else if (exchange) { lo = value - 1; hi = value + 1; }
  else if (value >= 9 && !pointsOnly) { lo = value - 1; hi = Infinity; }
  else if (!pawnsOnly && !pointsOnly) hi = value + 1;
  return { value, lo, hi, exchange, text: s.trim() };
}

const SUBJ = [
  { re: /\b(?:i|i'm|im|i've|i'll|me|my|mine|myself|we|we're|our)\b/gi, who: 'voss' },
  { re: /\b(?:you|you're|youre|you've|you'll|your|yours|yourself)\b/gi, who: 'human' },
  { re: /\bwhite(?:'s)?\b/gi, who: 'w' },
  { re: /\bblack(?:'s)?\b/gi, who: 'b' },
];
function subjects(text) {
  const out = [];
  for (const { re, who } of SUBJ) for (const m of text.matchAll(re)) out.push({ at: m.index, who });
  return out.sort((a, b) => a.at - b.at);
}

// Clause-level claims: [{ claim, side: 'voss'|'human'|'w'|'b'|null, sign: +1|-1, negated, future, extra }]
export function materialClaims(sentence) {
  // vocatives ("my friend") address the listener; they are not the subject of a claim
  const text = String(sentence).replace(/[’]/g, "'").replace(/\bmy\s+(?:friend|dear|man|boy|guy|pal)\b/gi, '');
  const sentSubj = [...new Set(subjects(text).map((s) => s.who))];
  const claims = [];
  for (const clause of text.split(/\s*(?:[,;:()—–]|\s-\s|\bbut\b|\bwhile\b|\bwhereas\b|\bbecause\b|\bso\b)\s*/i)) {
    if (!clause) continue;
    // "when you're a piece up, trade": a generic "you", not a claim about this board
    if (/^(?:when|whenever)\s+(?:you're|you\s+are|youre)\b/i.test(clause)) continue;
    const subj = subjects(clause);
    const negated = /\b(?:not|no\s+longer|never|n't)\b|n't\b/i.test(clause);
    const future = /\b(?:if|would|will|'ll|after|once|when|unless|could|might|going\s+to)\b|'ll\b/i.test(clause);
    for (const spec of CLAIM_RES) {
      spec.re.lastIndex = 0;
      for (const m of clause.matchAll(spec.re)) {
        const dirWord = spec.extra ? 'up' : m[spec.dir].toLowerCase();
        const amt = parseAmount(spec.extra ? `a ${m[spec.amt]}` : m[spec.amt]);
        if (!amt) continue;
        const at = m.index + m[0].indexOf(m[spec.amt]);
        const before = subj.filter((s) => s.at < at);
        const after = subj.filter((s) => s.at >= at);
        const side = before.length ? before[before.length - 1].who : after.length ? after[0].who : sentSubj.length === 1 ? sentSubj[0] : null;
        claims.push({ phrase: m[0].trim(), ...amt, side, sign: /up|ahead/.test(dirWord) ? 1 : -1, negated, future, extra: !!spec.extra, noun: spec.extra ? m[spec.amt].toLowerCase().replace(/s$|'s$|s'$/, '') : null });
      }
    }
  }
  // the same words can match two patterns; keep one claim per phrase position
  const seen = new Set();
  return claims.filter((c) => { const k = c.text + c.side + c.sign; if (seen.has(k)) return false; seen.add(k); return true; });
}

function claimHolds(c, mat, voss) {
  const colors = c.side === 'voss' ? [voss] : c.side === 'human' ? [voss === 'w' ? 'b' : 'w'] : c.side === 'w' || c.side === 'b' ? [c.side] : ['w', 'b'];
  return colors.some((col) => {
    const opp = col === 'w' ? 'b' : 'w';
    const bal = (mat.points[col] - mat.points[opp]) * c.sign;
    let ok = bal >= c.lo && bal <= c.hi;
    if (c.exchange) ok = ok && (mat.counts[col].r - mat.counts[opp].r) * c.sign > 0;
    if (c.extra && !ok) { // "my extra bishop": also true when that piece type is simply outnumbered
      const k = NOUN[c.noun];
      if (k && k in VAL) ok = mat.counts[col][k] > mat.counts[opp][k];
      else if (k === 'piece') ok = ['n', 'b', 'r', 'q'].reduce((s, t) => s + mat.counts[col][t] - mat.counts[opp][t], 0) > 0;
    }
    return c.negated ? !ok : ok;
  });
}

// Positions reached along verified lines that start from one of the context positions.
function linePositions(fens, lines) {
  const out = [];
  for (const f of fens) for (const line of lines) {
    if (!line?.length) continue;
    try { const c = new Chess(f); for (const san of line) { c.move(san); out.push(c.fen()); } } catch {}
  }
  return out;
}

export function verifyMaterial(text, { fens = [], lines = [], voss = null } = {}) {
  const checked = [], bad = [];
  if (!voss || !fens.length) return { checked, bad };
  const claims = materialClaims(text);
  if (!claims.length) return { checked, bad };
  const now = fens.map(fenMaterial);
  let later = null;
  for (const c of claims) {
    // present-tense claims are checked against the current positions; a future or conditional claim
    // ("after Nxe5 I'll be a piece up") may also match a position along a verified line
    let ok = now.some((m) => claimHolds(c, m, voss));
    if (!ok && c.future) { later ??= linePositions(fens, lines).map(fenMaterial); ok = later.some((m) => claimHolds(c, m, voss)); }
    checked.push({ token: c.phrase, ok, via: ok ? 'material on the board' : null });
    if (!ok) bad.push(c.phrase);
  }
  return { checked, bad };
}

// ---- Attack, defence and check claims ---------------------------------------------------------
// A sentence that says a named piece attacks, hits, guards, defends, protects or covers a named
// square or piece, or checks the king ("your knight on f4 hits my bishop", "the queen guards f5
// and e8", "your queen checking it from h6"), is checked against the board. Only a piece noun with
// an optional owner and square, a short run of allowed helper words, one of those verbs and a list
// of squares or pieces is parsed; anything else (past tense, questions, "nothing guards f3",
// "my knight defends the king") is not a claim here and passes. A parsed claim passes when it holds
// for some reading in some position of the context: either owner when none is named, any piece of
// the named kind when no square is named, and also positions after a move named in the sentence and,
// for future or conditional claims, along the verified lines. "From <square>" puts the piece on that
// square, so "your knight won't hit my bishop from f4" is checked as a knight standing on f4.

const PIECE_TYPE = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };
const R_SQ = '[a-h][1-8]';
const R_PIECE = '(pawn|knight|bishop|rook|queen|king)(?:s)?';
const R_OWNER = "(my|our|your|white's|black's|white|black|the|this|that|his)";
// helper words allowed between the piece and the verb; anything else (a comma, "was", "in") ends the parse
const R_FILL = "(?:\\s+(?:is|are|now|still|already|also|just|alone|both|then|can|can't|cannot|could|couldn't|will|won't|would|wouldn't|'ll|get|gets|to|not|never|no|longer|takes|back|and|does|doesn't|do|don't|going|suddenly|simply|currently|there|here|really|actually|clearly|easily|even)){0,6}";
const R_VERB = '(attack(?:s|ing)?|hit(?:s|ting)?|guard(?:s|ing)?|defend(?:s|ing)?|protect(?:s|ing)?|cover(?:s|ing)?|check(?:s|ing)?|gives?\\s+check|giving\\s+check)';
const RELATION_RE = new RegExp(`\\b(?:${R_OWNER}\\s+)?${R_PIECE}(?:'s)?(?:\\s+(?:on|from|at|in)\\s+(${R_SQ}))?(${R_FILL})\\s+${R_VERB}\\b`, 'gi');
const TARGET_RE = new RegExp(`\\s*(?:both\\s+)?(?:(${R_SQ})\\b(?![-=])|(?:${R_OWNER}\\s+)?${R_PIECE}(?:\\s+on\\s+(${R_SQ}))?\\b)`, 'yi');
// ", and" starts a new clause, so it does not continue a list
const TARGET_SEP_RE = /\s*,(?!\s*and\b)\s*|\s+and\s+|\s*&\s*/y;
// a later list item must end the clause or be followed by a word that keeps the list going, so
// "hits f7 and my knight takes" does not read "my knight" as a second target
const TARGET_END_RE = /(?=\s*$|\s*[,.;:!?)—–]|\s+(?:and|at|from|too|now|both|simultaneously|together|as|for|while|with)\b)/y;
const CHECK_OBJ_RE = /\s+(?:it|him|me|you|(?:my|your|the|his|white's|black's)\s+king)\b/yi;
const FROM_RE = new RegExp(`(?:\\s+(?:at\\s+once|now|too|again|already|still|instantly))*\\s+from\\s+(${R_SQ})\\b`, 'yi');

function ownerColor(word, voss) {
  const w = (word || '').toLowerCase();
  const human = voss === 'w' ? 'b' : voss === 'b' ? 'w' : null;
  if (w === 'my' || w === 'our') return voss || null;
  if (w === 'your') return human;
  if (w.startsWith('white')) return 'w';
  if (w.startsWith('black')) return 'b';
  return null;
}

// Parse the attack, defence and check claims in one sentence.
export function relationClaims(sentence, voss = null) {
  const text = String(sentence).replace(/[’]/g, "'");
  if (/\?/.test(text)) return []; // questions assert nothing
  const claims = [];
  for (const m of text.matchAll(RELATION_RE)) {
    const [, owner, noun, onSq, fill, verbRaw] = m;
    const verb = verbRaw.toLowerCase();
    const isCheck = /check/.test(verb);
    // bare "check" is a verb only after "to" ("is check", "in check" are not claims)
    if (verb === 'check' && !/\bto$/i.test(fill.trim())) continue;
    // "no knight checks", "any rook attacks": a quantifier, not one piece
    if (!owner && /\b(?:no|any|every|each|neither|without)\s*$/i.test(text.slice(0, m.index))) continue;
    let pos = m.index + m[0].length;
    const targets = [];
    let checkObj = false;
    if (isCheck) {
      CHECK_OBJ_RE.lastIndex = pos;
      const o = CHECK_OBJ_RE.exec(text);
      if (o) { pos = CHECK_OBJ_RE.lastIndex; checkObj = true; }
    } else {
      let bad = false;
      for (;;) {
        TARGET_RE.lastIndex = pos;
        const t = TARGET_RE.exec(text);
        if (!t) break;
        if (t[1]) targets.push({ squares: [t[1].toLowerCase()] });
        else {
          const type = PIECE_TYPE[t[3].toLowerCase()];
          if (type === 'k') { bad = true; break; } // "defends the king" is usually not about one square
          targets.push({ type, sq: t[4]?.toLowerCase() || null, color: ownerColor(t[2], voss) });
        }
        pos = TARGET_RE.lastIndex;
        TARGET_SEP_RE.lastIndex = pos;
        if (!TARGET_SEP_RE.exec(text)) break;
        const sepEnd = TARGET_SEP_RE.lastIndex;
        TARGET_RE.lastIndex = sepEnd;
        if (!TARGET_RE.test(text)) break; // "hits f7 and wins": the list ends here
        TARGET_END_RE.lastIndex = TARGET_RE.lastIndex;
        if (!TARGET_END_RE.test(text)) break;
        pos = sepEnd;
      }
      if (bad || !targets.length) continue;
    }
    FROM_RE.lastIndex = pos;
    const from = FROM_RE.exec(text);
    const fromSq = from ? from[1].toLowerCase() : null;
    if (onSq && fromSq && onSq.toLowerCase() !== fromSq) continue;
    // "your rook checks" is often the noun; a check claim needs an object or a square
    if (isCheck && !checkObj && !onSq && !fromSq) continue;
    const clauseStart = Math.max(0, ...[',', ';', ':', '—', '–'].map((c) => text.lastIndexOf(c, m.index) + 1));
    const lead = text.slice(clauseStart, m.index);
    claims.push({
      phrase: text.slice(m.index, from ? FROM_RE.lastIndex : pos).trim(),
      type: PIECE_TYPE[noun.toLowerCase()],
      color: ownerColor(owner, voss),
      sq: (onSq || fromSq || '').toLowerCase() || null,
      kind: isCheck ? 'check' : /attack|hit/.test(verb) ? 'attack' : 'defend',
      targets,
      negated: /\b(?:not|never|no\s+longer|cannot)\b|n't\b/i.test(fill),
      future: /\b(?:if|would|will|'ll|after|once|when|unless|could|might|going\s+to)\b|'ll\b|won't|wouldn't|couldn't/i.test(lead + fill),
    });
  }
  return claims;
}

function boardOf(fen) {
  const board = {};
  const rows = String(fen).split(' ')[0].split('/');
  rows.forEach((row, i) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) { f += Number(ch); continue; }
      board['abcdefgh'[f] + (8 - i)] = { type: ch.toLowerCase(), color: ch === ch.toLowerCase() ? 'b' : 'w' };
      f++;
    }
  });
  return board;
}

// Does a piece of `type` and `color` standing on `from` attack `to` (other pieces block as on the board)?
function attacksSquare(board, { type, color, sq: from }, to) {
  if (from === to) return false;
  const fx = from.charCodeAt(0) - 97, fy = Number(from[1]) - 1, tx = to.charCodeAt(0) - 97, ty = Number(to[1]) - 1;
  const dx = tx - fx, dy = ty - fy, ax = Math.abs(dx), ay = Math.abs(dy);
  if (type === 'p') return ax === 1 && dy === (color === 'w' ? 1 : -1);
  if (type === 'n') return (ax === 1 && ay === 2) || (ax === 2 && ay === 1);
  if (type === 'k') return Math.max(ax, ay) === 1;
  const straight = dx === 0 || dy === 0, diag = ax === ay;
  if (!((type === 'r' && straight) || (type === 'b' && diag) || (type === 'q' && (straight || diag)))) return false;
  const sx = Math.sign(dx), sy = Math.sign(dy);
  for (let x = fx + sx, y = fy + sy; x !== tx || y !== ty; x += sx, y += sy) {
    if (board[String.fromCharCode(97 + x) + (y + 1)]) return false;
  }
  return true;
}

// One result per reading (attacking piece) in this position: true when every target is attacked.
function relationResults(c, board) {
  const colors = c.color ? [c.color] : ['w', 'b'];
  let subjects;
  if (c.sq) {
    const occ = board[c.sq];
    const cols = !c.color && occ?.type === c.type ? [occ.color] : colors;
    subjects = cols.map((color) => ({ type: c.type, color, sq: c.sq }));
  } else {
    subjects = Object.entries(board).filter(([, p]) => p.type === c.type && colors.includes(p.color)).map(([sq, p]) => ({ ...p, sq }));
  }
  return subjects.map((s) => {
    const opp = s.color === 'w' ? 'b' : 'w';
    const targets = c.kind === 'check'
      ? [{ squares: Object.keys(board).filter((q) => board[q].type === 'k' && board[q].color === opp) }]
      : c.targets.map((t) => t.squares ? t : {
        squares: t.sq ? [t.sq] : Object.keys(board).filter((q) => board[q].type === t.type && board[q].color === (t.color || (c.kind === 'attack' ? opp : s.color))),
      });
    return targets.every((t) => t.squares.some((q) => attacksSquare(board, s, q)));
  });
}

export function verifyRelations(text, { fens = [], lines = [], voss = null } = {}) {
  const checked = [], bad = [];
  if (!fens.length) return { checked, bad };
  const claims = relationClaims(text, voss);
  if (!claims.length) return { checked, bad };
  // positions after a move named in the sentence ("Qxd6 and the queen guards f5")
  const moved = [];
  for (const f of fens) for (const t of extractSanTokens(text)) {
    try { const c = new Chess(f); c.move(t.token); moved.push(c.fen()); } catch {}
  }
  const now = [...fens, ...moved].map(boardOf);
  let later = null;
  for (const c of claims) {
    let ok;
    if (c.negated) {
      // "your knight won't hit my bishop from f4" is about the position after the move: an earlier
      // position where it happens to be true does not make it true (the context also holds fenBefore).
      // A negated claim with no such piece is trivially true.
      const results = relationResults(c, now[fens.length - 1]);
      ok = !results.length || results.some((r) => !r);
    } else {
      const boards = c.future ? (later ??= [...now, ...linePositions(fens, lines).map(boardOf)]) : now;
      // a positive claim with no such piece is false
      ok = boards.flatMap((b) => relationResults(c, b)).some(Boolean);
    }
    checked.push({ token: c.phrase, ok, via: ok ? 'attacks on the board' : null });
    if (!ok) bad.push(c.phrase);
  }
  return { checked, bad };
}

// The position with the other side to move, when that is a legal position (the side to move is not in
// check). Used where only a final position is known, so a player's own next moves can be verified.
export function bothSides(fen) {
  const out = [fen];
  try {
    if (new Chess(fen).inCheck()) return out;
    const p = fen.split(' ');
    p[1] = p[1] === 'w' ? 'b' : 'w';
    p[3] = '-';
    const flipped = p.join(' ');
    new Chess(flipped);
    out.push(flipped);
  } catch {}
  return out;
}
