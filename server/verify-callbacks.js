import { REF_RE, resolveRef } from './verify-game-refs.js';
import { pawnOrdinal } from './verify-pawn-offers.js';
import { repeatedDefense, tallyChecks } from './verify-tallies.js';
// Checks of what Voss says about earlier games, against the callback facts (callbacks.js), which the verify context
// carries as `past.callbacks`. Arbiter (8586496) found four wrong details the move-token check let through, because a
// move that exists in some earlier game passed whatever was said about it:
//  - which game: "That's 13.Bc5 last game, 6.Ba6 the game before" (13.Bc5 was two games ago, 6.Ba6 last game)
//  - how many times: "twice now you've just set a bishop down ..." (it was four times)
//  - the board in that game: "4.Qa4+ from last game ... while your knights were still asleep" (2.Nf3 had been played)
//  - which piece: "another quiet queen shuffle like 26.a3 and 20.Rac1" (neither is a queen move)
// Each claim here is checked when it is parsed; a false one fails the sentence like an unverifiable move.
import { results, evidence, gameCount, completeHistory, tripNumber, resultChecks, comparisonChecks, positionChecks, exposureChecks } from './verify-comparisons.js';
import { verifiedGame, verifiedMove } from './verify-record.js';
import { hangingOutcome, positionAt } from './callback-history.js';
import { Chess } from 'chess.js';
import { SAN_RE } from './chess/motifs.js';
import { boardOf } from './verify-board.js';
import { NW, OW, numOf, COUNT_CAP } from './numwords.js';
import { distinctPieces } from './habit-kinds.js';
import { see, idx } from './chess/board.js';

const norm = (s) => String(s || '').replace(/[+#!?]/g, '');
const PIECE = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };
const pieceOf = (san) => (/^O-O/.test(san) ? 'king' : PIECE[san[0]] || 'pawn');
const PIECES = '(?:king|queen|rook|bishop|knight|pawn|piece|minor piece)';

export { REF_RE, resolveRef };

// The numbered moves of a sentence, each with the game the sentence puts it in.
function attribute(text, facts, history) {
  const toks = [...text.matchAll(SAN_RE)].filter((m) => /\d+\./.test(m[0])).map((m) => {
    const raw = m[0].trim();
    const start = m.index + (m[0].length - m[0].trimStart().length);
    const mm = raw.match(/^(\d+)\.(\.\.)?\s?/);
    const san = norm(m[1]);
    const key = `${mm[1]}${mm[2] ? '...' : '.'}${san}`;
    return { raw, start, end: m.index + m[0].length, key, san, num: Number(mm[1]), color: mm[2] ? 'b' : 'w', ref: null, refSpan: null };
  });
  const refs = [...text.matchAll(REF_RE)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length, used: false }));
  toks.forEach((tk, i) => {
    const stop = toks[i + 1]?.start ?? text.length;
    tk.joined = i > 0 && /^\s*(?:,|and|or|&|,\s*and)?\s*$/i.test(text.slice(toks[i - 1].end, tk.start));
    // after the move: "13.Bc5 last game", "4.Qa4+ from last game", "9.Be3 in game one" (same clause, within 3 words)
    // (not a possessive one: in "this game's 8.Ne4 and last game's 16.Qg4", "last game's" is 16.Qg4's game, #65)
    const after = refs.find((r) => !r.used && !/^['’]s\b/.test(text.slice(r.end)) && r.start >= tk.end && r.end <= stop && /^[\s]*(?:[\w']+\s+){0,3}$/.test(text.slice(tk.end, r.start)) && !/[,;:.!?—–(]|\b(?:but|while|whereas|yet|and)\b/i.test(text.slice(tk.end, r.start)));
    if (after) { after.used = true; tk.ref = after; return; }
    // before it: "in game 2 you parked one on b5 with 6.Bb5", "game two's 6.Bb5"
    const from = toks[i - 1]?.end ?? 0;
    // (same clause: in "Game four, and I'm still thinking about 6.Ba6" the game named is not the move's)
    const before = refs.filter((r) => !r.used && r.start >= from && r.end <= tk.start && !/[,;:—–]/.test(text.slice(r.end, tk.start))).at(-1);
    if (before) { before.used = true; tk.ref = before; }
  });
  // "game two's 6.Bb5 and 13.Bc5": a move joined to the one before it by "and" or a comma shares its game; and
  // "26.a3 and 20.Rac1 last game" the one after it
  toks.forEach((tk, i) => { if (!tk.ref && tk.joined && toks[i - 1].ref) tk.ref = toks[i - 1].ref; });
  // "..., when 11.Qe4 left your queen hanging, six games ago.": a reference standing alone at the end names the game of
  // every move before it that has none (#83)
  const tail = /[,;:—–]\s*(?:(?:that\s+was|this\s+was|all\s+the\s+way)\s+)?(?:back\s+)?(?:in\s+)?$/i;
  const last = refs.at(-1);
  if (last && !last.used && tail.test(text.slice(0, last.start)) && /^\s*[.!]*\s*$/.test(text.slice(last.end))) for (const tk of toks) if (!tk.ref && tk.end <= last.start) tk.ref = last;
  for (let i = toks.length - 2; i >= 0; i--) if (!toks[i].ref && toks[i + 1].joined && toks[i + 1].ref) toks[i].ref = toks[i + 1].ref;
  for (const tk of toks) {
    tk.inCurrent = history.some((h) => h.num === tk.num && h.color === tk.color && h.san === tk.san);
    tk.where = tk.ref ? resolveRef(tk.ref.text, facts, text) : null;
    // the earlier game the move is from: the named one, else the only earlier game that has it
    const named = tk.where?.games?.filter((g) => g.moves.has(tk.key)) || [];
    const any = facts.games.filter((g) => g.moves.has(tk.key));
    tk.game = named[0] || (!tk.where && !tk.inCurrent && any.length === 1 ? any[0] : null);
  }
  return toks;
}

// Resolve the speaker relative to the game being cited. The human's colour
// can change between games and either side can own a numbered reference.
function moveOwner(text, tk) {
  const owner = /\b(my|your|I|you)\s+(?:(?:also|then|just|finally)\s+)?(?:(?:played|chose|tried|went for|answered with|replied with|(?:(?:previous|earlier|last) )?move)\s*:?\s*)?$/i.exec(text.slice(0, tk.start));
  return owner ? /^(your|you)$/i.test(owner[1]) : null;
}
function ownedMove(g, tk, human) {
  const mv = g?.moves.get(tk.key);
  return !!mv && (human == null || (['w', 'b'].includes(g.humanColor) && mv.human === human && (tk.color === g.humanColor) === human));
}

function attributionChecks(toks, facts, text, scoped) {
  const out = [];
  for (const tk of toks) {
    if (!tk.where) continue;
    // An explicit current turn has one source: the numbered move in
    // this score. Keep "last time" and other mixed dates distinct.
    if (tk.where.current && !tk.where.games.length && !scoped?.has(tk.start)) {
      out.push({ token: tk.raw, ok: tk.inCurrent, via: tk.inCurrent ? 'history' : null,
        span: [tk.start, tk.end], kind: 'current move' });
      continue;
    }
    const span = [Math.min(tk.start, tk.ref.start), Math.max(tk.end, tk.ref.end)];
    const token = tk.ref.start > tk.start ? `${tk.raw} … ${tk.ref.text}` : `${tk.ref.text} … ${tk.raw}`;
    const owner = moveOwner(text, tk);
    const opening = scoped?.get(tk.start)?.record;
    const inNamed = tk.where.games.some((g) => ownedMove(g, tk, owner) ||
      (opening?.inferred && opening.game === g.num && opening.label === tk.key && owner !== true));
    const ok = inNamed || (!!tk.where.current && tk.inCurrent);
    // Keep contradictory dates and actors as failures. The replayed
    // occurrence owns the positive receipt, including its exact ply.
    if (ok && scoped?.has(tk.start)) continue;
    const g = tk.where.games.find((x) => x.moves.has(tk.key));
    out.push({ token, ok, via: ok ? (g ? `earlier game record (game ${g.num}, ${agoText(g.ago)})` : 'history') : null, span, kind: 'which game' });
  }
  return out;
}
const agoText = (n) => (n === 1 ? 'last game' : `${n} games ago`);

