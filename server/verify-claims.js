// More claim forms for the speech verifier (issue #25 regression set). Each finds one kind of statement in a
// sentence and checks it against the board, the game record or the earlier-game evidence:
//  - pins: "the b3-pawn pins your a3-pawn to the a1 rook", "your knight is pinned to the queen"
//  - piece history: "that c1 bishop has been sitting there since move one", "your queen hasn't moved",
//    "Nf3, the knight's first move"
//  - castling: "forgot to castle", "never castled"
//  - pawn structure: "doubled b-pawns"
//  - defenders: "c5 just lost its babysitter", "you blocked your own b-pawn's backup", "with zero backup", "undefended"
//  - attackers: "both under my rook's nose", "f7 isn't the only thing looking at g6", "you wanted to snipe at my rook"
//  - stopped checks: "you shut down my a5+ check" while a5+ is still a legal check
//  - earlier games: "last game it was the rook on d1" must be in the recorded evidence
// A form that is not recognised is not a claim here and passes; a recognised claim that the board or record
// contradicts is a failed check (the sentence is withheld). Present-tense board claims are checked in the position
// now (the last context position and positions after a move the sentence names).
import { Chess } from 'chess.js';
import { boardOf, attacksSquare } from './verify-board.js';
import { extractSanTokens } from './chess/motifs.js';

const PIECE = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };
const SQ = '[a-h][1-8]';
const PN = '(pawn|knight|bishop|rook|queen|king)s?';
const OWN = "(?:(my|our|your|his|their|white's|black's|white|black|the|that|this|a|an)\\s+)?(?:(?:own|new|old|poor|lonely|little|lone|last|only|same)\\s+)*";

function ownerColor(word, voss) {
  const w = (word || '').toLowerCase();
  const human = voss === 'w' ? 'b' : voss === 'b' ? 'w' : null;
  if (w === 'my' || w === 'our') return voss || null;
  if (w === 'your' || w === 'their') return human;
  if (w.startsWith('white')) return 'w';
  if (w.startsWith('black')) return 'b';
  return null;
}

