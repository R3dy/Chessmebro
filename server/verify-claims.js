import { castleDate, castleRun, mentionsTally } from './verify-tallies.js';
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
//  - move runs: "third queen move in a row" against the game record
//  - escaped pins: "knight out of the pin" needs that piece pinned before the move
//  - guarding on purpose: "my king steps over to babysit that bishop" needs the king to guard it after the move
//  - material lists: "my knight and queen against your three lonely pawns" against the pieces on the board
// A form that is not recognised is not a claim here and passes; a recognised claim that the board or record
// contradicts is a failed check (the sentence is withheld). Present-tense board claims are checked in the position
// now (the last context position and positions after a move the sentence names).
import { motion, moverType, piecePath } from './verify-motion.js';
import { consequenceChecks } from './verify-consequences.js';
import { Chess } from 'chess.js';
import { boardOf, attacksSquare } from './verify-board.js';
import { extractSanTokens } from './chess/motifs.js';
import { see, idx } from './chess/board.js';
import { earlierStood, earlierTook, namedGames, ALL_GAMES, REF_RE, resolveRef } from './verify-callbacks.js';
import { NW, OW, numOf } from './numwords.js';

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
function pinChecks(text, voss, boards, before, consequences) {
  const out = [];
  const nps = nounPhrases(text, voss);
  // active: "X pins Y to Z"
  for (const m of text.matchAll(/\b(?:now\s+|still\s+|also\s+|just\s+)*(pins?|pinning)\s+/gi)) {
    // the pinner is checked only when it is the verb's subject; "she pins", "you ... pin" leave it open
    const x = subjectBefore(text, nps, m.index), y = npAt(nps, m.index + m[0].length);
    if (!y) continue;
    const toM = /^\s+(?:against|to)\s+/i.exec(text.slice(y.end));
    const z = toM ? npAt(nps, y.end + toM[0].length) : null;
    const past = /\bwas\s+$/i.test(text.slice(0, m.index));
    out.push({ phrase: text.slice((x || y).at, (z || y).end), x, y, z, past });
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
    // A scoped pin verdict already covers this occurrence, including its
    // polarity and date. Keep any complements outside that span.
    if (consequences.some(c => c.span && c.span[0] <= y.at &&
      c.span[1] >= (x?.end ?? pos) && /\bpinned\b/i.test(c.token))) continue;
    out.push({ phrase: text.slice(y.at, (x || z || y).end), x, y, z });
  }
  return out.map((c) => {
    const ok = (c.past && before ? [boardOf(before)] : boards).some((b) => {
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
  return piecePath(history, sq, color).map(step => step.h);
}

const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
function historyChecks(text, voss, history, board, consequences) {
  const out = [];
  if (!history?.length) return out;
  const nps = nounPhrases(text, voss);
  const RE = /\b(?:since\s+(?:move\s+(one|two|three|\d+)|the\s+(?:start|opening|beginning|first\s+move)|move\s+1\b)|(?:has|have|had)\s*(?:n't|\s+not|\s+never)\s+(?:moved|budged|left\s+(?:home|its\s+square))|\bnever\s+(?:moved|budged)|\bnot\s+(?:yet\s+)?moved|\bstill\s+(?:at\s+home|on\s+its\s+(?:home|starting|original)\s+square)|\byet\s+to\s+move)/gi;
  for (const m of text.matchAll(RE)) {
    if (consequences.some(c => c.captureFollowup && c.span[0] <= m.index && c.span[1] >= m.index + m[0].length)) continue;
    const np = npBefore(nps, m.index);
    if (!np?.type) continue;
    // A dated stay before this turn's departure is checked against the
    // pawn's actual arrival, including captures onto another file.
    if (/\b(my|your) [a-h][- ]pawn (?:has |had )?been (?:parked |sitting |standing )?on [a-h][1-8] $/i.test(text.slice(0, m.index))) continue;
    // "hasn't moved since move 4": the move number may follow the verb
    const n = m[1] || /^\s+since\s+move\s+(one|two|three|\d+)\b/i.exec(text.slice(m.index + m[0].length))?.[1];
    const since = n ? (WORDNUM[n.toLowerCase()] ?? Number(n)) : 1;
    // "since move 13" allows a move on move 13 itself; "hasn't moved" / "since the start" allows none
    const moved = (h) => (n ? h.num > since : h.num >= since);
    const pieces = piecesFor(np, board, null);
    if (!pieces.length) continue;
    // "the bishop on a6 hasn't moved" (#80): a piece named on a square it had to move to cannot mean "never moved"; it
    // says the piece is still standing there, so it holds when that side's last move was not this piece's
    const stillThere = !n && np.sq && /^(?:has|have|had)\s*(?:n't|\s+not)\s+(?:moved|budged)$/i.test(m[0])
      && pieces.every((p) => p.sq[1] !== (p.type === 'p' ? (p.color === 'w' ? '2' : '7') : (p.color === 'w' ? '1' : '8')));
    const lastOwn = (c) => [...history].reverse().find((h) => h.color === c);
    const ok = stillThere ? pieces.some((p) => pieceMoves(history, p.sq, p.color)[0] !== lastOwn(p.color))
      : pieces.some((p) => !pieceMoves(history, p.sq, p.color).some(moved));
    out.push({ token: `${np.text} ${m[0]}`.trim(), ok, via: ok ? 'game record' : null });
  }
  return out;
}

// Concrete statements about this turn. Do not borrow a legal future move or
// a candidate line as evidence for a piece already being somewhere.
// Resolve each side of a contrast independently. A game reference can
// introduce a clause ("in game five, after ...") or follow its claim.
export function currentClauses(text, past) {
  const facts = past?.callbacks || { games: [] };
  // Preserve offsets for checks that also use the original noun phrases.
  return text.replace(/[^;—–]+?(?=$|[;—–]|\b(?:but|whereas|while|yet|now|this game|today|tonight|and(?= (?:last|previous) game\b))\b)/gi,
    // A move in a count of earlier games belongs to allGamesMoves.
    clause => clause.match(ALL_GAMES) || [...clause.matchAll(REF_RE)].some(m => {
      const ref = resolveRef(m[0], facts, text);
      return ref && !ref.current;
    }) ? ' '.repeat(clause.length) : clause);
}

function tradeChecks(text, history, voss, pos, fens, add) {
  if (!/\bfor\b/i.test(text)) return;
  const date = new RegExp(`\\bon\\s+move\\s+(${NW})`, 'i');
  for (const m of text.matchAll(/(?:^|[,;:]\s*|\btraded\s+|\b(?:did not|didn't)\s+trade\s+)(?:a\s+)?(bishop|knight|rook|queen|pawn)\s+for\s+(?:a\s+)?(bishop|knight|rook|queen|pawn)\b/gi)) {
    const last = history.at(-1);
    if (!last?.uci) continue;
    const lead = text.slice(0, m.index).split(/[;:]/).at(-1);
    const when = date.exec(lead) || date.exec(text.slice(m.index + m[0].length).split(/[,;:]/)[0]);
    const negation = /\b(?:never|not)\s*$/i.test(lead) || /^did/i.test(m[0]);
    const recent = /\bjust\s*$/i.test(lead);
    const actor = /\b(I|you)(?:'ve|\s+have)?\s+(?:(?:never|just|did not|didn't)\s+)?$/i.exec(lead)?.[1];
    const side = actor && voss ? (/^i$/i.test(actor) ? voss : other(voss)) : null;
    const x = PIECE[m[1].toLowerCase()], y = PIECE[m[2].toLowerCase()];
    // The named trader gave up X to get Y. Bare pairs have no perspective.
    const matches = (a, b, gaveA) => (!side || side === gaveA) && a === x && b === y
      || (!side || side !== gaveA) && a === y && b === x;
    const completed = (second, i) => {
      const first = history[i - 1];
      return first?.captured && second.captured && first.color !== second.color && first.uci && second.uci
        && first.uci.slice(2, 4) === second.uci.slice(2, 4)
        && (!when || [first, second].some(h => (!side || h.color === side) && h.num === numOf(when[1])))
        && matches(first.captured, second.captured, second.color);
    };
    let ok;
    if (recent) {
      ok = completed(last, history.length - 1);
    } else if (when || negation || /^traded/i.test(m[0])) {
      ok = history.some(completed);
    } else {
      const to = last.uci.slice(2, 4), first = history.at(-2);
      const recaptured = first?.captured && first.uci?.slice(2, 4) === to;
      // Mutual queen captures may be on different squares.
      if (x === 'q' && y === x && first?.captured === x && last.captured === y && first.ply + 1 === last.ply && first.color !== last.color) {
        add(m, true);
        continue;
      }
      ok = last.captured && (recaptured ? completed(last, history.length - 1)
        : matches(pos.after[to]?.type, last.captured, last.color) && new Chess(fens.at(-1))
          .moves({ verbose: true }).some(reply => reply.color !== last.color && reply.to === to && reply.captured));
    }
    add(m, negation ? !ok : ok);
  }
}

// Arrival ends on the move that put the piece there. Present occupancy
// ends at the current move, even if the piece arrived several turns ago.
function elapsedChecks(text, previous, history, voss, board, add) {
  if (!/\bmoves?\s+later\b/i.test(text)) return;
  const interval = new RegExp(`\\b(${NW})\\s+moves?\\s+later,?\\s+(?:it|(my|your|the|that)\\s+${PN})(?:'s|\\s+is)?\\s+(?:(parked|sitting|standing|lands?|landed|arrived|back)\\s+)?(?:on|at)\\s+(${SQ})\\b`, 'gi');
  const dated = new RegExp(`\\b(?:on|at)\\s+move\\s+(${NW})\\s+(?:(my|your|the|that)\\s+)?${PN}\\s+(?:went|moved|landed|arrived)\\s+(?:on|at|to)\\s+(${SQ})`, 'gi');
  for (const m of text.matchAll(interval)) {
    const sq = m[5].toLowerCase(), color = ownerColor(m[2], voss), type = PIECE[m[3]?.toLowerCase()];
    const arrival = /^(?:land|arriv)/i.test(m[4]), n = numOf(m[1]);
    // A connective ("And two moves later") does not replace the anchor.
    // Prefer an explicit move in this sentence to the preceding spoken one.
    const lead = text.slice(0, m.index).trim();
    const context = /^(?:(?:and|but|then|so|now)[, ]*)*$/i.test(lead) ? previous : lead;
    const label = extractSanTokens(context).filter(t => t.numbered).at(-1);
    const anchor = [...context.matchAll(dated)].at(-1);
    // Resolve the date against an actual move first, independently of
    // which piece the next sentence describes.
    let start, piece;
    if (anchor && (!label || anchor.index > label.index)) {
      const side = ownerColor(anchor[2], voss);
      piece = PIECE[anchor[3].toLowerCase()];
      start = history.find(h => h.num === numOf(anchor[1]) && (!side || h.color === side)
        && motion(h, piece)?.to === anchor[4].toLowerCase());
    } else if (label) {
      const [, num, black] = label.raw.match(/^(\d+)\.(\.\.)?/);
      start = history.find(h => h.color === (black ? 'b' : 'w') && h.num === Number(num)
        && h.san === label.token.replace(/[+#!?]/g, ''));
      if (start) piece = moverType(start);
    }

    // Trace backwards from the actual landing ply, even if the piece
    // moved away or was captured afterwards. Occupancy ends at the live ply.
    const endpoints = [];
    if (arrival) {
      for (const [i, h] of history.entries()) {
        if (color && h.color !== color) continue;
        if (motion(h, type || moverType(h))?.to === sq || (!type && motion(h, 'r')?.to === sq)) {
          endpoints.push({ num: h.num, color: h.color, through: i + 1 });
        }
      }
    } else {
      const p = board[sq];
      if (p && (!color || color === p.color) && (!type || type === p.type)) {
        endpoints.push({ num: history.at(-1)?.num, color: p.color, through: history.length });
      }
    }
    if (!anchor && !label) {
      // Without a date, only rule out impossible intervals. Even a piece
      // that has never moved can be the subject of an occupancy statement.
      if (!endpoints.some(e => e.num - history[0]?.num >= n)) add(m, false);
      continue;
    }
    add(m, start && endpoints.some(e => {
      if (e.num - start.num !== n) return false;
      // An explicitly different subject uses the move only as a date.
      // "It" or the same named piece must follow the same physical path.
      if (type && (type !== piece || (color && color !== start.color))) return true;
      const destination = motion(start, piece)?.to;
      return piecePath(history.slice(0, e.through), sq, e.color)
        .some(step => step.h === start && step.to === destination);
    }));
  }
}

function turnChecks(text, voss, history, pos, fens, previous, consequences) {
  const out = [];
  const add = (m, ok) => out.push({ token: m[0], span: [m.index, m.index + m[0].length], ok: !!ok, via: ok ? 'game record' : null });
  const last = history.at(-1);
  for (const m of text.matchAll(/\b(?:(my|your|our|the)\s+)?(pawn|knight|bishop|rook|queen|king)(?:'s|\s+is)?\s+(?:still\s+(?:(?:sitting|standing|parked|camped)\s+)?|(?:sitting|standing|parked|camped)\s+)(?:on|at)\s+([a-h][1-8])\b/gi)) {
    if (consequences.some(c => c.capturePosition && c.span[0] === m.index && c.span[1] >= m.index + m[0].length)) continue;
    // An embedded taker location is already tested on the capture's
    // cited board. A later snapshot may contain a different occupant.
    if (consequences.some(c => c.span?.[1] === m.index + m[0].length && c.span[0] < m.index &&
        /\bhanging to\b/i.test(c.token))) continue;
    const p = pos.after[m[3].toLowerCase()], color = ownerColor(m[1], voss);
    add(m, p?.type === PIECE[m[2].toLowerCase()] && (!color || p.color === color));
  }
  for (const m of text.matchAll(/\b([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8])[+#]?\s+(?:sidesteps?|dodges?|evades?|escapes?)\s+(my|your|our)\s+(rook|bishop|knight|queen|king|pawn)\b/gi)) {
    if (!pos.before || !last?.uci) continue;
    const color = ownerColor(m[2], voss), type = PIECE[m[3].toLowerCase()];
    const from = last.uci.slice(0, 2), to = last.uci.slice(2, 4);
    const hits = (b, sq) => attackersOf(b, sq, color).some(s => b[s].type === type);
    add(m, last.san.toLowerCase() === m[1].toLowerCase() && last.color !== color && hits(pos.before, from) && !hits(pos.after, to));
  }
  tradeChecks(text, history, voss, pos, fens, add);
  for (const m of text.matchAll(new RegExp(`\\b(?:(my|your|our)\\s+)?${PN}'s\\s+(${OW})\\s+(?:trip|journey|outing|move|hop)\\b`, 'gi'))) {
    const color = ownerColor(m[1], voss) || last?.color;
    if (!last) continue;
    const h = history.findLast(h => h.color === color);
    const move = motion(h, PIECE[m[2].toLowerCase()]);
    const moves = move && pieceMoves(history, move.to, color);
    add(m, moves?.length === numOf(m[3]));
  }
  for (const m of text.matchAll(new RegExp(`\\b(?:(my|your|our)\\s+)?(${NW})\\s+${PN}\\s+(?:trips?|visits?|hops?|journeys?)\\s+(?:to|on)\\s+(${SQ})\\b`, 'gi'))) {
    const color = ownerColor(m[1], voss) || (voss && other(voss));
    const combined = !m[1] && (/\b(?:between us|combined|together)\s*,?\s*$/i.test(text.slice(0, m.index))
      || /^\s+(?:between us|combined|in total)\b/i.test(text.slice(m.index + m[0].length)));
    const visits = history.filter(h => (combined || h.color === color)
      && motion(h, PIECE[m[3].toLowerCase()])?.to === m[4].toLowerCase());
    if (combined || color) add(m, visits.length === numOf(m[2]));
  }
  elapsedChecks(text, previous, history, voss, pos.after, add);
  return out;
}

// ---- castling ---------------------------------------------------------------------------------
function castleChecks(text, voss, history) {
  const out = [];
  if (!history?.length || !voss) return out;
  const RE = /\b(?:forg[eo]t(?:s|ten)?\s+to\s+castle|never\s+castled|(?:has|have|had|did|does)\s*(?:n't|\s+not)\s+castled?|yet\s+to\s+castle|without\s+castling|uncastled)\b/gi;
  for (const m of text.matchAll(RE)) {
    const lead = text.slice(0, m.index);
    // A dated running count belongs to the move-ten replay.
    const run = [...text.matchAll(new RegExp(castleRun, 'gi'))].find(r => r.index + r[0].length === m.index + m[0].length);
    if (run && castleDate(text, run) === 10) continue;
    const OWNER = /\b(my|i|i'm|our|your|you|you're|white|black)\b/gi;
    // the owner named in the same clause; a clause with none that counts games ("but tenth game uncastled") is about
    // the player (#78: it was read about "my a6 knight" in the clause before), else the nearest owner before it
    const clause = lead.slice(Math.max(0, ...[...lead.matchAll(/[,;:—–]|\bbut\b/gi)].map((x) => x.index + x[0].length)));
    const inClause = [...clause.matchAll(OWNER)].at(-1)?.[1]?.toLowerCase();
    const gamesCount = !inClause && /\bgames?\b/i.test(clause + text.slice(m.index, m.index + m[0].length + 30).split(/[,;:.!?]/)[0]);
    const w = inClause || (gamesCount || run ? 'your' : [...lead.matchAll(OWNER)].at(-1)?.[1]?.toLowerCase());
    if (!w) continue;
    const color = ['my', 'i', "i'm", 'our'].includes(w) ? voss : ['your', 'you', "you're"].includes(w) ? other(voss) : w === 'white' ? 'w' : 'b';
    const ok = !history.some((h) => h.color === color && /^O-O/.test(h.san));
    out.push({ token: m[0], ok, via: ok ? 'game record' : null });
  }
  return out;
}

// ---- pawn structure ---------------------------------------------------------------------------
function doubledChecks(text, voss, boards, before) {
  const out = [];
  for (const m of text.matchAll(/\b(doubled|tripled)\s+(?:([a-h])-)?pawns\b|\b([a-h])-pawns\s+(?:are\s+)?(doubled|tripled)\b/gi)) {
    if (/\b(?:not|no|n't|never)\b[^,.;]*$/i.test(text.slice(Math.max(0, m.index - 20), m.index))) continue;
    const n = /tripled/i.test(m[0]) ? 3 : 2, file = (m[2] || m[3] || '').toLowerCase() || null;
    // whose pawns (#83): an owner right before ("your doubled g-pawns") or after in the phrase ("doubled g-pawns in
    // front of your king", "doubled pawns of yours"), else the last owner in the same clause, else either side
    const OWN_W = /\b(my|i|i've|i'm|our|your|you|you've|you're|white|black)\b/gi;
    const clauseStart = Math.max(0, ...[',', ';', ':', '—', '–'].map((ch) => text.lastIndexOf(ch, m.index) + 1));
    const tail = /^\s+(?:(?:in\s+front\s+of|ahead\s+of|around|shielding|guarding|covering|on|by)\s+(my|your)\s+(?:king|side|position)|of\s+(mine|yours))\b/i.exec(text.slice(m.index + m[0].length));
    const w = (tail && (tail[1] || (tail[2] === 'mine' ? 'my' : 'your'))?.toLowerCase())
      || [...text.slice(clauseStart, m.index).matchAll(OWN_W)].at(-1)?.[1]?.toLowerCase();
    const colors = !w || !voss ? ['w', 'b'] : [/^(my|i|i've|i'm|our)$/.test(w) ? voss : /^you/.test(w) ? other(voss) : w === 'white' ? 'w' : 'b'];
    const split = /^ (?:just )?(?:straightened|untangled|undoubled|split)\b/i.test(text.slice(m.index + m[0].length));
    const ok = boards.some((b) => colors.some((c) => {
      const byFile = {};
      for (const [sq, p] of Object.entries(b)) if (p.type === 'p' && p.color === c) byFile[sq[0]] = (byFile[sq[0]] || 0) + 1;
      if (split && file) {
        const prior = before && Object.entries(boardOf(before)).filter(([sq, p]) => sq[0] === file && p.type === 'p' && p.color === c);
        return prior?.length >= n && byFile[file] === 1;
      }
      return file ? (byFile[file] || 0) >= n : Object.values(byFile).some((k) => k >= n);
    }));
    out.push({ token: m[0], ok, via: ok ? 'pawns on the board' : null });
  }
  return out;
}

// ---- defenders --------------------------------------------------------------------------------
const GUARD = '(?:babysitter|guard|guardian|defender|protector|protection|backup|support|bodyguard|cover)';
// Separate the actor in "your bishop recaptures my knight" from the
// victim. "With the bishop" and "pull that bishop away" name the mover.
function recaptureLoss(lead, voss, history, fen, board, target, sole) {
  const last = history.at(-1), to = last?.uci?.slice(2, 4);
  if (!to || !last.captured || last.color === target.color) return false;
  const guards = attackersOf(board, target.sq, target.color);
  if (!guards.length || (sole && guards.length !== 1)) return false;
  const condition = lead.slice(lead.search(/\bif\b/i));
  const verb = /\b(?:recaptures?|takes?\s+back)\b/i.exec(condition);
  const subject = condition.slice(0, verb.index);
  const tail = condition.slice(verb.index + verb[0].length);
  const actor = /\b(you|I)\b/i.exec(subject)?.[1];
  if (actor && voss && (/^i$/i.test(actor) ? voss : other(voss)) !== target.color) return false;
  const movers = nounPhrases(subject, voss).filter(n => n.type);
  for (const np of nounPhrases(tail, voss)) {
    if (np.squareOnly) {
      if (/\bfrom\s*$/i.test(tail.slice(0, np.at))) movers.push(np);
      else if (np.sq !== to) return false;
    } else if (/\b(?:with|pull|move|using)\s*$/i.test(tail.slice(0, np.at))) {
      movers.push(np);
    } else if (!piecesFor(np, board, last.color).some(p => p.sq === to)) return false;
  }
  const chess = new Chess(fen);
  return guards.some(from => {
    if (!movers.every(np => piecesFor(np, board, target.color).some(p => p.sq === from))) return false;
    return chess.moves({ square: from, verbose: true }).some(move => move.captured && move.color === target.color
      && move.to === to && attackersOf(boardOf(move.after), target.sq, target.color).length < guards.length);
  });
}

function defenderChecks(text, voss, pos, history, fens, current) {
  const out = [];
  const nps = nounPhrases(text, voss);
  const targetsFor = (np, board) => np.squareOnly ? (board[np.sq] ? [{ sq: np.sq, ...board[np.sq] }] : []) : piecesFor(np, board);
  for (const m of text.matchAll(/\b(?:only|solely)\s+(?:held(?:\s+together)?|guarded|protected|defended|covered|supported)\s+by\s+/gi)) {
    const target = subjectBefore(text, nps, m.index), guard = npAt(nps, m.index + m[0].length);
    if (!target || !guard || !current[m.index]?.trim()) continue;
    const board = /\b(?:was|were|had)\b/i.test(text.slice(target.end, m.index)) ? pos.before : pos.after;
    const ok = !!board && piecesFor(target, board).some(t => {
      const defenders = attackersOf(board, t.sq, t.color);
      return defenders.length === 1 && piecesFor(guard, board, t.color).some(p => p.sq === defenders[0]);
    });
    out.push({ token: text.slice(target.at, guard.end), ok, via: ok ? 'sole defender on the board' : null });
  }
  for (const m of text.matchAll(/\b(?:guards?|defends?|protects?|covers?)\s+(?:absolutely\s+)?(?:nothing|no\s+(?:pieces?|pawns?))\b/gi)) {
    const np = subjectBefore(text, nps, m.index);
    if (!np || !current[m.index]?.trim()) continue;
    const ok = piecesFor(np, pos.after).some(p => !Object.entries(pos.after).some(([sq, t]) =>
      t.color === p.color && (!/pawns?/i.test(m[0]) || t.type === 'p') && attacksSquare(pos.after, p, sq)));
    out.push({ token: text.slice(np.at, m.index + m[0].length), ok, via: ok ? 'defence on the board' : null });
  }
  // lost a defender between the position before and after the move
  if (pos.before) {
    const lost = [...text.matchAll(new RegExp(`\\b(?:lost|loses|losing)\\s+(?:its|his|her|their)\\s+(?:only\\s+|last\\s+|one\\s+)?${GUARD}\\b`, 'gi'))].map((m) => ({ m, np: [...nps].reverse().find((n) => n.end <= m.index) }));
    const blocked = [...text.matchAll(new RegExp(`\\bblock(?:ed|s|ing)?\\s+(?:off\\s+)?`, 'gi'))].map((m) => {
      const np = npAt(nps, m.index + m[0].length);
      return np && new RegExp(`^'s\\s+${GUARD}\\b`, 'i').test(text.slice(np.end)) ? { m, np } : null;
    }).filter(Boolean);
    for (const { m, np } of [...lost, ...blocked]) {
      if (!np) continue;
      const sole = /\b(?:only|last)\b/i.test(m[0]);
      const lead = current.slice(0, np.at);
      const conditional = /\bif\b[^;.!?]*\b(?:recaptures?|takes?\s+back)\b/i.test(lead);
      const ok = targetsFor(np, pos.after).some((t) => {
        if (conditional && current[m.index]?.trim()) return recaptureLoss(lead, voss, history, fens.at(-1), pos.after, t, sole);
        const before = attackersOf(pos.before, t.sq, t.color).length;
        const after = attackersOf(pos.after, t.sq, t.color).length;
        return sole ? before === 1 && after === 0 : after < before;
      });
      out.push({ token: `${np.text} ${m[0]}`.trim(), ok, via: ok ? 'defenders on the board' : null });
    }
  }
  // no defender at all: "with zero backup", "undefended"
  for (const m of text.matchAll(/\b(?:with\s+)?(?:zero|no)\s+(?:backup|support|protection|defenders?|guards?)\b|\b(?:undefended|unprotected|unguarded)\b/gi)) {
    if (/\b(?:not|n't|never|no\s+longer)\s*$/i.test(text.slice(Math.max(0, m.index - 12), m.index))) continue;
    const after = /^\s+(?:\w+\s+)?/.exec(text.slice(m.index + m[0].length));
    // "f4's still unguarded": a square right before is the subject, not a piece named earlier in the sentence
    const near = [...nps].reverse().find((n) => n.end <= m.index);
    if (near?.squareOnly && SUBJ_GAP.test(text.slice(near.end, m.index))) {
      const boards = pos.current.filter((b) => b[near.sq]);
      if (!boards.length) continue; // an empty square: whose guard is meant is unclear
      const ok = boards.some((b) => attackersOf(b, near.sq, b[near.sq].color).length === 0);
      out.push({ token: `${near.text} … ${m[0]}`, ok, via: ok ? 'defenders on the board' : null });
      continue;
    }
    // "undefended, my queen's staring at it" (#83): a noun after it is its object only with nothing but a space between
    const objNext = /^(?:un)/i.test(m[0]) && after && /^\s/.test(text.slice(m.index + m[0].length)) ? npAt(nps, m.index + m[0].length + 1) : null;
    // the subject before: in the same clause, and not behind a pronoun that is the object ("check what you've left
    // unguarded" is not about the Bf1 named in the clause before)
    const prev = npBefore(nps, m.index);
    const between = prev ? text.slice(prev.end, m.index) : '';
    const subj = prev && !/[;:—–]/.test(between) && !/\b(?:what|whatever|anything|something|everything|nothing|which|it|them|those|these)\b/i.test(between) ? prev : null;
    const np = (objNext?.type ? objNext : null) || subj;
    if (!np?.type) continue;
    // "was undefended" is about the position before the move
    const boards = /\b(?:was|were|had\s+been)\s+(?:\w+\s+)?$/i.test(text.slice(Math.max(0, m.index - 30), m.index)) && pos.before ? [pos.before] : pos.current;
    const pieces = boards.flatMap((b) => piecesFor(np, b).map((p) => ({ b, p })));
    if (!pieces.length) continue;
    // A plural file claim applies to every pawn of that side on the file.
    const plural = np.file && /pawns$/i.test(np.text);
    const side = plural && (np.color || ownerColor(/\b(my|our|your)\s+(?:doubled|tripled)\s+$/i.exec(text.slice(0, np.at))?.[1], voss));
    const ok = plural ? (side ? [side] : ['w', 'b']).some(color => {
      const board = boards[0];
      const pawns = piecesFor(np, board, color);
      return pawns.length >= 2 && pawns.every(p => !attackersOf(board, p.sq, color).length);
    }) : pieces.some(({ b, p }) => attackersOf(b, p.sq, p.color).length === 0);
    out.push({ token: `${np.text} … ${m[0]}`, ok, via: ok ? 'defenders on the board' : null });
  }
  return out;
}

// ---- "can't move without dropping your queen" ---------------------------------------------------------------
// True when every legal move of that piece leaves the named piece attacked by the other side (or it has no legal move).
function frozenChecks(text, voss, pos, fens) {
  const out = [];
  const nps = nounPhrases(text, voss);
  for (const m of text.matchAll(/\b(?:can't|cannot|can\s+not|couldn't)\s+move\s+without\s+(?:dropping|losing|hanging|giving\s+up|exposing)\s+/gi)) {
    const x = subjectBefore(text, nps, m.index) || [...nps].reverse().find((n) => n.end <= m.index && !n.squareOnly && n.type);
    const y = npAt(nps, m.index + m[0].length);
    if (!x?.type || !y?.type) continue;
    const fen = fens[fens.length - 1];
    let ok = false, parsed = false;
    for (const [sq, p] of Object.entries(boardOf(fen)).filter(([sq, p]) => piecesFor(x, { [sq]: p }).length)) {
      const f = fen.split(' '); f[1] = p.color; f[3] = '-';
      let c; try { c = new Chess(f.join(' ')); } catch { continue; }
      parsed = true;
      const moves = c.moves({ square: sq, verbose: true });
      if (!moves.length) { ok = true; break; }
      ok = moves.every((mv) => {
        const b = boardOf(mv.after);
        return piecesFor(y, b).some((t) => attackersOf(b, t.sq, other(t.color)).length > 0);
      });
      if (ok) break;
    }
    if (!parsed) continue;
    out.push({ token: `${x.text} ${m[0]}${y.text}`, ok, via: ok ? 'legal moves on the board' : null, span: [x.at, y.end] });
  }
  return out;
}

// ---- passed pawns ("this passed pawn", "my passed d-pawn") -------------------------------------------------
function isPassed(board, sq, color) {
  const f = sq.charCodeAt(0), r = Number(sq[1]);
  return !Object.entries(board).some(([s, p]) => p.type === 'p' && p.color !== color && Math.abs(s.charCodeAt(0) - f) <= 1
    && (color === 'w' ? Number(s[1]) > r : Number(s[1]) < r));
}
// "on/at <square>" after the passer phrase, with up to two plain words between (no punctuation, and no word that
// starts another noun phrase, so "a passed pawn and your rook on c3" does not read c3 as the pawn's square)
const PASSER_ON = /^(?:\s+(?!(?:and|or|but|while|with|against|versus|vs|your|my|his|her|their|the|a|an|this|that|king|queen|rook|bishop|knight|pawns?)\b)[a-z']+){0,2}\s+(?:on|at)\s+([a-h][1-8])\b/i;
const PIECE_ON_BEFORE = /\b(?:king|queen|rook|bishop|knight)(?:'s|\s+(?:is|stands|sits|sitting|standing|now|still|stuck|left|alone|only)){0,2}\s+(?:on|at)\s+$/i;
function passedChecks(text, voss, pos) {
  const out = [];
  for (const m of text.matchAll(/\b(?:(my|your|his|their|this|that|the|a)\s+)?(?:new\s+|own\s+|little\s+)?(?:([a-h])-)?(?:passed\s+pawn|passer)\b/gi)) {
    if (/\b(?:no|not|n't|never|without|any|potential|future|create|make|get)\b[^,;.]{0,15}$/i.test(text.slice(Math.max(0, m.index - 20), m.index))) continue;
    const owner = ownerColor(m[1], voss);
    // the pawn meant: a file named, a pawn move named in the sentence ("d5, and this passed pawn"), or any of that side
    // a square right after the phrase names it ("a passed pawn on b7", issue #43) and beats a move named earlier
    // and a verb or two may stand between ("a passed pawn sitting on g2", "my passed pawn now sits on g2", issue #62)
    const onM = PASSER_ON.exec(text.slice(m.index + m[0].length));
    const onSq = onM?.[1]?.toLowerCase();
    // an earlier square that some piece stands on ("your king is on d4, but I have a passed pawn") names no pawn
    const pawnMove = onSq ? null : extractSanTokens(text.slice(0, m.index).replace(/\bif [^,]+,/gi, s => " ".repeat(s.length))).filter((t) => /^[a-h](?:x[a-h])?[1-8]/.test(t.token)
      && !PIECE_ON_BEFORE.test(text.slice(Math.max(0, t.index - 30), t.index))).at(-1);
    const sqHint = onSq || (pawnMove ? /([a-h][1-8])/.exec(pawnMove.token.replace(/^[a-h]x/, ''))?.[1] : null);
    // "that cheeky passed pawn is gone": the pawn may have been taken by the move, so the position before counts too
    const ok = [...pos.current, ...(pos.before ? [pos.before] : [])].some((b) => Object.entries(b).some(([sq, p]) => p.type === 'p' && (!owner || p.color === owner)
      && (!m[2] || sq[0] === m[2].toLowerCase()) && (!sqHint || sq === sqHint) && isPassed(b, sq, p.color)));
    const end = m.index + m[0].length + (onSq ? onM[0].length : 0);
    out.push({ token: text.slice(m.index, end).trim(), ok, via: ok ? 'pawns on the board' : null, span: [m.index, end] });
  }
  return out;
}

// ---- recaptures ("my king has to recapture") --------------------------------------------------------------
function recaptureChecks(text, voss, fens, history) {
  const out = [];
  const last = history?.at(-1);
  if (!last?.uci || !/x/.test(last.san || '')) return out;
  const sq = last.uci.slice(2, 4);
  for (const m of text.matchAll(/\b(my|your)\s+(pawn|knight|bishop|rook|queen|king|[a-h]-pawn)\s+(?:has\s+to|must|will|gets\s+to|can|is\s+going\s+to|needs\s+to)\s+(?:recapture|take\s+back)\b/gi)) {
    const color = ownerColor(m[1], voss);
    const pt = m[2].toLowerCase(), type = /pawn/.test(pt) ? 'p' : PIECE[pt], file = /^[a-h]-/.test(pt) ? pt[0] : null;
    const fen = fens[fens.length - 1].split(' '); fen[1] = color; fen[3] = '-';
    let ok = false;
    try { ok = new Chess(fen.join(' ')).moves({ verbose: true }).some((mv) => mv.to === sq && mv.piece === type && (!file || mv.from[0] === file)); } catch { continue; }
    out.push({ token: m[0], ok, via: ok ? 'legal moves on the board' : null, span: [m.index, m.index + m[0].length] });
  }
  return out;
}

// ---- hanging pieces ----------------------------------------------------------------------------
// "your rook on e4 is hanging", "the knight's en prise", "your f4 pawn still hangs to e5": such a piece stands there
// and the other side wins material by taking it (static exchange, as the app's own en-prise facts count it), so a
// piece attacked once and defended twice does not hang. "Hangs to <square or piece>" also names the taker: a piece
// of that kind or on that square attacks it, or a move to that square does.
const toSeeBoard = (board) => { const b = new Array(64).fill(null); for (const [sq, p] of Object.entries(board)) b[idx(sq)] = { t: p.type, c: p.color }; return b; };
// Pins count (issue #74): a defender pinned to its king or queen does not defend, an attacker pinned to its king cannot take.
const hangsOn = (board, p) => see(toSeeBoard(board), idx(p.sq), other(p.color), { pins: true }) > 0;
function takerHits(board, p, taker, fen) {
  const opp = other(p.color);
  if (taker.squareOnly && !board[taker.sq]) {
    // "hangs to e5": a move of the other side to e5 that then wins it
    const sides = [fen];
    try { const f = fen.split(' '); f[1] = f[1] === 'w' ? 'b' : 'w'; f[3] = '-'; new Chess(f.join(' ')); sides.push(f.join(' ')); } catch {}
    return sides.some((f) => { try { const c = new Chess(f); return c.moves({ verbose: true }).some((m) => m.color === opp && m.to === taker.sq && m.to !== p.sq
      && (() => { c.move(m.san); const b = boardOf(c.fen()); c.undo(); return !!b[p.sq] && attacksSquare(b, { ...b[taker.sq], sq: taker.sq }, p.sq) && hangsOn(b, p); })()); } catch { return false; } });
  }
  const from = taker.squareOnly ? [taker.sq] : piecesFor({ ...taker, color: taker.color || opp }, board).map((q) => q.sq);
  return from.some((sq) => board[sq]?.color === opp && attacksSquare(board, { ...board[sq], sq }, p.sq)) && hangsOn(board, p);
}
// Issue #73: a past-tense claim ("was hanging", "left your bishop hanging") is about a position earlier in a game, not
// the one before the move just played. This game: every position of it on record (replayed from the moves) after a
// move of the piece's owner, with the other side to move. An earlier game named in the clause ("last game", "two games
// ago", "in game 3"): the positions of that game on record (callback facts); none on record, and the claim fails.
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
function gamePositions(history, fens, startFen) {
  const out = fens.map((f) => ({ fen: f, board: boardOf(f) }));
  const c = new Chess(startFen || START);
  for (const h of history || []) {
    try { c.move(h.san); } catch { break; }
    out.push({ fen: c.fen(), board: boardOf(c.fen()) });
  }
  return out;
}
function earlierPositions(past, clause, sentence) {
  const games = namedGames(past?.callbacks, clause, sentence);
  if (!games) return null;
  const out = [];
  for (const g of games) for (const mv of g.moves.values()) {
    if (!mv.human || !mv.fenBefore || !['w', 'b'].includes(g.humanColor)) continue;
    const speaker = other(g.humanColor);
    out.push({ fen: mv.fenBefore, board: boardOf(mv.fenBefore), speaker });
    try { const c = new Chess(mv.fenBefore); c.move(mv.san); out.push({ fen: c.fen(), board: boardOf(c.fen()), speaker }); } catch {}
  }
  return out;
}
// the piece can be taken there: the other side is to move
const toMove = (fen) => String(fen).split(' ')[1];
const EARLIER_GAME = /\b(?:games?\s+ago|(?:last|previous|prior|other)\s+(?:game|round|match)|(?:in\s+)?game\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)|(?:the\s+)?game\s+before)\b/i;
function hangingChecks(text, voss, pos, fens, history, past, consequences) {
  const out = [], covered = new Set();
  const nps = nounPhrases(text, voss);
  const RE = /\b(?:(?:is|are|'s|was|were|left|stays|remains)\s+(?:now\s+|still\s+|just\s+|completely\s+)*(hanging|en\s+prise)|(?:(?:still|now|just|simply|already)\s+)*(hangs|hang)(?!\s+(?:on|in|around|out|back|together|tough|over|onto|by)\b))\b/gi;
  const claims = [];
  for (const m of text.matchAll(RE)) {
    if (/\b(?:not|n't|never|no\s+longer)\b/i.test(text.slice(Math.max(0, m.index - 12), m.index))) continue;
    // A square-only result cannot settle the owner's or piece's identity.
    const np = subjectBefore(text, nps, m.index);
    const end = m.index + m[0].length;
    // A named taker resolved on the explicitly cited board must not be
    // rechecked against the live turn. A shorter victim check cannot cover it.
    const named = /^\s+to\s+/i.test(text.slice(end));
    if (np && consequences.some(c => c.span && c.span[0] <= np.at &&
      (named ? c.span[1] > end : c.span[1] >= end) && /\bhanging\b/i.test(c.token))) continue;
    claims.push({ at: m.index, end, np, past: /^(?:was|were|left)\b/i.test(m[0]), hangs: !!m[2] });
  }
  // "you left your bishop hanging (on h6)": the piece is the object of "left"
  for (const m of text.matchAll(/\bleft\s+((?:(?!\b(?:hanging|en\s+prise)\b)[^,;:.!?])+?)\s+(hanging|en\s+prise)\b/gi)) {
    if (/\b(?:not|n't|never)\b/i.test(text.slice(Math.max(0, m.index - 12), m.index))) continue;
    // the object is the whole phrase between "left" and "hanging" ("left your knight on e4 and now your bishop is
    // hanging" is no such claim)
    const objAt = m.index + m[0].indexOf(m[1]);
    const np = nps.find((n) => n.at === objAt && !n.squareOnly && !text.slice(n.end, objAt + m[1].length).trim());
    if (!np?.type) continue;
    const end = m.index + m[0].length;
    const on = /^\s+on\s+([a-h][1-8])\b/i.exec(text.slice(end));
    claims.push({ at: np.at, end: on ? end + on[0].length : end, np: on && !np.sq ? { ...np, sq: on[1].toLowerCase() } : np, past: true, hangs: false });
  }
  for (const c of claims) {
    const { np } = c;
    if (!np?.type) continue;
    // the clause the claim stands in
    const clause = text.slice(Math.max(0, ...[',', ';', ':', '—', '–'].map((ch) => text.lastIndexOf(ch, c.at) + 1)), (text.slice(c.end).search(/[,;:—–.]/) + 1 || text.length - c.end + 1) + c.end - 1);
    let sentenceRef = EARLIER_GAME.test(clause) ? clause : trailingRef(text);
    // "two games ago, when 17.Nc5 left your rook on d1 hanging": a clause citing a move this game does not have is
    // about the earlier game named before it in the sentence (#78)
    if (!sentenceRef && c.past) {
      const date = /^game \w+(?=, (?:it was )?(?:my|your) )/i.exec(text);
      if (date && !/\b(?:now|tonight|this game)\b/i.test(text.slice(0, c.at))) sentenceRef = date[0];
      const cited = [...clause.matchAll(/\b(\d+)\.(\.\.)?\s?([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|O-O(?:-O)?)/g)];
      const notHere = cited.some((t) => !(history || []).some((h) => h.num === Number(t[1]) && h.color === (t[2] ? 'b' : 'w') && h.san === t[3]));
      const ref = notHere ? [...text.slice(0, c.at).matchAll(new RegExp(EARLIER_GAME.source, 'gi'))].at(-1) : null;
      if (ref && !sentenceRef) sentenceRef = text.slice(Math.max(0, ...[',', ';', ':', '—', '–'].map((ch) => text.lastIndexOf(ch, ref.index) + 1)), ref.index + ref[0].length);
    }
    // "five bishops left hanging across our three games": a count over games (verify-callbacks.js checks it)
    if (!sentenceRef && /\b(?:across|in|over)\s+(?:(?:our|the|these|those|all)\s+)?(?:\w+\s+)?games\b/i.test(clause)) continue;
    // "if you play Nc3, your bishop hangs": a conditional is about another position
    if (c.hangs && /\b(?:if|would|will|could|might|unless|once|after|when)\b|'ll\b/i.test(text.slice(0, c.at))) continue;
    const to = /^\s+to\s+/i.exec(text.slice(c.end));
    const taker = to ? npAt(nps, c.end + to[0].length) : null;
    const token = text.slice(np.at, taker ? taker.end : c.end).trim();
    let boards;
    if (sentenceRef) {
      const ps = earlierPositions(past, sentenceRef, text);
      if (!ps) { out.push({ token, ok: false, via: null }); continue; }
      boards = ps;
    } else if (c.past) boards = gamePositions(history, fens);
    else {
      const verdict = presentHangs(pos, np, taker, fens);
      out.push({ token, ...verdict });
      // Keep the fuller named-attacker proof only if both checks passed
      // for this occurrence on the same board, outside any variation.
      if (taker && verdict.ok) {
        const short = consequences.find(x => x.ok && x.span?.[0] === np.at && x.span[1] === c.end &&
          history?.find(h => h.ply === x.ply)?.fenAfter === fens.at(-1));
        if (short && presentHangs({ current: [pos.after] }, np, taker, fens).ok) covered.add(short);
      }
      continue;
    }
    // Possessives follow the players across a change of sides. Explicit
    // colours and unowned pieces keep their usual meanings.
    const inGame = (n, speaker) => speaker && n ? { ...n, color: ownerColor(n.text.split(/\s/)[0], speaker) } : n;
    let ok = boards.some(({ fen, board, speaker }) => piecesFor(inGame(np, speaker), board).some((p) =>
      toMove(fen) !== p.color && (taker ? takerHits(board, p, inGame(taker, speaker), fen) : hangsOn(board, p))));
    // "... was hanging for two moves before I took it": it was taken there (#78: the a2 rook never was)
    const took = c.past && np.sq && /^[^.;!?]{0,40}?\b(?:before|and|so|until|then|till)\s+I\s+(?:finally\s+|just\s+|happily\s+|gladly\s+)?(?:took|grabbed|collected|ate|captured|snapped\s+up|scooped\s+up|picked\s+off)\s+(?:it|her|him|them)\b/i.test(text.slice(c.end));
    if (ok && took) {
      const captures = sentenceRef ? (namedGames(past?.callbacks, sentenceRef, text) || []).flatMap((g) => [...g.moves.values()].filter((mv) => !mv.human).map((mv) => mv.san))
        : (history || []).filter((h) => h.color !== (np.color || other(voss))).map((h) => h.san);
      ok = captures.some((san) => /x/.test(san) && String(san).replace(/[+#!?]/g, '').replace(/=[QRBN]$/, '').endsWith(np.sq));
    }
    out.push({ token, ok, ...(sentenceRef && { span: [np.at, np.at + token.length] }), via: ok ? (sentenceRef ? 'positions of the earlier game on record' : 'attacks and defenders in a position of this game') : null });
  }
  return { checks: out, covered };
}
function presentHangs(pos, np, taker, fens) {
  const fen = fens[fens.length - 1];
  const ok = pos.current.some((b) => piecesFor(np, b).some((p) => taker ? takerHits(b, p, taker, fen) : hangsOn(b, p)));
  return { ok, via: ok ? 'attacks and defenders on the board' : null };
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

// ---- captures ("you handed me a queen", "I won your knight", "a pawn walked up and ate it") ---------------
// Issue #38: Voss claimed pieces he never took. In this game the record says whether the piece a cited move put on a
// square was taken there by Voss before it moved again; for an earlier game the evidence text says "I took it" or
// "I did not take it" after the cited move.
const CAP_PIECE = '(queen|rook|bishop|knight|pawn|piece|exchange)';
const CAPTURE_RES = [
  new RegExp(`\\b(?:hand(?:ed|s|ing)?|gave|give[sn]?|gift(?:ed|s|ing)?|donat(?:ed|es|ing)|present(?:ed|s)?|serv(?:ed|es)\\s+up)\\s+(?:me|us)\\s+(?:(?:your|a|an|the|one|another|his|their)\\s+)?(?:(?:whole|free|full|extra|entire|spare|second|own)\\s+)*${CAP_PIECE}\\b`, 'gi'),
  new RegExp(`\\bI\\s+(?:just\\s+|then\\s+|already\\s+|happily\\s+)?(?:won|took|ate|grabbed|snapped\\s+up|picked\\s+up|collected|pocketed|captured|bagged|scooped\\s+up)\\s+(?:(?:your|a|an|the|his|their)\\s+)?(?:(?:whole|free|full|extra|entire)\\s+)?${CAP_PIECE}\\b`, 'gi'),
  /\b(?:pawn|knight|bishop|rook|queen|king)\s+(?:just\s+|then\s+|simply\s+)?(?:\w+\s+(?:up\s+|over\s+|in\s+)?and\s+)?(?:ate|took|captured|snapped\s+up|swallowed|gobbled\s+up|grabbed)\s+(it|them)\b/gi,
];
function captureChecks(text, voss, history, past, pos) {
  const out = [];
  if (!voss) return out;
  const human = other(voss);
  const pastText = PAST_GAME_RE.test(text) || !history?.length;
  for (const re of CAPTURE_RES) for (const m of text.matchAll(re)) {
    // "you hand me a bishop on the exact square you parked it twice last game": present tense, this game's move
    // An explicit analogy starts a new time scope after a dated handover.
    // The comparison check separately replays both victims and any check.
    const analogy = history?.length && /\d+\.+\S+ $/.test(text.slice(0, m.index)) &&
      /^(?: with check)?, (?:and )?(?:that's|that is) the same (?:shape|pattern) as /i.test(text.slice(m.index + m[0].length)) &&
      !PAST_GAME_RE.test(text.slice(0, m.index));
    const isPast = pastText && !analogy && !(history?.length && /^(?:hand|hands|handing|give|gives|giving|gift|gifts|gifting|donate|donates|donating|present|presents|serves\s+up)\b/i.test(m[0]));
    if (/\b(?:if|would|could|almost|nearly|wanted|tried|trying|hoping|offer(?:ed|ing)?|not|n't|never)\b[^,;.]{0,25}$/i.test(text.slice(Math.max(0, m.index - 30), m.index))) continue;
    // the clause the claim is in: cited moves there are the ones it is about
    const starts = [...text.slice(0, m.index).matchAll(/[;:]|\bbut\b/gi)].map((x) => x.index + x[0].length);
    const start = starts.length ? starts.at(-1) : 0;
    const endM = /[;:]|\bbut\b/i.exec(text.slice(m.index + m[0].length));
    const clause = text.slice(start, endM ? m.index + m[0].length + endM.index : text.length);
    // A subsequent recapture is checked as a continuation by outcomeChecks.
    // It isn't the move to which the speaker replied.
    const lead = isPast ? clause.split(/\band (?:you|I) played\s+/i)[0] : clause;
    const named = isPast && namedGames(past?.callbacks, clause, text);
    const labels = extractSanTokens(lead).filter((t) => t.numbered).map((t) => {
      const mm = t.raw.match(/^(\d+)\.(\.\.)?/);
      return { raw: t.raw, num: Number(mm[1]), color: mm[2] ? 'b' : 'w', san: t.token.replace(/[+#!?]/g, '') };
    }).filter((l) => named ? named.some(g => g.humanColor === l.color) : l.color === human);
    const type = (m[1] || '').toLowerCase();
    let ok = null;
    // the earlier game's own record (callback facts): did my reply take that piece
    const fromFacts = isPast && past?.callbacks ? labels.map((l) => earlierTook(past.callbacks, l.raw, type, clause, text)).filter((v) => v !== null) : [];
    if (fromFacts.length) ok = fromFacts.every(Boolean);
    else if (isPast) {
      if (!past?.text) continue;
      // "in game 2, 8.Nd5": the evidence entry of that game; without a game number every entry for the move must agree
      const gameNo = (at) => { const g = [...clause.slice(0, at).matchAll(/\bgame\s+(\d+|one|two|three|four|five|six)\b/gi)].at(-1); return g ? (WORDNUM[g[1].toLowerCase()] ?? Number(g[1])) : null; };
      const verdicts = labels.map((l) => {
        const esc = l.raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const n = gameNo(clause.indexOf(l.raw));
        const found = [...past.text.matchAll(new RegExp(`(?:game (\\d+)[^|\\n]*?)?${esc}[^|\\n]*?(I took it|I did not take it)`, 'g'))]
          .filter((e) => n == null || Number(e[1]) === n).map((e) => e[2] === 'I took it');
        if (!found.length) return null;
        return found.every(Boolean) ? true : found.every((v) => !v) ? false : null;
      }).filter((v) => v !== null);
      if (verdicts.length) ok = verdicts.every(Boolean);
      // a cited move of an earlier game with no recorded outcome: nothing says the piece was taken
      else if (labels.length) ok = false;
      else if (!labels.length && /^(queen|rook|bishop|knight|pawn)$/.test(type)) {
        const took = new RegExp(`the ${type} on [a-h][1-8] en prise; I took it`).test(past.text);
        const notTook = new RegExp(`the ${type} on [a-h][1-8] en prise; I did not take it`).test(past.text);
        ok = took ? true : notTook ? false : null;
      }
    } else {
      // only moves of this game: "you hand me a bishop ... last game, 4.Bh6 and 8.Bh6" names earlier ones as well
      if (labels.some((l) => history.some((h) => h.num === l.num && h.color === l.color && h.san === l.san))) {
        for (let i = labels.length - 1; i >= 0; i--) if (!history.some((h) => h.num === labels[i].num && h.color === labels[i].color && h.san === labels[i].san)) labels.splice(i, 1);
      } else labels.length = 0;
      const traced = labels.map((l) => {
        const i = history.findIndex((h) => h.num === l.num && h.color === l.color && h.san === l.san);
        if (i < 0 || !history[i].uci) return null;
        // "27.d6 handed me your queen": my reply to that move took a piece of that type
        const reply = history[i + 1];
        const capType = { queen: 'q', rook: 'r', bishop: 'b', knight: 'n', pawn: 'p' }[type];
        if (reply?.color === voss && reply.captured && (capType ? reply.captured === capType : type === 'piece' && reply.captured !== 'p')) return true;
        const sq = history[i].uci.slice(2, 4);
        for (const h of history.slice(i + 1)) {
          if (!h.uci) return null;
          if (h.color !== human && h.uci.slice(2, 4) === sq) {
            return capType ? h.captured === capType : type !== 'piece' || (h.captured && h.captured !== 'p');
          }
          if (h.color === human && h.uci.slice(0, 2) === sq) return false; // it moved away first
        }
        // not answered yet ("16.Qd1 hands me your queen" right after it): true while I attack it there
        return pos.current.some((b) => b[sq]?.color === human && (!capType || b[sq].type === capType) && attackersOf(b, sq, voss).length > 0);
      }).filter((v) => v !== null);
      if (traced.length) ok = traced.every(Boolean);
      else if (!labels.length && type && type !== 'exchange') {
        const types = type === 'piece' ? ['n', 'b', 'r', 'q'] : [{ queen: 'q', rook: 'r', bishop: 'b', knight: 'n', pawn: 'p' }[type]];
        // taken earlier in this game, or (the move just played: "you hand me your queen on d3") attacked by me now
        ok = history.some((h) => h.color === voss && types.includes(h.captured))
          || pos.current.some((b) => Object.entries(b).some(([sq, p]) => p.color === human && types.includes(p.type) && attackersOf(b, sq, voss).length > 0));
        if (!history.some((h) => 'captured' in h)) ok = null; // a record without captures cannot say
      }
    }
    if (ok === null) continue;
    out.push({ token: m[0].trim(), ok, via: ok ? (isPast ? 'earlier game record' : 'game record') : null, span: [m.index, m.index + m[0].length] });
  }
  return out;
}

// ---- runs of moves ("third queen move in a row", "three knight moves in a row") --------------------------
const ORDINAL = { second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };
const sanPiece = (san) => (/^O-O/.test(san) ? 'k' : /^[KQRBN]/.test(san) ? san[0].toLowerCase() : 'p');
function runChecks(text, voss, history) {
  const out = [];
  if (!history?.length) return out;
  const RE = new RegExp(`\\b(?:(my|your|white's|black's)\\s+)?(?:(second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\\d+(?:st|nd|rd|th))\\s+${PN}\\s+move|(two|three|four|five|six|seven|eight|nine|ten|\\d+)\\s+${PN}\\s+moves)\\s+in\\s+a\\s+row\\b`, 'gi');
  for (const m of text.matchAll(RE)) {
    if (/\b(?:not|n't|never|if|would)\b[^,;.]{0,20}$/i.test(text.slice(Math.max(0, m.index - 25), m.index))) continue;
    const ord = m[2]?.toLowerCase(), n = ord ? (ORDINAL[ord] ?? parseInt(ord, 10)) : (WORDNUM[m[4].toLowerCase()] ?? Number(m[4]));
    const type = PIECE[(m[3] || m[5]).toLowerCase()];
    // whose moves: the owner named, else the side that made the last move in the record
    const color = ownerColor(m[1], voss) || history.at(-1).color;
    const mine = history.filter((h) => h.color === color && h.san);
    let run = 0;
    for (let i = mine.length - 1; i >= 0 && sanPiece(mine[i].san) === type; i--) run++;
    // "third queen move in a row" is exact; "three queen moves in a row" holds for a longer run too
    const ok = ord ? run === n : run >= n;
    out.push({ token: m[0], ok, via: ok ? 'game record' : null, span: [m.index, m.index + m[0].length] });
  }
  return out;
}

// ---- escaped pins ("knight out of the pin", "my bishop escapes the pin") -----------------------------------
// The piece named had to be pinned in the position before the move, and it moved.
const PIN_SUBJ_GAP = /^(?:'s)?(?:\s+(?:is|are|was|now|finally|already|safely|just|gets|got|steps|stepped|slips|slipped|jumps|jumped|hops|hopped|walks|walked|wriggles|wriggled|comes|came|climbs|climbed))*\s*$/i;
function escapedPinChecks(text, voss, pos) {
  const out = [];
  if (!pos.before) return out;
  const nps = nounPhrases(text, voss);
  const RE = /\b(?:out\s+of|escap(?:e|es|ed|ing)|slip(?:s|ped|ping)?\s+out\s+of)\s+(?:the|that|this|a|its|his|her|my|your)\s+pin\b/gi;
  for (const m of text.matchAll(RE)) {
    const np = npBefore(nps, m.index);
    if (!np?.type || !PIN_SUBJ_GAP.test(text.slice(np.end, m.index))) continue;
    const all = Object.entries(pos.before).map(([sq, p]) => ({ sq, ...p }));
    const ok = piecesFor(np, pos.before).some((y) => pos.after[y.sq]?.type !== y.type || pos.after[y.sq]?.color !== y.color
      ? all.some((x) => all.some((z) => z.sq !== y.sq && pinHolds(pos.before, x, y, z))) : false);
    out.push({ token: text.slice(np.at, m.index + m[0].length), ok, via: ok ? 'pin on the board' : null, span: [np.at, m.index + m[0].length] });
  }
  return out;
}

// ---- guarding on purpose ("my king steps over to babysit that bishop") -------------------------------------
// A piece that moves "to guard" a piece of its own side must guard it in the position after the move.
const GUARD_VERB = '(?:babysit|guard|defend|protect|shield|cover|look\\s+after|watch\\s+over)';
function purposeGuardChecks(text, voss, pos) {
  const out = [];
  const nps = nounPhrases(text, voss);
  const RE = new RegExp(`\\b(?:steps?|stepped|stepping|walks?|walked|walking|comes?|came|coming|drops?|dropped|dropping|moves?|moved|moving|heads?|headed|heading|goes|went|going|slides?|slid|sliding|retreats?|retreated|retreating|swings?|swung|swinging|tucks?|tucked|tucking)(?:\\s+(?:over|across|back|up|down|in|home|across))?\\s+to\\s+${GUARD_VERB}\\s+`, 'gi');
  for (const m of text.matchAll(RE)) {
    const x = subjectBefore(text, nps, m.index);
    const y = npAt(nps, m.index + m[0].length);
    if (!x?.type || !y?.type || !x.color) continue;
    const yc = { ...y, color: y.color || x.color };
    if (yc.color !== x.color) continue;
    const ok = pos.current.some((b) => piecesFor(x, b).some((a) => piecesFor(yc, b).some((t) => attacksSquare(b, a, t.sq))));
    out.push({ token: text.slice(x.at, y.end), ok, via: ok ? 'defenders on the board' : null, span: [x.at, y.end] });
  }
  return out;
}

// Boards along the verified lines from the context positions.
function lineBoards(fens, lines = []) {
  const out = [];
  for (const f of fens) for (const line of lines) {
    if (!line?.length) continue;
    try { const c = new Chess(f); for (const san of line) { c.move(san); out.push(boardOf(c.fen())); } } catch {}
  }
  return out;
}

// ---- material lists ("my knight and queen against your three lonely pawns") --------------------------------
// Each piece named must be on the board for that side. A side named with pawns only ("your three pawns"), or with
// "lonely", "lone", "only", "bare" or "just", is a full list: it has no other pieces. A pawn count is exact.
const LIST_NUM = '(?:a|an|one|two|three|four|five|six|seven|eight|\\d)';
const LIST_ADJ = '(?:lonely|lone|little|last|only|remaining|passed|connected|poor|bare|measly|just)';
const LIST_ITEM = `(?:${LIST_NUM}\\s+)?(?:${LIST_ADJ}\\s+)*(?:pawn|knight|bishop|rook|queen|king)s?`;
const LIST = `(?:just\\s+|only\\s+)?${LIST_ITEM}(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+)${LIST_ITEM})*`;
const SIDE = "(my|your|white's|black's)";
function parseList(s) {
  const items = [];
  for (const m of s.matchAll(new RegExp(`(?:(${LIST_NUM})\\s+)?(?:${LIST_ADJ}\\s+)*(pawn|knight|bishop|rook|queen|king)(s?)\\b`, 'gi'))) {
    const w = (m[1] || '').toLowerCase();
    const n = w ? (w === 'a' || w === 'an' ? 1 : WORDNUM[w] ?? Number(w)) : m[3] ? null : 1;
    items.push({ type: PIECE[m[2].toLowerCase()], n, counted: !!w || !m[3] });
  }
  return { items, full: /\b(?:lonely|lone|only|bare|just)\b/i.test(s) || items.every((i) => i.type === 'p' || i.type === 'k') };
}
function listHolds(board, color, { items, full }) {
  const count = (t) => Object.values(board).filter((p) => p.color === color && p.type === t).length;
  for (const t of ['p', 'n', 'b', 'r', 'q']) {
    const named = items.filter((i) => i.type === t);
    const have = count(t);
    if (!named.length) { if (full && t !== 'p') { if (have) return false; } continue; }
    const want = named.reduce((s, i) => s + (i.n ?? 2), 0), exact = named.every((i) => i.counted);
    if (t === 'p' ? (exact ? have !== want : have < want) : (full && exact ? have !== want : have < want)) return false;
  }
  return true;
}
function materialListChecks(text, voss, pos, fens, lines) {
  const out = [];
  if (!voss) return out;
  // "two rooks and a knight against your lonely queen" (#84): with no owner before the first list it is the other side's
  const RE = new RegExp(`(?:\\b${SIDE}\\s+|\\b(?<!\\b(?:my|your|our|his|their|white's|black's|the|and|of|a|an|with)\\s+))(${LIST})\\s+(?:against|versus|vs\\.?)\\s+${SIDE}\\s+(${LIST})\\b`, 'gi');
  for (const m of text.matchAll(RE)) {
    const cb = ownerColor(m[3], voss), ca = m[1] ? ownerColor(m[1], voss) : cb && other(cb);
    if (!ca || !cb || ca === cb) continue;
    const a = parseList(m[2]), b = parseList(m[4]);
    const holds = (boards) => boards.some((bd) => listHolds(bd, ca, a) && listHolds(bd, cb, b));
    let ok = holds(pos.current);
    // "once the dust settles it's my two rooks against ...": a forecast may come true along a verified line; one
    // that does not is left unchecked rather than called false
    const clauseStart = Math.max(0, ...[',', ';', ':', '—', '–'].map((c) => text.lastIndexOf(c, m.index) + 1));
    if (!ok && /\b(?:once|after|when|if|will|would|could|might|soon|going\s+to)\b|'ll\b/i.test(text.slice(clauseStart, m.index))) {
      if (!holds(lineBoards(fens, lines))) continue;
      ok = true;
    }
    out.push({ token: m[0], ok, via: ok ? 'material on the board' : null, span: [m.index, m.index + m[0].length] });
  }
  return out;
}

// ---- earlier games ----------------------------------------------------------------------------
const PAST_GAME_RE = new RegExp(`\\b(?:last|previous|earlier|other)\\s+(?:game|time|round|match)\\b|\\bgame\\s+(?:one|two|three|\\d)\\b|\\b(?:${NW})\\s+games?\\s+ago\\b|\\bgame\\s+before\\b`, 'i');
// "..., six games ago." (#83): a sentence that ends on a game reference alone is about that game throughout
const TRAILING_REF = /[,;:—–]\s*((?:(?:that\s+was|this\s+was|all\s+the\s+way)\s+)?(?:back\s+)?(?:in\s+)?(?:(?:the\s+)?(?:last|previous|prior)\s+game|(?:the\s+)?game\s+before(?:\s+last)?|[\w-]+\s+games?\s+ago|game\s+[\w-]+))\s*[.!]*\s*$/i;
export const trailingRef = (text) => TRAILING_REF.exec(text)?.[1] || null;
function pastGameChecks(text, voss, past, scoped, history) {
  const out = [];
  if (!(past?.text || past?.callbacks) || !PAST_GAME_RE.test(text)) return out;
  const names = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
  // only the clauses that talk about the earlier game: "that pawn on h6 just takes it, and that's ... last game"
  const all = text.split(/[,;:—–]|[.!?]\s+|\s+-\s+|\s+(?:but|and|while|whereas|unlike)\s+(?=(?:this|last|previous|prior) game\b|today\b|tonight\b|\w+ games ago\b)/i);
  const tr = trailingRef(text);
  let cursor = 0;
  for (const clause of all) {
    const offset = text.indexOf(clause, cursor);
    cursor = offset + clause.length;
    if (!tr && !PAST_GAME_RE.test(clause)) continue;
    const c = tr ? `${clause} ${tr}` : clause;
    for (const np of nounPhrases(clause, voss)) {
      if (!np.type || !np.sq) continue;
      // In a dated move sequence the SAN occurrences (including any
      // current contrast) already have their own checks. Merely standing
      // on the square at some turn does not establish the move.
      if (scoped?.size && /\b[KQRBN][a-h][1-8]$/.test(np.text)) continue;
      const start = offset + np.at;
      if (/^\s+(?:tonight|today|this game)\b/i.test(clause.slice(np.end))) {
        const turn = history?.findLast(h => h.fenAfter && boardOf(h.fenAfter)[np.sq]?.type === np.type &&
          boardOf(h.fenAfter)[np.sq].color === (np.color || other(voss)));
        out.push({ token: np.text, kind: 'position', span: [start, start + np.text.length], ok: !!turn,
          ...(turn ? { via: 'game record', ply: turn.ply } : { why: 'no such placement in this game' }) });
        continue;
      }
      let ok = new RegExp(`\\b${names[np.type]}\\s+on\\s+${np.sq}\\b|\\b${np.sq}[- ]${names[np.type]}\\b`, 'i').test(past.text);
      // the earlier game's own moves (callback facts): "last game you ... dropped your bishop on a6"
      if (!ok && past.callbacks) ok = !!earlierStood(past.callbacks, { type: np.type, sq: np.sq, side: np.color ? (np.color === voss ? 'voss' : 'human') : null }, c, text);
      out.push({ token: np.text, kind: 'earlier location', span: [start, start + np.text.length], ok, via: ok ? 'earlier game record' : null });
    }
  }
  return out;
}

// ---- #80: small board misreads from Arbiter's run on b82f61c -----------------------------------------------
// "your knights sit home", "my bishops are still at home": the pieces named stand on their home squares (all of them
// for a plural, one for a singular) in the position now. Past tense and earlier games are not read here.
const HOME = { n: { w: ['b1', 'g1'], b: ['b8', 'g8'] }, b: { w: ['c1', 'f1'], b: ['c8', 'f8'] }, r: { w: ['a1', 'h1'], b: ['a8', 'h8'] } };
function homeChecks(text, voss, fens) {
  const out = [];
  if (EARLIER_GAME.test(text)) return out;
  const RE = /\b(my|our|your|white's|black's)\s+(?:(?:two|both)\s+)?(knight|bishop|rook)(s?)(?:\s+(?:are|is|both|all|still|just|both|sit|sits|sitting|stay|stays|staying|sleep|sleeps|sleeping|rest|rests|resting|asleep|remain|remains)){1,3}\s+(?:at\s+)?home\b/gi;
  for (const m of text.matchAll(RE)) {
    const color = ownerColor(m[1], voss);
    if (!color) continue;
    if (/^ on [a-h][1-8]\b/i.test(text.slice(m.index + m[0].length))) continue; // named return, checked by identity
    const type = PIECE[m[2].toLowerCase()], squares = HOME[type][color];
    const atHome = (b) => squares.filter((sq) => b[sq]?.type === type && b[sq].color === color).length;
    const ok = fens.some((f) => { const n = atHome(boardOf(f)); return m[3] ? n === 2 : n >= 1; });
    out.push({ token: m[0], ok, via: ok ? 'pieces on the board' : null, span: [m.index, m.index + m[0].length] });
  }
  return out;
}

// "Third flank pawn in ten moves": how many of that side's moves (in the last N, when given) were pawn moves on the
// flanks. Flank files are read as a, b, g, h or as a, b, c, f, g, h, by moves or by distinct pawns; the claim holds
// when one of these readings gives exactly that number.
function flankPawnChecks(text, voss, history) {
  const out = [];
  if (!history?.length) return out;
  const RE = new RegExp(`\\b(?:(my|your|white's|black's)\\s+)?(${OW})\\s+(?:flank|wing|edge|rook|side)[-\\s]pawn(?:\\s+(?:move|push|thrust))?s?(?:\\s+in\\s+(?:the\\s+(?:last|past|first)\\s+)?(${NW})\\s+moves)?`, 'gi');
  for (const m of text.matchAll(RE)) {
    const n = numOf(m[2]);
    if (!n || n < 2) continue;
    const color = ownerColor(m[1], voss) || history.at(-1).color;
    let mine = history.filter((h) => h.color === color && h.san && h.uci);
    if (m[3]) mine = mine.slice(-numOf(m[3]));
    const pawn = mine.filter((h) => /^[a-h]/.test(h.san));
    const counts = ['abgh', 'abcfgh'].flatMap((files) => {
      const moves = pawn.filter((h) => files.includes(h.uci[0]));
      // a pawn that moved again is one pawn: follow it back by its squares
      const starts = new Set();
      for (const h of moves) { let from = h.uci.slice(0, 2); for (const g of [...moves].reverse()) if (g !== h && g.uci.slice(2, 4) === from && g.ply < h.ply) from = g.uci.slice(0, 2); starts.add(from); }
      return [moves.length, starts.size];
    });
    const ok = counts.includes(n);
    out.push({ token: m[0], ok, via: ok ? 'game record' : null, span: [m.index, m.index + m[0].length] });
  }
  return out;
}

// "my castling rights went with my queen", "you've lost your castling rights": that side has no castling rights left
// in a position of the context.
function castlingRightsChecks(text, voss, fens) {
  const out = [];
  if (!voss || EARLIER_GAME.test(text) || /\b(?:games|times?)\b/i.test(text)) return out;
  const RE = /\b(my|our|your)\s+castling\s+rights?\s+(?:(?:are|is|have|has|just|now|already|all|been)\s+)*(?:went|gone|go|goes|lost|vanished|disappeared|evaporated|died|left)\b|\b(?:lost|lose|forfeited|gave\s+up|given\s+up|kissed\s+goodbye\s+to)\s+(my|our|your)\s+castling\s+rights?\b/gi;
  for (const m of text.matchAll(RE)) {
    if (/\b(?:if|would|could|might|unless|will)\b[^,;.]*$/i.test(text.slice(0, m.index))) continue;
    const color = ownerColor(m[1] || m[2], voss);
    const rights = (f) => (String(f).split(' ')[2] || '-').split('').filter((c) => (color === 'w' ? /[KQ]/ : /[kq]/).test(c)).length;
    const ok = fens.some((f) => rights(f) === 0);
    out.push({ token: m[0], ok, via: ok ? 'castling rights in the position' : null, span: [m.index, m.index + m[0].length] });
  }
  return out;
}

// "served me your queen on f3 twice" about this game: how many of the owner's moves this game left that piece en
// prise on that square, counted from the positions of this game. A move made out of check may or may not count ("6.Qf3
// and 7.Bd2" are the two in game 6, 8.Nxd2 answered Qxd2+), so the number holds from the moves not made out of check
// up to all of them.
// verify.js lets this board count stand in for a callback count of the same words.
function enPriseCountChecks(text, voss, history, fens) {
  const out = [];
  if (!history?.length || EARLIER_GAME.test(text) || /\b(?:games|across\s+our|between\s+us)\b/i.test(text)) return out;
  const RE = new RegExp(`\\b(?:(my|your|the)\\s+)(queen|rook|bishop|knight|pawn)\\s+on\\s+([a-h][1-8])\\s+(twice|thrice|(${NW})\\s+times)\\b`, 'gi');
  for (const m of text.matchAll(RE)) {
    const n = numOf(m[5] || m[4]);
    const type = PIECE[m[2].toLowerCase()], sq = m[3].toLowerCase();
    const colors = ownerColor(m[1], voss) ? [ownerColor(m[1], voss)] : ['w', 'b'];
    const ok = colors.some((color) => {
      const c = new Chess(START);
      let all = 0, chosen = 0;
      for (const h of history) {
        const inCheck = c.inCheck();
        try { c.move(h.san); } catch { break; }
        if (h.color !== color) continue;
        const b = boardOf(c.fen());
        if (b[sq]?.type === type && b[sq].color === color && hangsOn(b, { ...b[sq], sq })) { all++; if (!inCheck) chosen++; }
      }
      return n >= chosen && n <= all && all > 0;
    });
    out.push({ token: m[0], ok, via: ok ? 'positions of this game' : null, span: [m.index, m.index + m[0].length], kind: 'count this game' });
  }
  return out;
}

// A written field can point at one current-game turn. Its sentence
// subject may instead be an earlier example or a retained antecedent.
export function linkedTurn(links, history, current) {
  if (links?.length !== 1) return;
  const [ref] = links;
  if (!ref?.ply || (ref.game != null && ref.game !== current?.recordedNum) ||
      (ref.id != null && ref.id !== current?.id)) return;
  return history.find(h => h.ply === ref.ply && h.fenAfter &&
    (!ref.label || ref.label === h.label) && (!ref.fenBefore || ref.fenBefore === h.fenBefore) &&
    (!ref.fenAfter || ref.fenAfter === h.fenAfter) && (!ref.uci || ref.uci === h.uci));
}

export function verifyClaims(sentence, { nominations, priorBoards, scoped, present, engine, links, previous = '', review = false, subject, fens = [], lines = [], history = [], past = null, voss = null } = {}) {
  const linked = review ? linkedTurn(links, history, past?.callbacks?.current) : undefined;
  const checked = [], bad = [];
  const text = String(sentence).replace(/[’]/g, "'");
  if (!fens.length) {
    if (/\b(?:only|engine|computer|stockfish)\b/i.test(text)) {
      const claims = consequenceChecks(currentClauses(text, past), { history, voss, written: review, linked, subject, engine, links, nominations, present });
      return { checked: claims, bad: claims.filter(c => !c.ok).map(c => c.token) };
    }
    return { checked, bad };
  }
  if (/\?\s*$/.test(text) && !/[.!]/.test(text)) {
    // A rhetorical question can presuppose a concrete free capture.
    if (!/\b(?:had a free|breathing on|back (?:to|on))\b/i.test(text)) return { checked, bad };
    const claims = consequenceChecks(currentClauses(text, past), { history, voss, written: review, linked, subject })
      .filter(c => c.kind === 'free capture' || /breathing on|back (?:to|on)/i.test(c.token));
    return { checked: claims, bad: claims.filter(c => !c.ok).map(c => c.token) };
  }
  const pos = positions({ fens, text });
  const current = currentClauses(text, past);
  const tally = /\b(?:empty|occupied)\b/i.test(current) && mentionsTally(text);
  const consequences = consequenceChecks(current, { squareText: text, priorBoards, tally, history, lines, fens, voss, written: review, linked, subject, engine, links, previous, nominations, present });
  // Keep typographic apostrophes in receipt tokens. The normalised text
  // has identical offsets, but the browser locates the original wording.
  if (sentence.includes('’')) for (const c of consequences) {
    if (!c.span || !c.token.includes("'")) continue;
    const original = sentence.slice(...c.span);
    if (original.replace(/’/g, "'") === c.token) c.token = original;
  }
  const turns = turnChecks(current, voss, history, pos, fens, previous && currentClauses(previous, past), consequences);
  const hanging = hangingChecks(text, voss, pos, fens, history, past, consequences);
  const results = [
    ...pinChecks(text, voss, pos.current, fens.length > 1 && fens[0], consequences),
    ...historyChecks(text, voss, history, pos.after, consequences),
    ...turns,
    ...castleChecks(text, voss, history),
    ...doubledChecks(text, voss, pos.current, fens.length > 1 && fens[0]),
    ...defenderChecks(text, voss, pos, history, fens, current),
    ...attackerChecks(text, voss, pos),
    ...hanging.checks,
    // Keep the record check when occupancy independently confirms the
    // same occurrence on the same board. Never hide conflicting checks.
    ...consequences.filter(c => !hanging.covered.has(c) && !(c.ok && c.via?.startsWith('occupant of ') &&
      history.find(h => h.ply === c.ply)?.fenAfter === fens.at(-1) &&
      turns.some(t => t.ok && t.token === c.token && t.span[0] === c.span[0] && t.span[1] === c.span[1])))
    // A reply in an explicit variation is checked on the proposed
    // board. Keep separate claims about its effects.
    .filter(c => {
      const move = c.span && present?.get(c.span[0]);
      return move?.replyTo == null || c.token !== move.t.raw || c.span[1] !== move.end ||
        (c.why !== 'unavailable to the stated side' && c.via !== 'legal reply on this turn');
    }),
    ...pastGameChecks(text, voss, past, scoped, history),
    // A resolved pronoun has a specific victim and a specific reply.
    ...captureChecks(text, voss, history, past, pos).filter(c => !consequences.some(r => r.captureSpan &&
      c.span[0] >= r.captureSpan[0] && c.span[1] <= r.captureSpan[1])),
    ...frozenChecks(text, voss, pos, fens),
    ...passedChecks(text, voss, pos),
    ...recaptureChecks(text, voss, fens, history).filter(c => !consequences.some(r => r.captureFollowup &&
      r.span[0] === c.span[0] && r.span[1] >= c.span[1])),
    ...runChecks(text, voss, history),
    ...escapedPinChecks(text, voss, pos),
    ...purposeGuardChecks(text, voss, pos),
    ...materialListChecks(text, voss, pos, fens, lines),
    ...homeChecks(text, voss, fens),
    ...flankPawnChecks(text, voss, history),
    ...castlingRightsChecks(text, voss, fens),
    ...enPriseCountChecks(text, voss, history, fens),
  ];
  for (const r of results) { checked.push(r); if (!r.ok) bad.push(r.token); }
  return { checked, bad };
}
