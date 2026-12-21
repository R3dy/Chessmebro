// Claim families (#84). Arbiter's runs kept finding new wordings of the same few false claims, so each family here has
// one board-based check that reads its common phrasings, instead of one pattern per sentence:
//  (a) free material: "free pawn", "handed me a free knight", "a bishop for nothing": a capture that nets the piece
//      after the recapture (the move after it does not take back on that square, or nothing there can win it back)
//  (b) material and evaluation words: "material even", "level on material" against the count; "a dead-level
//      position" against the engine's evaluation (the count when there is none); "bishop pair", "bishop solo",
//      "your lonely queen" against the pieces on the board
//  (c) mobility: "nowhere safe to go", "no squares", "is trapped": the piece has no legal move to a square where it
//      is not lost
//  (d) a tactic said to be there: "Qxg7+ sitting right there", "you had Nxd6+", "8.Nxd6+ was winning": legal there
//      and not losing material (the engine's top move, mate, or no loss by static exchange)
//  (e) development and placement: "your knights and bishops are still home", "my rooks finally talk"
// A recognised claim the board contradicts fails the sentence; a form not recognised is not read here.
import { Chess } from 'chess.js';
import { boardOf, attacksSquare } from './verify-board.js';
import { see, idx } from './chess/board.js';
import { extractSanTokens, SAN_RE } from './chess/motifs.js';
import { repeatedOffer } from './verify-comparisons.js';
import { dateQualifier, positionDate } from './verify-history.js';
import { verifiedMove } from './verify-record.js';
import { squarePredicate } from './verify-past-moves.js';
import { namedGames } from './verify-callbacks.js';
import { captureAsides, combineOrigins, location, matchesOrigin, origin, sourcePrep, unresolved as ambiguous } from './verify-capture-origin.js';
import { NW, OW, numOf } from './numwords.js';