// ---- counts: "twice now", "the third time", "four bishops in three games", "every game" ----
const KEYWORDS = [
  [/\b(?:hang\w*|hung|en\s+prise|loose|leav\w*\s+(?:\w+\s+){0,2}(?:out|lying\s+around|unprotected)|for\s+free|(?:can|could)\s+(?:just\s+|simply\s+)?(?:be\s+)?tak\w+|unguarded|undefended|blunder\w*|drop\w*|wander\w*|parked|gift\w*|giveaway\w*|freebie\w*|donat\w*|offer\w*)\b/i, ['hung_piece', 'dropped_pawn']],
  [/\bsame\s+piece\b|\bmov\w+\s+(?:it|that\s+\w+|the\s+same\s+\w+)\s+(?:again|twice)\b/i, ['development_issue']],
  [/\bthreat\w*\b/i, ['missed_threat']],
  [/\bmate\b/i, ['allowed_mate']],
  [/\b(?:develop\w*|asleep|sleeping|at\s+home|uncastled|castl\w*|king\s+in\s+the\s+(?:middle|centre|center))\b/i, ['development_issue', 'king_safety_issue']],
  [/\b(?:pawn\s+(?:structure|weakness)\w*|doubled|isolated)\b/i, ['pawn_structure_issue']],
  [/\b(?:exchange\w*|trade\w*)\b/i, ['bad_exchange']],
  // (word-bounded: "skipping" is no pin, #84)
  [/\b(?:tactic\w*|fork\w*|pin(?:s|ned|ning)?|skewer\w*)\b/i, ['walked_into_tactic', 'missed_tactic']],
  [/\b(?:aimless|quiet|shuffl\w*|drift\w*)\b/i, ['positional_inaccuracy']],
];
const GIFTS = 'gifts|giveaways|freebies|presents|donations';
function countClaims(text) {
  const out = [];
  // The result verifier owns "we drew both games" even when another
  // clause counts a habit in the same sentence.
  const taken = [...text.matchAll(new RegExp(gameCount, 'gi'))].map(m => [m.index, m.index + m[0].length]);
  for (const m of text.matchAll(new RegExp(pawnOrdinal, 'gi'))) taken.push([m.index, m.index + m[1].length]);
  const push = (m, c, span = [m.index, m.index + m[0].length], token = m[0]) => {
    if (taken.some(([a, b]) => span[0] < b && span[1] > a)) return;
    if (/\b(?:move|ply)\s+$/i.test(text.slice(0, span[0]))) return; // "on move six across three games": a move number
    const tail = text.slice(span[1], span[1] + 12);
    if (!c.streak && /^\s+in\s+a\s+row\b/i.test(tail)) return; // runs of moves in this game are checked elsewhere
    taken.push(span);
    out.push({ ...c, token, span });
  };
  // "the ninth game in a row you've left something hanging", "nine games in a row": a run of games, up to this one
  for (const m of text.matchAll(new RegExp(`\\b(?:the\\s+)?(${OW})\\s+(?:straight\\s+|consecutive\\s+)?game\\s+in\\s+a\\s+row\\b|\\b(${NW})\\s+(?:straight\\s+|consecutive\\s+)?games\\s+in\\s+a\\s+row\\b`, 'gi'))) {
    push(m, { streak: numOf(m[1] || m[2]) });
  }
  // "four bishops in three games", "six in four games", "four times across our games", "thirty-one gifts across our games"
  for (const m of text.matchAll(new RegExp(`\\b(${NW})\\s+(?:(${PIECES}s?|times|blunders|mistakes|hanging\\s+pieces|${GIFTS})\\s+)?(?:you(?:'ve|\\s+have)?\\s+)?(?:(?:left|hung|parked|dropped|en|prise|hanging|undefended|loose|given|away)\\s+){0,3}(?:in|across|over|from)\\s+(?:(?:our|your|the|these|those|last)\\s+)?(?:(${NW})\\s+)?games\\b`, 'gi'))) {
    push(m, { n: numOf(m[1]), noun: m[2] || null, games: m[3] ? numOf(m[3]) : null });
  }
  // "every single one of our nine games"
  for (const m of text.matchAll(new RegExp(`\\b(?:every|each)\\s+(?:single\\s+)?one\\s+of\\s+(?:our|your|the|these|those)\\s+(${NW})\\s+games\\b`, 'gi'))) push(m, { every: true, games: numOf(m[1]) });
  for (const m of text.matchAll(/\b(?:every|each)\s+(?:single\s+)?game\b|\bboth\s+games\b/gi)) push(m, { every: true });
  for (const m of text.matchAll(new RegExp(`\\ball\\s+(${NW})\\s+(?:of\\s+(?:our|your|the)\\s+)?games\\b`, 'gi'))) push(m, { every: true, games: numOf(m[1]) });
  // "three bishops on move six": how many instances were of one piece on one move number
  for (const m of text.matchAll(new RegExp(`\\b(${NW})\\s+(${PIECES})s?\\s+(?:[\\w-]+\\s+){0,3}?on\\s+move\\s+(${NW})\\b`, 'gi'))) push(m, { n: numOf(m[1]), noun: m[2], moveNo: numOf(m[3]) });
  // "four of those were bishops": how many of the instances were of one piece
  for (const m of text.matchAll(new RegExp(`\\b(${NW})\\s+of\\s+(?:those|them|these|which|the\\s+\\w+)\\s+(?:were|was|are|have\\s+been)?\\s*(${PIECES})s?\\b`, 'gi'))) push(m, { n: numOf(m[1]), noun: m[2] });
  // "the third time", "the nineteenth time across our ten games"
  for (const m of text.matchAll(new RegExp(`\\b(${OW})\\s+time\\b(?:\\s+(?:across|in|over|from)\\s+(?:(?:our|your|the|these|those)\\s+)?(${NW})\\s+games\\b)?`, 'gi'))) {
    // "I passed once, and the second time I ate it": a second chance in one episode, told in the past tense, not a
    // running count (#75)
    if (!m[2] && /^\s+I\s+(?:just\s+|finally\s+|simply\s+)?[a-z]+\s+(?:it|him|her)\b/i.test(text.slice(m.index + m[0].length))) continue;
    if (numOf(m[1]) >= 2) push(m, { n: numOf(m[1]), games: m[2] ? numOf(m[2]) : null, time: true });
  }
  // "the eighth queen of twenty-nine pieces", "a third bishop", "the seventeenth piece you've left hanging", "the fifth knight"
  for (const m of text.matchAll(new RegExp(`(?:\\b(?:the|a|an|your|that's|this\\s+is|another|my)\\s+|^\\W*|[.!?]\\s+)(${OW})\\s+(?:(?:hung|hanging|loose|free|gifted|donated|stray|dropped)\\s+)?(${PIECES})s?\\b(?:\\s+(?:out\\s+)?of\\s+(?:the\\s+)?(${NW})\\s+(?:pieces|things|${GIFTS})\\b)?`, 'gi'))) {
    if (numOf(m[1]) < 2) continue;
    const head = m[0].length - (m[3] ? m[0].length - m[0].search(/\s+(?:out\s+)?of\s+/i) : 0);
    push(m, { n: numOf(m[1]), noun: m[2], ord: true }, [m.index, m.index + head], m[0].slice(0, head));
    if (m[3]) push(m, { n: numOf(m[3]), noun: 'piece', ord: true }, [m.index + head, m.index + m[0].length], m[0].slice(head).trim());
  }
  // "bishop number eleven", "piece number thirty-one", "piece twenty-six"
  for (const m of text.matchAll(new RegExp(`\\b(${PIECES})\\s+(?:number\\s+|no\\.\\s*|#)(${NW})\\b|\\b(piece)\\s+(${NW})\\b(?!\\s+(?:squares?|moves?|games?|pawns?|times?))`, 'gi'))) {
    const n = numOf(m[2] || m[4]);
    if (n >= 2) push(m, { n, noun: m[1] || m[3], ord: true });
  }
  // "the third quiet drift", "your second aimless pawn-or-queen shuffle in two games": an ordinal before a word for a
  // habit counts its instances
  for (const m of text.matchAll(new RegExp(`\\b(?:the|a|your|that's|this\\s+is)\\s+(${OW})\\s+(?:[\\w-]+\\s+){0,3}?(?:drift|shuffle|blunder|gift|giveaway|freebie|slip|mistake|oversight|hang|donation|present)s?\\b(?:\\s+(?:in|across|over)\\s+(?:(?:our|your|the|these)\\s+)?(${NW})\\s+games)?`, 'gi'))) {
    if (numOf(m[1]) >= 2) push(m, { n: numOf(m[1]), games: m[2] ? numOf(m[2]) : null });
  }
  // "bishops most of all", "mostly bishops", "the queen was the usual victim": the piece counted most often
  for (const m of text.matchAll(new RegExp(`\\b(${PIECES})s?(?:,)?\\s+(?:most\\s+of\\s+all|most\\s+often|above\\s+all|more\\s+than\\s+any(?:thing)?\\s+else)\\b|\\b(?:mostly|mainly|usually|especially|particularly|above\\s+all|most\\s+often)\\s+(?:the\\s+|your\\s+|a\\s+)?(${PIECES})s?\\b(?!\\s+moves?\\b)|\\b(?:the\\s+|your\\s+)?(${PIECES})s?\\s+(?:was|were|is|are|has\\s+been|have\\s+been)\\s+(?:the\\s+)?(?:usual|most\\s+common|main|favou?rite|biggest|regular)\\s+(?:victim|casualty|target|gift|donation)s?\\b`, 'gi'))) {
    push(m, { top: (m[1] || m[2] || m[3]).toLowerCase() });
  }
  // "the twentieth quiet drifting move I've logged": an ordinal before a quiet move counts the aimless moves
  for (const m of text.matchAll(new RegExp(`\\b(?:the|a|your|that's|this\\s+is)\\s+(${OW})\\s+(?:(?:quiet|aimless|drifting|pointless|passive|lazy|slow|idle|shuffling)\\s+){1,3}moves?\\b`, 'gi'))) {
    if (numOf(m[1]) >= 2) push(m, { n: numOf(m[1]) });
  }
  // bare counts (#78): "Ninth game uncastled", "uncastled in six games", "eight of our games", "Number seventeen",
  // "twenty-four hung pieces", "Twenty-five pieces left hanging now"
  for (const m of text.matchAll(new RegExp(`\\b(${OW})\\s+(?:straight\\s+|consecutive\\s+)?game\\s+(?:running\\s+|straight\\s+)?(?:(?:you(?:'ve|\\s+have)?\\s+)?(?:reached\\s+move\\s+(?:ten|10)\\s+)?(?:uncastled|without\\s+castling|not\\s+castled))\\b|\\b(?:uncastled|without\\s+castling)\\s+(?:for|in)\\s+the\\s+(${OW})\\s+(?:straight\\s+)?game\\b`, 'gi'))) {
    if (/\b(?:you|I) reached move (?:10|ten) $/i.test(text.slice(0, m.index)) &&
        /^ (?:running|straight|in a row)\b/i.test(text.slice(m.index + m[0].length))) continue;
    push(m, { n: numOf(m[1] || m[2]) });
  }
  for (const m of text.matchAll(new RegExp(`\\b(?:uncastled|without\\s+castling|not\\s+castled)\\b(?:\\s+[\\w']+){0,4}?\\s+in\\s+(${NW})\\s+(?:of\\s+(?:our|your|the|these)\\s+)?games\\b`, 'gi'))) {
    const at = m.index + m[0].search(/\bin\s+\S+\s+(?:of\s+\w+\s+)?games\b/i);
    push(m, { n: numOf(m[1]) }, [at, m.index + m[0].length], m[0].slice(at - m.index));
  }
  for (const m of text.matchAll(new RegExp(`\\b(${NW})\\s+of\\s+(?:our|your|the|these)\\s+games\\b`, 'gi'))) {
    if (/\bmissing (?:my threats|what I'm threatening) [^.;]*?\bevery $/i.test(text.slice(0, m.index)) && numOf(m[1]) === 1) continue;
    push(m, { games: numOf(m[1]), gamesOnly: true });
  }
  for (const m of text.matchAll(new RegExp(`(?:^\\W*|[.!?]\\s+|\\b(?:that's|this\\s+is|and|it's)\\s+)number\\s+(${NW})(?![\\w-])`, 'gi'))) {
    const at = m.index + m[0].search(/number/i);
    if (numOf(m[1]) >= 2) push(m, { n: numOf(m[1]), ord: true }, [at, m.index + m[0].length], m[0].slice(at - m.index));
  }
  for (const m of text.matchAll(new RegExp(`\\b(${NW})\\s+(?:(?:hung|hanging|loose|dropped|stray|gifted|free)\\s+(${PIECES})s?|(${PIECES})s?\\s+(?:you(?:'ve|\\s+have)?\\s+)?(?:(?:now|already)\\s+)?(?:left|hung|dropped|given|gifted|handed)\\b)`, 'gi'))) {
    push(m, { n: numOf(m[1]), noun: m[2] || m[3] });
  }
  // "twice now", "four times"
  for (const m of text.matchAll(new RegExp(`\\b(twice|thrice|(${NW})\\s+times)\\b(?!\\s+(?:as|more|less|the|over))`, 'gi'))) {
    if (/\bthink\s+$/i.test(text.slice(0, m.index))) continue;
    if (/\bbefore (?:a|the|your) (?:piece|knight|bishop|rook|queen|pawn) moves $/i.test(text.slice(0, m.index))
      && /^, (?:ask|check|look|consider)\b/i.test(text.slice(m.index + m[0].length))) continue;
    // An instruction's condition ("before moving a piece twice, ...")
    // sets a threshold for the advice, not a count of past moves.
    if (/(?:^|[.!?,;:—–]|\bbut)\s*before\s+(?:moving|pushing|playing|you (?:move|push|play|send))\s+(?:it|(?:a|the|your|that)\s+(?:piece|knight|bishop|queen|king|rook|pawn))\s+$/i.test(text.slice(0, m.index))
        && /^\s*[,;:—–]/.test(text.slice(m.index + m[0].length))) continue;
    // "moved the same piece twice like this": what the move was, not a count (Arbiter 8409103, G8-W1)
    if (/^twice$/i.test(m[1]) && /\bsame\s+(?:piece|knight|bishop|rook|queen|king|pawn)\s+(?:(?:mov\w*|hop\w*|jump\w*|push\w*)\s+)?$/i.test(text.slice(0, m.index))) continue;
    if (/^twice$/i.test(m[1]) && /\bmov\w*\s+(?:the\s+same\s+(?:piece|knight|bishop|rook|queen|king|pawn)|it|that\s+(?:piece|knight|bishop|rook|queen|king|pawn))\s+$/i.test(text.slice(0, m.index))) continue;
    push(m, { n: m[1].toLowerCase() === 'twice' ? 2 : m[1].toLowerCase() === 'thrice' ? 3 : numOf(m[2]), times: true });
  }
  return out;
}

// only sentences about earlier games: a move or a game named from one, "games", or a running count ("the eleventh
// time", "between us", "bishop number eleven on the en prise list", "across our ...")
const RUNNING = new RegExp(`\\b(?:games?\\s+in\\s+a\\s+row|usual\\s+(?:victim|casualty|target)|most\\s+of\\s+all|most\\s+often|between\\s+us|on\\s+(?:the|my|your)\\s+(?:[\\w-]+\\s+){0,3}list|across\\s+our|(?:${OW})\\s+time|(?:piece|pawn|knight|bishop|rook|queen)\\s+number)\\b`, 'i');
const aboutEarlier = (text, toks) => toks.some((t) => t.game || (t.where && !t.where.current)) || /\bgames\b/i.test(text) || RUNNING.test(text)
  || [...text.matchAll(REF_RE)].some((m) => !/\b(?:this|today|tonight)/i.test(m[0]))
  // a game reaches move ten once, so a count of "move ten uncastled" is always across games
  || /\b(?:move\s+(?:ten|10)\b[^.;]*\b(?:uncastled|without\s+castling|not\s+(?:yet\s+)?castled)|(?:uncastled|without\s+castling|not\s+(?:yet\s+)?castled)\b[^.;]*\bmove\s+(?:ten|10))\b/i.test(text);
// "the eleventh pawn you've dropped", "Fourth dropped pawn", "three times now", "four games running": a running count
// that may also be of this game only, so it passes on either count (Arbiter 8409103: these got no check at all)
const MAYBE_EARLIER = new RegExp(`\\b(?:${OW})\\s+(?:(?:hung|hanging|loose|free|dropped|stray)\\s+)?(?:piece|pawn|knight|bishop|rook|queen)s?\\s+(?:you(?:'ve|\\s+have)?|of\\s+yours)\\b|(?:^\\W*|[.!?]\\s+)(?:${OW})\\s+(?:(?:hung|hanging|loose|free|dropped|stray)\\s+)?(?:piece|pawn|knight|bishop|rook|queen)s?\\b|\\b(?:${NW})\\s+times\\s+(?:now|you(?:'ve|\\s+have)?)\\b|\\b(?:${NW})\\s+games\\s+running\\b|\\bnumber\\s+(?:${NW})(?![\\w-])|\\b(?:${NW})\\s+(?:(?:hung|hanging|loose|dropped|stray|gifted|free)\\s+(?:piece|pawn|knight|bishop|rook|queen)s?|(?:piece|pawn|knight|bishop|rook|queen)s?\\s+(?:you(?:'ve|\\s+have)?\\s+)?(?:(?:now|already)\\s+)?(?:left|hung|dropped|given|gifted|handed))\\b|\\b(?:${OW})\\s+game\\s+(?:running\\s+|straight\\s+)?(?:uncastled|without\\s+castling)\\b|\\b(?:${OW})\\s+(?:(?:hung|hanging|loose|free|dropped|stray)\\s+)?(?:piece|pawn|knight|bishop|rook|queen)s?\\s+(?:left|hung|dropped|given|gifted|handed)\\b`, 'i');
const THIS_GAME = /\b(?:this|tonight's|today's)\s+game\b|\btoday\b|\btonight\b/i;

// the habits a sentence speaks of: the tags its cited moves share, else its words, else the move being reacted to.
// `named`: whether the sentence itself names them (by a cited move or a word), not just by falling back
function habitsFor(text, toks, facts, live) {
  const tagsOf = (t) => {
    if (t.game) return t.game.moves.get(t.key)?.tags || [];
    if (t.inCurrent) return facts.habits.filter((h) => h.instances.some((x) => x.ago === 0 && norm(x.label) === t.key)).map((h) => h.tag);
    return [];
  };
  const cited = toks.map(tagsOf).filter((x) => x.length);
  let tags = cited.length ? cited.reduce((a, b) => a.filter((x) => b.includes(x))) : [];
  if (!tags.length && cited.length) tags = [...new Set(cited.flat())];
  if (!tags.length) tags = [...new Set(KEYWORDS.filter(([re]) => re.test(text)).flatMap(([, t]) => t))];
  let habits = facts.habits.filter((h) => tags.includes(h.tag));
  const named = habits.length > 0;
  if (!habits.length && !tags.length) habits = live.length ? facts.habits.filter((h) => live.includes(h.tag)) : facts.habits;
  return Object.assign(habits, { named });
}

// One kind of a habit named in the sentence (callbacks.js SUBTYPES): its count is the one to check, not the total.
const KIND_WORDS = {
  development_issue: [
    ['uncastled at move 10', /\bmove\s+(?:ten|10)\b|\buncastled\b|\bnot\s+(?:yet\s+)?castled\b|\bwithout\s+castling\b/i],
    ['early queen move', /\bearly\s+queen\b|\bqueen\s+(?:out\s+)?(?:early|too\s+(?:early|soon))\b|\bqueen\s+(?:sortie|excursion|adventure)s?\b/i],
    ['same piece moved again', /\bsame\s+piece\b|\bmov\w+\s+(?:it|that\s+\w+|the\s+same\s+\w+)\s+(?:again|twice)\b/i],
  ],
  king_safety_issue: [
    ['gave up castling rights', /\bcastling\s+rights\b|\bgave\s+up\s+castling\b|\bforfeit\w*\s+castling\b/i],
    ["loosened the king's pawn cover", /\bpawn\s+(?:cover|shield)\b|\bloosen\w*/i],
  ],
};
const kindOf = (tag, text) => (KIND_WORDS[tag] || []).find(([, re]) => re.test(text))?.[0] || null;
// "with the b1 knight and c1 bishop still sleeping at home": the pieces every counted instance must have had at home
function homeNamed(text) {
  if (!new RegExp(ASLEEP, 'i').test(text)) return null;
  const out = new Set();
  for (const m of text.matchAll(/\b([a-h][18])[-\s](knight|bishop)\b|\b(knight|bishop)\s+on\s+([a-h][18])\b/gi)) {
    const sq = (m[1] || m[4]).toLowerCase(), p = (m[2] || m[3]).toLowerCase();
    out.add(`${p === 'knight' ? 'N' : 'B'}${sq}`);
  }
  return out.size ? [...out] : null;
}

// moves of the player in one earlier game that put a piece of that kind on that square
const destOf = (san) => (String(san).replace(/[+#!?]/g, '').match(/([a-h][1-8])(?:=[QRBN])?$/) || [])[1] || null;
const movesTo = (g, piece, sq) => [...g.moves.values()].filter((mv) => mv.human && mv.piece === piece && destOf(mv.san) === sq);
// the clause a span is in (between commas, semicolons, colons and dashes)
function clauseOf(text, span) {
  const cut = /[,;:—–]|\s-\s/g;
  let a = 0, b = text.length, m;
  while ((m = cut.exec(text))) { if (m.index < span[0]) a = m.index + m[0].length; else if (m.index >= span[1]) { b = m.index; break; } }
  return { text: text.slice(a, b), start: a, end: b };
}

// Consume the whole description. A pair can be home AND on the back rank
// AND on two specified squares. No one condition proves any of the others.
function pairCondition(description) {
  const tests = [];
  const home = (x, sq) => x.home.some((p) => p.slice(1) === sq);
  let rest = description.trim().toLowerCase();
  while (rest) {
    rest = rest.replace(/^(?:(?:and|are|were|both|still|already|sitting|standing)\s+)+/, '');
    const at = /^on ([a-h][1-8]) and ([a-h][1-8])\b/.exec(rest);
    const rank = /^(off|on) (?:the |their )?back[ -]rank\b/.exec(rest);
    const away = /^(?:away from home|(?:away from|off) (?:their |the )?(?:starting|home) squares|developed)\b/.exec(rest);
    const here = /^(?:(?:at )?home|napping|asleep|sleeping|undeveloped|not (?:yet )?developed|on (?:their |the )?(?:starting|home) squares)\b/.exec(rest);
    if (at) tests.push((x, sq) => sq === at[1] || sq === at[2]);
    else if (rank) tests.push((x, sq) => (sq[1] === (x.color === 'w' ? '1' : '8')) === (rank[1] === 'on'));
    else if (away) tests.push((x, sq) => !home(x, sq));
    else if (here) tests.push(home);
    else return null; // unsupported condition, even after a supported one
    rest = rest.slice((at || rank || away || here)[0].length).trimStart();
  }
  return tests.length ? (x, sq) => tests.every((test) => test(x, sq)) : null;
}

// A development-tag subtotal describes graded mistakes. A count with board
// conditions, or explicitly across games, needs the moves behind every tag.
const REPEATED = /\bsame\s+(piece|knight|bishop|queen|king|rook|pawn)\b|\b(?:mov\w*|hop\w*|push\w*)\s+(?:it|(?:a|the|that|your)\s+(piece|knight|bishop|queen|king|rook|pawn))\s+(?:again|twice)\b/i;
function boardRepeats(text, facts) {
  const m = REPEATED.exec(text);
  if (!m || !facts.repeats || !/\b(?:mov\w*|hop\w*|jump\w*|push\w*|played|twice)\b/i.test(text)) return null;
  // Implicit "like this" reactions to a graded development error refer to its
  // own subtotal. An explicit board condition always overrides that subtotal.
  if (facts.liveTags?.includes('development_issue') && !/\b(?:games|bishops?|knights?|home|undeveloped|napping|asleep|sleeping|unmoved|[NB]?[bcfg][18])\b/i.test(text)) return null;
  const piece = m[1] || m[2];
  // Keep shorthand such as "Bc1 and Bf1 nap" separate from coordinates
  // belonging to a named pair, which need not be on the first or eighth rank.
  const conditions = [];
  let pairEnd = 0;
  const homeText = text.replace(/\b(bishop|knight)s\b(.*?)(?=\s+and (?:both |your |the )?(?:bishops|knights)\b|[.!?;:]|$)/gi,
    (phrase, kind, description, index) => {
      pairEnd = index + phrase.trimEnd().length;
      conditions.push([kind.toLowerCase(), pairCondition(description)]);
      return '';
    });
  const squares = [...homeText.matchAll(/\b[NB]?([a-h][18])\b/gi)].map((x) => x[1].toLowerCase());
  const wrongOwner = /\b(?:I(?:'ve| have)? (?:moved|pushed|played)|my (?:same |two |both )?(?:piece|knight|bishop|rook|queen|pawn)s?)\b/i.test(text);
  const matches = facts.repeats.turns.filter((x) => (!piece || piece.toLowerCase() === 'piece' || x.piece === piece.toLowerCase())
    && squares.every((sq) => x.home.some((p) => p.slice(1) === sq))
    && conditions.every(([kind, test]) => test && x.minors[kind].length === 2 && x.minors[kind].every((sq) => test(x, sq))));
  const opening = /\b(?:opening|early|undeveloped|napping|asleep|home)\b/i.test(text) && !/\b(?:away from|off)\b/i.test(text);
  const events = matches.filter((x) => x.repeated && (!opening || (x.ply <= 24 && x.quiet && x.home.length >= 2)));
  const unsupported = conditions.some(([, test]) => !test);
  const uncertain = (scope, total = false) => wrongOwner || unsupported || facts.repeats.gaps.some((gap) => scope(gap) && (total || !opening || gap.ply <= 24));
  return { tag: 'repeat_move', instances: events.filter((x) => !x.live), live: events.some((x) => x.live),
    liveOne: events.find((x) => x.live), matches, uncertain, pairEnd };
}

// "Moved the same knight four times" includes its first move. "The third
// time you moved the same knight twice" counts repeat events instead.
function individualCount(text, facts, repeats, claims) {
  if (!repeats || claims.length && !claims.every((c) => c.times)) return null;
  const total = new RegExp('\\b(?:moved|played|pushed) (?:the |your )?same (?:piece|knight|bishop|rook|queen|king|pawn) (twice|thrice|(' + NW + ') times)\\b', 'i').exec(text);
  if (!total) return null;
  const refs = [...text.matchAll(REF_RE)].map((m) => resolveRef(m[0], facts, text)).filter(Boolean);
  const scope = (x) => refs.length ? refs.some((r) => r.current ? x.ago === 0 : r.games.some((g) => g.id === x.gameId)) : x.ago === 0;
  const byPiece = new Map();
  for (const x of repeats.matches.filter(scope)) {
    const key = x.gameId + ':' + x.id;
    byPiece.set(key, (byPiece.get(key) || 0) + 1);
  }
  const n = total[2] ? numOf(total[2]) : /^twice$/i.test(total[1]) ? 2 : 3;
  const ok = !repeats.uncertain(scope, true) && n <= COUNT_CAP && [...byPiece.values()].includes(n);
  const end = Math.max(total.index + total[0].length, repeats.pairEnd);
  return [{ token: text.slice(total.index, end), ok, via: ok ? 'count of moves by one piece' : null, span: [total.index, end], kind: 'count' }];
}

// Read the complete move list before crediting a count. "I also played"
// has an explicit actor, while "the h4 shuffle" recalls the player's move.
// Unsupported actors, negations and qualifiers cannot become positive facts.
export const ALL_GAMES = new RegExp(`\\ball (?:of )?(?:(?:our|the|your) )?(${NW}) (?:of (?:our|the|your) )?(?:(?:previous|prior|past|completed|earlier) )?games\\b`, 'gi');
const MOVE_TIME = new RegExp(`^(on|at|by) move (${NW})$`, 'i');
const PLAYED = /^(I|you) (?:(?:also|both|then|always|each|again) )*(played|pushed|tried|opened with|started with|went for)$/i;

function playedMoves(body, games) {
  const moves = [...body.matchAll(SAN_RE)];
  const previous = new Map();
  let human, end = 0, ordered = false;
  return moves.length > 0 && moves.every((m, i) => {
    const lead = body.slice(end, m.index).trim();
    const actor = PLAYED.exec(lead);
    const next = moves[i + 1]?.index ?? body.length;
    const between = body.slice(m.index + m[0].length, next);
    const join = i + 1 < moves.length && /(?:,\s*(?:and\s+)?|\s+(?:and|then)\s+)/i.exec(between);
    if (i + 1 < moves.length && !join) return false;
    const tail = between.slice(0, join ? join.index : undefined).trim();
    end = join ? m.index + m[0].length + join.index + join[0].length : next;
    if (actor) human = /^you$/i.test(actor[1]);
    else if (!i && /^(?:(?:that's|that is|it's) )?(?:the|your|my)$/i.test(lead)
      && /^(?:shuffle|push|move|lunge|opening|advance)$/i.test(tail)) human = !/my$/i.test(lead);
    else if (lead || human == null) return false;
    const timing = MOVE_TIME.exec(tail);
    if (tail && !timing && !/^(?:shuffle|push|move|lunge|opening|advance)$/i.test(tail)) return false;
    const numbered = /^\d+\./.test(m[0]);
    const afterPrevious = ordered || /\bthen\b/i.test(lead);
    ordered = !!join && /\bthen\b/i.test(join[0]);
    return games.every((g) => [...g.moves.values()].some((mv) => {
      if (afterPrevious && !(mv.ply > previous.get(g))) return false;
      if (norm(mv.san) !== norm(m[1]) || (numbered && norm(mv.label) !== norm(m[0]).replace(/ /g, ''))) return false;
      const n = parseInt(mv.label, 10);
      if (actor && /^(?:opened|started)/i.test(actor[2]) && n !== 1) return false;
      if (timing && (/^by$/i.test(timing[1]) ? n > numOf(timing[2]) : n !== numOf(timing[2]))) return false;
      if (g.live) {
        if (!['w', 'b'].includes(mv.color) || !['w', 'b'].includes(g.humanColor) || (mv.color === g.humanColor) !== human) return false;
      } else if (!verifiedMove(g, mv, human)) return false;
      previous.set(g, mv.ply);
      return true;
    }));
  });
}

// Split only at a change of game. A conjunction alone may still introduce
// another move governed by the same historical count.
function allGamesMoves(text, facts, history) {
  if (!text.match(ALL_GAMES)) return [];
  const now = /\b(?:(?:in )?this game|today|tonight)\b/i;
  const boundary = /(?:[,;]\s*(?:(?:but|and|while|whereas|yet|then)\s+)?|\s+(?:and|but|while|whereas|yet|then)\s+)/gi;
  for (const m of text.matchAll(boundary)) {
    const left = text.slice(0, m.index), right = text.slice(m.index + m[0].length);
    const currentFirst = now.test(left) && !left.match(ALL_GAMES) && !!right.match(ALL_GAMES);
    const currentLast = left.match(ALL_GAMES) && now.test(right)
      && !right.slice(0, right.search(now)).match(/\b(?:and|but|while|whereas|yet|then)\b|[,;]/i);
    if (!currentFirst && !currentLast) continue;
    const current = currentFirst ? left : right;
    const body = current.replace(now, '').replace(/^[,\s]+|[.!?,\s]+$/g, '');
    if (!current.match(SAN_RE) || !/\b(?:played|pushed|tried|opened|started|went for)\b/i.test(body)) continue;
    const start = currentFirst ? 0 : text.length - right.length;
    const token = current.replace(/[.!?]+$/, '');
    const offset = currentFirst ? text.length - right.length : 0;
    const counts = historicalMoves(currentFirst ? right : left, facts)
      .map((c) => ({ ...c, span: c.span.map((n) => n + offset) }));
    const ok = playedMoves(body, [{ live: true, moves: history, humanColor: facts.current?.humanColor }]);
    return [...counts, { token, span: [start, start + token.length], ok, via: ok ? 'game record' : null, kind: 'move' }];
  }
  return historicalMoves(text, facts);
}

function historicalMoves(text, facts) {
  const checks = [];
  const games = facts.games.filter((g) => g.rec.status === 'over');
  const known = completeHistory(facts);
  let from = 0;
  for (const count of text.matchAll(ALL_GAMES)) {
    const n = numOf(count[1]);
    const end = count.index + count[0].length;
    const leading = text.slice(from, count.index).replace(/^\s*(?:and |but |in )?/i, '');
    const start = count.index - leading.length;
    const prefix = !leading.trim();
    const rest = text.slice(end).split(/[;.!?](?=\s|$)/)[0];
    const timing = new RegExp(`^\\s+(?:on|at|by) move ${NW}`, 'i').exec(rest);
    const more = !/\b(?:castling|castled|uncastled)\b/i.test(leading) && /^(?:,\s*|\s+(?:and|then)\s+)/i.test(rest.slice(timing?.[0].length || 0)) && rest.match(SAN_RE) && !rest.match(ALL_GAMES);
    const suffix = prefix ? '' : more ? rest : timing?.[0] || '';
    const body = prefix ? text.slice(end).replace(/^[,\s]+/, '').split(/[;.!?](?=\s|$)/)[0]
      : leading.replace(/\s+(?:from|in|across)\s*$/i, '') + suffix;
    from = end + suffix.length;
    if (!body.match(SAN_RE) || !/\b(?:play(?:ed)?|push(?:ed)?|tried|opened|started|went for|shuffle|move|lunge|opening|advance)\b/i.test(body)) continue;
    const span = [start, prefix ? text.indexOf(body, end) + body.length : from];
    const ok = known && n > 0 && n <= COUNT_CAP && games.length === n && playedMoves(body, games);
    checks.push({ token: text.slice(...span), span, ok, via: ok ? 'count from the earlier games' : null, kind: 'count' });
  }
  return checks;
}

function countChecks(text, toks, facts, live, history) {
  const moves = allGamesMoves(text, facts, history);
  const trip = /\b(you|I) moved (?:a|the same) (knight|bishop|rook|queen) (twice|thrice) with (\d+\.+[KQRBN]\w+)/i.exec(text);
  if (trip) {
    const games = namedGames(facts, text, text);
    if (games) {
      const ok = games.every(g => {
        const move = g.moves.get(trip[4]);
        const human = /^you$/i.test(trip[1]);
        const played = verifiedGame(g);
        if (!played || !move || move.human !== human || move.piece !== trip[2].toLowerCase()) return false;
        return tripNumber(played, move.ply) === numOf(trip[3]);
      });
      moves.push({ token: trip[0], span: [trip.index, trip.index + trip[0].length], ok, via: ok ? 'earlier game record' : null, kind: 'count' });
    }
  }
  const claims = countClaims(text).filter((c) => !(c.every || trip && c.times) || !moves.some((m) => c.span[0] >= m.span[0] && c.span[1] <= m.span[1]));
  return [...moves, ...habitCountChecks(text, toks, facts, live, claims)];
}

function habitCountChecks(text, toks, facts, live, claims) {
  const repeats = boardRepeats(text, facts);
  const individual = individualCount(text, facts, repeats, claims);
  if (individual) return individual;
  if (!claims.length) return [];
  const maybe = !aboutEarlier(text, toks) && !THIS_GAME.test(text);
  // a count above five is withheld wherever it stands (#77, #78: "That's the twelfth piece left en prise" got no check)
  const anyOver = claims.some((c) => [c.n, c.streak, c.games].some((x) => x != null && x > COUNT_CAP));
  if (!repeats && maybe && !MAYBE_EARLIER.test(text) && !anyOver) return [];
  const habits = repeats ? Object.assign([repeats], { named: true }) : habitsFor(text, toks, facts, live);
  // "the ninth time you've reached move ten uncastled": counted from the moves (callbacks.js uncastled), not the
  // development tag's kind, which also needs two minor pieces at home (Arbiter 8409103)
  const unc = facts.uncastled && kindOf('development_issue', text) === 'uncastled at move 10' ? facts.uncastled : null;
  // a count of this game only ("the second time today"): no earlier game named
  const onlyThisGame = THIS_GAME.test(text) && !toks.some((t) => t.game || (t.where && !t.where.current)) && ![...text.matchAll(REF_RE)].some((m) => !/\b(?:this|today|tonight)/i.test(m[0]))
    && !/\bgames\b/i.test(text);
  // "twice before" / "already twice": a count of the instances before the move being reacted to
  const beforeNear = (c) => /^\W*(?:[\w']+\s+){0,2}?(?:before|previously)\b/i.test(text.slice(c.span[1]))
    || /\b(?:already|previously)\s+(?:[\w']+\s+){0,2}$/i.test(text.slice(0, c.span[0]));
  // "6.Ba6 has now handed me a bishop twice": how often that very move was played with the habit
  const sameMove = (n) => toks.some((t) => facts.habits.some((h) => h.instances.filter((x) => norm(x.label) === t.key).length === n));
  const out = [];
  for (const c of claims) {
    const piece = c.noun && !new RegExp(`^(?:piece|pieces|times|blunders|mistakes|hanging|${GIFTS})`, 'i').test(c.noun) ? c.noun.toLowerCase().replace(/s$/, '').replace(/^minor piece$/, '') : null;
    // "the eleventh time this development habit has shown up": the whole habit, whatever else the sentence says
    const cl = clauseOf(text, c.span);
    const whole = /\b(?:habit|pattern|problem|tendency)\b/i.test(cl.text);
    const home = whole || repeats ? null : homeNamed(text);
    // the instances of habit h this claim counts, and whether the move being reacted to is one of them
    const counted = (h0) => {
      const h = unc && !whole && h0.tag === 'development_issue' ? unc : h0;
      const kind = whole || h === unc ? null : kindOf(h.tag, text);
      const keep = (x, subtypes) => (!piece || (x.pieces || [x.piece]).includes(piece)) && (!kind || subtypes.includes(kind))
        && (!home || (x.home && home.every((p) => x.home.includes(p))));
      const inst = h.instances.filter((x) => keep(x, [x.subtype]) && (!c.moveNo || parseInt(x.label, 10) === c.moveNo) && (!onlyThisGame || x.ago === 0));
      const liveOne = h.live && h.liveOne && keep(h.liveOne, h.liveOne.subtypes) && (!c.moveNo || facts.liveMoveNo === c.moveNo) ? 1 : 0;
      // "the ninth pawn", "four bishops", "piece number 31" count hanging pieces, a piece left en prise over several
      // moves without moving once; "the ninth time" counts the moves (Gambit's ruling on #67)
      const byPiece = c.noun && !new RegExp(`^(?:times|blunders|mistakes|${GIFTS})$`, 'i').test(c.noun) && ['hung_piece', 'dropped_pawn'].includes(h.tag);
      const distinct = byPiece ? distinctPieces([...inst, ...(liveOne ? [h.liveOne] : [])].sort((a, b) => a.ago === b.ago ? a.ply - b.ply : b.ago - a.ago), piece) : null;
      // a game whose position at move ten is not on record (an earlier game's untagged move) may or may not have had
      // the pieces named at home
      const unknown = h === unc && home ? h.instances.filter((x) => x.home == null && (!onlyThisGame || x.ago === 0)).length : 0;
      return { inst, liveOne, unknown, distinct: distinct && (piece ? distinct.pieces : distinct.first) };
    };
    let ok = false, via = 'count from the earlier games';
    // "twice last game, 4.Bh6 and 8.Bh6": a count in one earlier game named in the same clause
    const refs = c.times || c.n != null ? [...cl.text.matchAll(REF_RE)].map((m) => resolveRef(m[0], facts, text)).filter(Boolean) : [];
    const oneGame = !c.every && !c.streak && !c.ord && !c.time && c.games == null && refs.length === 1 && !refs[0].current && refs[0].games.length === 1 ? refs[0].games[0] : null;
    if (oneGame && repeats) {
      ok = repeats.instances.filter((x) => x.gameId === oneGame.id).length === c.n;
    } else if (oneGame) {
      // a piece sent to one square ("your bishop hopped to h6 twice", or the moves named: "4.Bh6 and 8.Bh6"): how often
      // that game had a move of it there; else how often the habit came up in that game
      const pairs = [];
      for (const m of cl.text.matchAll(/\b(king|queen|rook|bishop|knight|pawn)s?\b(?:\s+[\w']+){0,4}?\s+(?:to|on|onto|at)\s+([a-h][1-8])\b/gi)) pairs.push([m[1].toLowerCase(), m[2]]);
      const cited = toks.filter((x) => x.game === oneGame).map((t) => [pieceOf(t.san), destOf(t.san)]);
      // cited moves count as one square only when they all went to it ("4.Bh6 and 8.Bh6", not "6.Bh6 and 14.Bf5")
      if (!pairs.length && cited.length && cited.every(([p, sq]) => p === cited[0][0] && sq === cited[0][1])) pairs.push(cited[0]);
      const sameSq = pairs.filter(([p, sq]) => p && sq);
      // "you parked a bishop en prise twice": the habit's instances in that game, of the one piece the clause names
      const named = [...new Set([...cl.text.matchAll(/\b(king|queen|rook|bishop|knight|pawn)s?\b/gi)].map((x) => x[1].toLowerCase()))];
      const ofPiece = (x) => named.length !== 1 || (x.pieces || [x.piece]).includes(named[0]);
      const counts = sameSq.length ? sameSq.map(([p, sq]) => movesTo(oneGame, p, sq).length) : habits.map((h) => counted(h).inst.filter((x) => x.gameId === oneGame.id && ofPiece(x)).length);
      ok = counts.includes(c.n);
      via = `count in game ${oneGame.num}`;
    } else if (c.top) {
      // the piece named is counted at least as often as any other
      ok = habits.some((h) => {
        const by = {};
        for (const x of h.instances) for (const p of x.pieces || [x.piece]) by[p] = (by[p] || 0) + 1;
        if (h.live && h.liveOne) for (const p of h.liveOne.pieces || [h.liveOne.piece]) by[p] = (by[p] || 0) + 1;
        const max = Math.max(0, ...Object.values(by));
        return max > 0 && by[c.top] === max;
      });
      via = 'most common piece, from the earlier games';
    } else if (c.streak) {
      // games in a row with the habit, up to this one (when it has an instance) or up to the last game
      ok = habits.some((h) => {
        const { inst, liveOne } = counted(h);
        const has = new Set(inst.map((x) => x.gameId));
        const run = (list) => { let k = 0; for (const g of list) { if (!has.has(g.id)) break; k++; } return k; };
        const before = run(facts.games);
        const withCur = liveOne || inst.some((x) => x.ago === 0) ? before + 1 : null;
        return c.streak === withCur || (withCur == null && c.streak === before);
      });
    } else {
      // "move ten uncastled" is counted from the moves only, not also against other habits the words name
      const pool = !repeats && unc && !whole ? [{ tag: 'development_issue', instances: [] }] : habits;
      // "That's the fifth time ..." in the reaction to a move says the move is one of them: it must be (#77, 12.Nd5
      // nets one pawn, not a hung piece, so it is not "the fifth time" whatever the count before it)
      const nowClaim = c.time && !!facts.liveSan && /\b(?:that's|that\s+is|this\s+is|that\s+makes\s+it|this\s+makes\s+it)\s+(?:the\s+)?$/i.test(text.slice(0, c.span[0]));
      const okOn = (onlyCur) => pool.some((h) => {
        const r = counted(h);
        if (nowClaim && !r.liveOne && !beforeNear(c)) return false;
        const inst = onlyCur ? r.inst.filter((x) => x.ago === 0) : r.inst, liveOne = r.liveOne;
        const total = r.distinct != null && !onlyCur ? r.distinct : inst.length + liveOne;
        const games = new Set(inst.map((x) => x.gameId)).size + (liveOne && !inst.some((x) => x.ago === 0) ? 1 : 0);
        if (c.every) {
          const all = facts.games.length + (liveOne || inst.some((x) => x.ago === 0) ? 1 : 0);
          return games >= 2 && games === all && (c.games == null || c.games === all);
        }
        if (c.gamesOnly) return c.games === games;
        const nOk = c.n === total || (liveOne && beforeNear(c) && c.n === total - 1) || (!onlyCur && r.unknown && c.n > total && c.n <= total + r.unknown);
        return nOk && (c.games == null || c.games === games);
      });
      ok = okOn(false) || (!repeats && maybe && okOn(true));
    }
    let okMove = !repeats && !ok && !oneGame && !piece && !c.every && !c.streak && !c.ord && !c.top && c.games == null && sameMove(c.n);
    // no exact running count above five, whatever the record says (Gambit's decision on #77): one wrong tag would
    // make every count after it wrong
    const over = [c.n, c.streak, c.games].some((x) => x != null && x > COUNT_CAP);
    const scope = (x) => oneGame ? x.gameId === oneGame.id : !onlyThisGame || x.ago === 0;
    if (over || repeats?.uncertain(scope)) { ok = false; okMove = false; }
    // an ordinal with no habit named by the sentence ("the third time you've attacked my queen") is not a callback
    // (one above five about earlier games is still a running count: "the ninth time across our games")
    if (!ok && !okMove && (c.time || c.ord) && !habits.named && !toks.some((t) => t.game) && !(over && aboutEarlier(text, toks))) continue;
    out.push({ token: c.token, ok: ok || okMove, via: ok ? via : okMove ? 'count of the move named, from the earlier games' : null, span: c.span, kind: 'count', ...(over ? { why: `an exact count above ${COUNT_CAP}` } : {}) });
  }
  return out;
}

// ---- the board in an earlier game: "your knights were still asleep" at the move cited ----
const HOME = { w: { n: ['b1', 'g1'], b: ['c1', 'f1'] }, b: { n: ['b8', 'g8'], b: ['c8', 'f8'] } };
const ASLEEP = '(?:asleep|sleeping|in\\s+bed|at\\s+home|undeveloped|unmoved|in\\s+the\\s+stable|on\\s+(?:their|its|the)\\s+(?:starting|home|original)\\s+squares?|(?:had|has|have)(?:\\s+not|n\'t)\\s+moved|not\\s+(?:yet\\s+)?developed)';
function developmentChecks(text, toks, facts, history) {
  const out = [];
  const res = [
    new RegExp(`\\b(?:(my|your|his|their)\\s+)?(knights?|bishops?|minor\\s+pieces)\\b(?:\\s+[\\w']+){0,3}?\\s+(?:still\\s+)?${ASLEEP}`, 'gi'),
    new RegExp(`\\b(?:(my|your|his|their)\\s+)?(?:undeveloped|sleeping|unmoved)\\s+(knights?|bishops?|minor\\s+pieces)\\b`, 'gi'),
  ];
  for (const re of res) for (const m of text.matchAll(re)) {
    const cited = toks.filter((t) => t.game && t.game.moves.get(t.key)?.fenBefore
      && !/[.!?]\s+[A-Z]/.test(text.slice(Math.min(t.end, m.index), Math.max(t.start, m.index))));
    if (!cited.length) continue;
    const at = m.index;
    const tk = cited.reduce((a, b) => (Math.abs(b.start - at) < Math.abs(a.start - at) ? b : a));
    const g = tk.game;
    const color = m[1]?.toLowerCase() === 'my' ? (g.humanColor === 'w' ? 'b' : 'w') : g.humanColor;
    if (!color) continue;
    const square = /\bon ([a-h][1-8])\b/.exec(m[0])?.[1];
    // A comparison introduced after a present-tense observation dates
    // the example, not the piece that is still at home on this board.
    if (square && /\bis still\b/i.test(m[0]) && /, (?:the )?same .* as $/i.test(text.slice(at + m[0].length, tk.start))) {
      const side = m[1]?.toLowerCase() === 'my' ? facts.current?.aiColor : facts.current?.humanColor;
      const piece = boardOf(history.at(-1)?.fenAfter || '')[square];
      const ok = !!piece && piece.color === side && HOME[side]?.[piece.type]?.includes(square) &&
        pieceOf(piece.type.toUpperCase()) === m[2] && history.every(h => h.uci && !h.uci.startsWith(square));
      out.push({ token: m[0], span: [at, at + m[0].length], ok: !!ok, kind: 'development', via: ok ? 'history' : null });
      continue;
    }
    const board = boardOf(g.moves.get(tk.key).fenBefore);
    const kind = m[2].toLowerCase();
    const types = /minor/.test(kind) ? ['n', 'b'] : [kind[0] === 'k' ? 'n' : 'b'];
    const plural = /s$/.test(kind);
    const own = Object.entries(board).filter(([, p]) => p.color === color && types.includes(p.type));
    const home = own.filter(([sq, p]) => HOME[color][p.type].includes(sq));
    const ok = own.length > 0 && (!square || home.some(([sq]) => sq === square)) && (plural ? home.length === own.length : home.length > 0);
    out.push({ token: `${m[0]} … ${tk.raw}`, ok, via: ok ? `position before ${tk.raw} in game ${g.num}` : null, span: [Math.min(at, tk.start), Math.max(at + m[0].length, tk.end)], kind: 'earlier position' });
  }
  return out;
}

// ---- what could take it: "every one of them left where a pawn of mine could bite it", "both eaten by a pawn" ----
// Checked on the position after each earlier move named (or, for "every one of them" / "both", each instance of the
// habit counted, of the piece named): a pawn of the other side must attack the square, and for "eaten by a pawn" the
// original piece must actually fall to a pawn there. Run on 6e4d1d3: 6.Bh4 was taken by a bishop, with no pawn on it.
const PAWN_CAN = /\b(?:a|my|one\s+of\s+my|the|an?|your)\s+(?:[a-h]-)?pawns?(?:\s+of\s+(?:mine|yours))?\s+(?:can|could|would|will|was\s+able\s+to)\s+(?:just\s+|simply\s+|happily\s+)?(?:eat|take|bite|grab|capture|munch|snap|nab|hit)\b/i;
const PAWN_ATE = /\b(?:eaten|taken|bitten|grabbed|captured|swallowed|munched)\s+by\s+(?:a|my|the|one\s+of\s+my)?\s*(?:[a-h]-)?pawns?\b/i;
const ALL_OF = new RegExp(`\\b(?:every\\s+(?:single\\s+)?one|all\\s+of\\s+them|each\\s+of\\s+them|each\\s+one|both|all\\s+${NW})\\b`, 'i');
function afterMove(fen, san) {
  try { const c = new Chess(fen); const mv = c.move(san); return { c, to: mv.to, opp: mv.color === 'w' ? 'b' : 'w' }; } catch { return null; }
}
function pawnTakerChecks(text, toks, facts, live) {
  const can = PAWN_CAN.exec(text), ate = PAWN_ATE.exec(text);
  if (!can && !ate) return [];
  let inst = [];
  if (ALL_OF.test(text) && aboutEarlier(text, toks)) {
    const piece = (text.match(/\b(king|queen|rook|bishop|knight)s\b/i) || [])[1]?.toLowerCase();
    inst = habitsFor(text, toks, facts, live).filter((h) => ['hung_piece', 'dropped_pawn'].includes(h.tag))
      .flatMap((h) => h.instances).filter((x) => !piece || x.piece === piece);
  } else {
    for (const t of toks.filter((x) => x.game)) {
      const mv = t.game.moves.get(t.key);
      if (mv?.human) inst.push({ ...mv, gameId: t.game.id });
    }
  }
  if (!inst.length) return [];
  const out = [];
  for (const [m, eaten] of [[can, false], [ate, true]]) {
    if (!m) continue;
    const bad = inst.filter((x) => {
      const a = x.fenBefore && afterMove(x.fenBefore, x.san);
      if (!a) return true;
      if (eaten) {
        const game = facts.games.find((g) => g.id === x.gameId);
        const outcome = game ? hangingOutcome([...game.moves.values()], x.ply, a.to) : x.outcomes?.[x.squares.indexOf(a.to)];
        return !outcome?.capture || (game && !verifiedMove(game, outcome.capture, false)?.captured) || pieceOf(outcome.capture.san) !== 'pawn';
      }
      return !a.c.attackers(a.to, a.opp).some((sq) => a.c.get(sq)?.type === 'p');
    });
    out.push({ token: m[0], ok: !bad.length, via: bad.length ? null : `position after ${inst.map((x) => x.label).join(', ')}`, span: [m.index, m.index + m[0].length], kind: 'earlier position' });
  }
  return out;
}

// ---- which piece: "a quiet queen shuffle like 26.a3 and 20.Rac1" ----
const MOVE_WORDS = '(?:quiet\\s+|aimless\\s+|little\\s+|pointless\\s+|early\\s+|another\\s+)*(?:moves?|shuffles?|sorties?|trips?|retreats?|lifts?|jumps?|hops?|excursions?|walks?|wander(?:ing)?s?|adventures?|outings?|raids?|swings?|mano?euvres?|maneuvers?|journeys?|pushe?s?|advances?|steps?)?';
function pieceChecks(text) {
  const out = [];
  const re = new RegExp(`\\b(king|queen|rook|bishop|knight|pawn)s?\\s+${MOVE_WORDS}\\s*(?:,\\s*)?(?:just\\s+)?(?:like|such\\s+as|same\\s+as|as\\s+with)\\s+`, 'gi');
  for (const m of text.matchAll(re)) {
    const from = m.index + m[0].length;
    const seg = text.slice(from).split(/[;:!?—–(]|\.(?=\s|$)/)[0];
    for (const t of seg.matchAll(SAN_RE)) {
      if (!/\d+\./.test(t[0])) continue;
      const san = norm(t[1]);
      const p = pieceOf(san);
      const want = m[1].toLowerCase();
      const ok = p === want || (want === 'rook' && /^O-O/.test(san));
      out.push({ token: `${m[1]} … ${t[0].trim()}`, ok, via: ok ? 'piece of the move named' : null, span: [m.index, from + t.index + t[0].length], kind: 'which piece' });
    }
  }
  return out;
}

// ---- repeats: "Ba6 again, really?", "the exact move from three games ago", "the same a6 square you donated last game" ----
// The player's move just played (or a numbered move of theirs) said to be played "again": it must be on record from an
// earlier game, or earlier in this one. A question still takes the repeat for granted, so it is checked too.
function againChecks(text, facts, history) {
  const out = [];
  for (const m of text.matchAll(new RegExp(`(${SAN_RE.source})\\s+again\\b`, 'g'))) {
    const raw = m[1].trim();
    const num = raw.match(/^(\d+)\.(\.\.)?\s?/);
    const san = norm(raw.replace(/^\d+\.(\.\.)?\s?/, ''));
    if (!/^(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?|O-O(?:-O)?)$/.test(san)) continue;
    // only the player's own move: the one just played, or a numbered move of their colour
    const mine = num ? (num[2] ? 'b' : 'w') === (facts.current?.humanColor || (facts.current && facts.games[0]?.humanColor)) : !!facts.liveSan && norm(facts.liveSan) === san;
    if (!mine) continue;
    const earlier = facts.games.some((g) => [...g.moves.values()].some((mv) => mv.human && norm(mv.san) === san && (!num || norm(mv.label) === `${num[1]}${num[2] ? '...' : '.'}${san}`)));
    const color = facts.current?.humanColor;
    const thisGame = history.filter((h) => h.color === color).slice(0, -1).some((h) => h.san === san && (!num || h.num === Number(num[1])));
    const ok = earlier || thisGame;
    const at = m.index + m[0].indexOf(m[1]);
    out.push({ token: m[0].trim(), ok, via: ok ? (earlier ? 'played in an earlier game' : 'played earlier this game') : null, span: [at, m.index + m[0].length], kind: 'which game' });
  }
  return out;
}
// "the exact move from three games ago": the move just played is on record in the game named
function sameMoveChecks(text, facts) {
  const out = [];
  if (!facts.liveLabel || !facts.liveSan) return out;
  // "10.Ke2 is the exact move you played in this spot last game": also with a few words before the game named
  for (const m of text.matchAll(new RegExp(`\\b(?:the\\s+)?(?:exact|same|identical)\\s+(?:same\\s+)?move\\s+(?:as|from|you\\s+played)(?:\\s+(?!(?:last|previous|prior|game|two|three|four|five)\\b)[\\w']+){0,4}?\\s+((?:${REF_RE.source}))`, 'gi'))) {
    const where = resolveRef(m[1], facts, text);
    if (!where || where.current) continue;
    const key = `${parseInt(facts.liveLabel, 10)}${/^\d+\.\.\./.test(facts.liveLabel) ? '...' : '.'}${norm(facts.liveSan)}`;
    const ok = where.games.some((g) => g.moves.has(key));
    out.push({ token: m[0], ok, via: ok ? `earlier game record (${key})` : null, span: [m.index, m.index + m[0].length], kind: 'which game' });
  }
  return out;
}
// "the same a6 square you donated last game", "a bishop on h6 again, the same square as last game": a move of the
// player's in that game landed on that square
function sameSquareChecks(text, facts) {
  const out = [];
  for (const m of text.matchAll(/\b(?:the\s+)?(?:same|exact|very)\s+(?:same\s+)?(?:([a-h][1-8])\s+)?square\b/gi)) {
    const cl = clauseOf(text, [m.index, m.index + m[0].length]);
    const after = text.slice(m.index + m[0].length, cl.end);
    const ref = [...after.matchAll(REF_RE)][0];
    if (!ref || /^\s*(?:[\w']+\s+){5,}/.test(after.slice(0, ref.index))) continue;
    const where = resolveRef(ref[0], facts, text);
    if (!where || where.current) continue;
    // the square: named here, else where the move just played landed, else the last square named before it
    const sq = m[1]?.toLowerCase() || (facts.liveSan && destOf(facts.liveSan)) || [...text.slice(0, m.index).matchAll(/\b([a-h][1-8])\b/g)].at(-1)?.[1];
    if (!sq) continue;
    const ok = where.games.some((g) => [...g.moves.values()].some((mv) => mv.human && destOf(mv.san) === sq));
    const end = m.index + m[0].length + ref.index + ref[0].length;
    out.push({ token: `${m[0]} … ${ref[0]}`, ok, via: ok ? 'earlier game record' : null, span: [m.index, end], kind: 'which game' });
  }
  return out;
}
// A turn inside a live option belongs to that option, even when
// "pawn move on move 9" also resembles an earlier-game comparison.
function liveTurn(present, match) {
  if (!present) return false;
  for (const { legalHere, end, predicate, predicates } of present.values()) {
    if (legalHere && (predicates || [predicate]).some(p => (p?.turns?.length || p?.rank?.constraints.some(c => c.kind === 'move')) &&
        end + (p.offset || 0) <= match.index && match.index + match[0].length <= end + p.length)) return true;
  }
  return false;
}

const exampleBoundary = new RegExp(String.raw`(?:, |\b(?:and|then) )(?=(?:one|another|(?:the )?(?:other|${OW})) )`, 'i');
const datedReply = new RegExp(String.raw`\b(?:with|by playing|stopped by|parried by|defused by) (?:your )?${SAN_RE.source} $`);

// "your bishop strolled to c7 on move 11" (last game), "hopped to h6 twice, once on move four": a move of the player's
// with that number in the earlier game, of the piece and to the square named before it in the sentence
function moveNumberChecks(text, facts, outcomes, present, history, dated) {
  const out = [];
  if (THIS_GAME.test(text)) return out;
  const refs = [...text.matchAll(REF_RE)].map((m) => ({ m, w: resolveRef(m[0], facts, text) })).filter((r) => r.w && !r.w.current);
  if (!refs.length) return out;
  for (const m of text.matchAll(new RegExp(`\\b(?:on|at|by)\\s+move\\s+(${NW})\\b`, 'gi'))) {
    if (/game playing it\s*$/i.test(text.slice(0, m.index))) continue;
    if (liveTurn(present, m)) continue;
    // A capture's move number refers to the capture, not the player's arrival.
    if (outcomes.some((c) => c.span[0] <= m.index && c.span[1] >= m.index + m[0].length)) continue;
    if (dated.has(m.index)) {
      const ok = dated.get(m.index);
      out.push({ token: m[0], ok, via: ok ? 'earlier game record' : null,
        span: [m.index, m.index + m[0].length], kind: 'earlier position' });
      continue;
    }
    const n = numOf(m[1]);
    const before = text.slice(0, m.index);
    const lead = /^([a-h][1-8]) $/.exec(before);
    if (lead && /^, (?:like|as with) your \d+\./i.test(text.slice(m.index + m[0].length))) {
      const side = facts.current?.humanColor;
      const move = history[2 * n - (side === 'w' ? 2 : 1)];
      const ok = move?.color === side && move?.san === lead[1];
      out.push({ token: m[0], span: [m.index, m.index + m[0].length], kind: 'move number', ok,
        via: ok ? 'history' : null });
      continue;
    }
    // the piece and the square of this clause or the one before it
    const from = Math.max(0, before.search(/[^,;:]*[,;:][^,;:]*$/));
    // A new example resets the move reference, even when a verb
    // separates its ordinal and date. Prefer the local reply's SAN
    // (including a piece prefix) over any preceding bare square.
    const defenses = /\bthreats?\b/i.test(before);
    const near = defenses ? before.slice(from).split(/\b(?:and|but|then|while) (?:you|I)\b/i).at(-1)
      .split(exampleBoundary).at(-1) : before.slice(from);
    const reply = defenses && datedReply.exec(near)?.[1];
    const piece = reply ? pieceOf(reply) :
      [...near.matchAll(/\b(king|queen|rook|bishop|knight|pawn)s?\b/gi)].at(-1)?.[1]?.toLowerCase() || null;
    const sq = reply ? destOf(reply) : [...near.matchAll(/\b([a-h][1-8])\b/g)].at(-1)?.[1] || null;
    if (!piece && !sq) continue;
    if (/\b(?:my|I)\b/.test(near.slice(-40)) && !/\byour\b/i.test(near)) continue; // Voss's own move: compact records may not have it
    const cl = clauseOf(text, [m.index, m.index + m[0].length]);
    const ref = refs.find((r) => r.m.index >= cl.start && r.m.index < cl.end) || refs.filter((r) => r.m.index < m.index).at(-1) || refs[0];
    const ok = ref.w.games.some((g) => [...g.moves.values()].some((mv) => mv.human && parseInt(mv.label, 10) === n
      && (!reply || norm(mv.san) === norm(reply))
      && (!piece || pieceOf(norm(mv.san)) === piece) && (!sq || destOf(mv.san) === sq)));
    out.push({ token: m[0], ok, via: ok ? 'earlier game record' : null, span: [m.index, m.index + m[0].length], kind: 'earlier position' });
  }
  return out;
}
// "Game fifteen, and I'm still black.": the number of this game or of an earlier one
function gameNumberChecks(text, facts) {
  if (/^game \w+ and game \w+ called\b/i.test(text)) return [];
  // "Game fifteen, and ...", "Round two:": the opener names this game ("Game three's 6.Ba6" names an earlier one)
  const m = text.match(new RegExp(`^\\s*(?:game|round)\\s+(${NW})(?=\\s*(?:[,:;.!—–]|and\\b))`, 'i'));
  const label = m || new RegExp('(?:^|,\\s*)(?:game|round) (' + NW + ')(?=[.!]?$)', 'i').exec(text);
  if (!label || !facts.current?.num) return [];
  // A fronted game number dates a past predicate, not the live game.
  const past = /^, (?:it was )?(?:my|your) (?:bishop|knight|queen|rook) (?:sat|was|stood|on)\b/i.test(text.slice(label[0].length));
  const ok = past ? facts.games.filter(g => g.num === numOf(label[1])).length === 1 : numOf(label[1]) === facts.current.num;
  const token = label[0].replace(/^,?\s*/, '');
  const end = label.index + label[0].length;
  return [{ token, ok, via: ok ? (past ? 'earlier game record' : 'number of this game') : null, span: [end - token.length, end], kind: 'which game' }];
}

// ---- any count above five (#84, N2): "Nine games uncastled", "in ten of our eleven games", "in seven straight games",
// "Number seventeen" were shown with no check because no count form read them. Whatever the form, a number above five
// that counts games, times or a numbered instance is withheld (Gambit's rule on #77); a game named by its number ("game
// eleven", "six games ago") and move numbers are not counts.
const OVER_RES = [
  new RegExp(`\\b(${NW})\\s+(?:(?:straight|consecutive|different|separate|whole|full|more|of\\s+(?:(?:our|your|the|these|those|my|all)\\s+)?(${NW})|of\\s+(?:our|your|the|these|those|my|all)|out\\s+of\\s+(?:our\\s+|the\\s+)?(${NW}))\\s+)*games\\b(?!\\s+ago)`, 'gi'),
  new RegExp(`\\b(${OW})\\s+(?:straight\\s+|consecutive\\s+)?game\\b(?=\\s+(?:running|straight|in\\s+a\\s+row|uncastled|without|you(?:'ve|\\s+have)?\\s+\\w+ed\\b))`, 'gi'),
  new RegExp(`\\b(${NW})\\s+times\\b|\\b(${OW})\\s+time\\b`, 'gi'),
  new RegExp(`\\b(?:number|no\\.)\\s+(${NW})\\b`, 'gi'),
  // "Sixteenth quiet drift", "Thirteenth aimless quiet move across our games", "the seventh bishop"
  new RegExp(`\\b(${OW})\\s+(?:[\\w-]+\\s+){0,2}?(?:drift|shuffle|blunder|gift|mistake|slip|freebie|donation|hang|giveaway|oversight|piece|pawn|knight|bishop|rook|queen)s?\\b|\\b(${OW})\\s+(?:[\\w-]+\\s+){0,3}?moves?\\s+(?:across|in|over|between|against)\\b`, 'gi'),
  new RegExp(`\\b(${NW}|${OW})\\s+(?:(?:hung|hanging|dropped|loose|gifted|blundered|stray|free)\\s+)?(?:pieces|pawns|knights|bishops|rooks|queens|blunders|gifts|hangs|mistakes)\\s+(?:(?:you(?:'ve|\\s+have)?|now|already|so\\s+far|left|hung|dropped|across|in|over|between)\\b)`, 'gi'),
];
// Allow the duration of an exercise only under its own imperative.
// A subsequent historical clause still has to pass the count cap.
function drillDuration(text, match) {
  if (!/ games$/i.test(match[0])) return false;
  const imperative = /^(?:please )?(?:do|try|practice|practise|repeat|pause|ask|say|check|name|review|look|stop|write|count|play)\b/i;
  const lead = text.slice(0, match.index).split(/[,;:—]|\b(?:but|because|since|although|whereas|when|while|that|and then)\b/i).at(-1).trim();
  if (/^(?:in|for|over) (?:your |the )?next$/i.test(lead)) {
    return imperative.test(text.slice(match.index + match[0].length).replace(/^[ ,]+/, ''));
  }
  return imperative.test(lead) && !/\b(?:I|we|you|won|lost|drew|played|was|were|had)\b/i.test(lead) &&
    /\b(?:for|(?:in|over|for) (?:the |your )?next)$/i.test(lead);
}

function overFiveChecks(text, facts, history, readResults) {
  const out = [];
  for (const re of OVER_RES) for (const m of text.matchAll(re)) {
    if (drillDuration(text, m)) continue;
    // An opening challenge can refer to the next win. This is a game
    // ordinal only when the whole previous record establishes the run.
    if (/^number /i.test(m[0]) && !history.length && /\bmake me (?:\w+ )+for $/i.test(text.slice(0, m.index)) &&
        /^[.!?]*$/.test(text.slice(m.index + m[0].length))) {
      const n = numOf(m[1]);
      const ok = completeHistory(facts) && facts.current.num === n && (readResults ? readResults() : results(facts, history, false)).list.filter(g => g.human === false).length === n - 1;
      out.push({ token: m[0], span: [m.index, m.index + m[0].length], kind: 'count', ok: !!ok, via: ok ? 'earlier game record' : null });
      continue;
    }
    const ns = [m[1], m[2], m[3]].filter(Boolean).map(numOf).filter((n) => n != null);
    if (!ns.some((n) => n > COUNT_CAP)) continue;
    if (/\b(?:move|moves|ply|game|round)\s+$/i.test(text.slice(Math.max(0, m.index - 12), m.index))) continue;
    out.push({ token: m[0].trim(), ok: false, via: null, span: [m.index, m.index + m[0].length], kind: 'count', why: `an exact count above ${COUNT_CAP}` });
  }
  return out;
}

// Resolve a defense date within its own predicate. A separate result
// or numbered move elsewhere in the sentence cannot date the tally.
function defenseWindow(clause, facts) {
  if (!facts?.games) return null;
  // A resumed explanation can restate the date in a different form.
  // Every mention must unambiguously identify the same record.
  let window;
  for (const [ref] of clause.matchAll(REF_RE)) {
    const date = resolveRef(ref, facts, clause);
    const game = date?.current ? !date.games.length && facts.current
      : date?.games.length === 1 && date.games[0];
    if (!game || (window && window !== game)) return null;
    window = game;
  }
  return window;
}

// Resolve the list once, before classifying historical SAN occurrences.
export function callbackTallies(sentence, facts, history, replay) {
  const dated = new Map(), moves = new Map();
  const checks = tallyChecks(String(sentence).replace(/[’]/g, "'"), facts, history, replay, defenseWindow, dated, moves);
  return { checks, dated, moves };
}

export function verifyCallbacks(sentence, { link, tallies, scoped, present, review, readResults, replay, previous = '', history = [], past = null, voss = null, fens = [] } = {}) {
  const text = String(sentence).replace(/[’]/g, "'");
  const out = [...pieceChecks(text), ...overFiveChecks(text, past?.callbacks, history, readResults)];
  const facts = past?.callbacks;
  const { checks, dated } = tallies ?? callbackTallies(text, facts, history, replay);
  out.push(...resultChecks(text, facts, history, review, readResults), ...checks);
  if (!facts || !('games' in facts)) return out;
  const refs = [...text.matchAll(REF_RE)];
  for (const m of refs) {
    const ref = resolveRef(m[0], facts, text);
    if (ref && !ref.current && !ref.games.length && !/^ (?:opening with|playing) it/i.test(text.slice(m.index + m[0].length))) {
      out.push({ token: m[0], span: [m.index, m.index + m[0].length], ok: false, via: null, kind: 'which game' });
    }
  }
  const games = namedGames(facts, text, text) || [];
  const antecedent = /^different pawn this time/i.test(text) ? namedGames(facts, previous, previous) : null;
  const comparisons = comparisonChecks(text, previous, attribute(text, facts, history), antecedent || games, facts, history, m => liveTurn(present, m), replay, link);
  out.push(...comparisons);
  const strength = /^that(?:'s| is) a strength\b.*\bacross our games\b/i.exec(text);
  if (strength) {
    const ok = /\bthreats?\b/i.test(previous) && /\b(?:stopped|parried|defused)\b/i.test(previous) &&
      repeatedDefense(facts, replay);
    out.push({ token: strength[0], span: [0, strength[0].length], ok, kind: 'repeat', via: ok ? 'earlier game record' : null });
  }
  out.push(...againChecks(text, facts, history));
  if (/\?\s*$/.test(text) && !/[.!]/.test(text)) {
    // a question asserts nothing else, but what comes before "here's my question:" does (Arbiter 8409103, G6-2:
    // "You've also reached move ten without castling three times now, so here's my question: can ...?")
    const cut = text.lastIndexOf(':');
    if (cut < 0) return out;
    return [...out, ...claimChecks(text.slice(0, cut), facts, history, voss, fens, scoped, present, replay, comparisons, dated)];
  }
  return [...out, ...claimChecks(text, facts, history, voss, fens, scoped, present, replay, comparisons, dated)];
}
// ---- repeats with no number (#84, item 3): "You keep doing this", "Party snacks, again", "You've hung a bishop
// again", "another game uncastled at move ten", "you keep leaving pieces en prise". Arbiter (21b9bb5) found 28 of 47
// shown callbacks with no check at all, nearly all of this kind. The habit the sentence speaks of (by its cited moves,
// its words, else the move being reacted to) must be on record before: the move reacted to is one of it (and of the
// piece named) and there is an earlier instance; with no move being reacted to, at least two instances, one of them in
// an earlier game.
const REPEAT_RE = /\b(?:again|once\s+more|yet\s+again|as\s+usual|like\s+always|(?:keep|keeps|kept)\s+(?!all\b|your\b|my\b|it\b|them\b|that\b|this\b|the\b|a\b|an\b)\w+ing|still\s+(?:doing|at\s+it)|same\s+(?:mistake|habit|story|old|thing|problem)|another\s+(?:game\s+uncastled|one|piece|pawn|knight|bishop|rook|queen|hung|hanging|loose|dropped|early|bishop|gift|freebie)|(?:that|this|your|the)\s+(?:[\w-]+\s+)?habit)\b/gi;
const PIECE_LETTER = { queen: 'q', rook: 'r', bishop: 'b', knight: 'n', pawn: 'p' };
const toSeeBoard = (fen) => { const b = new Array(64).fill(null); for (const [sq, p] of Object.entries(boardOf(fen))) b[idx(sq)] = { t: p.type, c: p.color }; return b; };
function repeatChecks(text, toks, facts, history, fens = [], replay) {
  const out = [];
  for (const m of text.matchAll(REPEAT_RE)) {
    const cl = clauseOf(text, [m.index, m.index + m[0].length]);
    const lead = text.slice(cl.start, m.index);
    // Voss's own repeats ("I keep begging you", "I'll keep building pieces") and advice ("keep all your pieces")
    if (/\b(?:I|I'll|I'm|I've|we|let's|my)\b[^,;]*$/i.test(lead) && !/\byou\b/i.test(lead)) continue;
    if (/\b(?:if|can|could|would|let's|try|trying|don't|stop|maybe)\s+(?:\w+\s+){0,2}$/i.test(text.slice(Math.max(0, m.index - 25), m.index))) continue;
    // advice: "before moving a piece again, check ..."
    if (/\b(?:before|after|without|when|until|instead\s+of)\s+\w+ing\b[^,;]*$/i.test(lead)) continue;
    if (/^another\s+early/i.test(m[0]) && /\b[a-h]-pawn\b/i.test(text)) continue; // the pawn-file check below
    if (/\b[a-h]-pawn\b|\b[a-h][1-8]\b/i.test(cl.text) && !/\b(?:hang\w*|hung|en\s+prise|loose|uncastled|castl\w*)\b/i.test(cl.text) && toks.some((t) => /^[a-h]/.test(t.san))) continue;
    const repeats = boardRepeats(text, facts);
    if (repeats && /^again$/i.test(m[0])) {
      // "Moved the same piece again" describes this move itself.
      const confirmed = repeats.live && !repeats.uncertain((x) => x.ago === 0);
      if (facts.liveSan) out.push({ token: m[0], ok: confirmed, via: confirmed ? 'positions of this game' : null, span: [m.index, m.index + m[0].length], kind: 'repeat' });
      continue;
    }
    const kindUnc = /\b(?:uncastled|castl\w*|move\s+(?:ten|10))\b/i.test(text.slice(0, cl.end)) && !/\b(?:hang\w*|hung|en\s+prise|loose)\b/i.test(cl.text);
    const piece = (cl.text.match(/\b(queen|rook|bishop|knight|pawn)s?\b/i) || [])[1]?.toLowerCase() || null;
    let ok = null;
    if (/\b(?:parried|stopped|answered|met)\b[^,;]*\bthreats?\b/i.test(cl.text) && /\bgames\b/i.test(cl.text)) {
      // Positive responses aren't in the negative habit list. A repeated
      // parry must not be scored by the number of threats missed.
      ok = repeatedDefense(facts, replay);
    } else if (kindUnc && facts.uncastled) {
      const u = facts.uncastled;
      // in a reaction: this move makes it another game uncastled at move ten, or (before move ten) the player has not
      // castled yet this game and did not in an earlier one
      const color = facts.current?.humanColor;
      const castled = history.some((h) => h.color === color && /^O-O/.test(h.san));
      ok = facts.liveSan ? (u.live && u.instances.length > 0) || (!castled && (facts.liveMoveNo || 99) < 10 && u.instances.some((x) => x.ago > 0))
        : u.instances.filter((x) => x.ago > 0).length >= 1 && u.total >= 2;
    } else {
      const habits = habitsFor(cl.text, toks.filter((t) => t.start >= cl.start && t.end <= cl.end), facts, facts.liveTags || []);
      if (!habits.named && !(facts.liveTags || []).length && !toks.some((t) => t.game || t.inCurrent)) {
        // "You keep doing this" opening a game: some habit came up in at least two earlier games
        if (!facts.liveSan && !history.length) out.push({ token: m[0], ok: facts.habits.some((h) => h.earlierGames >= 2), via: 'habit on record before', span: [m.index, m.index + m[0].length], kind: 'repeat' });
        continue; // nothing on record to say which habit
      }
      const ofPiece = (x) => !piece || piece === 'piece' || (x.pieces || [x.piece]).includes(piece);
      // "Something's left hanging again": this move is one, or a piece of the player's hangs on the board now
      const hangsNow = () => { const f = fens.at(-1); if (!f) return false; const b = toSeeBoard(f); const human = facts.current?.humanColor;
        return b.some((p, i) => p && p.c === human && p.t !== 'k' && (!piece || piece === 'piece' || PIECE_LETTER[piece] === p.t) && see(b, i, human === 'w' ? 'b' : 'w', { pins: true }) > 0); };
      if (facts.liveSan) ok = habits.some((h) => h.live && h.liveOne && ofPiece(h.liveOne) && h.instances.length > 0)
        || (habits.some((h) => ['hung_piece', 'dropped_pawn'].includes(h.tag) && h.instances.length > 0) && /\b(?:hang\w*|hung|en\s+prise|loose)\b/i.test(cl.text + text) && hangsNow());
      else ok = habits.some((h) => h.instances.length >= 2 && h.instances.some((x) => x.ago > 0) && h.instances.some(ofPiece));
    }
    if (ok == null) continue;
    out.push({ token: m[0], ok, via: ok ? 'habit on record before' : null, span: [m.index, m.index + m[0].length], kind: 'repeat', ...(ok ? {} : { why: 'no earlier instance of that habit on record, or this move is none' }) });
  }
  return out;
}
// "another early h-pawn push", "that h-pawn habit again", "h-pawn again": the player pushed that pawn early (first six
// moves) in an earlier game on record
function pawnFileChecks(text, facts) {
  const out = [];
  for (const m of text.matchAll(/\b(?:another\s+(early\s+)?([a-h])-pawn\s+(?:push|thrust|march|lunge|advance)|(?:that|this|your|the)\s+(early\s+)?([a-h])-pawn\s+(?:habit|thing|obsession|again)|([a-h])-pawn\s+again)\b/gi)) {
    const file = (m[2] || m[4] || m[5]).toLowerCase(), early = !!(m[1] || m[3]) || /habit|again/i.test(m[0]);
    const ok = facts.games.some((g) => [...g.moves.values()].some((mv) => mv.human && /^[a-h]\d$|^[a-h]x/.test(norm(mv.san)) && norm(mv.san)[0] === file && !/x/.test(mv.san) && (!early || parseInt(mv.label, 10) <= 6)));
    out.push({ token: m[0], ok, via: ok ? 'earlier game record' : null, span: [m.index, m.index + m[0].length], kind: 'repeat' });
  }
  return out;
}
// "Same as last game", "2.h4, just like three games ago": the move named (or the one being reacted to) was played by
// the player in that game
function likeRefChecks(text, toks, facts) {
  const out = [];
  for (const m of text.matchAll(new RegExp(`\\b(?:just\\s+like|same\\s+as|like|as\\s+in|as\\s+with)\\s+(${REF_RE.source})`, 'gi'))) {
    const where = resolveRef(m[1], facts, text);
    if (!where || where.current) continue;
    // the move: a numbered move earlier in the sentence with no game of its own, else the move reacted to
    const tk = toks.filter((t) => t.end <= m.index && !t.ref).at(-1) || null;
    const ofHabit = /\b(?:hang\w*|hung|en\s+prise|left|parked|gift|donat)/i.test(text);
    if (ofHabit && !tk) continue; // "another bishop left en prise, the same story as Bh6 last game": the habit count checks
    const san = tk ? tk.san : facts.liveSan ? norm(facts.liveSan) : null;
    if (!san) continue;
    const num = tk ? tk.num : null;
    const ok = where.games.some((g) => [...g.moves.values()].some((mv) => mv.human && norm(mv.san) === san && (num == null || parseInt(mv.label, 10) === num)));
    out.push({ token: `${tk ? tk.raw : facts.liveSan} … ${m[0]}`, ok, via: ok ? 'earlier game record' : null, span: [Math.min(tk ? tk.start : m.index, m.index), m.index + m[0].length], kind: 'which game' });
  }
  return out;
}
// "Same square, same bishop": the move reacted to sent that piece to a square it went to before (earlier this game or
// in an earlier game)
function sameSquareLiveChecks(text, facts, history) {
  const out = [];
  if (!facts.liveSan) return out;
  const m = /\bsame\s+square\b(?![^.;]*\b(?:last|previous|games?\s+ago|game\s+\w+)\b)/i.exec(text);
  if (!m) return out;
  const sq = destOf(facts.liveSan), piece = pieceOf(norm(facts.liveSan));
  const color = facts.current?.humanColor;
  const thisGame = history.filter((h) => h.color === color).slice(0, -1).some((h) => destOf(h.san) === sq && pieceOf(h.san) === piece);
  const ok = thisGame || facts.games.some((g) => [...g.moves.values()].some((mv) => mv.human && destOf(mv.san) === sq && pieceOf(norm(mv.san)) === piece));
  out.push({ token: m[0], ok, via: ok ? 'earlier game record' : null, span: [m.index, m.index + m[0].length], kind: 'which game' });
  return out;
}

// "in three of our last four games", "two of the last three games" (PR #87: four of four was shown as three): among
// the last games on record, how many had it. What "it" is: a move or pawn named (the player opened 2.h4 / pushed the
// h-pawn early), move ten uncastled, else the habit the words name. Nothing to count it by, and the claim fails.
function lastGamesChecks(text, toks, facts) {
  const out = [];
  const RE = new RegExp(`\\b(${NW}|all|both|none|every\\s+one)\\s+of\\s+(?:our|your|the|these|those|my)\\s+(?:last|past|previous|recent|most\\s+recent)\\s+(${NW})\\s+games\\b`, 'gi');
  for (const m of text.matchAll(RE)) {
    const w = m[1].toLowerCase(), total = numOf(m[2]);
    if (!total || total > facts.games.length) { out.push({ token: m[0], ok: false, via: null, span: [m.index, m.index + m[0].length], kind: 'count', why: 'fewer games on record' }); continue; }
    const n = /^(?:all|both|every)/.test(w) ? total : w === 'none' ? 0 : numOf(w);
    const games = facts.games.filter((g) => g.ago >= 1 && g.ago <= total);
    const human = (g) => [...g.moves.values()].filter((mv) => mv.human);
    let has = null;
    const pawnFile = (/\b([a-h])-pawn\b|\b(?:rook|flank)\s+pawn\b/i.exec(text) || [])[1]?.toLowerCase();
    const move = toks.find((t) => /^[a-h]\d$/.test(t.san) || /^[KQRBN]/.test(t.san)) || null;
    const bare = !move && [...text.matchAll(/\b([a-h][1-8]|[KQRBN][a-h][1-8])\b/g)].map((x) => x[1]).find((x) => facts.games.some((g) => human(g).some((mv) => norm(mv.san) === x))) || null;
    if (move || bare) {
      const san = move ? move.san : bare, num = move ? move.num : null;
      has = (g) => human(g).some((mv) => norm(mv.san) === san && (num == null || parseInt(mv.label, 10) === num));
    } else if (pawnFile || /\brook\s+pawn\b/i.test(text)) {
      const files = pawnFile ? [pawnFile] : ['a', 'h'];
      const early = /\b(?:early|open\w*|start\w*|first)\b/i.test(text);
      has = (g) => human(g).some((mv) => /^[a-h]\d$/.test(norm(mv.san)) && files.includes(norm(mv.san)[0]) && (!early || parseInt(mv.label, 10) <= 5));
    } else if (/\b(?:uncastled|without\s+castling|move\s+(?:ten|10))\b/i.test(text) && facts.uncastled) {
      const ids = new Set(facts.uncastled.instances.map((x) => x.gameId));
      has = (g) => ids.has(g.id);
    } else {
      const habits = habitsFor(text, toks, facts, []);
      if (habits.named) { const ids = new Set(habits.flatMap((h) => h.instances.map((x) => x.gameId))); has = (g) => ids.has(g.id); }
    }
    const ok = has ? games.filter(has).length === n : false;
    out.push({ token: m[0], ok, via: ok ? 'count from the earlier games' : null, span: [m.index, m.index + m[0].length], kind: 'count', ...(has ? {} : { why: 'nothing on record says what was counted' }) });
  }
  return out;
}

const owns = (word, human) => !word || /^(a|the|that)$/i.test(word)
  || (human ? /^your$/i : /^my$/i).test(word);

// Classify references by their words before interpreting punctuation.
// A reply answers the last ply. The capturer's own previous move was
// two plies ago, while "earlier" imposes no exact distance.
function relatedMove(intro, humanTook) {
  const reply = /\bin (?:reply|response) to\s+(?:(my|your|the|their|his|her)\s*)?(?:(?:previous |last )?move\s*)?[:(,—]?\s*$/i.exec(intro);
  const prior = /\b(?:(?:following|after)\s+)?(my|your|their|his|her) (previous|last|earlier) move\s*[:(,—]?\s*$/i.exec(intro);
  const played = /\bearlier (I|you) played\s*:?\s*$/i.exec(intro);
  const role = reply || prior || played;
  if (!role) return null;
  const owner = role[1];
  let human = !humanTook;
  if (owner && !/^the$/i.test(owner)) {
    human = /^(your|you)$/i.test(owner) ? true : /^(my|I)$/i.test(owner) ? false : null;
  }
  let offset = null;
  if (reply) offset = 1;
  else if (prior && !/^earlier$/i.test(prior[2])) offset = human === humanTook ? 2 : 1;
  return { start: role.index, human, offset, reply: !!reply };
}

// A move's presence anywhere in the game does not show that it made this
// capture. Keep even quiet SAN ("with 3...a6") as a constraint. A move
// introducing the victim ("with 6.Bh6 and I took it ...") is a separate claim.
function captureQualifiers(past, took, humanTook) {
  const sans = [], numbers = [], related = [];
  const classified = new Set(), separate = [];
  let start = took.index, end = start + took[0].length;
  const object = /^ (?:knight|bishop|rook|queen|pawn)(?: on [a-h][1-8])?\b/i.exec(past.slice(end));
  if (object) end += object[0].length;
  const include = (m, introStart = m.index) => {
    // A trailing capture qualifier can come after the move being answered.
    // Highlight it separately rather than giving the intervening claim credit.
    if (related.some(({ span }) => span[0] >= end && span[1] <= introStart)) {
      separate.push([introStart, m.index + m[0].length]);
      return;
    }
    start = Math.min(start, m.index);
    end = Math.max(end, m.index + m[0].length);
  };
  const nearby = (m, introStart = m.index) => {
    const from = m.index < took.index ? m.index + m[0].length : took.index + took[0].length;
    const to = m.index < took.index ? took.index : introStart;
    let between = past.slice(from, to);
    for (const { span } of related) {
      if (span[0] >= from && span[1] <= to) between = between.replace(past.slice(...span), '');
    }
    return !/\b(?:and|but|then|while|after|before)\b|[;:]/i.test(between);
  };
  for (const m of past.matchAll(SAN_RE)) {
    const intro = past.slice(0, m.index);
    const san = norm(m[0]).replace(/\s/g, '');
    const continuation = m.index > took.index && /\band (you|I) played\s*$/i.exec(intro);
    if (continuation) {
      related.push({ start: continuation.index, human: /^you$/i.test(continuation[1]), offset: -1, san, span: [continuation.index, m.index + m[0].length] });
      classified.add(m.index);
      continue;
    }
    const role = relatedMove(intro, humanTook);
    if (role) {
      related.push({ ...role, san, span: [role.start, m.index + m[0].length] });
      classified.add(m.index);
      continue;
    }
    // The introducer belongs to the SAN. A colon directly before the
    // move introduces it, but a colon before another clause separates it.
    const explicit = /\b(?:with|using|by playing)\s+(?:(my|your|the|their|his|her)\s+)?(?:move\s*:?\s*)?$/i.exec(intro)
      || (m.index > took.index && /[,(—:]\s*$/.exec(intro));
    if (!explicit || !nearby(m, explicit.index)) continue;
    classified.add(m.index);
    sans.push({ san, owner: explicit[1] });
    include(m, explicit.index);
  }
  for (const m of past.matchAll(new RegExp('\\b(on|at|by)\\s+move\\s+(' + NW + ')\\b', 'gi'))) {
    if (!nearby(m)) continue;
    numbers.push({ n: numOf(m[2]), by: /^by$/i.test(m[1]) });
    include(m);
  }
  return {
    classified, hasReply: related.some((r) => r.reply), explicit: classified.size + numbers.length > 0,
    checks(captures, games) {
      const receipt = (span, ok) => ({ token: past.slice(...span), ok, via: ok ? 'earlier game record' : null, span, kind: 'earlier position' });
      const checks = [[start, end], ...separate].map((span) => receipt(span, captures.length > 0));
      // Narrow the same captures throughout. No other occurrence of a move
      // can establish the owner or the chronology of this exchange.
      for (const { san, human, offset, span } of related) {
        captures = captures.filter(({ gameId, move }) => {
          const g = games.find((game) => game.id === gameId);
          return human != null && g && [...g.moves.values()].some((m) => (offset ? m.ply === move.ply - offset : m.ply < move.ply)
            && (san === norm(m.label) || san === norm(m.san))
            && ownedMove(g, { key: norm(m.label), color: m.ply % 2 ? 'w' : 'b' }, human)
            && (offset !== -1 || verifiedMove(g, m, human)));
        });
        checks.push(receipt(span, captures.length > 0));
      }
      return checks;
    },
    matches: (move) => sans.every(({ san, owner }) => owns(owner, humanTook)
      && (san === norm(move.san) || san === norm(move.label)))
      && numbers.every(({ n, by }) => by ? parseInt(move.label, 10) <= n : parseInt(move.label, 10) === n),
  };
}

function verifiedCapture(g, move, human, victim) {
  const captured = verifiedMove(g, move, human)?.captured;
  return !!captured && pieceOf(captured.toUpperCase()) === victim;
}

// "I let it walk" says more than "I didn't take it right away". Match the
// player's hung piece in the game named, not just any visit to that square.
function outcomeChecks(text, toks, facts, games = namedGames(facts, text, text), shared = null) {
  if (/\bevery time we meet\b/i.test(text)) {
    const body = text.replace(/every time we meet/i, m => ' '.repeat(m.length));
    const checks = facts.games.map(g => outcomeChecks(body, toks, facts, [g]));
    if (!checks.some(group => group.length) && !/\b(?:win|take|capture) (?:my|your|that|the) (?:rook|bishop|queen|pawn|knight)\b/i.test(body)) return [];
    const ok = checks.length > 0 && checks.every(group => group.length && group.every(c => c.ok));
    return [{ token: text, span: [0, text.length], ok, via: ok ? 'earlier game record' : null, kind: 'count' }];
  }
  if (!games?.length) return [];
  const past = text.split(/;\s*(?:that|today|tonight)|\b(?:today|tonight|this game)\b/i)[0];
  const escape = /\b(?:let\s+(?:it|him|her|that|the|your|my)\b[^,;.]{0,45}\b(?:walk|escape|go|get away|off the hook|slip away|live)|spared|escaped|got lucky|got away|walked (?:away|free)|survived|went free|never (?:took|captured|ate|got)|did(?:n't| not) (?:take|capture|eat))\b/i.exec(past)
    || (!PASSIVE_LOSS.test(past) && /\bwas(?: not|n't) (?:taken|captured|lost)\b/i.exec(past));
  const took = /\b(I|you|(?:my|your) (?:knight|rook|bishop|queen|pawn|king)) (?:(?:finally|later|eventually|then|immediately) )?(?:ate|took|captured|grabbed|pocketed|bagged|won|win) (it|(?:that|your|my|the|a)(?= (?:pawn|knight|bishop|rook|queen)\b))\b/i.exec(past);
  const contrast = /\bit was ([a-h][1-8]),\s*(?:tonight|today|this game) ([a-h][1-8])\b/i.exec(text);
  if (!escape && !took && !contrast) return [];
  const humanTook = !!took && /^you/i.test(took[1]);
  const refs = took && captureQualifiers(past, took, humanTook);
  const anchor = toks.find((t) => !refs?.classified.has(t.start)
    && games.some((g) => g.moves.get(t.key)?.human === !humanTook));
  const taker = /\bwith (my|your|a|the) (knight|rook|bishop|queen|pawn|king)\b/i.exec(past) || shared?.taker;
  const object = took && took[2].toLowerCase() !== 'it' ? past.slice(took.index + took[0].length - took[2].length) : past;
  const who = /\b(my|your|a|the|that) (knight|rook|bishop|queen|pawn)\b/i.exec(object.split(/\bwith\b/i)[0]);
  const victim = who?.[2].toLowerCase();
  const sq = contrast?.[1] || /\b(?:on|onto|at|to|from) ([a-h][1-8])\b/i.exec(past)?.[1]
    || (/\b(?:same|exact) square\b/i.test(past) ? destOf(facts.liveSan) : null);
  if (!anchor && !sq && !who && !refs?.explicit) return [];
  const first = /\b(?:immediately|right away|at first|straight away|on (?:my |the )?(?:first|next|immediate) (?:move|reply)|that (?:turn|move)|just then|right then|in reply|in response|for (?:one|a) (?:move|turn)|on the spot)\b/i.test(past);
  const delayed = /\b(?:finally|later|eventually|next turn|next move|then took)\b/i.test(past);
  const delay = new RegExp('\\b(' + NW + '|a) (?:moves?|turns?) later\\b', 'i').exec(past);
  const distance = delay && (/^a$/i.test(delay[1]) ? 1 : numOf(delay[1]));
  const owners = owns(who?.[1], !humanTook) && owns(taker?.[1], humanTook) && !/\byou (?:let|spared)\b/i.test(past);
  const actorPiece = took?.[1].split(' ')[1]?.toLowerCase();
  const matchesCapture = (move) => (!refs || refs.matches(move))
    && (!actorPiece || pieceOf(move.san) === actorPiece) && (!taker || pieceOf(move.san) === taker[2].toLowerCase());
  // A trade needn't be a mistake. Read the victim from the board before
  // the capture. A named lead-in move also pins down the original occupant.
  if (took && !escape && (!delayed || anchor)) {
    const captures = facts.captures.filter((c) => {
      if (!owners) return false;
      const g = games.find((game) => game.id === c.gameId);
      if (!g || !verifiedCapture(g, c.move, humanTook, c.victim) || c.human !== humanTook || (sq && sq !== c.square) || (victim && victim !== c.victim) || !matchesCapture(c.move)) return false;
      if (!anchor) {
        if (!first) return true;
        // Either the claim specifies the move being answered, or the
        // immediate recapture needs the victim to have just arrived.
        const previous = [...g.moves.values()].find((m) => m.ply === c.move.ply - 1);
        return previous && previous.human !== c.human && (refs.hasReply || destOf(previous.san) === c.square);
      }
      const start = g.moves.get(anchor.key);
      if (!start || start.human === humanTook) return false;
      // "That bishop" means the mover. Another bishop can fall on the
      // same reply without the cited bishop ever being captured.
      if (/^that$/i.test(took[2]) && (pieceOf(start.san) !== c.victim || destOf(start.san) !== c.square)) return false;
      const { capture } = hangingOutcome([...g.moves.values()], start.ply, c.square);
      if (capture?.ply !== c.move.ply) return false;
      const turns = (capture.ply - start.ply - 1) / 2;
      return (!delay || turns === distance) && (!first || turns === 0) && (!delayed || turns > 0);
    });
    // A move can also hang a stationary piece. In that case the tag
    // below identifies the opportunity and its actual recorded reply.
    if (captures.length || !first || anchor) return refs.checks(captures, games);
  }
  if (escape && !took && !anchor && victim && sq && !first && !/\b(?:to|onto|on move)\b/i.test(past) && /escaped from|never got/i.test(past)) {
    const human = !/\byou never got\b/i.test(past) && !/\bmy \w+ escaped/i.test(past);
    const ok = owns(who[1], human) && games.every(g => verifiedEscape(g, victim, sq, human));
    return [{ token: escape[0], ok, via: ok ? 'earlier game record' : null, span: [escape.index, escape.index + escape[0].length], kind: 'earlier position' }];
  }
  const candidates = facts.habits.filter((h) => ['hung_piece', 'dropped_pawn'].includes(h.tag))
    .flatMap((h) => h.instances).filter((x) => games.some((g) => g.id === x.gameId) && (!anchor || norm(x.label) === anchor.key))
    .flatMap((x) => x.squares.flatMap((s, i) => (!sq || s === sq) && (!who || who[2].toLowerCase() === x.pieces[i])
      ? [{ x, outcome: x.outcomes[i], piece: x.pieces[i] }] : []));
  const ok = owners && !humanTook && candidates.length > 0 && candidates.every(({ x, outcome, piece }) => {
    if (contrast) return destOf(facts.liveSan) === contrast[2] && x.pieces.includes(pieceOf(facts.liveSan || ''));
    const { capture, escaped } = outcome;
    const immediate = capture?.ply === x.ply + 1;
    const game = games.find((g) => g.id === x.gameId);
    if (!verifiedMove(game, x, true)) return false;
    if (capture && !verifiedCapture(game, capture, false, piece)) return false;
    if (escape) {
      if (escaped && !verifiedMove(game, escaped, true)) return false;
      const destination = /\b(?:escaped|retreated|got away|moved back) to ([a-h][1-8])\b/i.exec(past);
      if (destination && destOf(escaped?.san) !== destination[1]) return false;
      if (sq && /\b(?:to|onto) [a-h][1-8]\b/i.test(past) && (destOf(x.san) !== sq || (victim && x.mover !== victim))) return false;
      const turn = new RegExp('\\bon move (' + NW + ')\\b', 'i').exec(past);
      const qualified = first || (turn && numOf(turn[1]) === parseInt(x.label, 10));
      if (!(qualified ? x.reply && !immediate : escaped)) return false;
    }
    if (took && (!capture || (!escape && first && !immediate) || (delayed && immediate))) return false;
    if (delay && capture?.ply !== x.ply + 1 + 2 * distance) return false;
    if ((took || taker) && (!capture || !matchesCapture(capture))) return false;
    return true;
  });
  if (refs) return refs.checks(ok ? candidates.map(({ x, outcome }) => ({ gameId: x.gameId, move: outcome.capture })) : [], games);
  const m = contrast || escape;
  return [{ token: m[0], ok, via: ok ? 'earlier game record' : null,
    span: [m.index, m.index + m[0].length], kind: 'earlier position' }];
}

function placementChecks(text, toks, facts) {
  const out = [];
  for (const t of toks) {
    const when = /\b(before|after)\s+(?:(?:my|your)\s+)?$/i.exec(text.slice(0, t.start));
    if (!when || t.where?.current) continue;
    const games = t.where?.games || namedGames(facts, text, text);
    if (!games) continue;
    // Follow only adjacent placements connected to this time reference.
    // A new "after ...", game reference or change of topic ends the chain.
    const placement = /[,\s]+(?:(?:and|but|while)\s+)?((my|your) (pawn|knight|bishop|rook|queen|king) (?:(?:is|was|stands|stood|sits|sat) )?(?:still )?(?:(?:sitting|standing) )?(?:on|at) ([a-h][1-8])\b)/iy;
    placement.lastIndex = t.end;
    const g = games.length === 1 && games[0];
    let claim, board;
    while ((claim = placement.exec(text))) {
      if (board === undefined) board = g && positionAt(g, t.key, /^after$/i.test(when[1]));
      const p = board && board.get(claim[4].toLowerCase());
      const ok = !!p && ['w', 'b'].includes(g.humanColor) && (p.color === g.humanColor) === /^your$/i.test(claim[2])
        && pieceOf(p.type.toUpperCase()) === claim[3].toLowerCase();
      out.push({ token: claim[1], ok, via: ok ? 'earlier game record' : null,
        span: [placement.lastIndex - claim[1].length, placement.lastIndex], kind: 'earlier position' });
    }
  }
  return out;
}

function historyChecks(text, toks, facts, scoped) {
  const out = [];
  const check = (m, ok) => out.push({ token: m[0], ok, via: ok ? 'earlier game record' : null, span: [m.index, m.index + m[0].length], kind: 'which game' });
  const resign = new RegExp('\\b(?:(' + NW + ') games?, (' + NW + ') resignations?(?: by (me|you))?|last (' + NW + ') (?:games )?in a row.*?(you|me) resigning)\\b', 'i').exec(text);
  if (resign) {
    const n = numOf(resign[1] || resign[4]);
    const count = numOf(resign[2] || resign[4]);
    const human = !/^me$/i.test(resign[3] || resign[5]);
    const games = facts.games.slice(0, n);
    const known = games.every(({ rec }) => rec.status === 'over' && rec.termination && ['w', 'b'].includes(rec.humanColor)
      && (rec.termination !== 'resignation' || ['0-1', '1-0'].includes(rec.result)));
    const lost = games.filter(({ rec }) => rec.termination === 'resignation'
      && (rec.result === (rec.humanColor === 'w' ? '0-1' : '1-0')) === human);
    check(resign, known && n <= COUNT_CAP && games.length === n && (!resign[1] || facts.games.length === n) && lost.length === count);
  }
  for (const t of toks) {
    // A numbered move can be repeated here as well as in the game
    // cited. Follow the earlier piece, not this game's identical SAN.
    const tail = text.slice(t.end);
    const route = new RegExp(`^,\\s*(${NW} games? ago),? (?:and |then )?it (?:bailed|went|moved|came|retreated) back to ([a-h][1-8])\\b`, 'i').exec(tail);
    if (route) {
      const g = resolveRef(route[1], facts, text)?.games[0];
      const start = g?.moves.get(t.key);
      const move = verifiedMove(g, start, moveOwner(text, t) ?? true);
      const next = start && [...g.moves.values()].find((m) => m.ply === start.ply + 2);
      const back = next && verifiedMove(g, next, start.human);
      check({ 0: t.raw + route[0], index: t.start }, !!move && !!back && back.from === move.to && back.to === move.from && back.to === route[2]);
      continue;
    }
    const pair = new RegExp(`^,\\s*the same ([a-h])-pawn (?:lunge|push|move|advance) from games (${NW}) and (${NW})\\b`, 'i').exec(tail);
    if (pair) {
      const games = pair.slice(2).map((n) => facts.games.find((g) => g.num === numOf(n)));
      check({ 0: t.raw + pair[0], index: t.start }, t.san[0] === pair[1] && games[0] !== games[1]
        && games.every((g) => !!verifiedMove(g, g?.moves.get(t.key), moveOwner(text, t) ?? true)));
      continue;
    }
    const ref = new RegExp(`^\\s*(?:,\\s*)?(?:as|reheated from|from)\\s+(?:games (${NW}) and (${NW})|(${REF_RE.source}))`, 'i').exec(text.slice(t.end));
    const owner = moveOwner(text, t);
    if (!ref) {
      if (owner != null && !t.where && !t.inCurrent && !scoped?.has(t.start)) {
        const named = namedGames(facts, text, text);
        if (named) check({ 0: t.raw, index: t.start }, named.some((g) => ownedMove(g, t, owner)));
      }
      continue;
    }
    const games = ref[3] ? resolveRef(ref[3], facts, text)?.games : [ref[1], ref[2]].map((n) => facts.games.find((g) => g.num === numOf(n)));
    check({ 0: t.raw + ref[0], index: t.start }, !!games?.length && games.every((g) => ownedMove(g, t, owner ?? (ref[3] ? null : true))));
  }
  const repeat = /\bsame (?:piece|knight|bishop|rook|queen|pawn) (?:hopping|moving|jumping) twice\b/i.exec(text);
  if (repeat && toks.some((t) => t.game)) {
    const r = boardRepeats(text, facts);
    check(repeat, !!r?.live && toks.filter((t) => t.game).every((t) => r.instances.some((x) => x.gameId === t.game.id && norm(x.label) === t.key)));
  }
  const pattern = new RegExp(`\\bpiece hanging on move (${NW}) is a pattern\\b`, 'i').exec(text);
  if (pattern) check(pattern, facts.habits.some((h) => h.tag === 'hung_piece' && h.instances.filter((x) => parseInt(x.label, 10) === numOf(pattern[1]) && x.outcomes.some((o) => o.capture)).length >= 2));
  return out;
}

// Bind the actor and polarity before consulting the capture table. A bare
// active verb with an unrecognized subject cannot default to the player.
const MODIFIERS = "(?:(?:also|actually|really|finally|eventually|later|even|just|still|then|again|never|not|did|had|have|has|(?:did|had|have|has)n['’]t)\\s+)*";
const ACTIVE_LOSS = new RegExp('\\b(?:(I|you)\\s+)?' + MODIFIERS + '(?:lost|lose|losing) (?:(your|my|a|the|that|' + NW + ') )?(knight|rook|bishop|queen|pawn)s?\\b', 'i');
const VICTIM = new RegExp('\\b(my|your|the|a|that|' + NW + ') (knight|rook|bishop|queen|pawn)s?\\b', 'i');
const TAKER = /\b(?:to|by|with) (?:(my|your|a|the) )?(knight|rook|bishop|queen|pawn|king)s?\b/i;
const PASSIVE_LOSS = new RegExp(VICTIM.source + "(?: (?:on|at) [a-h][1-8])? " + MODIFIERS
  + "(?:was|were|got|wasn['’]t|weren['’]t) " + MODIFIERS + "(?:taken|captured|lost|eaten|picked off|snapped up)\\b", 'i');

// A negative loss needs a witnessed departure by that very occupant.
// Check the intervening plies too, including replies in compact records.
function verifiedEscape(g, piece, square, human) {
  const moves = [...g.moves.values()];
  const visits = moves.filter((m) => m.human === human && destOf(m.san) === square && pieceOf(m.san) === piece);
  return visits.length > 0 && visits.every((start) => {
    const { escaped } = hangingOutcome(moves, start.ply, square);
    return escaped && moves.filter((m) => m.ply >= start.ply && m.ply <= escaped.ply)
      .every((m) => verifiedMove(g, m, m.human));
  });
}

// A single surviving capture is not proof of a unique victim. Follow
// identities from the starting board, including visits after the capture.
// Returning to the same square is fine only for the same piece.
function uniqueVisitor(g, piece, square, human) {
  const moves = verifiedGame(g, { unrelatedTo: square });
  if (!moves) return false;
  const initial = boardOf(g.rec.startFen);
  const ids = new Map(Object.keys(initial).map((sq) => [sq, sq]));
  const visitors = new Set();
  const visit = (sq, type, color) => {
    if (sq === square && (color === g.humanColor) === human && pieceOf(type.toUpperCase()) === piece) {
      visitors.add(ids.get(sq));
    }
  };
  if (initial[square]) visit(square, initial[square].type, initial[square].color);
  const relocate = (from, to, type, color) => {
    ids.set(to, ids.get(from));
    ids.delete(from);
    visit(to, type, color);
  };
  for (const m of moves) {
    if (m.isEnPassant()) ids.delete(m.to[0] + m.from[1]);
    relocate(m.from, m.to, m.promotion || m.piece, m.color);
    if (m.isKingsideCastle()) relocate('h' + m.to[1], 'f' + m.to[1], 'r', m.color);
    if (m.isQueensideCastle()) relocate('a' + m.to[1], 'd' + m.to[1], 'r', m.color);
    if (visitors.size > 1) return false;
  }
  return visitors.size === 1;
}

// A cited move and a real exposure do not by themselves establish a loss.
// Bind the victim to the original opportunity, including stationary pieces,
// and follow it only until it moves, disappears or the record runs out.
function historicalOutcomeChecks(text, toks, facts, scope = null, shared = null, history = []) {
  const refs = (scope || refsIn(text, facts)).filter((w) => !w.current);
  const current = scope && !refs.length && scope.some((w) => w.current);
  const every = /\b(?:every|each) (?:single )?(?:one of (?:our|the) )?games?\b/i.test(text);
  if (!current && !refs.length && !every && !/\bgames\b/i.test(text)) return [];
  const check = (m, ok, why) => ({ token: m[0], ok, via: ok ? 'earlier game record' : null,
    span: [m.index, m.index + m[0].length], kind: 'earlier position', ...(!ok && { why }) });
  // Compact history establishes moves and results, not counterfactual
  // outcomes. Don't transfer a verdict about this game to an earlier one.
  const decisive = /\b(?:(?:games?|results?|outcomes?) (?:was |were )?(?:decided|determined)|(?:decid|determin)(?:e[ds]?|ing) (?:our |the |that |those |last |your )?(?:games?|results?|outcomes?|match)|cost(?:s|ing)? (?:you |me )?(?:the |our |that |last )?games?|(?:was |proved )?decisive|lost you the game)\b/i.exec(text);
  if (decisive && !/\b(?:this (?:game|one)|today|tonight)\b/i.test(clauseOf(text, [decisive.index, decisive.index + decisive[0].length]).text)) {
    return [check(decisive, false, 'the earlier record does not establish what decided the result')];
  }
  const active = ACTIVE_LOSS.exec(text);
  const passive = PASSIVE_LOSS.exec(text);
  // "I castled without losing a pawn" is a denial through that move.
  // Check the separate material claim without changing castling polarity.
  if (active && /^losing /i.test(active[0]) && /without $/i.test(text.slice(0, active.index))) {
    const castle = /\b(I|you) (?:had |have )?castled\b/i.exec(text.slice(0, active.index));
    if (castle) {
      const human = /^you$/i.test(castle[1]);
      const games = refs.flatMap(r => r.games);
      const ok = games.length > 0 && owns(active[2], human) && games.every(g => {
        const moves = verifiedGame(g);
        const end = moves?.findIndex(m => (m.color === g.humanColor) === human && /^O-O/.test(m.san));
        return end >= 0 && !moves.slice(0, end).some(m => (m.color === g.humanColor) !== human
          && m.captured && pieceOf(m.captured.toUpperCase()) === active[3].toLowerCase());
      });
      return [check({ 0: 'without ' + active[0], index: active.index - 8 }, ok, 'a loss before castling cannot be excluded')];
    }
  }
  const inherited = shared?.inherited;
  const loss = inherited || active || passive || /\b(?:(?:lost|losing) (?:your |the |a |my )?pieces?|(?:was |were |got )(?:(?:eventually|finally|later) )?(?:taken|captured|lost|eaten|picked off|snapped up)|(?:bishop|rook|knight|queen|pawn)(?: on [a-h][1-8])? (?:fell|died|went down))\b/i.exec(text);
  const exposed = /\b(?:hanging|hung|en prise|exposed)\b/i.exec(text);
  if ((!loss && !exposed) || (!current && !refs.length && !(loss && every))) return [];
  const anchors = toks.filter((t) => t.where && !t.where.current && t.game?.moves.get(t.key)?.human);
  const location = new RegExp('\\b(my|your|the|a|that|' + NW + ') (?:exact )?(knight|rook|bishop|queen|pawn)s? (?:(?:wandered|walked|moved|went|landed|jumped|hopped) )?(?:on|at|to|onto) ([a-h][1-8])\\b', 'i').exec(text);
  if (!anchors.length && !location && !loss) return [];
  const object = inherited && VICTIM.exec(text);
  const predicate = inherited ? location || object : loss || exposed;
  if (!predicate) return [];
  const localTaker = loss && TAKER.exec(text);
  const taker = localTaker || shared?.taker;
  const first = inherited && /^so (?:was|were)\b/i.test(text) ? 0 : Math.min(predicate.index, location?.index ?? Infinity);
  const end = Math.max(predicate.index + predicate[0].length, location ? location.index + location[0].length : 0,
    localTaker ? localTaker.index + localTaker[0].length : 0);
  const claim = { index: first, 0: text.slice(first, end) };
  const piece = (active?.[3] || passive?.[2] || object?.[2] || location?.[2] || loss?.[0].match(/knight|rook|bishop|queen|pawn/i)?.[0]
    || /\b(knight|rook|bishop|queen|pawn) (?:was |is )?(?:hanging|en prise|exposed|taken|captured|eaten)\b/i.exec(text)?.[1])?.toLowerCase();
  const owner = active?.[2] || passive?.[1] || object?.[1] || location?.[1];
  // Coordinated objects share the active subject, never the first object's
  // owner or quantity. A passive clause has its own grammatical subject.
  const moveSubject = active && !active[1] && anchors.some(t => t.end + 1 === active.index && t.game);
  const subject = moveSubject ? null : active || (inherited && ACTIVE_LOSS.exec(inherited));
  const count = loss ? numOf(owner) : null;
  const actor = subject ? /^you$/i.test(subject[1]) : shared?.captureVictim;
  const namedOwner = /^(my|your)$/i.test(owner) ? /^your$/i.test(owner) : null;
  const impliedOwner = /^(my|your)$/i.test(taker?.[1]) ? /^my$/i.test(taker[1]) : null;
  const pawn = /\bby that exact pawn\b/i.test(text) && /\b(my|your) [a-h][1-8][- ]pawn\b/i.exec(text);
  const victimOwner = actor ?? namedOwner ?? shared?.humanLost ?? impliedOwner ?? (pawn ? /^my$/i.test(pawn[1]) : null);
  const humanLost = victimOwner ?? true;
  const negatedTaker = /\b(?:not|never) (?:by|to)\b/i.test(claim[0]);
  const negative = negatedTaker || /\b(?:never|not)\b|n['’]t\b/i.test(inherited || predicate[0]);
  const wrongOwner = (subject && !subject[1]) || (count == null && !owns(owner, humanLost)) || !owns(taker?.[1], !humanLost);
  const byTaker = (m) => !taker || pieceOf(m.san) === taker[2].toLowerCase();
  const sameVictim = (c, id) => c.gameId === id && c.human !== humanLost && (!location || c.square === location[3])
    && (!piece || c.victim === piece);
  const matches = (c, id) => sameVictim(c, id) && byTaker(c.move);
  if (current) {
    if (!piece || !loss) return [];
    const taken = facts.captures.filter((c) => matches(c, facts.current.id));
    const ok = !wrongOwner && !negative && (count == null ? taken.length > 0
      : count > 0 && taken.length === count && history.length > 0 && history.every((m, i) => m.ply === i + 1));
    return [{ ...check(claim, ok, 'no matching capture in this game'), kind: 'capture', via: ok ? 'game record' : null }];
  }
  const example = !loss && exposed && /\bincluding\b/i.test(text);
  const games = every && !example ? facts.games : refs.flatMap((w) => w.games);
  if (negative || count != null) {
    let reason = negative ? 'no matching escape on record' : 'the number of recorded captures differs';
    const ok = !wrongOwner && games.length > 0 && refs.every((r) => r.games.length) && games.every((g) => {
      if (negative && location) {
        if (count != null && count !== 1) return false;
        // A denial about a particular capturer still identifies a victim.
        // Look up that event without filtering out the actual taker first.
        const captures = facts.captures.filter((c) => sameVictim(c, g.id));
        if (taker && victimOwner == null) return false;
        if (!captures.length) {
          // "Was taken, not by X" still asserts that a capture occurred.
          if (negatedTaker && !inherited) return false;
          return verifiedEscape(g, piece, location[3], humanLost);
        }
        if (!taker) return false;
        reason = 'no verified capture by a different piece';
        if (captures.length !== 1) return false;
        const [capture] = captures;
        return !byTaker(capture.move) && verifiedCapture(g, capture.move, capture.human, piece)
          && uniqueVisitor(g, piece, location[3], humanLost);
      }
      const moves = verifiedGame(g);
      if (!moves) {
        reason = 'the complete move record could not be verified';
        return false;
      }
      const taken = moves.filter((m) => m.captured && (m.color === g.humanColor) !== humanLost
        && pieceOf(m.captured.toUpperCase()) === piece && byTaker(m)
        && (!location || location[3] === (m.isEnPassant() ? m.to[0] + m.from[1] : m.to)));
      if (negative) return !taker && !taken.length && (count == null || count === 1)
        && moves.some((m) => (m.color === g.humanColor) === humanLost && pieceOf(m.san) === piece
          && verifiedEscape(g, piece, m.to, humanLost));
      return count > 0 && taken.length === count;
    });
    return [check(claim, ok, reason)];
  }
  const instances = facts.habits.filter((h) => h.tag === 'hung_piece' || (piece === 'pawn' && h.tag === 'dropped_pawn')).flatMap((h) => h.instances);
  const delayed = /\b(?:eventually|finally|later)\b/i.test(predicate[0]);
  const opportunity = (g, anchor) => instances.some((x) => x.gameId === g.id && (!anchor || norm(x.label) === anchor.key)
    && verifiedMove(g, x, true)
    && x.squares.some((sq, i) => {
      if (location && (location[1].toLowerCase() === 'my' || location[3] !== sq)) return false;
      if (location && /\b(?:to|onto)\b/i.test(location[0]) && (destOf(x.san) !== sq || x.mover !== piece)) return false;
      if (piece && x.pieces[i] !== piece) return false;
      if (!loss) return true;
      const capture = x.outcomes[i]?.capture;
      return capture && (!delayed || capture.ply > x.ply + 1) && verifiedCapture(g, capture, false, x.pieces[i]) && byTaker(capture);
    }));
  // A bare loss can be an exchange, with no hanging tag. Never substitute
  // an unrelated later capture for the fate of a cited move or exposure.
  const supports = (g, anchor) => {
    if (humanLost && opportunity(g, anchor)) return true;
    if (!loss || exposed || (!location && !anchor && !piece)) return false;
    if (location && !/\b(?:on|at)\b/i.test(location[0])) return false;
    const start = anchor && g.moves.get(anchor.key);
    const square = location?.[3] || (start && destOf(start.san));
    const capture = start && hangingOutcome([...g.moves.values()], start.ply, square).capture;
    if (delayed && !(capture?.ply > start?.ply + 1)) return false;
    return facts.captures.some((c) => matches(c, g.id) && (!square || c.square === square)
      && (!start || capture?.ply === c.move.ply) && verifiedCapture(g, c.move, c.human, c.victim));
  };
  const ok = !wrongOwner && games.length > 0 && refs.every((w) => w.games.length)
    && anchors.every((t) => supports(t.game, t)) && games.every((g) => anchors.some((t) => t.game === g) || supports(g));
  return [check(claim, ok, loss ? 'no matching loss on record' : 'no matching exposure on record')];
}

// Keep outcomes with their own time reference and subject. A coordinated
// object can inherit a verb ("lost the rook ... and the bishop ..."), but
// it never inherits another victim's square or its capture.
const RESULT = /\b(?:lost|lose|losing|taken|captured|took|eaten|picked off|snapped up|escaped|got lucky|got away|en prise|hanging|exposed|fell|spared)\b/i;
const refsIn = (s, facts) => [...s.matchAll(REF_RE)].map((m) => resolveRef(m[0], facts, s)).filter(Boolean);

function outcomeParts(text, facts) {
  if (!RESULT.test(text) || !refsIn(text, facts).some((w) => !w.current)) return [{ body: text, start: 0 }];
  const parts = [];
  let start = 0, separator = '';
  for (const m of text.matchAll(/(?:[,;]\s*(?:(?:but|and|while|unlike|whereas)\s+)?|\s+(?:but|and|while|unlike|whereas)\s+)/gi)) {
    const left = text.slice(start, m.index);
    const right = text.slice(m.index + m[0].length);
    const nextVictim = VICTIM.exec(right);
    if (!VICTIM.test(left) || !nextVictim) continue;
    if (nextVictim.index !== 0 && !/^(?:(?:this|last|prior|previous) game|today|tonight|so (?:was|were)|I|you|\w+ games ago|after \d+\.)\b/i.test(right)) continue;
    parts.push({ body: left, start, separator });
    separator = m[0];
    start = m.index + m[0].length;
  }
  parts.push({ body: text.slice(start), start, separator });
  return parts;
}

// Group bare objects with their governing predicate before evaluating any
// victim. An active verb leads its list, a passive verb can close it. An
// explicit new predicate or time reference starts a separate group.
function coordinatedLosses(parts, facts) {
  const groups = new Map();
  const predicates = parts.map(({ body }) => ACTIVE_LOSS.exec(body)?.[0] || PASSIVE_LOSS.exec(body)?.[0]
    || /\b(?:I|you|(?:my|your) (?:knight|rook|bishop|queen|pawn|king)) (?:took|captured)\b/i.exec(body)?.[0]);
  // Only a list separator can connect a victim to the next predicate.
  // A contrast, semicolon or change of game closes the preceding list.
  const joined = parts.map(({ separator, body }) =>
    !/;|\b(?:but|while|unlike|whereas)\b/i.test(separator) && !refsIn(body, facts).length);
  // "A was taken by X and B by Y" omits the second verb. A local
  // by-phrase completes its own clause. Carry only the passive (including
  // its polarity), so Y cannot qualify A or a following list of subjects.
  for (let i = 1; i < parts.length; i++) {
    const { body, separator } = parts[i];
    if (RESULT.test(body) || !predicates[i - 1] || !PASSIVE_LOSS.test(predicates[i - 1])) continue;
    if (/\bunlike\b/i.test(separator) || refsIn(body, facts).length) continue;
    const taker = TAKER.exec(body);
    if (!taker || !/^by /i.test(taker[0]) || !VICTIM.test(body.slice(0, taker.index))) continue;
    predicates[i] = predicates[i - 1];
    parts[i].shared = { inherited: predicates[i] };
  }
  // Resolve the whole run of bare names between predicates together.
  // In "lost A and B, and C and D got taken", C starts a new subject.
  // In "lost A, B, and C" there is no closing passive, so C stays an object.
  const hasResult = parts.map(({ body }, i) => !!predicates[i] || RESULT.test(body));
  const heads = parts.map((_, i) => i);
  for (let i = 0; i < parts.length;) {
    if (hasResult[i]) { i++; continue; }
    const start = i;
    // Only a transitive verb can take another object. A passive can be
    // repeated explicitly ("so was the rook"), but an escape or a
    // completed passive cannot govern a new subject.
    const echo = /^so (?:was|were)\b/i.test(parts[start].body);
    const prior = joined[start] && predicates[start - 1];
    const previous = prior && (echo || !PASSIVE_LOSS.test(prior)) ? start - 1 : -1;
    let boundary = -1;
    do {
      if (/,\s*and\b/i.test(parts[i].separator)) boundary = i;
      i++;
    } while (joined[i] && !hasResult[i]);
    const passive = joined[i] && PASSIVE_LOSS.exec(parts[i].body);
    let subject = i;
    if (passive && !echo) {
      const plural = /\bwere(?:n['’]t)?\b/i.test(passive[0]);
      // "Got" has no number marking. A comma before the final subject
      // can separate it from an active list ("lost A and B, and C got
      // taken"). Otherwise "B and C got taken" shares the capture.
      const got = /\bgot\b/i.test(passive[0]);
      if (plural || got) {
        if (previous < 0) subject = start;
        else if (boundary >= start) subject = boundary;
        else if (plural || !parts[i].separator.includes(',')) subject = start;
      }
    }
    for (let j = start; j < i; j++) heads[j] = j < subject ? previous : i;
  }
  for (const [i, part] of parts.entries()) {
    const head = heads[i];
    if (!predicates[head]) continue;
    if (!groups.has(head)) groups.set(head, []);
    groups.get(head).push(part);
  }
  for (const [head, group] of groups) {
    if (group.length < 2) continue;
    const verb = predicates[head];
    const takers = group.map(({ body }) => TAKER.exec(body)).filter(Boolean);
    const capture = /^(I|you|my|your)(?: (knight|rook|bishop|queen|pawn|king))? (?:took|captured)$/i.exec(verb);
    const captureVictim = capture ? /^(I|my)$/i.test(capture[1]) : undefined;
    const owners = group.map(({ body }) => VICTIM.exec(body)?.[1]).filter((o) => /^(my|your)$/i.test(o));
    const humanLost = owners.length && owners.every((o) => o === owners[0]) ? /^your$/i.test(owners[0]) : undefined;
    for (const part of group) {
      part.shared = { inherited: part === parts[head] ? part.shared?.inherited : verb, humanLost, captureVictim,
        taker: capture?.[2] ? capture : takers.length === 1 ? takers[0] : null };
    }
  }
}

function scopedOutcomes(text, toks, facts, history, replay) {
  // Two current losses followed by a generalization with a dated
  // example. That date belongs only to the example.
  const pair = /^your (knight|queen|bishop|rook) on ([a-h][1-8]) and your (knight|queen|bishop|rook) on ([a-h][1-8]) were both (?:simply )?(?:captured|taken)(?=, and leaving pieces en prise)/i.exec(text);
  if (pair) {
    const moves = (replay || evidence(facts, history)).current;
    return [1, 3].map(i => {
      const token = pair[i] + ' on ' + pair[i + 1];
      const start = i === 1 ? pair[0].indexOf(token) : pair[0].lastIndexOf(token);
      const ok = pair[2] !== pair[4] && moves.some(m => m.color !== facts.current.humanColor &&
        m.to === pair[i + 1] && m.captured && pieceOf(m.captured.toUpperCase()) === pair[i]);
      return { token, span: [start, start + token.length], ok, kind: 'capture', via: ok ? 'game record' : null };
    });
  }
  const parts = outcomeParts(text, facts);
  if (parts.length === 1) return [...historicalOutcomeChecks(text, toks, facts), ...outcomeChecks(text, toks, facts)];
  coordinatedLosses(parts, facts);
  let scope;
  return parts.flatMap(({ body, start, shared }) => {
    const refs = refsIn(body, facts);
    if (refs.length) scope = refs;
    scope ||= refsIn(text, facts);
    const local = attribute(body, facts, history);
    const checks = [...historicalOutcomeChecks(body, local, facts, scope, shared, history),
      ...outcomeChecks(body, local, facts, scope.filter((w) => !w.current).flatMap((w) => w.games), shared)];
    return checks.map((c) => ({ ...c, span: c.span.map((at) => start + at) }));
  });
}

function claimChecks(text, facts, history, voss, fens = [], scoped, present, replay, comparisons, dated) {
  const out = [];
  const toks = attribute(text, facts, history).filter(t => {
    const move = present?.get(t.start);
    return !move?.legalHere && !move?.alternative && !move?.replacement;
  });
  const games = namedGames(facts, text, text) || [];
  const positions = positionChecks(text, games, facts, history, namedGames);
  const offers = exposureChecks(text, facts, games, history);
  // A dated victim need not have moved on its exposure turn.
  const examples = comparisons.filter(c => c.kind === 'board event' || /^including /i.test(c.token));
  // A verified collection owns its entire quantity. In "every single
  // one in those four games", one is a pronoun, not a second tally.
  const quantities = [...positions, ...offers, ...comparisons].filter(p => p.kind === 'count');
  out.push(...positions, ...offers);
  // A range of dated examples has one predicate but different games.
  // The collection verifier binds each endpoint to its own event.
  // A paired placement also binds its second location to a different board.
  const outcomes = comparisons.some(c => c.datedRange || c.pairedPlacement)
    ? [] : scopedOutcomes(text, toks, facts, history, replay);
  out.push(...historyChecks(text, toks, facts, scoped), ...outcomes, ...placementChecks(text, toks, facts));
  out.push(...lastGamesChecks(text, toks, facts), ...repeatChecks(text, toks, facts, history, fens, replay), ...pawnFileChecks(text, facts), ...likeRefChecks(text, toks, facts), ...sameSquareLiveChecks(text, facts, history));
  out.push(...attributionChecks(toks, facts, text, scoped), ...countChecks(text, toks, facts, facts.liveTags || [], history).filter(c =>
      !quantities.some(p => p.span[0] <= c.span[0] && p.span[1] >= c.span[1])), ...developmentChecks(text, toks, facts, history),
    ...pawnTakerChecks(text, toks, facts, facts.liveTags || []), ...sameMoveChecks(text, facts), ...sameSquareChecks(text, facts), ...gameNumberChecks(text, facts), ...moveNumberChecks(text, facts, [...outcomes, ...positions, ...examples], present, history, dated));
  return out;
}

// ---- the board and the captures in an earlier game, for verify-claims.js ----
// Arbiter (6c04da2): four true callbacks were withheld because their board phrase about an earlier game was checked
// against this game or the evidence text: "last game you ... dropped your bishop on a6" ("your bishop on a6"),
// "last game you put your queen on g4 with 7.Qg4", "last game, where 3.Bg5 handed me a bishop". These read the
// earlier games' moves from the callback facts instead.
// The earlier games a clause speaks of: those it names, else every earlier game.
// The earlier games a clause names ("last game", "two games ago", "game 3"), or null when it names none or the facts
// do not have it (then nothing on record can say).
export function namedGames(facts, clause, sentence) {
  if (!facts) return null;
  const refs = [...String(clause).matchAll(REF_RE)];
  if (!refs.length) return null;
  const named = refs.map((m) => resolveRef(m[0], facts, sentence)).filter((w) => w && !w.current);
  const games = named.flatMap((w) => w.games);
  return games.length ? games : null;
}
function gamesOf(facts, clause, sentence) {
  const named = [...String(clause).matchAll(REF_RE)].map((m) => resolveRef(m[0], facts, sentence)).filter((w) => w && !w.current);
  return named.length ? named.flatMap((w) => w.games) : facts.games;
}
// Did a piece of that type (and side: 'human', 'voss' or null for either) stand on that square in the earlier game:
// moved there, or standing there before one of the player's moves on record. null when nothing on record can say.
export function earlierStood(facts, { type, sq, side = null }, clause, sentence) {
  if (!facts?.games?.length) return null;
  const games = gamesOf(facts, clause, sentence);
  if (!games.length) return null;
  const P = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
  return games.some((g) => [...g.moves.values()].some((mv) => {
    if ((side == null || (side === 'human') === !!mv.human) && pieceOf(norm(mv.san)) === P[type] && destOf(mv.san) === sq) return true;
    if (!mv.fenBefore) return false;
    const p = boardOf(mv.fenBefore)[sq];
    const humanColor = g.humanColor;
    return !!p && p.type === type && (side == null || (side === 'human') === (p.color === humanColor));
  }));
}
// "3.Bg5 handed me a bishop": in the earlier game with that move, did my reply take a piece of that type where it
// landed. true / false, or null when the reply is not on record.
export function earlierTook(facts, label, type, clause, sentence) {
  if (!facts?.games?.length) return null;
  const key = norm(label).replace(/^(\d+)\.(\.\.)?\s?/, (m, n, b) => `${n}${b ? '...' : '.'}`);
  const named = gamesOf(facts, clause, sentence).filter((g) => g.moves.has(key));
  const games = named.length || namedGames(facts, clause, sentence) ? named : facts.games.filter((g) => g.moves.has(key));
  const verdicts = games.map((g) => {
    const mv = g.moves.get(key);
    if (!mv.human) return false;
    if (/\b(?:later|eventually|finally (?:took|ate|captured)|next move|next turn)\b/i.test(clause) && !/\bmoves? later\b/i.test(clause)) {
      const seen = facts.habits.flatMap((h) => h.instances).filter((x) => x.gameId === g.id && x.ply === mv.ply);
      return seen.some((x) => x.outcomes.some((o, i) => o.capture && verifiedCapture(g, o.capture, false, x.pieces[i]) && o.capture.ply > mv.ply + 1 && x.pieces[i] === type));
    }
    const later = new RegExp('\\b(' + NW + ') moves? later\\b', 'i').exec(clause);
    const square = /\bon ([a-h][1-8])\b/i.exec(clause)?.[1];
    if (later && square) {
      if (!mv.fenBefore) return false;
      try {
        const c = new Chess(mv.fenBefore);
        c.move(mv.san);
        const p = c.get(square);
        if (!p || p.color !== g.humanColor || PIECE[p.type.toUpperCase()] !== type) return false;
        const { capture } = hangingOutcome([...g.moves.values()], mv.ply, square);
        return capture?.ply === mv.ply + 2 * numOf(later[1]) + 1 && !!verifiedMove(g, capture, false)?.captured;
      } catch { return false; }
    }
    const reply = [...g.moves.values()].find((x) => x.ply === mv.ply + 1);
    if (!reply) return null;
    // A move can hang a stationary piece. Read the actual victim from
    // the verified reply instead of inferring it from the preceding move.
    const victim = verifiedMove(g, reply, false)?.captured;
    if (!victim) return false;
    const kind = pieceOf(victim.toUpperCase());
    return type === 'piece' ? kind !== 'pawn' : type === 'exchange' ? kind === 'rook' : kind === type;
  }).filter((v) => v !== null);
  return verdicts.length ? verdicts.every(Boolean) : null;
}
