// Checks of what Voss says about earlier games, against the callback facts (callbacks.js), which the verify context
// carries as `past.callbacks`. Arbiter (8586496) found four wrong details the move-token check let through, because a
// move that exists in some earlier game passed whatever was said about it:
//  - which game: "That's 13.Bc5 last game, 6.Ba6 the game before" (13.Bc5 was two games ago, 6.Ba6 last game)
//  - how many times: "twice now you've just set a bishop down ..." (it was four times)
//  - the board in that game: "4.Qa4+ from last game ... while your knights were still asleep" (2.Nf3 had been played)
//  - which piece: "another quiet queen shuffle like 26.a3 and 20.Rac1" (neither is a queen move)
// Each claim here is checked when it is parsed; a false one fails the sentence like an unverifiable move.
import { Chess } from 'chess.js';
import { SAN_RE } from './chess/motifs.js';
import { boardOf } from './verify-board.js';
import { NW, OW, numOf, COUNT_CAP } from './numwords.js';
import { distinctPieces } from './habit-kinds.js';

const norm = (s) => String(s || '').replace(/[+#!?]/g, '');
const PIECE = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };
const pieceOf = (san) => (/^O-O/.test(san) ? 'king' : PIECE[san[0]] || 'pawn');
const PIECES = '(?:king|queen|rook|bishop|knight|pawn|piece|minor piece)';

// Which game a phrase names.
const REF_RE = new RegExp([
  `\\b(?:the\\s+|that\\s+|our\\s+|your\\s+)?(?:last|previous|prior)\\s+(?:game|time|round|match|outing)\\b`,
  `\\b(?:the\\s+)?game\\s+before(?:\\s+(?:last|that))?\\b`,
  `\\b${NW}\\s+games?\\s+ago\\b`,
  `\\bgame\\s+${NW}(?:'s)?(?![\\w])`,
  `\\b(?:our|your|the|that)\\s+${OW}\\s+game\\b(?!\\s+in\\s+a\\s+row)`,
  `\\b(?:earlier\\s+)?(?:this|tonight's|today's)\\s+game\\b`,
  `\\b(?:earlier\\s+)?(?:today|tonight)\\b`,
].join('|'), 'gi');

function resolveRef(text, facts, sentence) {
  const t = text.toLowerCase();
  const games = facts.games;
  const byNum = (n) => games.filter((g) => g.num === n);
  if (/\b(?:this|tonight's|today's)\s+game\b/.test(t)) return { current: true, games: [] };
  if (/\b(?:today|tonight)\b/.test(t)) {
    const today = facts.current?.date || games[0]?.date;
    return { current: true, games: games.filter((g) => today && g.date === today) };
  }
  let m;
  if ((m = t.match(new RegExp(`(${NW})\\s+games?\\s+ago`)))) return { games: games.filter((g) => g.ago === numOf(m[1])) };
  if (/game\s+before/.test(t)) {
    if (/before\s+last/.test(t)) return { games: games.filter((g) => g.ago === 2) };
    // "13.Bc5 last game, 6.Ba6 the game before": the one before last; alone it may also mean the game before this one
    return { games: games.filter((g) => g.ago === 2 || (!/\b(?:last|previous|prior)\s+(?:game|time)\b/i.test(sentence) && g.ago === 1)) };
  }
  // "last time" may also mean earlier in this game
  if (/\blast\s+time\b/.test(t)) return { current: true, games: games.filter((g) => g.ago === 1) };
  if (/\b(?:last|previous|prior)\s+(?:game|time|round|match|outing)/.test(t)) return { games: games.filter((g) => g.ago === 1) };
  // "Game four, and ...": the number of this game names this game
  if ((m = t.match(new RegExp(`game\\s+(${NW})`))) || (m = t.match(new RegExp(`(${OW})\\s+game`)))) {
    const n = numOf(m[1]);
    return n === facts.current?.num ? { current: true, games: [] } : { games: byNum(n), num: n };
  }
  return null;
}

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
    const after = refs.find((r) => !r.used && !/^['’]s\b/.test(text.slice(r.end)) && r.start >= tk.end && r.end <= stop && /^[\s]*(?:[\w']+\s+){0,3}$/.test(text.slice(tk.end, r.start)) && !/[,;:.!?—–(]/.test(text.slice(tk.end, r.start)));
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

function attributionChecks(toks, facts) {
  const out = [];
  for (const tk of toks) {
    if (!tk.where) continue;
    const span = [Math.min(tk.start, tk.ref.start), Math.max(tk.end, tk.ref.end)];
    const token = tk.ref.start > tk.start ? `${tk.raw} … ${tk.ref.text}` : `${tk.ref.text} … ${tk.raw}`;
    const inNamed = tk.where.games.some((g) => g.moves.has(tk.key));
    const ok = inNamed || (!!tk.where.current && tk.inCurrent);
    const g = tk.where.games.find((x) => x.moves.has(tk.key));
    out.push({ token, ok, via: ok ? (g ? `earlier game record (game ${g.num}, ${agoText(g.ago)})` : 'history') : null, span, kind: 'which game' });
  }
  return out;
}
const agoText = (n) => (n === 1 ? 'last game' : `${n} games ago`);

// ---- counts: "twice now", "the third time", "four bishops in three games", "every game" ----
const KEYWORDS = [
  [/\b(?:hang\w*|hung|en\s+prise|loose|for\s+free|(?:can|could)\s+(?:just\s+|simply\s+)?(?:be\s+)?tak\w+|unguarded|undefended|blunder\w*|drop\w*|wander\w*|parked|gift\w*|giveaway\w*|freebie\w*|donat\w*|offer\w*)\b/i, ['hung_piece', 'dropped_pawn']],
  [/\bsame\s+piece\b|\bmov\w+\s+(?:it|that\s+\w+|the\s+same\s+\w+)\s+(?:again|twice)\b/i, ['development_issue']],
  [/\bthreat\w*\b/i, ['missed_threat']],
  [/\bmate\b/i, ['allowed_mate']],
  [/\bdevelop\w*|asleep|sleeping|at\s+home|uncastled|castl\w*|king\s+in\s+the\s+(?:middle|centre|center)\b/i, ['development_issue', 'king_safety_issue']],
  [/\bpawn\s+(?:structure|weakness)\w*|doubled|isolated\b/i, ['pawn_structure_issue']],
  [/\bexchange|trade\w*\b/i, ['bad_exchange']],
  [/\btactic\w*|fork\w*|pin\w*|skewer\w*\b/i, ['walked_into_tactic', 'missed_tactic']],
  [/\baimless|quiet|shuffl\w*|drift\w*\b/i, ['positional_inaccuracy']],
];
const GIFTS = 'gifts|giveaways|freebies|presents|donations';
function countClaims(text) {
  const out = [];
  const taken = [];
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
    push(m, { n: numOf(m[1] || m[2]) });
  }
  for (const m of text.matchAll(new RegExp(`\\b(?:uncastled|without\\s+castling|not\\s+castled)\\b(?:\\s+[\\w']+){0,4}?\\s+in\\s+(${NW})\\s+(?:of\\s+(?:our|your|the|these)\\s+)?games\\b`, 'gi'))) {
    const at = m.index + m[0].search(/\bin\s+\S+\s+(?:of\s+\w+\s+)?games\b/i);
    push(m, { n: numOf(m[1]) }, [at, m.index + m[0].length], m[0].slice(at - m.index));
  }
  for (const m of text.matchAll(new RegExp(`\\b(${NW})\\s+of\\s+(?:our|your|the|these)\\s+games\\b`, 'gi'))) push(m, { games: numOf(m[1]), gamesOnly: true });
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
    // "moved the same piece twice like this": what the move was, not a count (Arbiter 8409103, G8-W1)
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

function countChecks(text, toks, facts, live) {
  const claims = countClaims(text);
  if (!claims.length) return [];
  const maybe = !aboutEarlier(text, toks) && !THIS_GAME.test(text);
  // a count above five is withheld wherever it stands (#77, #78: "That's the twelfth piece left en prise" got no check)
  const anyOver = claims.some((c) => [c.n, c.streak, c.games].some((x) => x != null && x > COUNT_CAP));
  if (maybe && !MAYBE_EARLIER.test(text) && !anyOver) return [];
  const habits = habitsFor(text, toks, facts, live);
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
    const home = whole ? null : homeNamed(text);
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
    if (oneGame) {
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
      const pool = unc && !whole ? [{ tag: 'development_issue', instances: [] }] : habits;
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
      ok = okOn(false) || (maybe && okOn(true));
    }
    let okMove = !ok && !oneGame && !piece && !c.every && !c.streak && !c.ord && !c.top && c.games == null && sameMove(c.n);
    // no exact running count above five, whatever the record says (Gambit's decision on #77): one wrong tag would
    // make every count after it wrong
    const over = [c.n, c.streak, c.games].some((x) => x != null && x > COUNT_CAP);
    if (over) { ok = false; okMove = false; }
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
function developmentChecks(text, toks, voss) {
  const out = [];
  const res = [
    new RegExp(`\\b(?:(my|your|his|their)\\s+)?(knights?|bishops?|minor\\s+pieces)\\b(?:\\s+[\\w']+){0,3}?\\s+(?:still\\s+)?${ASLEEP}`, 'gi'),
    new RegExp(`\\b(?:(my|your|his|their)\\s+)?(?:undeveloped|sleeping|unmoved)\\s+(knights?|bishops?|minor\\s+pieces)\\b`, 'gi'),
  ];
  for (const re of res) for (const m of text.matchAll(re)) {
    const cited = toks.filter((t) => t.game && t.game.moves.get(t.key)?.fenBefore);
    if (!cited.length) continue;
    const at = m.index;
    const tk = cited.reduce((a, b) => (Math.abs(b.start - at) < Math.abs(a.start - at) ? b : a));
    const g = tk.game;
    const color = m[1]?.toLowerCase() === 'my' ? (voss || (g.humanColor === 'w' ? 'b' : 'w')) : g.humanColor;
    if (!color) continue;
    const board = boardOf(g.moves.get(tk.key).fenBefore);
    const kind = m[2].toLowerCase();
    const types = /minor/.test(kind) ? ['n', 'b'] : [kind[0] === 'k' ? 'n' : 'b'];
    const plural = /s$/.test(kind);
    const own = Object.entries(board).filter(([, p]) => p.color === color && types.includes(p.type));
    const home = own.filter(([sq, p]) => HOME[color][p.type].includes(sq));
    const ok = own.length > 0 && (plural ? home.length === own.length : home.length > 0);
    out.push({ token: `${m[0]} … ${tk.raw}`, ok, via: ok ? `position before ${tk.raw} in game ${g.num}` : null, span: [Math.min(at, tk.start), Math.max(at + m[0].length, tk.end)], kind: 'earlier position' });
  }
  return out;
}

// ---- what could take it: "every one of them left where a pawn of mine could bite it", "both eaten by a pawn" ----
// Checked on the position after each earlier move named (or, for "every one of them" / "both", each instance of the
// habit counted, of the piece named): a pawn of the other side must attack the square, and for "eaten by a pawn" the
// reply must be a pawn capture there. Run on 6e4d1d3: 6.Bh4 was taken by a bishop, with no pawn on it.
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
      if (mv?.human) inst.push({ fenBefore: mv.fenBefore, san: mv.san, label: mv.label, reply: replyIn(t.game, mv.ply) });
    }
  }
  inst = inst.filter((x) => x.fenBefore);
  if (!inst.length) return [];
  const out = [];
  for (const [m, eaten] of [[can, false], [ate, true]]) {
    if (!m) continue;
    const bad = inst.filter((x) => {
      const a = afterMove(x.fenBefore, x.san);
      if (!a) return false;
      if (eaten) {
        if (!x.reply?.san) return false; // not on record: not checked
        return !(/^[a-h]x/.test(x.reply.san) && (x.reply.uci ? x.reply.uci.slice(2, 4) === a.to : x.reply.san.includes(a.to)));
      }
      return !a.c.attackers(a.to, a.opp).some((sq) => a.c.get(sq)?.type === 'p');
    });
    out.push({ token: m[0], ok: !bad.length, via: bad.length ? null : `position after ${inst.map((x) => x.label).join(', ')}`, span: [m.index, m.index + m[0].length], kind: 'earlier position' });
  }
  return out;
}
const replyIn = (g, ply) => { for (const mv of g.moves.values()) if (mv.ply === ply + 1) return { san: mv.san, uci: null }; return null; };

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
  const human = facts.current ? (facts.games[0]?.humanColor || null) : null;
  for (const m of text.matchAll(new RegExp(`(${SAN_RE.source})\\s+again\\b`, 'g'))) {
    const raw = m[1].trim();
    const num = raw.match(/^(\d+)\.(\.\.)?\s?/);
    const san = norm(raw.replace(/^\d+\.(\.\.)?\s?/, ''));
    if (!/^(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?|O-O(?:-O)?)$/.test(san)) continue;
    // only the player's own move: the one just played, or a numbered move of their colour
    const mine = num ? (num[2] ? 'b' : 'w') === (facts.current?.humanColor || human) : !!facts.liveSan && norm(facts.liveSan) === san;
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
  for (const m of text.matchAll(new RegExp(`\\b(?:the\\s+)?(?:exact|same|identical)\\s+(?:same\\s+)?move\\s+(?:as|from|you\\s+played)\\s+((?:${REF_RE.source}))`, 'gi'))) {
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
// "your bishop strolled to c7 on move 11" (last game), "hopped to h6 twice, once on move four": a move of the player's
// with that number in the earlier game, of the piece and to the square named before it in the sentence
function moveNumberChecks(text, facts) {
  const out = [];
  if (THIS_GAME.test(text)) return out;
  const refs = [...text.matchAll(REF_RE)].map((m) => ({ m, w: resolveRef(m[0], facts, text) })).filter((r) => r.w && !r.w.current);
  if (!refs.length) return out;
  for (const m of text.matchAll(new RegExp(`\\b(?:on|at|by)\\s+move\\s+(${NW})\\b`, 'gi'))) {
    const n = numOf(m[1]);
    const before = text.slice(0, m.index);
    // the piece and the square of this clause or the one before it
    const from = Math.max(0, before.search(/[^,;:]*[,;:][^,;:]*$/));
    const near = before.slice(from);
    const piece = [...near.matchAll(/\b(king|queen|rook|bishop|knight|pawn)s?\b/gi)].at(-1)?.[1]?.toLowerCase() || null;
    const sq = [...near.matchAll(/\b([a-h][1-8])\b/g)].at(-1)?.[1] || null;
    if (!piece && !sq) continue;
    if (/\b(?:my|I)\b/.test(near.slice(-40)) && !/\byour\b/i.test(near)) continue; // Voss's own move: compact records may not have it
    const cl = clauseOf(text, [m.index, m.index + m[0].length]);
    const ref = refs.find((r) => r.m.index >= cl.start && r.m.index < cl.end) || refs.filter((r) => r.m.index < m.index).at(-1) || refs[0];
    const ok = ref.w.games.some((g) => [...g.moves.values()].some((mv) => mv.human && parseInt(mv.label, 10) === n
      && (!piece || pieceOf(norm(mv.san)) === piece) && (!sq || destOf(mv.san) === sq)));
    out.push({ token: m[0], ok, via: ok ? 'earlier game record' : null, span: [m.index, m.index + m[0].length], kind: 'earlier position' });
  }
  return out;
}
// "Game fifteen, and I'm still black.": the number of this game or of an earlier one
function gameNumberChecks(text, facts) {
  // "Game fifteen, and ...", "Round two:": the opener names this game ("Game three's 6.Ba6" names an earlier one)
  const m = text.match(new RegExp(`^\\s*(?:game|round)\\s+(${NW})(?=\\s*(?:[,:;.!—–]|and\\b))`, 'i'));
  if (!m || !facts.current?.num) return [];
  const ok = numOf(m[1]) === facts.current.num;
  return [{ token: m[0].trim(), ok, via: ok ? 'number of this game' : null, span: [m.index, m.index + m[0].length], kind: 'which game' }];
}

export function verifyCallbacks(sentence, { history = [], past = null, voss = null } = {}) {
  const text = String(sentence).replace(/[’]/g, "'");
  const out = [...pieceChecks(text)];
  const facts = past?.callbacks;
  if (!facts?.games) return out;
  out.push(...againChecks(text, facts, history));
  if (/\?\s*$/.test(text) && !/[.!]/.test(text)) {
    // a question asserts nothing else, but what comes before "here's my question:" does (Arbiter 8409103, G6-2:
    // "You've also reached move ten without castling three times now, so here's my question: can ...?")
    const cut = text.lastIndexOf(':');
    if (cut < 0) return out;
    return [...out, ...claimChecks(text.slice(0, cut), facts, history, voss)];
  }
  return [...out, ...claimChecks(text, facts, history, voss)];
}
function claimChecks(text, facts, history, voss) {
  const out = [];
  const toks = attribute(text, facts, history);
  out.push(...attributionChecks(toks, facts), ...countChecks(text, toks, facts, facts.liveTags || []), ...developmentChecks(text, toks, voss),
    ...pawnTakerChecks(text, toks, facts, facts.liveTags || []), ...sameMoveChecks(text, facts), ...sameSquareChecks(text, facts), ...gameNumberChecks(text, facts), ...moveNumberChecks(text, facts));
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
  if (!facts?.games?.length) return null;
  const named = [...String(clause).matchAll(REF_RE)].map((m) => resolveRef(m[0], facts, sentence)).filter((w) => w && !w.current);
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
  const games = named.length ? named : facts.games.filter((g) => g.moves.has(key));
  const verdicts = games.map((g) => {
    const mv = g.moves.get(key);
    const reply = [...g.moves.values()].find((x) => x.ply === mv.ply + 1);
    if (!reply) return null;
    const to = destOf(mv.san);
    const took = /x/.test(reply.san) && destOf(reply.san) === to;
    const kind = pieceOf(norm(mv.san));
    return took && (type === 'piece' ? kind !== 'pawn' : type === 'exchange' ? kind === 'rook' : kind === type);
  }).filter((v) => v !== null);
  return verdicts.length ? verdicts.every(Boolean) : null;
}