// Noun phrases naming pieces or squares, in text order: { at, end, type, sq, file, color }.
const NP_RES = [
  [new RegExp(`\\b${OWN}(${SQ})(?:-|\\s+)${PN}\\b`, 'gi'), (m, v) => ({ color: ownerColor(m[1], v), sq: m[2].toLowerCase(), type: PIECE[m[3].toLowerCase()] })],
  [new RegExp(`\\b${OWN}${PN}\\s+on\\s+(${SQ})\\b`, 'gi'), (m, v) => ({ color: ownerColor(m[1], v), type: PIECE[m[2].toLowerCase()], sq: m[3].toLowerCase() })],
  [new RegExp(`\\b${OWN}([a-h])-${PN}\\b`, 'gi'), (m, v) => ({ color: ownerColor(m[1], v), file: m[2].toLowerCase(), type: PIECE[m[3].toLowerCase()] })],
  [new RegExp(`\\b${OWN}${PN}\\b`, 'gi'), (m, v) => ({ color: ownerColor(m[1], v), type: PIECE[m[2].toLowerCase()] })],
  // a piece letter and square: "my Bg7", "your Qc5"
  [new RegExp(`(?<![\\d.])\\b${OWN}([KQRBN])(${SQ})\\b(?![-=])`, 'g'), (m, v) => ({ color: ownerColor(m[1], v), type: m[2].toLowerCase(), sq: m[3] })],
  [new RegExp(`\\b(${SQ})\\b(?![-=])`, 'gi'), (m) => ({ sq: m[1].toLowerCase(), squareOnly: true })],
];
function nounPhrases(text, voss) {
  const all = [];
  for (const [re, f] of NP_RES) for (const m of text.matchAll(re)) all.push({ at: m.index, end: m.index + m[0].length, text: m[0], ...f(m, voss) });
  all.sort((a, b) => a.at - b.at || b.end - a.end);
  const out = [];
  for (const n of all) if (!out.length || n.at >= out[out.length - 1].end) out.push(n);
  return out;
}
const npBefore = (nps, at) => [...nps].reverse().find((n) => n.end <= at && !n.squareOnly) || null;
const npAt = (nps, at) => nps.find((n) => n.at >= at && n.at <= at + 2) || null;
// The noun phrase that is the grammatical subject right before `at` ("my Bg7 is pinning", "your knight's pinned"),
// or null when other words stand between ("you grab my bishop and pin ...", "my knight while yours stays pinned").
const SUBJ_GAP = /^(?:'s)?(?:\s+(?:is|are|was|were|has|have|had|been|now|still|also|just|already|currently|really|clearly))*\s*$/i;
const subjectBefore = (text, nps, at) => {
  const np = npBefore(nps, at);
  return np && SUBJ_GAP.test(text.slice(np.end, at)) ? np : null;
};

// Squares of the pieces a noun phrase can mean on a board.
function piecesFor(np, board, defaultColor = null) {
  if (!np) return [];
  const color = np.color || defaultColor;
  return Object.entries(board).filter(([sq, p]) => (!np.type || p.type === np.type) && (!color || p.color === color)
    && (!np.sq || sq === np.sq) && (!np.file || sq[0] === np.file)).map(([sq, p]) => ({ sq, ...p }));
}
const attackersOf = (board, sq, color) => Object.entries(board).filter(([from, p]) => p.color === color && attacksSquare(board, { ...p, sq: from }, sq)).map(([from]) => from);
const other = (c) => (c === 'w' ? 'b' : 'w');

function positions({ fens, text }) {
  const moved = [];
  for (const f of fens) for (const t of extractSanTokens(text)) {
    try { const c = new Chess(f); c.move(t.token); moved.push(c.fen()); } catch {}
  }
  return { current: [fens[fens.length - 1], ...moved].map(boardOf), before: fens.length > 1 ? boardOf(fens[0]) : null, after: boardOf(fens[fens.length - 1]) };
}

// ---- pins -------------------------------------------------------------------------------------
function pinHolds(board, x, y, z) {
  if (!['b', 'r', 'q'].includes(x.type) || y.color === x.color || z.color !== y.color) return false;
  const v = (s) => [s.charCodeAt(0) - 97, Number(s[1]) - 1];
  const [x0, x1] = v(x.sq), [y0, y1] = v(y.sq), [z0, z1] = v(z.sq);
  const dx = Math.sign(y0 - x0), dy = Math.sign(y1 - x1);
  const straight = dx === 0 || dy === 0;
  if (straight ? x.type === 'b' : x.type === 'r') return false;
  // y on the ray from x, z further on the same ray, nothing in between
  const walk = (from, to) => {
    let [a, b] = from; const out = [];
    for (;;) { a += dx; b += dy; if (a < 0 || a > 7 || b < 0 || b > 7) return null; const s = String.fromCharCode(97 + a) + (b + 1); if (s === to) return out; out.push(s); }
  };
  if (Math.abs(y0 - x0) !== Math.abs(y1 - x1) && !straight) return false;
  const p1 = walk([x0, x1], y.sq), p2 = walk([y0, y1], z.sq);
  return !!p1 && !!p2 && p1.every((s) => !board[s]) && p2.every((s) => !board[s]);
}
function pinChecks(text, voss, boards) {
  const out = [];
  const nps = nounPhrases(text, voss);
  // active: "X pins Y to Z"
  for (const m of text.matchAll(/\b(?:now\s+|still\s+|also\s+|just\s+)*(pins?|pinning)\s+/gi)) {
    // the pinner is checked only when it is the verb's subject; "she pins", "you ... pin" leave it open
    const x = subjectBefore(text, nps, m.index), y = npAt(nps, m.index + m[0].length);
    if (!y) continue;
    const toM = /^\s+(?:against|to)\s+/i.exec(text.slice(y.end));
    const z = toM ? npAt(nps, y.end + toM[0].length) : null;
    out.push({ phrase: text.slice((x || y).at, (z || y).end), x, y, z });
  }
  // passive: "Y is pinned (to Z) (by X)"
  for (const m of text.matchAll(/\b(?:is|are|'s|stays|remains)\s+(?:now\s+|still\s+|completely\s+|absolutely\s+)*pinned\b/gi)) {
    const y = subjectBefore(text, nps, m.index);
    if (!y) continue;
    let pos = m.index + m[0].length, z = null, x = null;
    const toM = /^\s+(?:against|to)\s+/i.exec(text.slice(pos));
    if (toM) { z = npAt(nps, pos + toM[0].length); pos = z ? z.end : pos; }
    const byM = /^\s+by\s+/i.exec(text.slice(pos));
    if (byM) x = npAt(nps, pos + byM[0].length);
    out.push({ phrase: text.slice(y.at, (x || z || y).end + (x || z ? 0 : 0)), x, y, z });
  }
  return out.map((c) => {
    const ok = boards.some((b) => {
      const ys = piecesFor(c.y, b);
      const xs = c.x ? piecesFor(c.x, b) : Object.entries(b).filter(([, p]) => ['b', 'r', 'q'].includes(p.type)).map(([sq, p]) => ({ sq, ...p }));
      const zs = c.z ? piecesFor(c.z, b) : Object.entries(b).map(([sq, p]) => ({ sq, ...p }));
      return xs.some((x) => ys.some((y) => zs.some((z) => y.sq !== z.sq && pinHolds(b, x, y, z))));
    });
    return { token: c.phrase.trim(), ok, via: ok ? 'pin on the board' : null };
  });
}

// ---- piece history ----------------------------------------------------------------------------
// The moves of the piece now on `sq` (colour `color`), latest first, traced back through the game record.
function pieceMoves(history, sq, color) {
  const moves = [];
  let at = sq;
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (h.color !== color || !h.uci) continue;
    const from = h.uci.slice(0, 2), to = h.uci.slice(2, 4);
    const castle = /^O-O(-O)?$/.test(h.san) ? { from: (h.san === 'O-O' ? 'h' : 'a') + from[1], to: (h.san === 'O-O' ? 'f' : 'd') + from[1] } : null;
    if (to === at) { moves.push(h); at = from; } else if (castle && castle.to === at) { moves.push(h); at = castle.from; }
  }
  return moves;
}
const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
function historyChecks(text, voss, history, board) {
  const out = [];
  if (!history?.length) return out;
  const nps = nounPhrases(text, voss);
  const RE = /\b(?:since\s+(?:move\s+(one|two|three|\d+)|the\s+(?:start|opening|beginning|first\s+move)|move\s+1\b)|(?:has|have|had)\s*(?:n't|\s+not|\s+never)\s+(?:moved|budged|left\s+(?:home|its\s+square))|\bnever\s+(?:moved|budged)|\bnot\s+(?:yet\s+)?moved|\bstill\s+(?:at\s+home|on\s+its\s+(?:home|starting|original)\s+square)|\byet\s+to\s+move)/gi;
  for (const m of text.matchAll(RE)) {
    const np = npBefore(nps, m.index);
    if (!np?.type) continue;
    // "hasn't moved since move 4": the move number may follow the verb
    const n = m[1] || /^\s+since\s+move\s+(one|two|three|\d+)\b/i.exec(text.slice(m.index + m[0].length))?.[1];
    const since = n ? (WORDNUM[n.toLowerCase()] ?? Number(n)) : 1;
    // "since move 13" allows a move on move 13 itself; "hasn't moved" / "since the start" allows none
    const moved = (h) => (n ? h.num > since : h.num >= since);
    const pieces = piecesFor(np, board, null);
    if (!pieces.length) continue;
    // true when some piece the phrase can mean has made no move from move `since` on
    const ok = pieces.some((p) => !pieceMoves(history, p.sq, p.color).some(moved));
    out.push({ token: `${np.text} ${m[0]}`.trim(), ok, via: ok ? 'game record' : null });
  }
  // "Nf3, the knight's first move" / "for the first time": the piece that just moved has no earlier move
  for (const m of text.matchAll(/\b(?:for\s+the\s+first\s+time|(?:its|his|her|the\s+\w+'s)\s+first\s+move)\b/gi)) {
    const tok = extractSanTokens(text.slice(0, m.index)).at(-1);
    const sqM = tok && /([a-h][1-8])/.exec(tok.token.replace(/=.*/, '').slice(-2));
    if (!sqM) continue;
    const to = sqM[1];
    const last = [...history].reverse().find((h) => h.uci?.slice(2, 4) === to);
    if (!last) continue;
    const ok = pieceMoves(history, to, last.color).length <= 1;
    out.push({ token: `${tok.token} ${m[0]}`, ok, via: ok ? 'game record' : null });
  }
  return out;
}

// ---- castling ---------------------------------------------------------------------------------
function castleChecks(text, voss, history) {
  const out = [];
  if (!history?.length || !voss) return out;
  const RE = /\b(?:forg[eo]t(?:s|ten)?\s+to\s+castle|never\s+castled|(?:has|have|had|did|does)\s*(?:n't|\s+not)\s+castled?|yet\s+to\s+castle|without\s+castling|uncastled)\b/gi;
  for (const m of text.matchAll(RE)) {
    const lead = text.slice(0, m.index);
    const w = [...lead.matchAll(/\b(my|i|i'm|our|your|you|you're|white|black)\b/gi)].at(-1)?.[1]?.toLowerCase();
    if (!w) continue;
    const color = ['my', 'i', "i'm", 'our'].includes(w) ? voss : ['your', 'you', "you're"].includes(w) ? other(voss) : w === 'white' ? 'w' : 'b';
    const ok = !history.some((h) => h.color === color && /^O-O/.test(h.san));
    out.push({ token: m[0], ok, via: ok ? 'game record' : null });
  }
  return out;
}

// ---- pawn structure ---------------------------------------------------------------------------
function doubledChecks(text, voss, boards) {
  const out = [];
  for (const m of text.matchAll(/\b(doubled|tripled)\s+(?:([a-h])-)?pawns\b|\b([a-h])-pawns\s+(?:are\s+)?(doubled|tripled)\b/gi)) {
    if (/\b(?:not|no|n't|never)\b[^,.;]*$/i.test(text.slice(Math.max(0, m.index - 20), m.index))) continue;
    const n = /tripled/i.test(m[0]) ? 3 : 2, file = (m[2] || m[3] || '').toLowerCase() || null;
    const w = [...text.slice(0, m.index).matchAll(/\b(my|i|i've|i'm|our|your|you|you've|you're|white|black)\b/gi)].at(-1)?.[1]?.toLowerCase();
    const colors = !w || !voss ? ['w', 'b'] : [/^(my|i|i've|i'm|our)$/.test(w) ? voss : /^you/.test(w) ? other(voss) : w === 'white' ? 'w' : 'b'];
    const ok = boards.some((b) => colors.some((c) => {
      const byFile = {};
      for (const [sq, p] of Object.entries(b)) if (p.type === 'p' && p.color === c) byFile[sq[0]] = (byFile[sq[0]] || 0) + 1;
      return file ? (byFile[file] || 0) >= n : Object.values(byFile).some((k) => k >= n);
    }));
    out.push({ token: m[0], ok, via: ok ? 'pawns on the board' : null });
  }
  return out;
}

// ---- defenders --------------------------------------------------------------------------------
const GUARD = '(?:babysitter|guard|guardian|defender|protector|protection|backup|support|bodyguard|cover)';
function defenderChecks(text, voss, pos) {
  const out = [];
  const nps = nounPhrases(text, voss);
  const targetsFor = (np, board) => np.squareOnly ? (board[np.sq] ? [{ sq: np.sq, ...board[np.sq] }] : []) : piecesFor(np, board);
  // lost a defender between the position before and after the move
  if (pos.before) {
    const lost = [...text.matchAll(new RegExp(`\\b(?:lost|loses|losing)\\s+(?:its|his|her|their)\\s+(?:only\\s+|last\\s+|one\\s+)?${GUARD}\\b`, 'gi'))].map((m) => ({ m, np: [...nps].reverse().find((n) => n.end <= m.index) }));
    const blocked = [...text.matchAll(new RegExp(`\\bblock(?:ed|s|ing)?\\s+(?:off\\s+)?`, 'gi'))].map((m) => {
      const np = npAt(nps, m.index + m[0].length);
      return np && new RegExp(`^'s\\s+${GUARD}\\b`, 'i').test(text.slice(np.end)) ? { m, np } : null;
    }).filter(Boolean);
    for (const { m, np } of [...lost, ...blocked]) {
      if (!np) continue;
      const ok = targetsFor(np, pos.after).some((t) => attackersOf(pos.after, t.sq, t.color).length < attackersOf(pos.before, t.sq, t.color).length);
      out.push({ token: `${np.text} ${m[0]}`.trim(), ok, via: ok ? 'defenders on the board' : null });
    }
  }
  // no defender at all: "with zero backup", "undefended"
  for (const m of text.matchAll(/\b(?:with\s+)?(?:zero|no)\s+(?:backup|support|protection|defenders?|guards?)\b|\b(?:undefended|unprotected|unguarded)\b/gi)) {
    if (/\b(?:not|n't|never|no\s+longer)\s*$/i.test(text.slice(Math.max(0, m.index - 12), m.index))) continue;
    const after = /^\s+(?:\w+\s+)?/.exec(text.slice(m.index + m[0].length));
    const np = (/^(?:un)/i.test(m[0]) && npAt(nps, m.index + m[0].length + (after ? 1 : 0))?.type ? npAt(nps, m.index + m[0].length + 1) : null) || npBefore(nps, m.index);
    if (!np?.type) continue;
    // "was undefended" is about the position before the move
    const boards = /\b(?:was|were|had\s+been)\s+(?:\w+\s+)?$/i.test(text.slice(Math.max(0, m.index - 30), m.index)) && pos.before ? [pos.before] : pos.current;
    const pieces = boards.flatMap((b) => piecesFor(np, b).map((p) => ({ b, p })));
    if (!pieces.length) continue;
    const ok = pieces.some(({ b, p }) => attackersOf(b, p.sq, p.color).length === 0);
    out.push({ token: `${np.text} … ${m[0]}`, ok, via: ok ? 'defenders on the board' : null });
  }
  return out;
}

// ---- hanging pieces ----------------------------------------------------------------------------
// "your rook on e4 is hanging", "the knight's en prise": such a piece stands there and the other side attacks it
function hangingChecks(text, voss, pos) {
  const out = [];
  const nps = nounPhrases(text, voss);
  for (const m of text.matchAll(/\b(?:is|are|'s|was|were|left|stays|remains)\s+(?:now\s+|still\s+|just\s+|completely\s+)*(hanging|en\s+prise)\b/gi)) {
    if (/\b(?:not|n't|never|no\s+longer)\b/i.test(text.slice(Math.max(0, m.index - 12), m.index))) continue;
    const np = subjectBefore(text, nps, m.index);
    if (!np?.type) continue;
    const boards = /^(?:was|were)/i.test(m[0]) && pos.before ? [pos.before] : pos.current;
    const ok = boards.some((b) => piecesFor(np, b).some((p) => attackersOf(b, p.sq, other(p.color)).length > 0));
    out.push({ token: `${np.text} ${m[0]}`.trim(), ok, via: ok ? 'attacks on the board' : null });
  }
  return out;
}

// ---- attackers --------------------------------------------------------------------------------
const ATTACK_VERB = '(?:looking\\s+at|hitting|attacking|eyeing|staring\\s+at|aiming\\s+at|targeting|watching|pointing\\s+at)';
function attackerChecks(text, voss, pos) {
  const out = [];
  const nps = nounPhrases(text, voss);
  // "Bishop and c5 both under my rook's nose": the named piece attacks every target before the phrase
  for (const m of text.matchAll(new RegExp(`\\b(?:under|in)\\s+${OWN}${PN}'s\\s+(?:nose|fire|guns?|eyes?|sights|crosshairs)\\b`, 'gi'))) {
    const attacker = { color: ownerColor(m[1], voss), type: PIECE[m[2].toLowerCase()] };
    const clauseStart = Math.max(0, ...[',', ';', ':', '—', '–'].map((c) => text.lastIndexOf(c, m.index) + 1));
    const targets = nps.filter((n) => n.at >= clauseStart && n.end <= m.index);
    if (!targets.length) continue;
    const ok = pos.current.some((b) => piecesFor(attacker, b).some((a) => targets.every((t) => {
      const squares = t.squareOnly ? [t.sq] : piecesFor({ ...t, color: t.color || other(a.color) }, b).map((p) => p.sq);
      return squares.some((s) => attacksSquare(b, a, s));
    })));
    out.push({ token: text.slice(targets[0].at, m.index + m[0].length).trim(), ok, via: ok ? 'attacks on the board' : null });
  }
  // "f7 isn't the only thing looking at g6": at least two pieces of that side hit the target
  for (const m of text.matchAll(new RegExp(`\\b(?:is\\s+not|isn't|'s\\s+not)\\s+the\\s+only\\s+(?:thing|piece|one|attacker|defender)\\s+${ATTACK_VERB}\\s+`, 'gi'))) {
    const subj = npBefore(nps, m.index) || [...nps].reverse().find((n) => n.end <= m.index);
    const target = npAt(nps, m.index + m[0].length);
    if (!subj || !target) continue;
    const ok = pos.current.some((b) => {
      const s = subj.squareOnly ? (b[subj.sq] ? [{ sq: subj.sq, ...b[subj.sq] }] : []) : piecesFor(subj, b);
      return s.some((p) => {
        const squares = target.squareOnly ? [target.sq] : piecesFor(target, b).map((q) => q.sq);
        return squares.some((sq) => attackersOf(b, sq, p.color).length >= 2);
      });
    });
    out.push({ token: text.slice(subj.at, target.end), ok, via: ok ? 'attacks on the board' : null });
  }
  // "you wanted to snipe at my rook on a8": some piece of theirs hits it, now or before the move
  for (const m of text.matchAll(/\b(you|they|he)\b(?:\s+\w+){0,2}?\s+(?:wanted|want|meant|were\s+trying|tried|trying|hoped|hoping|planned|planning|intended|aimed)\s+to\s+(?:snipe\s+at|hit|attack|go\s+after|target|pressure|harass)\s+/gi)) {
    const target = npAt(nps, m.index + m[0].length);
    if (!target) continue;
    const by = voss ? other(voss) : null;
    const boards = [...pos.current, ...(pos.before ? [pos.before] : [])];
    const ok = boards.some((b) => {
      const squares = target.squareOnly ? [target.sq] : piecesFor(target, b).map((q) => q.sq);
      return squares.some((sq) => (by ? [by] : ['w', 'b']).some((c) => attackersOf(b, sq, c).length > 0));
    });
    out.push({ token: text.slice(m.index, target.end), ok, via: ok ? 'attacks on the board' : null });
  }
  return out;
}

// ---- stopped checks ---------------------------------------------------------------------------
function stoppedChecks(text, voss, fens) {
  const out = [];
  const RE = /\b(?:shut(?:s|ting)?\s+down|stop(?:s|ped|ping)?|kill(?:s|ed|ing)?|block(?:s|ed|ing)?|prevent(?:s|ed|ing)?|took\s+away|rul(?:e|ed|es)\s+out|cut\s+off|parried|defused|neutrali[sz]ed)\s+(my|your|the|his|that)\s+(\S+?)\s+check\b/gi;
  for (const m of text.matchAll(RE)) {
    const san = m[2].replace(/[+#]$/, '');
    if (!/^(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x?[a-h]?[1-8](?:=[QRBN])?|O-O(?:-O)?)$/.test(san)) continue;
    const owner = ownerColor(m[1], voss);
    const last = fens[fens.length - 1];
    const variants = [last];
    try { const p = last.split(' '); p[1] = other(p[1]); p[3] = '-'; new Chess(p.join(' ')); variants.push(p.join(' ')); } catch {}
    const stillOn = variants.some((f) => {
      try { const c = new Chess(f); if (owner && c.turn() !== owner) return false; const mv = c.move(san); return /[+#]/.test(mv.san); } catch { return false; }
    });
    out.push({ token: m[0], ok: !stillOn, via: stillOn ? null : 'move no longer a check' });
  }
  return out;
}

// ---- earlier games ----------------------------------------------------------------------------
const PAST_GAME_RE = /\b(?:last|previous|earlier|other)\s+(?:game|time|round|match)\b|\bgame\s+(?:one|two|three|\d)\b/i;
function pastGameChecks(text, voss, past) {
  const out = [];
  if (!past?.text || !PAST_GAME_RE.test(text)) return out;
  const names = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
  // only the clauses that talk about the earlier game: "that pawn on h6 just takes it, and that's ... last game"
  const clauses = text.split(/[,;:—–]|\s+-\s+/).filter((c) => PAST_GAME_RE.test(c));
  for (const np of clauses.flatMap((c) => nounPhrases(c, voss))) {
    if (!np.type || !np.sq) continue;
    const ok = new RegExp(`\\b${names[np.type]}\\s+on\\s+${np.sq}\\b|\\b${np.sq}[- ]${names[np.type]}\\b`, 'i').test(past.text);
    out.push({ token: np.text, ok, via: ok ? 'earlier game record' : null });
  }
  return out;
}

export function verifyClaims(sentence, { fens = [], history = [], past = null, voss = null } = {}) {
  const checked = [], bad = [];
  if (!fens.length) return { checked, bad };
  const text = String(sentence).replace(/[’]/g, "'");
  if (/\?\s*$/.test(text) && !/[.!]/.test(text)) return { checked, bad }; // a question asserts nothing
  const pos = positions({ fens, text });
  const results = [
    ...pinChecks(text, voss, pos.current),
    ...historyChecks(text, voss, history, pos.after),
    ...castleChecks(text, voss, history),
    ...doubledChecks(text, voss, pos.current),
    ...defenderChecks(text, voss, pos),
    ...attackerChecks(text, voss, pos),
    ...hangingChecks(text, voss, pos),
    ...stoppedChecks(text, voss, fens),
    ...pastGameChecks(text, voss, past),
  ];
  for (const r of results) { checked.push(r); if (!r.ok) bad.push(r.token); }
  return { checked, bad };
}