const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const PIECE = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };
const other = (c) => (c === 'w' ? 'b' : 'w');
const norm = (s) => String(s || '').replace(/[+#!?]/g, '');
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const EARLIER_GAME = /\b(?:games?\s+ago|(?:last|previous|prior|other)\s+(?:game|round|match)|(?:in\s+)?game\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)|(?:the\s+)?game\s+before)\b/i;

function owner(word, voss) {
  const w = String(word || '').toLowerCase();
  if (/^(?:my|our|i|i'm|i've|me)$/.test(w)) return voss || null;
  if (/^(?:your|you|you're|you've)$/.test(w)) return voss ? other(voss) : null;
  if (w.startsWith('white')) return 'w';
  if (w.startsWith('black')) return 'b';
  return null;
}
// the clause around position i: between , ; : — – (and " - ")
function clauseAt(text, i, j = i) {
  const cut = /[,;:—–]|\s-\s/g;
  let a = 0, b = text.length, m;
  while ((m = cut.exec(text))) { if (m.index < i) a = m.index + m[0].length; else if (m.index >= j) { b = m.index; break; } }
  return { text: text.slice(a, b), start: a, end: b };
}
const negatedBefore = (text, at) => /(?:\b(?:not|never|no\s+longer|hardly|far\s+from|nothing)\b|n't)\s+(?:\S+\s+){0,3}$|\bno\s+(?:\S+\s+)?$/i.test(text.slice(Math.max(0, at - 40), at));
const hypothetical = (text, at) => /\b(?:if|would|could|might|unless|once|whenever|imagine|suppose)\b[^,;:.]*$/i.test(text.slice(0, at)) || /'d\s+(?:\S+\s+){0,2}$/i.test(text.slice(Math.max(0, at - 20), at));

const toSee = (board) => { const b = new Array(64).fill(null); for (const [sq, p] of Object.entries(board)) b[idx(sq)] = { t: p.type, c: p.color }; return b; };
// what `by` wins by taking on sq (static exchange, pins counted), 0 when it cannot take or should not
const seeOn = (board, sq, by) => (board[sq] ? see(toSee(board), idx(sq), by, { pins: true }) : 0);
const attackersOf = (board, sq, color) => Object.entries(board).filter(([from, p]) => p.color === color && attacksSquare(board, { ...p, sq: from }, sq)).map(([from]) => from);
const points = (board, color) => Object.values(board).filter((p) => p.color === color).reduce((s, p) => s + VAL[p.type], 0);
const count = (board, color, type) => Object.values(board).filter((p) => p.color === color && p.type === type).length;

// the position with `color` to move (en passant cleared), or null when chess.js will not take it
function withTurn(fen, color) {
  const f = String(fen).split(' '); f[1] = color; f[3] = '-';
  try { const c = new Chess(f.join(' ')); return c; } catch { return null; }
}
// positions of this game, from the start: { fen, before: history index of the move that follows }
function replay(history, startFen = START) {
  const out = [];
  const c = new Chess(startFen);
  for (let i = 0; i < history.length; i++) {
    out.push(c.fen());
    try { c.move(history[i].san); } catch { break; }
  }
  out.push(c.fen());
  return out;
}

// ---- (a) free material --------------------------------------------------------------------------------------
const FREE_NOUN = '(pawn|knight|bishop|rook|queen|piece|exchange)';
const FREE_RES = [
  new RegExp(`\\bfree\\s+${FREE_NOUN}s?\\b(?!\\s+of\\b)`, 'gi'),
  new RegExp(`\\b${FREE_NOUN}s?\\s+(?:[\\w']+\\s+){0,2}?(?:for\\s+(?:free|nothing)|on\\s+the\\s+house|gratis)\\b`, 'gi'),
  /\b(?:took|take|grabbed|grab|won|ate|got|picked\s+up|collected|pocketed|snapped\s+up|bagged|scooped\s+up)\s+(?:it|that|this|one|them)\s+for\s+(?:free|nothing)\b/gi,
];
const PAST_VERB = /\b(?:handed|gave|given|gifted|donated|served|got|grabbed|took|won|ate|collected|pocketed|was|were|had|dropped|left|hung)\b/i;
function typeOk(type, captured, mover) {
  if (!captured) return false;
  if (!type) return true;
  if (type === 'piece') return captured !== 'p';
  if (type === 'exchange') return captured === 'r' && mover !== 'r' && mover !== 'q';
  return captured === PIECE[type];
}
// a capture `cap` ({ to, captured, mover }) answered by `next` (a SAN or null) in a position `after` (fen after the
// capture, or null): free when the next move does not take back on that square; with no next move on record, when
// nothing there can win material back
function capFree(cap, next, afterFen) {
  if (next) return !(/x/.test(next) && norm(next).replace(/=[QRBN]$/, '').endsWith(cap.to));
  if (!afterFen) return null;
  const b = boardOf(afterFen);
  const opp = other(b[cap.to]?.color || 'w');
  // nothing can take back, or taking back loses: an even trade back is no free piece
  return !attackersOf(b, cap.to, opp).length || seeOn(b, cap.to, opp) < 0;
}
// this game's captures, from the record: { i, to, captured, mover, color }
function captures(history) {
  const fens = replay(history);
  return history.map((h, i) => {
    if (!/x/.test(h.san || '')) return null;
    let mv; try { mv = new Chess(fens[i]).move(h.san); } catch { return null; }
    return { i, to: mv.to, captured: mv.captured || 'p', mover: mv.piece, color: mv.color, after: mv.after };
  }).filter(Boolean);
}
// A relative claim can name a quiet move. Its gain cannot be inferred
// from an unrelated capture that happens to be available on the board.
const CAN_CAPTURE = /\b(?:can(?:not| not)?|can['’]t)\s+(?:(?:now|still|just)\s+)?(?:take|grab|capture)\b/i;
export function mentionsGainMove(text) {
  if (CAN_CAPTURE.test(text) && /\b(?:free|nothing|gratis|on the house|rank|file|[a-h][1-8])\b/i.test(text)) return true;
  return /x[a-h][1-8]|\b(?:won|wins?|gained|gains?|picked up)\b[^;!?]*\bfree\b|\bwhich\s+won\b/i.test(text);
}

// "Play A instead of B for a free pawn" credits A. A direct reference
// such as "B, which wins a pawn" credits B even if A is suggested.
function offeredMove(text, tokens, claim, links) {
  const before = tokens.findLast(t => t.index < claim.index);
  if (before) {
    const gap = text.slice(before.index + before.token.length, claim.index);
    // A trailing "instead" leaves the following relative clause
    // attached to the move just named ("played B instead, which won").
    const rest = gap.replace(OFFER_DATE, '').replace(AVAIL_AFTER, '')
      .replace(/^\s+instead(?=\s*,?\s+which\b)/i, '');
    const pair = [...links].find(([, link]) => link.otherMove === before);
    const [suggested, link] = pair ?? [];
    const played = !pair && !links.has(before) && /\bwhich\s+won\b/i.test(rest)
      && PLAYED_MOVE.exec(text.slice(0, tokenStart(before)));
    if ((before.token.includes('x') || links.has(before) || suggested || played) &&
        /^\s*[,—:–]?\s*(?:which\s+)?(?:(?:was|is|for|with|wins?|won|winning(?: (?:white|black|me|you))?|would win)\s+)?(?:(?:a|another|an extra)\s+)?$/i.test(rest)) {
      const comparison = links.get(before);
      // In "I played B instead of A, which won ...", only B happened.
      // A hypothetical gain ("would win") can still describe A.
      if (comparison?.played && comparison.otherMove.index < before.index &&
          /\b(?:which\s+won|winning)\b/i.test(rest)) {
        return { proposal: before, credited: comparison.otherMove };
      }
      if (suggested) {
        // A leading "Instead of B, which won ..., I could have played A"
        // still proposes A. Only the gain belongs to the preceding B.
        const direct = link.played || suggested.index > before.index || link.either || /\bwhich\b/i.test(rest);
        return { proposal: suggested, credited: direct ? before : suggested };
      }
      return { proposal: before, credited: before, playedBy: played?.[1] };
    }
  }
  const end = claim.index + claim[0].length;
  const after = tokens.find(t => t.index >= end);
  if (after && (after.token.includes('x') || links.has(after)) && /^\s+(?:with|via|by playing)\s+$/i.test(
    text.slice(end, tokenStart(after)).replace(OFFER_DATE, ''))) return { proposal: after, credited: after };
}

// A free-material claim may be separated from its SAN by a comma.
// Contrasts, new subjects and unrelated asides do not date the proposal.
const OFFER_BREAK = /[;—–]|\b(?:but|yet|whereas|while|and|instead(?!\s+of|\s*,?\s+which\b))\b/i;
const OFFER_DATE = new RegExp('\\b(on|at|by)\\s+(move|ply)\\s+(' + NW + ')\\b', 'gi');
// In "instead of A, B was available" and "B when you played A", A is
// the recorded move. Keep it distinct from a second independent proposal.
const tokenStart = t => t.index + t.token.length - t.raw.length;
const MOVE_OWNER = /\b(my|our|your|white's|black's)\s+(?:own\s+)?$/i;
const PLAYED_MOVE = /\b(I|you|white|black)\s+(?:(?:actually|instead)\s+)?(?:played|chose|went for)\s+$/i;
const REPLACED = /\b(?:instead\s+of|rather\s+than|in\s+place\s+of)\s+(?:what\s+)?(?:(my|our|your|I|you|white(?:'s)?|black(?:'s)?)\s+(?:own\s+)?)?(?:actually\s+)?(?:(?:played|playing|chose|choosing|went for|going for),?\s+)?(?:the\s+(?:actual\s+)?)?$/i;
const WHEN_PLAYED = /\b(?:when|where)\s+(I|you|white|black)\s+(?:actually\s+)?(?:played|chose|went for)\s+$/i;
// "Instead of" can name a choice still available, or the move made in
// the game. Decide which before looking for a match in the recorded score.
const MISSED = /\b(?:missed|had|was|were|won|(?:could|should|would)(?:'ve| have))\b/i;
const CURRENT = /\b(?:now|can|is|have|has|wins|available)\b/i;
function liveChoice(clause) {
  return !MISSED.test(clause) && !/\b(?:played|chose|went for)\b/i.test(clause) &&
    (CURRENT.test(clause) || /\b(?:play|choose)\b/i.test(clause));
}

function replacements(text, tokens) {
  const links = new Map();
  for (let i = 1; i < tokens.length; i++) {
    const a = tokens[i - 1], b = tokens[i];
    if (!a.token.includes('x') && !b.token.includes('x')) continue;
    // Strip the adjacent owner only for verb matching. resolveOffer
    // checks each possessive separately against the mover.
    const lead = text.slice(0, tokenStart(a)).replace(OFFER_DATE, '').replace(MOVE_OWNER, '');
    const gap = text.slice(a.index + a.token.length, tokenStart(b)).replace(OFFER_DATE, '').replace(MOVE_OWNER, '');
    const either = /^\s+or\s+$/i.test(gap);
    if (either && b.bareSquare) {
      const predicate = squarePredicate(text.slice(b.index + b.token.length));
      // A denial is checked independently on its own parent position.
      if (predicate?.denied || (!b.numbered && predicate?.description)) continue;
    }
    const first = REPLACED.exec(lead) ?? WHEN_PLAYED.exec(lead);
    const second = REPLACED.exec(gap) ?? WHEN_PLAYED.exec(gap);
    const add = (proposal, otherMove, actor, { temporal = false, played = false } = {}) => {
      // A third move may be a historical aside, even with just a comma
      // before "now". Its tense and actor do not belong to this pair.
      const previous = tokens[i - 2], next = tokens[i + 1];
      const from = previous ? previous.index + previous.token.length : 0;
      const until = next ? tokenStart(next) : text.length;
      const clause = captureClause(text, a, { otherMove: b, from, until });
      const live = !temporal && liveChoice(clause);
      // The key is the suggestion, regardless of word order or which move captures.
      links.set(proposal, { otherMove, actor, temporal, live, clause, either, played });
    };
    // Locate the main verb independently of the position of "instead of".
    // "I played B" records B, whereas "I could have played B" proposes B.
    const contrast = (marked, main, marker, mainLead) => {
      const temporal = WHEN_PLAYED.test(marker[0]);
      const action = !temporal && PLAYED_MOVE.exec(mainLead);
      if (action) add(marked, main, action[1], { played: true });
      else add(main, marked, marker[1], { temporal });
    };
    if (either && liveChoice(lead.split(OFFER_BREAK).at(-1))) {
      add(a, b);
    } else if (second && !OFFER_BREAK.test(gap.slice(0, second.index).replace(/[—–]\s*$/, ''))) {
      contrast(b, a, second, lead);
    } else if (first && !OFFER_BREAK.test(gap.replace(/^\s*[—–]/, ''))) {
      contrast(a, b, first, gap);
    } else if (/^\s+instead\b(?!\s+of)/i.test(text.slice(b.index + b.token.length))) {
      const played = PLAYED_MOVE.exec(lead), chosen = PLAYED_MOVE.exec(gap);
      if (chosen || /\bbut\s+(?:played|chose|went for)\s+$/i.test(gap)) add(a, b, chosen?.[1]);
      else if (played && /\b(?:could|should)(?:'ve| have) played\s+$/i.test(gap)) add(b, a, played[1]);
    }
  }
  return links;
}

function captureClause(text, t, { otherMove = t, claim, from = 0, until = text.length } = {}) {
  const start = Math.min(tokenStart(t), tokenStart(otherMove), claim?.index ?? t.index);
  const end = Math.max(t.index + t.token.length, otherMove.index + otherMove.token.length, claim ? claim.index + claim[0].length : 0);
  const lead = text.slice(from, start).split(OFFER_BREAK).at(-1);
  const tail = text.slice(end, until).split(OFFER_BREAK)[0];
  return lead + text.slice(start, end) + (until < text.length ? tail.split(',')[0] : tail);
}

// Select the opportunity before looking at material. A missed move
// replaces the recorded move, a currently available move follows it.
function resolveOffer(text, t, clause, ctx, recipient, replacement) {
  const { history = [], subject, fens = [], voss } = ctx;

  const { otherMove, live } = replacement ?? {};
  const actual = replacement?.recorded ? t : live ? null : otherMove;
  const sanDates = [t, otherMove].map(move => /^(\d+)\.(\.\.)?/.exec(move?.raw)).filter(Boolean);
  const dates = [...clause.matchAll(OFFER_DATE)];
  const actors = [recipient, owner(replacement?.actor, voss), ...Array.from(clause.matchAll(
    /\b(I|you|white|black)\s+(?:(?:just|also|still|now)\s+)?(?:missed|had|have|has|(?:can|could|should)(?:\s+(?:still|now))?\s+(?:play|choose)|could(?:'ve| have) played|should(?:'ve| have) played)\b/gi
  ), m => owner(m[1], voss))];
  for (const move of [t, otherMove]) {
    if (!move) continue;
    const possessive = MOVE_OWNER.exec(text.slice(0, tokenStart(move)));
    if (possessive) actors.push(owner(possessive[1], voss));
  }

  const past = actual || MISSED.test(clause);
  const present = live || CURRENT.test(clause);
  // A field link fixes its turn. A previously mentioned move is only
  // a fallback for an undated alternative, never a veto on a new date.
  const dated = actual || sanDates.length || dates.some(([, prep]) => !/^by$/i.test(prep));
  const anchor = subject ?? history.at(-1);
  function mismatch(num, color, ply) {
    if (actors.some(actor => actor && actor !== color)) return 'wrong player for the proposed move';
    if (sanDates.some(d => +d[1] !== num || (d[2] ? 'b' : 'w') !== color))
      return 'the SAN date does not match the proposed turn';
    for (const [, preposition, unit, value] of dates) {
      const actual = /^move$/i.test(unit) ? num : ply;
      if (/^by$/i.test(preposition) ? actual > numOf(value) : actual !== numOf(value))
        return 'the capture does not match the stated ' + unit + ' ' + value;
    }
  }
  const candidates = [];
  if (live) {
    // A previous sentence may have cited a different turn. Only an
    // explicit field link can move a live comparison off the active board.
    const turns = ctx.links?.length
      ? history.filter(h => ctx.links.some(ref => ref.ply === h.ply)) : [history.at(-1)];
    for (const turn of turns) candidates.push({ turn, after: true });
  } else if (!past) candidates.push({ turn: anchor, after: true });
  if (past || !present) {
    const turns = dated ? history.filter(h => !mismatch(h.num, h.color, h.ply)) : [anchor];
    for (const turn of turns) candidates.push({ turn, after: false });
  }
  let found;
  for (const { turn, after } of candidates) {
    if (!live && ctx.links?.length && !ctx.links.some(ref => ref.ply === turn?.ply)) continue;
    if (actual && norm(actual.token) !== norm(turn.san)) continue;
    const i = history.indexOf(turn);
    const index = i + Number(after);
    let fen = after ? turn?.fenAfter ?? history[i + 1]?.fenBefore : turn?.fenBefore ?? history[i - 1]?.fenAfter;
    if (!fen && (live || !subject) && turn === history.at(-1))
      fen = after ? fens.at(-1) : fens.length > 1 ? fens[0] : undefined;
    let board, move, num, choice;
    try {
      if (!fen && i >= 0) fen = replay(history, history[0].fenBefore ?? START)[index];
      if (!fen) continue;
      board = new Chess(fen);
      num = board.moveNumber();
      if (turn && (board.turn() !== (after ? other(turn.color) : turn.color) ||
          num !== turn.num + Number(after && turn.color === 'b'))) continue;
      if (otherMove) {
        choice = new Chess(fen).move(otherMove.token);
        if (norm(choice.san) !== norm(otherMove.token) || norm(choice.san) === norm(t.token) ||
            (/[+#]$/.test(otherMove.token) && !choice.san.endsWith(otherMove.token.at(-1)))) continue;
      }
      move = board.move(t.token);
      const recorded = choice ?? move;
      if (actual && ((turn.uci && turn.uci !== recorded.lan) ||
          (turn.fenAfter && turn.fenAfter !== recorded.after))) continue;
    } catch { continue; }
    if ((!replacement && !move.captured) || norm(move.san) !== norm(t.token) ||
        (/[+#]$/.test(t.token) && !move.san.endsWith(t.token.at(-1)))) continue;
    const ply = turn?.ply != null ? turn.ply + Number(after) : 2 * num - Number(move.color === 'w');
    const why = mismatch(num, move.color, ply);
    if (why) {
      if (live && candidates.length > 1) continue;
      return { why };
    }
    if (found) return { why: 'ambiguous turn for the proposed capture' };
    found = replacement?.recorded ? { board, move, recorded: true }
      : { board, move, origin: dated || live ? move.before : undefined, choice };
    if (!live && (!dated || after)) break;
  }
  return found ?? { why: t.token.includes('x') ? 'no such capture on this turn' : 'no such move on this turn' };
}

// Measure only the gain from this capture through immediate recaptures.
function captureGain({ board, move, why }, type) {
  const failure = why => ({ ok: false, via: null, why });
  if (!move) return failure(why);
  if (!move.captured) return failure(move.san + ' does not capture material');
  if (!typeOk(type, move.captured, move.piece)) return failure('the captured piece does not match');
  const balance = fen => {
    const b = boardOf(fen);
    return points(b, move.color) - points(b, other(move.color));
  };
  const start = balance(move.before);
  const required = type === 'exchange' ? VAL.r - VAL[move.piece] : VAL[move.captured];
  const reply = board.moves({ verbose: true }).find(r => r.to === move.to && r.captured &&
    balance(r.after) - start < required);
  return reply ? failure(reply.san + ' takes back on ' + move.to)
    : { ok: true, via: move.san + ' wins material on ' + move.to };
}

// Collect constraints on either side of the material noun. The suffix
// must start at the noun and stops at the first unrelated clause.
// Zero is a quantity here, but never a move number.
const gainNumber = String.raw`(?:${NW}|\bzero\b)`;
const gainQualifier = new RegExp([
  OFFER_DATE.source,
  String.raw`\b(?:on|at)\s+([a-h][1-8])\b`,
  String.raw`\bfor (white|black|me|you|my opponent|your opponent|the other side)\b`,
  String.raw`\b(with|without) (check|mate)\b`,
  String.raw`\b(?:with|by playing)\s+(?<move>${SAN_RE.source})`,
  String.raw`\b(?<offset>${NW}) moves? later\b`,
  String.raw`\blater\b`,
  String.raw`\b(?<comparison>exactly|precisely|only|just|strictly (?:more|less|fewer) than|at (?:least|most)|(?:(?:no|not) )?(?:more|less|fewer) than|over|under|up to|about|roughly|approximately|nearly|almost)\s+(?=${gainNumber}|an?\b)`,
  String.raw`\b(?:also|still|even|just|right away|already|straight away|(?!nearly|hardly|barely|only)[a-z]{2,}ly)\b`,
].join('|'), 'gi');
const gainVerb = new RegExp([
  /^(?:(white|black|I|you) )?/.source,
  /(?:(would|could|can|might|did)(?:n't| not)? )?(?:have )?(?:never |not )?/.source,
  /(wins?|won|winning|gains?|gained|gaining|picked up)(?: (white|black|me|you))?/.source,
  `(?: (?:an?|another|(${gainNumber}|no)(?: or (more|less|fewer))?))?$`,
].join(''), 'i');

function gainPredicate(text, end, claim) {
  const before = text.slice(end, claim.index)
    .replace(/^\s*for (?:white|black|me|you)\s*(?=,|and\b)/i, '');
  const qualifiers = [...before.matchAll(gainQualifier)];
  const gap = before.replace(gainQualifier, ' ').replace(/[,\s]+/g, ' ').trim().replace(/^(?:and |which )?(?:it |that move )?/i, '');
  const match = gainVerb.exec(gap);
  if (!match) return;
  const tail = text.slice(claim.index + claim[0].length);
  const suffix = /^\s+or (more|fewer|less)\b/i.exec(tail);
  let cursor = suffix?.[0].length ?? 0, comma = null;
  for (const part of tail.matchAll(gainQualifier)) {
    const separator = tail.slice(cursor, part.index).trim();
    if (separator && separator !== ',') break;
    if (separator === ',') comma ??= qualifiers.length;
    qualifiers.push(part);
    cursor = part.index + part[0].length;
  }
  // A comma can continue a chain of modifiers or start a dated action.
  if (comma !== null && !/^\s*(?:$|[.!?,;]|(?:but|and)\b)/i.test(tail.slice(cursor)))
    qualifiers.length = comma;
  const [, actor, auxiliary, verb, recipient, count, bound] = match;
  const refs = qualifiers.filter(q => q.groups.move).map(q => {
    const start = q.input === tail ? claim.index + claim[0].length : claim.index - before.length;
    return { raw: q.groups.move, end: start + q.index + q[0].length };
  });
  const comparisons = qualifiers.filter(q => q.groups.comparison).map(q => q.groups.comparison.toLowerCase().replace(/^strictly /, ''));
  for (const limit of [bound, suffix?.[1]]) {
    if (limit) comparisons.push(/^more$/i.test(limit) ? 'at least' : 'at most');
  }
  // "Won zero" asserts absence. Only an explicit minimum can be
  // established by a zero threshold without checking the whole interval.
  const implicit = /^(?:no|zero|0+)$/i.test(count) ? 'exactly' : 'at least';
  const comparison = comparisons.length > 1 ? 'ambiguous' : (comparisons[0] ?? implicit);
  return { actor, recipient, count, bound, comparison, qualifiers, refs, denied: /\b(?:not|never)\b|n't\b/i.test(gap),
    recorded: (/^(?:won|gained|picked up)$/i.test(verb) && !auxiliary) || /^did$/i.test(auxiliary) };
}

// An explicit move identifies the event. An independent dated statement
// identifies a recorded action by the actor. Only a shared predicate
// inherits the ranked option, which need not have been played.
function gainEvents(gain, nomination, history, voss) {
  const actor = owner(gain.actor, voss);
  const dates = gain.qualifiers.filter(q => q[2]);
  const offset = gain.qualifiers.find(q => q.groups.offset)?.groups.offset;
  const exact = dates.find(q => !/^by$/i.test(q[1]));
  const ref = gain.refs[0]?.raw;
  if (gain.refs.length > 1) return [];
  // A date on a hypothetical constrains the option. It doesn't replace
  // it with the different move played on that turn, even in a denial.
  if (!ref && !gain.recorded) {
    const { turn } = nomination;
    if (actor && actor !== turn.color) return [];
    if (dates.some(([, prep, unit, value]) => !/^by$/i.test(prep) &&
        (/^ply$/i.test(unit) ? turn.ply : turn.num) !== numOf(value))) return [];
    return [nomination];
  }
  if (!ref && !(actor && (offset || dates.length))) return [nomination];

  const label = /^(\d+)\.(\.\.)?/.exec(ref);
  const token = ref && extractSanTokens(ref)[0]?.token;
  if (ref && !token) return [];
  const color = label ? (label[2] ? 'b' : 'w') : actor ?? nomination.turn.color;
  if (actor && actor !== color) return [];
  let turns = history.filter(h => h.color === color);
  if (label) turns = turns.filter(h => h.num === Number(label[1]));
  else if (exact) turns = turns.filter(h => (/^ply$/i.test(exact[2]) ? h.ply : h.num) === numOf(exact[3]));
  else if (offset) turns = turns.filter(h => h.num === nomination.turn.num + numOf(offset));
  else if (token) turns = turns.filter(h => gain.recorded ? h.san === norm(token) : h.ply === nomination.turn.ply);
  else {
    // A deadline covers all of this player's turns through the limit.
    // Equality, upper bounds and denials require a complete interval.
    const end = Math.min(...dates.map(([, , unit, value]) => /^ply$/i.test(unit)
      ? numOf(value) : 2 * numOf(value)));
    const last = end - Number(end % 2 !== (color === 'w' ? 1 : 0));
    const score = history.filter(h => h.ply <= last);
    if (!score.some(h => h.color === color) || (gain.complete && score.length !== last)) return [];
    if (score.some((h, i) => !h.ply || h.ply !== 2 * h.num - Number(h.color === 'w') ||
        (gain.complete ? h.ply !== i + 1 : i && h.ply <= score[i - 1].ply))) return [];
    // Keep the intervening replies. A capture erases its victim, so a
    // matching resulting board alone cannot prove which piece was taken.
    return score.map(turn => ({ turn, token: turn.san, interval: true, intervening: turn.color !== color }));
  }
  return turns.length === 1 ? [{ turn: turns[0], token: token || turns[0].san }] : [];
}

function gainOnBoard(gain, type, voss, turn, board, move, nomination) {
  const failure = why => ({ ok: false, why });
  const recipients = [gain.actor, gain.recipient];
  for (const q of gain.qualifiers) {
    const [, prep, unit, value, square, player, withCheck, check] = q;
    if (/^later$/i.test(q[0]) && turn.ply <= nomination.turn.ply) return failure('the gain was not later');
    if (q.groups.offset && turn.num !== nomination.turn.num + numOf(q.groups.offset))
      return failure('the move interval does not match');
    if (unit) {
      const actual = /^ply$/i.test(unit) ? turn.ply : turn.num;
      if (!actual || (/^by$/i.test(prep) ? actual > numOf(value) : actual !== numOf(value)))
        return failure('the capture does not match the stated ' + unit + ' ' + value);
    }
    if (square && square.toLowerCase() !== move.to) return failure('the capture lands on ' + move.to);
    if (check && (/^mate$/i.test(check) ? board.isCheckmate() : board.isCheck()) !== /^with$/i.test(withCheck))
      return failure('the capture does not match ' + withCheck + ' ' + check);
    if (player) recipients.push(player);
  }
  for (const player of recipients.filter(Boolean)) {
    const side = /^my opponent$/i.test(player) ? other(voss) : /^your opponent$/i.test(player) ? voss : owner(player, voss);
    if (side !== turn.color) return failure('the gain belongs to the other player');
  }
  return captureGain({ board, move }, type);
}

function nominatedGain(text, claim, nominations, type, voss, history, offers) {
  const nomination = nominations?.findLast(n => n.end <= claim.index);
  if (!nomination) return;
  const gain = gainPredicate(text, nomination.end, claim);
  if (!gain) return;
  const result = evaluateGain(gain, nomination, claim, type, voss, history, offers);
  // A quantified gain is a single board claim, even if evidence is missing.
  if (gain.count) {
    const amount = gain.count + (gain.bound ? ' or ' + gain.bound : '');
    const count = new RegExp(amount + '\\s+$', 'i').exec(text.slice(0, claim.index));
    if (count) {
      const span = [count.index, claim.index + claim[0].length];
      return { ...result, span, token: text.slice(...span) };
    }
  }
  return result;
}

// A review can ask several questions of the same recorded turns. Share
// the legal transition only. Recheck all supplied stamps and neighbours
// on every use, including when a saved record has been edited in place.
const gainMoves = new WeakMap();
function gainMove(turn, token) {
  const saved = gainMoves.get(turn);
  if (saved && saved.before === turn.fenBefore && saved.token === token &&
      saved.move.color === turn.color && saved.num === turn.num) return saved;
  const board = new Chess(turn.fenBefore);
  if (board.turn() !== turn.color || board.moveNumber() !== turn.num) return null;
  const step = { board, move: board.move(token), before: turn.fenBefore, token, num: turn.num };
  if (token === turn.san) gainMoves.set(turn, step);
  return step;
}

function evaluateGain(gain, nomination, claim, type, voss, history, offers) {
  const failure = why => ({ ok: false, why });
  const plural = type && new RegExp(type + 's\\b', 'i').test(claim[0]);
  const required = /^no$/i.test(gain.count) ? 0 : gain.count ? numOf(gain.count) : plural ? 2 : 1;
  if (!Number.isSafeInteger(required)) return failure('missing gain count');
  let min = 0, max = Infinity;
  switch (gain.comparison) {
    case 'exactly': case 'precisely': case 'only': case 'just': min = max = required; break;
    case 'at least': case 'no fewer than': case 'no less than': case 'not less than': case 'not fewer than': min = required; break;
    case 'at most': case 'up to': case 'no more than': case 'not more than': max = required; break;
    case 'over': case 'more than': min = required + 1; break;
    case 'under': case 'less than': case 'fewer than': max = required - 1; break;
    default: return failure('uncertain gain count');
  }
  const complete = gain.denied || Number.isFinite(max);
  const events = gainEvents({ ...gain, complete }, nomination, history, voss);
  if (!events.length) return failure('no unique gain event or complete interval');
  const witnesses = [];
  let result;
  let previous;
  for (const { turn, token, interval, intervening } of events) {
    // Resolve the subject and establish legality before applying polarity.
    if (!turn.fenBefore || !token || !turn.num || (gain.recorded && !turn.san) ||
        (!turn.ply && gain.qualifiers.some(q => /^ply$/i.test(q[2])))) return failure('missing gain evidence');
    let step;
    try {
      step = gainMove(turn, token);
      if (!interval && turn.ply > 1) {
        const prior = history.find(h => h.ply === turn.ply - 1);
        const replayed = prior?.fenBefore && prior.san && step?.move.captured
          ? gainMove(prior, prior.san)?.move : null;
        if ((prior?.fenAfter && prior.fenAfter !== turn.fenBefore) ||
            (replayed && (replayed.after !== turn.fenBefore || prior.uci && prior.uci !== replayed.lan)))
          return failure('the previous move ends on a different board');
      }
    } catch { return failure('no such option on this turn'); }
    if (!step) return failure('the named turn does not match this position');
    const { board, move } = step;
    if (interval) {
      if (complete && !turn.fenAfter) return failure('missing gain evidence');
      // A minimum can use a later saved segment after a gap, but never
      // use the first move of that segment to establish a victim.
      if (previous?.ply === turn.ply - 1) {
        if (previous.after !== turn.fenBefore) return failure('the previous move ends on a different board');
      } else if (turn.ply > 1 && move.captured && !intervening) {
        return failure('missing position before the capture');
      }
      previous = { ply: turn.ply, after: move.after };
    }
    if (norm(move.san) !== norm(token) ||
        (/[+#]$/.test(token) && !move.san.endsWith(token.at(-1))))
      return failure('the named move does not match this position');
    if (gain.recorded && (norm(turn.san) !== norm(token) ||
        turn.uci && turn.uci !== move.lan || turn.fenAfter && turn.fenAfter !== move.after))
      return failure('the nominated move was not played');
    if (intervening) continue;
    if (gain.refs.length && !gain.recorded)
      offers.set(gain.refs[0].end - token.length, { move, origin: move.before });
    result = gainOnBoard(gain, type, voss, turn, board, move, nomination);
    if (result.ok) witnesses.push(turn.label);
    if (!complete && witnesses.length >= min) break;
  }
  // Apply polarity once, after counting distinct captures that satisfy
  // all the qualifiers. A singular claim still needs only one witness.
  if (min !== 1 || Number.isFinite(max) || events.length > 1) {
    const evidence = witnesses.length + (witnesses.length === 1 ? ' qualifying capture' : ' qualifying captures') +
      (witnesses.length ? ' (' + witnesses.join(', ') + ')' : '');
    result = witnesses.length >= min && witnesses.length <= max ? { ok: true, via: evidence } : failure(evidence);
  }
  if (gain.denied) result = result.ok ? failure(result.via) : { ok: true, via: result.why };
  return result;
}

// A dated action supplies its recorded result. A conditional action instead
// starts on the active (or linked) position. Never reuse the result of a
// sibling proposal or fall back to the live board after a failed citation.
function capturePosition(context, { links, history = [], fens = [], voss }) {
  const { lead, tail } = context;
  const when = /\b(after|following|if)\s+(?:(i|you|white|black)\s+(?:play(?:s|ed)?|move(?:s|d)?)\s+)?([^,;!?]+)/i;
  const prefix = when.exec(lead), suffix = when.exec(tail);
  if (prefix && suffix) return;
  const date = prefix || suffix;
  const token = date && extractSanTokens(date[3])[0];
  if (date && (!token || !date[3].startsWith(token.raw))) return;
  const actor = owner(date?.[2], voss);
  const recorded = token?.numbered && !/^if$/i.test(date[1]);
  const turns = recorded ? history.filter(h => norm(h.label) === norm(token.raw.replace(/\s/g, '')))
    : links?.length ? history.filter(h => links.some(l => l.ply === h.ply)) : [history.at(-1)];
  if (turns.length !== 1 || (!recorded && links?.length > 1)) return;
  const turn = turns[0];
  const next = turn && history[history.indexOf(turn) + 1];
  const adjacent = next && next.ply === turn.ply + 1 ? next.fenBefore : null;
  const fen = turn?.fenAfter ?? adjacent ?? (turn === history.at(-1) ? fens.at(-1) : null);
  if (!fen) return;
  try {
    const board = new Chess(fen);
    if ((turn && board.turn() === turn.color) || (adjacent && new Chess(adjacent).fen() !== board.fen())) return;
    if (recorded) {
      if (actor && actor !== turn.color) return;
      if (turn.fenBefore) {
        const move = new Chess(turn.fenBefore).move(token.token);
        if (move.after !== board.fen() || turn.uci && turn.uci !== move.lan ||
            /[+#]$/.test(token.token) && !move.san.endsWith(token.token.at(-1))) return;
      }
    } else if (token) {
      if (actor && actor !== board.turn()) return;
      const label = board.moveNumber() + (board.turn() === 'w' ? '.' : '...');
      const move = board.move(token.token);
      if (norm(move.san) !== norm(token.token) || /[+#]$/.test(token.token) && !move.san.endsWith(token.token.at(-1)) ||
          token.numbered && token.raw.replace(/\s/g, '') !== label + token.token) return;
    }
    return board;
  } catch { return; }
}

const capturer = /\b(?:(my|your|white's|black's|the)\s+)?((?:(?:[a-h][1-8]|[a-h][- ]file|[a-z0-9]+[- ]rank)\s+)*)(king|queen|rook|bishop|knight|pawn)\b/gi;
const originPhrase = new RegExp('^' + sourcePrep + ' (' + location + ')');

function capturingPiece(phrase) {
  phrase = captureAsides(phrase);
  // Select the asserted noun before reading its source. The contrasting
  // noun and its locations belong together, commas or no commas.
  const pieces = [...phrase.matchAll(capturer)];
  const last = pieces.at(-1);
  if (pieces.length > 1) {
    const lead = phrase.slice(0, last.index);
    const contrast = /(?:,\s*|\s+)(?:not|rather than|instead of)\s+$/i.exec(lead);
    if (contrast) {
      phrase = lead.slice(0, contrast.index);
      pieces.pop();
    } else if (/\bor\s*$/i.test(lead)) {
      return { type: PIECE[last[3].toLowerCase()], from: ambiguous };
    }
  }
  const m = pieces.at(-1);
  if (!m) return;
  const [, side, before, piece] = m.map(w => w?.toLowerCase());
  let from;
  for (const x of before.matchAll(/[a-h][1-8]|[a-h][- ]file|[a-z0-9]+[- ]rank/g)) {
    from = combineOrigins(from, origin(x[0]));
  }
  let rest = phrase.slice(m.index + m[0].length).trim().toLowerCase();
  while (rest) {
    // Aiming at a target describes intent, not another source square.
    if (/^(?:with (?:its|my|your) sights on|aiming at|threatening|bearing down on) [a-h][1-8]$/.test(rest)) break;
    const modifier = /^(?:still|now|currently|already|just|right|over|down|[a-z]+ly|sitting|waiting|standing|parked|there)\b/.exec(rest);
    if (modifier) {
      rest = rest.slice(modifier[0].length).trim();
      continue;
    }
    const source = originPhrase.exec(rest);
    if (!source) return { side, type: PIECE[piece], from: ambiguous };
    from = combineOrigins(from, origin(source[1]));
    rest = rest.slice(source[0].length).trim();
  }
  return { side, type: PIECE[piece], from, contrasted: m !== last };
}

const CURRENT_POSITION = /\b(?:now|currently|at (?:present|the moment)|as things stand|(?:current|present|this) (?:position|board|turn|move))\b/i;
const CAPTURE_TARGET = /\b(?:(my|your|white's|black's|the)\s+)?(?:free\s+)?(?:([a-h][1-8])\s+)?(pawn|bishop|knight|rook|queen|piece|one)\b(?:\s+(?:on|at)\s+([a-h][1-8]))?/i;

// Walk back from the recapturer through adjacent time and truth modifiers.
// Each truth statement scopes over the rest of this clause. The negative
// in "can't take back without" belongs to the consequence itself.
const exposureModifier = new RegExp(
  String.raw`(?:\bit(?:\s+is|['’]s|\s+isn['’]t)\s+(?:not\s+)?(?<truth>true|false|untrue|incorrect|the case)\s+that` +
  String.raw`|(?:\b(?:(?:(?:right|just|as of|(?:right )?here and)\s+)?now|currently|as things stand|(?:right )?at (?:(?:the|this) moment|present))` +
  String.raw`|${positionDate.source}|\b(?:at|on)\s+(?:(?<side>my|your|white's|black's)\s+)?` +
  String.raw`(?:(?<unit>move|ply)\s+(?:(?<count>${NW})|(?<unknown>[\w-]+(?:\s*(?:[-–—/]|to|through|or|and)\s*${NW})?))|(?<ordinal>${OW})\s+move))` +
  String.raw`(?: by (?<by>white|black|me|you))?${dateQualifier.source}),?\s+(?:and\s+)?$`, 'i');

const coordinatedTime = new RegExp(String.raw`^\s+(?:at|on|after|now|currently|right|here|just now|as of now|as things stand|${NW})\b`, 'i');

// "Here" can finish the preceding action. Keep "here and now" together
// only when it introduces a clause or continues a time or truth modifier.
function modifiersOnly(text) {
  let match;
  while ((match = exposureModifier.exec(text))) text = text.slice(0, match.index);
  return !text.trim();
}

function captureLead(prefix) {
  const clause = prefix.split(/[;!?]|\b(?:whereas|while|but)\b/i).at(-1);
  let start = 0;
  for (const join of clause.matchAll(/\band\b|(?:,|—)(?:\s+so)?(?=\s+(?:(?:just |right |as of )?now|currently)\b)/gi)) {
    const left = clause.slice(start, join.index);
    const right = clause.slice(join.index + join[0].length);
    // A comma alone can also be part of an incomplete date.
    if (join[0] === ',' && !/\b(?:I|you) (?:took|captured)\b/i.test(left)) continue;
    // A date at the end of a completed action belongs to that action.
    if (coordinatedTime.test(right) && modifiersOnly(left + ' ')) continue;
    const here = /\b(?:right )?here\s+$/i.exec(left);
    if (here && /^\s+now\b/i.test(right)) {
      const before = left.slice(0, here.index);
      if (modifiersOnly(before) || /,\s*$/.test(before)) continue;
    }
    start = join.index + join[0].length;
  }
  return clause.slice(start);
}

function exposureScope(lead, index = [...lead.matchAll(capturer)].at(-1)?.index ?? 0) {
  const dates = [];
  let denied = false, modifier;
  while ((modifier = exposureModifier.exec(lead.slice(0, index)))) {
    index = modifier.index;
    const [, , label, numericUnit, digits] = modifier;
    const { truth, side, by, unit, count, ordinal, unknown } = modifier.groups;
    if (label || numericUnit || unit || ordinal) {
      // Only feed a complete number to numOf. A range or malformed
      // token is an unresolved constraint, never its leading digits.
      dates.push({ label, side, by, unit: numericUnit || unit || (ordinal && 'move'),
        number: unknown ? null : numOf(digits || count || ordinal) });
    }
    if (!truth) continue;
    const negative = /\bnot\b/i.test(modifier[0]) !== /isn['’]t/i.test(modifier[0]);
    const falsehood = /^(?:false|untrue|incorrect)$/i.test(truth);
    if (negative !== falsehood) denied = !denied;
  }
  // A date cue left outside the parsed modifiers (for example a missing
  // endpoint) must not silently turn into an undated live claim.
  const incomplete = /\b(?:at|on)\s+(?:(?:my|your|white's|black's)\s+)?(?:move|ply)\b/i.exec(lead.slice(0, index));
  if (incomplete) {
    index = incomplete.index;
    while ((modifier = exposureModifier.exec(lead.slice(0, index)))) index = modifier.index;
    return { index, denied, dates: null };
  }
  return { index, denied, dates };
}

function matchesTrigger(last, dates, ctx) {
  if (!last || !dates) return false;
  for (const { label, side, by, unit, number } of dates) {
    if ([side, by].some(w => w && owner(w, ctx.voss) !== last.color)) return false;
    if (label && norm(last.label) !== norm(label)) return false;
    if (unit && (/^ply$/i.test(unit) ? last.ply : last.num) !== number) return false;
  }
  return true;
}

function completedCaptureDate(prefix, ctx) {
  const action = /\b((?:I|you) (?:took|captured) (?:my|your) (?:knight|bishop|rook|queen|pawn))\b([^;!?]*?)(?:,?\s+(?:and|but)|,(?:\s+so)?|[;!?—])$/i.exec(prefix);
  if (!action) return;
  const tail = action[2] + ' ';
  const { index, dates } = exposureScope(tail, tail.length);
  if (dates?.length === 0) return;
  const start = action.index + action[1].length + index;
  const token = tail.slice(index).trimEnd();
  const { history = [], links } = ctx;
  const turn = links?.length ? history.find(h => h.ply === links[0].ply) : history.at(-1);
  const ok = matchesTrigger(turn, dates, ctx);
  return { token, span: [start, start + token.length], kind: 'capture date', ok, via: ok ? turn.label : null };
}

// "Can't take back without leaving X exposed" describes a consequence
// of the recapture. X belongs to the recapturing side, not its opponent.
function recaptureExposure(board, ctx, actor, target, square, dates) {
  if (!dates || !board || !actor || actor.from === ambiguous) return;
  const { history = [], links, fens = [] } = ctx;
  if (links?.length > 1) return;
  const last = links?.length ? history.find(h => h.ply === links[0].ply) : history.at(-1);
  if (!last?.fenBefore || last.fenAfter !== board.fen() || history.filter(h => h.ply === last.ply).length !== 1) return;
  // Dates constrain the trigger selected by the link or live turn. A
  // different historical capture cannot replace it, even under denial.
  if (!matchesTrigger(last, dates, ctx)) return;
  // A linked review has the final game FEN in context, not the trigger.
  // For live speech require the supplied snapshots to agree with the move.
  if (!links?.length && (fens.at(-1) !== last.fenAfter || fens.length > 1 && fens.at(-2) !== last.fenBefore)) return;
  const prior = history.find(h => h.ply === last.ply - 1);
  if (prior?.fenAfter && prior.fenAfter !== last.fenBefore) return;
  const side = board.turn();
  if ([actor.side, target[1]].some(w => w && !/^the$/i.test(w) && owner(w, ctx.voss) !== side)) return;
  const victim = board.get(square);
  const type = target[3].toLowerCase();
  if (victim?.color !== side || victim.type !== PIECE[type] ||
      target[2] && target[4] && target[4].toLowerCase() !== square) return;
  let taken;
  try {
    const before = new Chess(last.fenBefore);
    if (last.ply !== 2 * before.moveNumber() - (before.turn() === 'w' ? 1 : 0)) return;
    if (last.num !== before.moveNumber()) return;
    taken = before.move(last.san);
    const label = last.num + (taken.color === 'w' ? '.' : '...') + taken.san;
    if (norm(last.label) !== norm(label)) return;
  } catch { return; }
  if (!taken.captured || taken.after !== board.fen() || taken.lan !== last.uci || taken.color !== last.color ||
      norm(taken.san) !== norm(last.san) || last.recordedSan && last.recordedSan !== taken.san) return;
  const replies = board.moves({ verbose: true }).filter(m => m.to === taken.to && m.captured &&
    m.piece === actor.type && matchesOrigin(m.from, actor.from));
  const lines = [];
  for (const reply of replies) {
    const threat = new Chess(reply.after).moves({ verbose: true }).find(m => m.to === square &&
      m.captured === victim.type && captureGain({ move: m, board: new Chess(m.after) }, type).ok);
    // One legal safe alternative refutes necessity. No recapture or
    // unresolved participants cannot establish either polarity.
    if (!threat) return { exposed: false, via: reply.san + ' keeps ' + square + ' safe' };
    lines.push(reply.san + ' allows ' + threat.san);
  }
  if (lines.length) return { exposed: true, via: lines.join(', ') };
}

// Parse each explicit live predicate before scanning for generic material.
// "not A but B" selects B. Denying the proposition reverses the verdict
// only after we have a real board and a resolved attacker and target.
function namedCaptures(source, ctx) {
  if (!CAN_CAPTURE.test(source)) return [];
  // A possessive must match before the piece matcher can restart at the
  // noun. Fold it equally for subjects, targets and "with" instruments.
  const text = source.replace(/’/g, "'");
  const checks = [];
  let position, prior;
  for (const verb of text.matchAll(new RegExp(CAN_CAPTURE, 'gi'))) {
    const lead = captureLead(text.slice(0, verb.index));
    const start = verb.index + verb[0].length;
    // Resolve object contrasts inside each clause. Only a "but" whose
    // own following phrase contains a capture verb begins a new predicate.
    const [clause, sibling] = text.slice(start).split(/[;!?]|\b(?:and|whereas|while)\b/i, 2);
    const parts = clause.split(/\bbut\b/i);
    const next = parts.findIndex((part, i) => i > 0 && CAN_CAPTURE.test(part));
    const body = next < 0 ? clause : clause.slice(0, parts.slice(0, next).join('but').length);
    const free = /\b(?:for (?:free|nothing)|gratis|on the house|free)\b/i.exec(body);
    // "And" can share the terminal price. Across a contrast it
    // qualifies only the second capture, but the first must be legal.
    const terminal = !free && sibling && CAN_CAPTURE.test(sibling) && /\bfor free\b/i.test(sibling);
    const connector = text.slice(start + body.length);
    const shared = terminal && /^and\b/i.test(connector);
    // Only adjacent coordinated verbs can inherit a subject.
    const inherited = prior && /^\s*,?\s*(?:but|and)\s+(?:it\s+)?$/i.test(text.slice(prior.end, verb.index));
    const actor = inherited ? prior.actor : capturingPiece(lead);
    const subject = actor?.side || /\b(i|you|white|black)\s*$/i.exec(lead)?.[1];
    const localActor = actor && (actor.from || actor.contrasted || prior?.actor);
    const legalOnly = !free && !shared && (localActor || terminal && /^(?:while|whereas)\b/i.test(connector));
    // Repeating the price of a capture does not reset its date. A new
    // condition (before or after the verb) or an explicit return to the
    // present starts another position, never a continuation of the line.
    const local = lead + verb[0] + body;
    if (!position || /\b(?:after|following|if)\b/i.test(local) || CURRENT_POSITION.test(local)) {
      position = { lead, tail: body };
    }
    prior = { actor, end: start + body.length };
    const consequence = /^\s+back\s+without\s+leaving\s+/i.exec(body);
    if (consequence && /^(?:cannot|can not|can't)\b/i.test(verb[0])) {
      const target = CAPTURE_TARGET.exec(body.slice(consequence[0].length));
      const square = (target?.[2] || target?.[4])?.toLowerCase();
      if (square && !target.index && /^\s+exposed\b/i.test(body.slice(consequence[0].length + target[0].length))) {
        const date = completedCaptureDate(source.slice(0, verb.index - lead.length), ctx);
        if (date) checks.push(date);
        const { index, denied, dates } = exposureScope(lead);
        const result = recaptureExposure(capturePosition(position, ctx), ctx, actor, target, square, dates);
        const from = verb.index - lead.length + index;
        const end = start + body.search(/\bexposed\b/i) + 'exposed'.length;
        const ok = !!result && result.exposed !== denied;
        checks.push({ token: source.slice(from, end), span: [from, end], kind: 'legal capture', ok,
          ...(ok ? { via: result.via } : { via: null, why: result?.via || 'no verified exposure after taking back' }) });
        continue;
      }
    }
    if (!free && !shared && !legalOnly) continue;
    const exclusion = /^\s*(?:just )?not\b(.*?)\bbut\s+/i.exec(body);
    const selected = body.slice(exclusion?.[0].length ?? 0).split(/\b(?:instead of|rather than|not)\b/i)[0];
    const target = CAPTURE_TARGET.exec(selected);
    const square = (target?.[2] || target?.[4])?.toLowerCase();
    if (!square) continue;
    // Inspect the noun in the whole "with" phrase. Its first word may
    // be a determiner or adverb, and manner adjuncts can precede it.
    const instruments = [...selected.matchAll(/\bwith\s+(.+?)(?=\s+(?:for free|with|without|after|following|if)\b|[,.;!?]|$)/gi)]
      .filter(([, phrase]) => /\b(?:king|queen|rook|bishop|knight|pawn|piece|one|[a-h][1-8])\b/i.test(phrase));
    const withPiece = instruments.length === 1
      ? capturingPiece(instruments[0][1].replace(/\b(?:only|just)\s+/gi, '').replace(/\s+(?:now|currently)$/i, ''))
      : null;
    const attacker = actor?.type || withPiece?.type;
    const fromSquare = combineOrigins(actor?.from, withPiece?.from);
    const denied = /\b(?:it (?:is|was)|it's|that's) (?:false|untrue|not true|incorrect) that\b/i.test(lead) !==
      /^(?:cannot|can['’]t|can not)\b/i.test(verb[0]);
    const withoutCheck = /\b(?:not with|without(?: giving)?|with no) check\b/i.test(body);
    const withCheck = /(?<!\bnot )\bwith check\b/i.test(body);
    const board = capturePosition(position, ctx);
    const by = board?.turn();

    const unresolved = !board || (withCheck && withoutCheck) || (!subject && !actor) || (instruments.length && !withPiece) ||
      fromSquare === ambiguous || (actor && withPiece && actor.type !== withPiece.type) ||
      (fromSquare && !board.findPiece({ color: by, type: attacker }).some(square => matchesOrigin(square, fromSquare))) ||
      (target[2] && target[4] && target[2].toLowerCase() !== target[4].toLowerCase()) ||
      exclusion?.[1].toLowerCase().match(/\b[a-h][1-8]\b/g)?.includes(square) ||
      [owner(subject, ctx.voss), owner(withPiece?.side, ctx.voss)].some(c => c && c !== by) ||
      owner(target[1], ctx.voss) === by;
    const type = target[3].toLowerCase();
    const victim = type === 'one' ? null : type;
    const matches = !unresolved && board.moves({ verbose: true }).filter(move =>
      move.to === square && typeOk(victim, move.captured, move.piece) && (!attacker || move.piece === attacker) &&
      matchesOrigin(move.from, fromSquare) &&
      (!withCheck || /[+#]$/.test(move.san)) && (!withoutCheck || !/[+#]$/.test(move.san)));
    const proof = matches && (legalOnly ? matches[0]?.san :
      matches.map(move => captureGain({ move, board: new Chess(move.after) }, victim)).find(result => result.ok)?.via);
    const ok = !unresolved && (!!proof !== denied);
    const label = legalOnly ? 'capture' : 'free capture';
    const why = unresolved ? 'unresolved ' + label + ' on ' + square : proof || 'no matching legal ' + label + ' on ' + square;
    const object = (exclusion?.[0].length ?? 0) + target.index;
    const noun = object + target[0].toLowerCase().indexOf(type);
    const from = start + (legalOnly ? object : Math.min(noun, free?.index ?? noun));
    const targetEnd = (exclusion?.[0].length ?? 0) + target.index + target[0].length;
    const end = start + (free ? Math.max(free.index + free[0].length, targetEnd) : targetEnd);
    checks.push({ token: source.slice(from, end), span: [from, end], kind: legalOnly ? 'legal capture' : 'free material', ok,
      ...(ok ? { via: why } : { via: null, why }) });
  }
  return checks;
}

export function freeChecks(text, ctx) {
  const { voss, history = [], past, fens = [], current = text, offers = new Map(), proposalsOnly = false } = ctx;
  const out = [];
  if (!voss) return out;
  const tokens = mentionsGainMove(current) ? extractSanTokens(current) : [];
  const links = replacements(current, tokens);
  function checkOffer(t, clause, recipient, playedBy) {
    const link = playedBy ? { recorded: true, actor: playedBy } : links.get(t);
    const offer = resolveOffer(current, t, clause, ctx, recipient, link);
    // A failed disjunction still fails as a whole. Distinguish the
    // independently legal choice for the per-move receipts when the
    // other option cannot be played on the same board.
    if (link?.either && link.live && !offer.move) {
      const a = resolveOffer(current, t, clause, ctx, recipient, { live: true });
      const b = resolveOffer(current, link.otherMove, clause, ctx, recipient, { live: true });
      if (!!a.move !== !!b.move) {
        offers.set(t.index, a);
        offers.set(link.otherMove.index, b);
        return offer;
      }
    }
    offers.set(t.index, offer);
    if (link?.live || offer.choice) {
      offers.set(link.otherMove.index, link.live
        ? { move: offer.choice, origin: offer.origin, why: offer.why }
        : { move: offer.choice, recorded: true });
      // The receipt illustrates the first legal move. In "Instead of A,
      // play B", put the suggestion first while keeping both text spans.
      if (link.otherMove.index < t.index) offer.beforeSpan = tokenStart(link.otherMove);
    }
    return offer;
  }
  const human = other(voss);
  const named = namedCaptures(current, ctx);
  out.push(...named);
  for (const re of FREE_RES) for (const m of text.matchAll(re)) {
    if (named.some(({ span }) => m.index < span[1] && m.index + m[0].length > span[0])) continue;
    const type = (m[1] || '').toLowerCase() || null;
    // A separate earlier-game count has its own callback evidence.
    if (past?.callbacks?.games && ctx.nominations?.length && current[m.index] === ' ') continue;
    // Resolve a dependent gain before the generic capture scan. If the
    // previous sentence was dropped, a remote capture is not evidence.
    const prefix = current.slice(0, m.index);
    const dependent = /^(?:it|that move|this move) (?:\w+ly )?(?:won|wins?|gained|gains?|picked up)\b/i.test(prefix);
    let nominations = ctx.nominations;
    if (dependent || !nominations?.length && /\b(?:won|wins?|gained|gains?|picked up)\b/i.test(prefix)) {
      const refs = extractSanTokens(dependent ? ctx.previous || '' : prefix).filter(t => t.numbered);
      if (refs.length === 1) {
        const t = refs[0], date = /^(\d+)\.(\.\.)?/.exec(t.raw);
        const turn = date && history.find(h => h.num === +date[1] && h.color === (date[2] ? 'b' : 'w'));
        if (turn && (!ctx.links?.length || ctx.links.some(l => l.ply === turn.ply)))
          nominations = [{ turn, token: t.token, end: dependent ? 0 : t.index + t.token.length }];
      }
    }
    const gain = nominatedGain(current, m, nominations, type, voss, history, offers) ||
      (dependent && { ok: false, why: 'no single retained move for this gain' });
    if (gain) {
      out.push({ token: m[0], span: [m.index, m.index + m[0].length], kind: 'free material', ...gain });
      continue;
    }
    if (negatedBefore(text, m.index)) continue;
    const { proposal: candidate, credited, playedBy } = offeredMove(current, tokens, m, links) ?? {};
    const clause = candidate && (links.get(candidate)?.clause ?? captureClause(current, candidate, { claim: m }));
    const proposal = clause && !EARLIER_GAME.test(clause) && current[m.index] !== ' ' && candidate;
    if (!proposal && (proposalsOnly || hypothetical(text, m.index))) continue;
    if (/\b(?:almost|nearly|wanted|tried|trying|hoping|offer(?:ed|ing)?|looks?\s+like|thought)\b[^,;.]{0,25}$/i.test(text.slice(Math.max(0, m.index - 30), m.index))) continue;
    // A repeated offer needn't have been accepted. The historical
    // exposure check verifies its square, victim and count.
    if (past?.callbacks && /^free pieces$/i.test(m[0]) && /^ you keep leaving/i.test(text.slice(m.index + m[0].length)) && repeatedOffer(text)) continue;
    const cl = clauseAt(text, m.index, m.index + m[0].length);
    // whose piece went for free: mine ("I gave you a free pawn") or the player's (the usual)
    const deadline = new RegExp(`\\bby\\s+move\\s+(${NW})`, 'i');
    const tail = text.slice(m.index + m[0].length, cl.end).replace(deadline, '');
    const recipient = /^\s+for\s+(me|you|us|white|black)\b/i.exec(tail)?.[1]
      || /\b(?:got|gave|handed|won|winning|gifted)\s+(me|you|us|white|black)\s+(?:a\s+)?$/i.exec(text.slice(0, m.index))?.[1]
      || /\b(I|you|white|black)\s+(?:just\s+)?(?:gets?|got|grabs?|grabbed|takes?|took|wins?|won|ate|collects?|collected|pockets?|pocketed)\s+(?:a\s+)?$/i.exec(text.slice(0, m.index))?.[1];
    const by = deadline.exec(cl.text) || new RegExp(`${deadline.source}\\s*,\\s*$`, 'i').exec(text.slice(0, cl.start));
    const limit = by && numOf(by[1]);
    if (proposal) {
      const offer = checkOffer(proposal, clause, owner(recipient, voss), playedBy);
      const verdict = credited !== proposal && offer.choice
        ? captureGain({ move: offer.choice, board: new Chess(offer.choice.after) }, type)
        : captureGain(offer, type);
      out.push({ token: m[0], span: [m.index, m.index + m[0].length], kind: 'free material', ...verdict });
      continue;
    }
    const givenAway = /\b(?:I|I've|I\s+have)\s+(?:just\s+)?(?:gave|give|handed|hand|gifted|donated|left|hung|dropped)\b/i.test(cl.text)
      || /\byou\s+(?:just\s+)?(?:got|grabbed|took|won|ate|collected|pocketed)\b/i.test(cl.text);
    const taker = recipient ? owner(recipient, voss) || voss : givenAway ? human : voss;
    const labels = extractSanTokens(cl.text).filter((t) => t.numbered).map((t) => {
      const mm = t.raw.match(/^(\d+)\.(\.\.)?/);
      return { raw: t.raw, num: Number(mm[1]), color: mm[2] ? 'b' : 'w', san: norm(t.token), key: `${mm[1]}${mm[2] ? '...' : '.'}${norm(t.token)}` };
    });
    const verdicts = [];
    const caps = captures(history);
    const hfens = replay(history);
    // a cited move: the capture it made (mine) or the capture that answered it (theirs)
    for (const l of labels) {
      const i = history.findIndex((h) => h.num === l.num && h.color === l.color && h.san === l.san);
      if (i >= 0) {
        // mine: the capture it made; theirs: the capture that answered it, or (as in "10.Bh6 gave me a free bishop",
        // taken three moves later) the first capture on the square it went to, before that piece moved again
        let cap = caps.find((c) => c.i === i && c.color === taker);
        if (!cap && history[i].uci) {
          const sq = history[i].uci.slice(2, 4);
          for (let k = i + 1; k < history.length && !cap; k++) {
            const h = history[k];
            if (h.color === history[i].color && h.uci?.slice(0, 2) === sq) break;
            if (h.color === taker) cap = caps.find((c) => c.i === k && c.to === sq) || null;
          }
        }
        cap ||= caps.find((c) => c.i === i + 1 && c.color === taker);
        if (!cap) { verdicts.push(!by && i === history.length - 1 ? presentHang(hfens.at(-1), type, taker) : false); continue; }
        verdicts.push((!by || history[cap.i].num <= limit) && typeOk(type, cap.captured, cap.mover) && capFree(cap, history[cap.i + 1]?.san || null, cap.after));
        continue;
      }
      if (!past?.callbacks) continue;
      const games = (namedGames(past.callbacks, cl.text, text) || past.callbacks.games).filter((g) => g.moves.has(l.key));
      for (const g of games) verdicts.push(earlierFree(g, g.moves.get(l.key), type, taker));
    }
    if (!labels.length) {
      const ref = EARLIER_GAME.test(cl.text) || (EARLIER_GAME.test(text) && !history.length);
      if (ref) {
        const games = namedGames(past?.callbacks, cl.text, text) || namedGames(past?.callbacks, text, text) || [];
        verdicts.push(games.length ? games.some((g) => [...g.moves.values()].some((mv) => earlierFree(g, mv, type, taker, true))) : false);
      } else if (history.length) {
        // A deadline binds the capture, even in a review with no past-tense verb.
        if (by) {
          verdicts.push(caps.some(c => c.color === taker && history[c.i].num <= limit && typeOk(type, c.captured, c.mover)
            && capFree(c, history[c.i + 1]?.san, c.after)));
        } else {
          const last = caps.find((c) => c.i === history.length - 1);
          // just taken: nothing can win it back; not yet taken: it hangs for its full value now
          const now = last && last.color === taker ? typeOk(type, last.captured, last.mover) && capFree(last, null, last.after) : presentHang(fens[fens.length - 1] || hfens.at(-1), type, taker);
          // "you handed me a free knight earlier": a capture this game that was not taken back
          const before = PAST_VERB.test(cl.text) && caps.some((c) => c.color === taker && typeOk(type, c.captured, c.mover) && capFree(c, history[c.i + 1]?.san || null, c.after));
          verdicts.push(!!(now || before));
        }
      } else if (fens.length) verdicts.push(presentHang(fens[fens.length - 1], type, taker));
    }
    if (!verdicts.length) continue;
    const ok = verdicts.some((v) => v === true);
    out.push({ token: m[0].trim(), ok, via: ok ? 'capture not taken back' : null, span: [m.index, m.index + m[0].length], kind: 'free material', ...(ok ? {} : { why: 'the piece was taken back, or nothing wins it' }) });
  }
  // A standalone option may be one ply beyond history, or on the
  // pre-move board missing from a saved review's final position.
  for (const t of tokens) {
    if (offers.has(t.index) || (!links.has(t) && !t.token.includes('x'))) continue;
    const start = t.index + t.token.length - t.raw.length;
    const end = start + t.raw.length;
    const link = links.get(t);
    if (proposalsOnly && ctx.replyStarts?.has(start)) continue;
    if ((!link || link.temporal) && !/\b(?:can play|(?:could|should)(?:'ve| have) played)\s+$/i.test(current.slice(0, start).replace(OFFER_DATE, '')) &&
        !/^\s+(?:is|was) (?:available|sitting (?:right )?there)\b/i.test(current.slice(end))) continue;
    const clause = link?.clause ?? captureClause(current, t);
    if (EARLIER_GAME.test(clause)) continue;
    // A comparison of engine ranks does not assert that the other
    // move was played. The rank verifier checks both legal options.
    // Actual replacements and gains still have their own checks.
    if (link && !link.temporal && !link.played && /\b(?:top move|best move|(?:first|top) choice)\b/i.test(clause) &&
        !/\b(?:played|chose|missed|found|went for|could have|should have)\b/i.test(clause)) continue;
    const offer = checkOffer(t, clause);
    if (proposalsOnly && !offer.move) out.push({ token: t.raw, ok: false, why: offer.why });
  }
  return out;
}
// a piece of the other side's that `taker` wins outright (static exchange worth its full value)
function presentHang(fen, type, taker) {
  if (!fen) return false;
  const b = boardOf(fen);
  return Object.entries(b).some(([sq, p]) => p.color === other(taker) && p.type !== 'k' && (!type || (type === 'piece' ? p.type !== 'p' : type === 'exchange' ? p.type === 'r' : p.type === PIECE[type]))
    && seeOn(b, sq, taker) >= VAL[p.type]);
}
// in an earlier game: the move `mv` (the player's: my reply took; mine: it took) and the move after that
function earlierFree(g, mv, type, taker, anyCapture = false) {
  const byPly = new Map([...g.moves.values()].map((x) => [x.ply, x]));
  const human = g.humanColor;
  const takerIsHuman = taker === human;
  let capMv = null;
  const isTakerMove = (x) => x && (!!x.human === takerIsHuman) && /x/.test(x.san);
  if (isTakerMove(mv)) capMv = mv;
  else if (!anyCapture) { const r = byPly.get(mv.ply + 1); if (isTakerMove(r)) capMv = r; }
  if (!capMv) return anyCapture ? false : null;
  const m = verifiedMove(g, capMv, takerIsHuman);
  if (!m?.captured) return false;
  const cap = { to: m.to, captured: m.captured, mover: m.piece };
  if (!typeOk(type, cap.captured, cap.mover)) return false;
  const next = byPly.get(capMv.ply + 1);
  const free = capFree(cap, next?.san || null, next?.fenBefore || m.after);
  return free === null ? null : free;
}

// ---- (b) material and evaluation words --------------------------------------------------------------------
const EVEN_MAT = /\b(?:material(?:'s|\s+is|\s+was|\s+stays|\s+remains)?\s+(?:(?:dead|completely|exactly|still|now|back|basically|perfectly)\s+)*(even|level|equal|balanced|square|identical)|(?:dead\s+|completely\s+|exactly\s+|perfectly\s+)?(even|level|equal|balanced|identical)\s+(?:on\s+)?material|material\s+parity|(?:all\s+)?square\s+on\s+material)\b/gi;
const LEVEL_POS = /\b(?:(dead|completely|totally|perfectly|roughly|about)[-\s]+)?(level|equal|even|balanced|drawn|drawish)\s+(position|game|ending|endgame|middlegame)\b|\bdead[-\s](level|even|equal)\b(?!\s+(?:position|game|ending|endgame|middlegame|on\s+material|material))/gi;
function materialWordChecks(text, { fens = [], voss, engine }) {
  const out = [];
  if (!fens.length) return out;
  const boards = [fens[fens.length - 1], ...fens.slice(0, -1)].map(boardOf);
  const now = boardOf(fens[fens.length - 1]);
  const diff = (b) => points(b, 'w') - points(b, 'b');
  for (const m of text.matchAll(EVEN_MAT)) {
    if (hypothetical(text, m.index)) continue;
    const neg = negatedBefore(text, m.index) || /\b(?:not|n't|no\s+longer)\b/i.test(m[0]);
    const holds = boards.slice(0, 1).some((b) => diff(b) === 0);
    const ok = neg ? !holds : holds;
    out.push({ token: m[0], ok, via: ok ? 'material on the board' : null, span: [m.index, m.index + m[0].length] });
  }
  for (const m of text.matchAll(LEVEL_POS)) {
    if (out.some(c => c.via !== 'engine evaluation' && c.span[0] <= m.index && c.span[1] >= m.index + m[0].length)) continue;
    if (hypothetical(text, m.index)) continue;
    // "an even game" about the whole game, "a level ending" ahead: still about the position now
    const neg = negatedBefore(text, m.index);
    const cp = engine?.evalVoss;
    const holds = typeof cp === 'number' ? Math.abs(cp) <= 80 : diff(now) === 0;
    const ok = neg ? !holds : holds;
    out.push({ token: m[0], ok, via: ok ? (typeof cp === 'number' ? 'engine evaluation' : 'material on the board') : null, span: [m.index, m.index + m[0].length], kind: 'evaluation' });
  }
  // bishop pair: "that bishop pair is now a bishop solo", "you gave up the bishop pair", "my bishop pair"
  const before = fens.length > 1 ? boardOf(fens[0]) : null;
  for (const m of text.matchAll(/\b(?:(my|our|your|white's|black's)\s+|(?:the|that|this|a|his|their)\s+)?bishop[-\s]pair\b/gi)) {
    if (hypothetical(text, m.index)) continue;
    const color = owner(m[1], voss) || (/\b(my|your)\b/i.exec(text.slice(Math.max(0, m.index - 25), m.index))?.[1] ? owner(/\b(my|your)\b/i.exec(text.slice(Math.max(0, m.index - 25), m.index))[1], voss) : null);
    const colors = color ? [color] : ['w', 'b'];
    const tail = text.slice(m.index + m[0].length, m.index + m[0].length + 60);
    const lead = text.slice(Math.max(0, m.index - 40), m.index);
    const lost = /^\s*(?:is|'s|are)?\s*(?:now\s+|just\s+|officially\s+)*(?:a\s+bishop\s+solo|a\s+solo|gone|history|over|broken|done|dead|down\s+to\s+one|a\s+single\s+bishop|one\s+bishop)\b/i.test(tail)
      || /\b(?:lost|lose|loses|losing|gave\s+up|give\s+up|gives\s+up|giving\s+up|broke|break|breaks|breaking|split|ruined|ruin|wrecked|cashed\s+in|surrendered|traded\s+off|kill(?:ed|s)?)\s+(?:my|your|the|that|his|our)?\s*$/i.test(lead);
    const negated = /\b(?:no|without|not|never)\s+(?:the\s+|a\s+)?$|n't\s+(?:have\s+|got\s+)?(?:the\s+|a\s+)?$/i.test(lead);
    const pair = (b, c) => { const sq = Object.entries(b).filter(([, p]) => p.color === c && p.type === 'b').map(([s]) => s); return sq.length >= 2 && new Set(sq.map((s) => (s.charCodeAt(0) + Number(s[1])) % 2)).size === 2; };
    let ok;
    if (lost) ok = colors.some((c) => !pair(now, c) && ((before && pair(before, c)) || false));
    else if (negated) ok = colors.some((c) => !pair(now, c));
    else ok = colors.some((c) => pair(now, c) || (before && pair(before, c) && /\b(?:had|was|were|used\s+to)\b/i.test(lead)));
    out.push({ token: text.slice(m.index, m.index + m[0].length + (lost ? (/^\s*(?:is|'s|are)?\s*(?:now\s+|just\s+|officially\s+)*\S+(?:\s+\S+\s+\S+)?/i.exec(tail)?.[0].length || 0) : 0)).trim(), ok, via: ok ? 'bishops on the board' : null, span: [m.index, m.index + m[0].length], kind: 'material' });
  }
  // "your lonely queen", "my lone rook": the only piece that side has besides king and pawns
  for (const m of text.matchAll(/\b(my|our|your|white's|black's)\s+(?:lonely|lone|solitary|last\s+remaining)\s+(queen|rook|bishop|knight)\b/gi)) {
    if (/\b(?:against|versus|vs\.?)\s+$/i.test(text.slice(0, m.index)) || hypothetical(text, m.index)) continue; // a material list: verify-claims.js
    const c = owner(m[1], voss);
    if (!c) continue;
    const t = PIECE[m[2].toLowerCase()];
    const ok = boards.slice(0, 1).some((b) => count(b, c, t) === 1 && ['n', 'b', 'r', 'q'].every((x) => x === t || count(b, c, x) === 0));
    out.push({ token: m[0], ok, via: ok ? 'pieces on the board' : null, span: [m.index, m.index + m[0].length], kind: 'material' });
  }
  return out;
}

// ---- (c) mobility ---------------------------------------------------------------------------------------------
const NP_RE = /\b(?:(my|our|your|white's|black's|the|that|this|his|their)\s+)?(?:poor\s+|little\s+|lonely\s+|own\s+)?(?:([a-h][1-8])[-\s])?(pawn|knight|bishop|rook|queen|king)(?:\s+on\s+([a-h][1-8]))?(?:'s)?\b|\b([KQRBN])([a-h][1-8])\b/gi;
function nounsIn(text, voss) {
  return [...text.matchAll(NP_RE)].map((m) => m[5]
    ? { at: m.index, end: m.index + m[0].length, type: m[5].toLowerCase(), sq: m[6], color: null, text: m[0] }
    : { at: m.index, end: m.index + m[0].length, type: PIECE[m[3].toLowerCase()], sq: (m[2] || m[4] || '').toLowerCase() || null, color: owner(m[1], voss), text: m[0] });
}
const MOBILITY_RES = [
  /\b(?:has|have|had|with|got|left\s+with)\s+(?:(?:absolutely|literally|still|now|just|simply|really|got|zero)\s+)*(?:nowhere|no\s+(?:safe\s+|good\s+|decent\s+|real\s+)?(?:squares?|retreats?|escape(?:\s+squares?|\s+routes?)?|exits?|way\s+out|room|moves?|place))(?:\s+(?:safe\s+|good\s+)?(?:to\s+(?:go|run|hide|retreat|move|land|escape|stand)))?\b/gi,
  /\b(?:is|are|'s|now|looks|stays|remains|gets|got)\s+(?:(?:now|still|completely|totally|fully|just|basically|officially|properly|well\s+and\s+truly)\s+)*(?:trapped|boxed\s+in|caged|cornered|out\s+of\s+squares|short\s+of\s+squares)\b/gi,
  /\b(?:can't|cannot|can\s+not|couldn't)\s+(?:go|move|escape|run|retreat|get\s+out)\s+(?:anywhere|safely)\b/gi,
];
function safeMoves(fen, sq) {
  const b = boardOf(fen), p = b[sq];
  if (!p) return null;
  const c = withTurn(fen, p.color);
  let moves = [];
  if (c) moves = c.moves({ square: sq, verbose: true });
  else {
    // a position chess.js will not take with that side to move: the squares the piece reaches
    if (p.type === 'p') return null;
    for (let f = 0; f < 8; f++) for (let r = 1; r <= 8; r++) {
      const to = String.fromCharCode(97 + f) + r;
      if (b[to]?.color === p.color || !attacksSquare(b, { ...p, sq }, to)) continue;
      const nb = { ...b }; delete nb[sq]; nb[to] = p;
      moves.push({ to, captured: b[to]?.type, nb });
    }
  }
  return moves.filter((mv) => {
    const nb = mv.nb || boardOf(mv.after);
    return (VAL[mv.captured] || 0) - Math.max(0, seeOn(nb, mv.to, other(p.color))) >= 0;
  }).length;
}
function mobilityChecks(text, { fens = [], voss }) {
  const out = [];
  if (!fens.length) return out;
  const nps = nounsIn(text, voss);
  // the position now and positions after moves the sentence names
  const cur = [fens[fens.length - 1]];
  for (const t of extractSanTokens(text)) for (const f of fens) { try { const c = new Chess(f); c.move(t.token); cur.push(c.fen()); } catch {} }
  for (const re of MOBILITY_RES) for (const m of text.matchAll(re)) {
    if (hypothetical(text, m.index)) continue;
    const cl = clauseAt(text, m.index);
    // the subject: the last piece named before it in the clause, with nothing but a few words between
    const np = [...nps].reverse().find((n) => n.end <= m.index && n.at >= cl.start && /^(?:'s)?(?:\s+[\w']+){0,3}\s*$/.test(text.slice(n.end, m.index)));
    if (!np) continue;
    const neg = negatedBefore(text, m.index) || /\b(?:not|n't)\b/i.test(text.slice(np.end, m.index));
    const fensUsed = /\b(?:was|were|had)\b/i.test(text.slice(np.end, m.index + m[0].length)) && fens.length > 1 ? [...cur, fens[0]] : cur;
    let any = false;
    const holds = fensUsed.some((f) => {
      const b = boardOf(f);
      return Object.entries(b).filter(([sq, p]) => p.type === np.type && (!np.color || p.color === np.color) && (!np.sq || sq === np.sq)).some(([sq]) => {
        const n = safeMoves(f, sq);
        if (n == null) return false;
        any = true;
        return n === 0;
      });
    });
    if (!any) { if (!neg) out.push({ token: `${np.text} … ${m[0]}`, ok: false, via: null, span: [np.at, m.index + m[0].length], why: 'no such piece on the board' }); continue; }
    const ok = neg ? !holds : holds;
    out.push({ token: `${np.text} … ${m[0]}`, ok, via: ok ? 'safe squares on the board' : null, span: [np.at, m.index + m[0].length], kind: 'mobility' });
  }
  return out;
}

// ---- (d) a tactic said to be there -------------------------------------------------------------------------
const AVAIL_AFTER = /^\s*(?:(?:was|is|'s|were|had\s+been)\s+)?(?:(?:just|right|simply|still|already|literally|clearly)\s+)*(?:(?:sitting|waiting|lying|standing|hanging)\s+(?:right\s+)?(?:there|on\s+the\s+board|for\s+you)|there|on\s+the\s+board|available|on\s+the\s+table|for\s+the\s+taking|winning|won|wins|crushing|crushed|crushes|decisive|killing|the\s+(?:killer|shot|win|winner|tactic|blow|knockout|move))\b/i;
const AVAIL_BEFORE = /\b(?:you\s+had|you\s+missed|missed|you\s+could(?:'ve|\s+have)\s+played|could(?:'ve|\s+have)\s+played|should(?:'ve|\s+have)\s+played|you\s+should(?:'ve|\s+have)\s+found|there\s+was|the\s+shot\s+was|the\s+win\s+was|best\s+was)\s+$/i;
// the move is not losing: the engine's top move there, mate, or no material lost by static exchange
function notLosing(fen, san, engine) {
  let c; try { c = new Chess(fen); } catch { return null; }
  let mv; try { mv = c.move(san); } catch { return null; }
  if ((engine?.positions || []).some((p) => p?.fen && p.fen.split(' ').slice(0, 4).join(' ') === fen.split(' ').slice(0, 4).join(' ') && (p.top || []).some((t) => norm(t) === norm(mv.san)))) return true;
  if (c.isCheckmate()) return true;
  const b = boardOf(c.fen());
  const gain = (VAL[mv.captured] || 0) + (mv.promotion ? VAL[mv.promotion] - 1 : 0);
  return gain - Math.max(0, seeOn(b, mv.to, other(mv.color))) >= 0;
}
function tacticChecks(text, { fens = [], history = [], past, engine, offers }) {
  const out = [];
  if (!fens.length && !history.length) return out;
  let hfens;
  for (const t of extractSanTokens(text)) {
    if (t.bareSquare) continue;
    const at = text.indexOf(t.raw, Math.max(0, t.index - t.raw.length));
    const start = at >= 0 ? at : t.index;
    const after = text.slice(t.index + t.token.length);
    const suffix = AVAIL_AFTER.exec(after);
    const prefix = AVAIL_BEFORE.exec(text.slice(0, start));
    if (!suffix && !prefix) continue;
    if (negatedBefore(text, start) || /^\s*(?:was|is|'s)?\s*(?:not|n't|never)\b/i.test(after)) continue;
    // where it would be played: before the numbered move of this game (or an earlier game), else the context positions
    const offer = offers?.get(t.index);
    if (offer && !offer.move) continue;
    let where = [];
    if (offer) where.push(offer.move.before);
    else if (t.numbered) {
      const mm = t.raw.match(/^(\d+)\.(\.\.)?/);
      const num = Number(mm[1]), color = mm[2] ? 'b' : 'w';
      const i = history.findIndex((h) => h.num === num && h.color === color);
      if (i >= 0) where.push(history[i].fenBefore ?? (hfens ??= replay(history))[i]);
      for (const g of past?.callbacks?.games || []) for (const mv of g.moves.values()) if (mv.fenBefore && parseInt(mv.label, 10) === num && /\.\.\./.test(mv.label) === (color === 'b')) where.push(mv.fenBefore);
    } else {
      for (const f of fens) { where.push(f); const p = f.split(' '); p[1] = other(p[1]); p[3] = '-'; where.push(p.join(' ')); }
    }
    const verdicts = where.map((f) => notLosing(f, t.token, engine)).filter((v) => v !== null);
    if (!verdicts.length) continue;
    const ok = verdicts.some(Boolean);
    const span = [prefix?.index ?? start, t.index + t.token.length + (suffix?.[0].length ?? 0)];
    out.push({ token: text.slice(...span), ok, via: ok ? 'move not losing material' : null, span, kind: 'tactic', ...(ok ? {} : { why: 'the move loses material' }) });
  }
  return out;
}
// A numbered move that was not played at that number, named as the alternative ("8.Bg5 handed me a bishop when
// 8.Nxd6+ was winning", "instead of 14.Qe2", "you should have played 9.Nd5"): legal in the position before that move
// of this game (or of an earlier game on record) and not losing there.
const ALT_FRAME = /\b(?:when|instead|rather\s+than|should(?:'ve|\s+have)|could(?:'ve|\s+have)|would(?:'ve|\s+have)|was\s+(?:winning|better|best|there|available|on|the\s+move|stronger|crushing)|missed|had|alternative|better\s+was|best\s+was|was\s+sitting|the\s+engine\s+wanted|engine's)\b/i;
export function alternativeMove(text, tok, { source, history = [], past = null, engine = null } = {}) {
  const mm = tok.raw.match(/^(\d+)\.(\.\.)?/);
  if (!mm) return null;
  const cl = clauseAt(text, Math.max(0, tok.index - 1));
  if (!ALT_FRAME.test(cl.text)) return null;
  const num = Number(mm[1]), color = mm[2] ? 'b' : 'w';
  const where = [];
  const i = history.findIndex((h) => h.num === num && h.color === color);
  if (i >= 0) {
    const fen = replay(history)[i];
    if (source && (source !== fen || /[+#]$/.test(tok.token) && !new Chess(source).moves().includes(tok.token))) return false;
    where.push(fen);
  }
  for (const g of namedGames(past?.callbacks, cl.text, text) || past?.callbacks?.games || []) for (const mv of g.moves.values()) if (mv.fenBefore && parseInt(mv.label, 10) === num && /\.\.\./.test(mv.label) === (color === 'b')) where.push(mv.fenBefore);
  return where.some((f) => notLosing(f, tok.token, engine) === true);
}

// ---- (e) development and placement -------------------------------------------------------------------------
const HOME = { n: { w: ['b1', 'g1'], b: ['b8', 'g8'] }, b: { w: ['c1', 'f1'], b: ['c8', 'f8'] }, r: { w: ['a1', 'h1'], b: ['a8', 'h8'] }, q: { w: ['d1'], b: ['d8'] } };
const KIND = '(?:knights?|bishops?|rooks?|queen|minor\\s+pieces)';
const HOME_RE = new RegExp(`\\b(my|our|your|white's|black's)\\s+(${KIND}(?:\\s*(?:,|and|&)\\s*(?:(?:my|our|your)\\s+)?${KIND})*)\\s+(?:(?:are|is|both|all|still|just|sit|sits|sitting|stay|stays|staying|sleep|sleeps|sleeping|rest|rests|resting|remain|remains|nap|naps|napping|asleep)\\s+){1,4}(?:at\\s+home|home|asleep|in\\s+bed|undeveloped|unmoved|on\\s+(?:their|its)\\s+(?:home|starting|original)\\s+squares?)\\b|\\b(my|our|your|white's|black's)\\s+(${KIND}(?:\\s*(?:,|and|&)\\s*(?:(?:my|our|your)\\s+)?${KIND})*)\\s+(?:still\\s+)?(?:haven't|have\\s+not|hasn't|has\\s+not|never)\\s+(?:moved|developed|left\\s+home)\\b|\\b(my|our|your|white's|black's)\\s+(?:still\\s+)?(?:undeveloped|sleeping|unmoved)\\s+(${KIND}(?:\\s*(?:,|and|&)\\s*${KIND})*)`, 'gi');
function homeListChecks(text, { fens = [], voss }) {
  const out = [];
  if (!fens.length || EARLIER_GAME.test(text)) return out;
  for (const m of text.matchAll(HOME_RE)) {
    const who = m[1] || m[3] || m[5], list = m[2] || m[4] || m[6];
    const color = owner(who, voss);
    if (!color) continue;
    const kinds = [...list.matchAll(/(knight|bishop|rook|queen|minor\s+piece)(s?)/gi)].flatMap((k) => (/minor/i.test(k[1]) ? [['n', true], ['b', true]] : [[PIECE[k[1].toLowerCase()], !!k[2]]]));
    if (kinds.length < 2 && !/minor/i.test(list)) continue; // one kind: verify-claims.js homeChecks
    const b = boardOf(fens[fens.length - 1]);
    const ok = kinds.every(([t, plural]) => {
      const own = Object.entries(b).filter(([, p]) => p.color === color && p.type === t);
      const home = own.filter(([sq]) => HOME[t][color].includes(sq));
      return plural ? own.length > 0 && home.length === own.length : home.length > 0;
    });
    out.push({ token: m[0], ok, via: ok ? 'pieces on the board' : null, span: [m.index, m.index + m[0].length], kind: 'placement' });
  }
  return out;
}
// "my rooks finally talk", "your rooks are connected", "connects the rooks", "doubled rooks"
const ROOKS_RE = /\b(?:(my|our|your|white's|black's|the|both)\s+)?rooks\s+(?:(?:are|now|finally|can|could|at\s+last|still|already|suddenly|both)\s+)*((?:not|never|no\s+longer)\s+|can't\s+|cannot\s+|don't\s+|aren't\s+)?(talk(?:ing)?|connect(?:ed)?|see\s+each\s+other|link(?:ed)?(?:\s+up)?|communicate|in\s+touch|doubled|stacked)\b|\b(connect(?:s|ed|ing)?|link(?:s|ed|ing)?|double(?:s|d)?|doubling|unite(?:s|d)?)\s+(my|our|your|the|his)\s+rooks\b|\b(my|our|your)?\s*(connected|doubled)\s+rooks\b/gi;
function rookChecks(text, { fens = [], voss }) {
  const out = [];
  if (!fens.length || EARLIER_GAME.test(text)) return out;
  for (const m of text.matchAll(ROOKS_RE)) {
    if (hypothetical(text, m.index)) continue;
    const who = m[1] || m[5] || m[6];
    let color = owner(who, voss);
    if (!color && m[4]) color = owner(/\b(I|you)\b/i.exec(text.slice(Math.max(0, m.index - 20), m.index))?.[1], voss);
    const colors = color ? [color] : ['w', 'b'];
    const doubled = /doubl|stack/i.test(m[3] || m[4] || m[7] || '');
    const neg = !!m[2] || negatedBefore(text, m.index);
    const connected = (b, c) => {
      const rs = Object.entries(b).filter(([, p]) => p.color === c && p.type === 'r').map(([s]) => s);
      for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
        const [a, z] = [rs[i], rs[j]];
        if (doubled ? a[0] !== z[0] : a[0] !== z[0] && a[1] !== z[1]) continue;
        if (attacksSquare(b, { type: 'r', color: c, sq: a }, z)) return true;
      }
      return false;
    };
    const holds = colors.some((c) => connected(boardOf(fens[fens.length - 1]), c));
    const ok = neg ? !holds : holds;
    out.push({ token: m[0].trim(), ok, via: ok ? 'rooks on the board' : null, span: [m.index, m.index + m[0].length], kind: 'placement' });
  }
  return out;
}

// ---- board counts of loose pieces ("Two loose pieces, one tempo for you") -----------------------------------
// A count of pieces loose or hanging now: the pieces of one side (the owner named, else either) with no defender
// (loose), or that the other side wins (hanging). It stands in for a callback count of the same words (verify.js).
const LOOSE_RE = new RegExp(`\\b(${NW}|both)\\s+(?:of\\s+)?(?:(my|our|your)\\s+)?(?:(loose|hanging|undefended|unguarded|unprotected|en\\s+prise)\\s+((?:minor\\s+)?(?:piece|pawn|knight|bishop|rook)s?)|((?:piece|pawn|knight|bishop|rook)s?)\\s+(?:are\\s+|is\\s+|now\\s+|left\\s+|still\\s+)*(loose|hanging|undefended|unguarded|unprotected|en\\s+prise))\\b`, 'gi');
function looseCountChecks(text, { fens = [], voss }) {
  const out = [];
  if (!fens.length || EARLIER_GAME.test(text) || /\b(?:games|across|so\s+far|tonight|today|in\s+a\s+row|this\s+game|all\s+game|ledger|list)\b/i.test(text)) return out;
  for (const m of text.matchAll(LOOSE_RE)) {
    const n = /^both$/i.test(m[1]) ? 2 : numOf(m[1]);
    if (!n) continue;
    const word = (m[3] || m[6]).toLowerCase(), noun = (m[4] || m[5]).toLowerCase();
    const types = /minor/.test(noun) ? ['n', 'b'] : /^pieces?$/.test(noun) ? ['n', 'b', 'r', 'q'] : [PIECE[noun.replace(/s$/, '')]];
    const colors = owner(m[2], voss) ? [owner(m[2], voss)] : ['w', 'b'];
    const boards = fens.slice(-1).map(boardOf);
    const counts = boards.flatMap((b) => colors.flatMap((c) => {
      const own = Object.entries(b).filter(([, p]) => p.color === c && types.includes(p.type));
      const undefended = own.filter(([sq]) => !attackersOf(b, sq, c).length);
      const attacked = undefended.filter(([sq]) => attackersOf(b, sq, other(c)).length);
      const hanging = own.filter(([sq]) => seeOn(b, sq, other(c)) > 0);
      return /hanging|prise/.test(word) ? [hanging.length] : [undefended.length, attacked.length, hanging.length];
    }));
    const ok = counts.includes(n);
    out.push({ token: m[0], ok, via: ok ? 'positions of this game' : null, span: [m.index, m.index + m[0].length], kind: 'count this game' });
  }
  return out;
}

export function familyChecks(sentence, ctx = {}) {
  const text = String(sentence).replace(/[’]/g, "'");
  if (/\?\s*$/.test(text) && !/[.!]/.test(text)) return [];
  return [
    ...freeChecks(text, ctx),
    ...materialWordChecks(text, ctx),
    ...mobilityChecks(text, ctx),
    ...tacticChecks(text, ctx),
    ...homeListChecks(text, ctx),
    ...rookChecks(text, ctx),
    ...looseCountChecks(text, ctx),
  ];
}
