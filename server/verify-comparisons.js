// Comparisons need a single witness for the move, the occupant and its fate.
// Follow both armies, retaining the starting square even across captures.
import { Chess } from 'chess.js';
import { verifiedGame, verifiedMove } from './verify-record.js';
import { NW, OW, numOf, COUNT_CAP } from './numwords.js';
import { pieceOfSan } from './habit-kinds.js';

const norm = s => s.replace(/[+#!?]/g, '');
const type = p => p && pieceOfSan(p.toUpperCase());
function track(moves) {
  const at = new Map(), events = [];
  for (const m of moves) {
    const from = at.get(m.from) || m.from;
    const sq = m.isEnPassant() ? m.to[0] + m.from[1] : m.to;
    events.push({ m, from, victim: m.captured && (at.get(sq) || sq), sq });
    at.delete(sq);
    at.delete(m.from);
    at.set(m.to, from);
    if (m.isKingsideCastle() || m.isQueensideCastle()) {
      const rook = (m.isKingsideCastle() ? 'h' : 'a') + m.from[1];
      at.set((m.isKingsideCastle() ? 'f' : 'd') + m.from[1], at.get(rook) || rook);
      at.delete(rook);
    }
  }
  return { at, events };
}

// Count only the journeys of the cited individual, including its first.
export function tripNumber(moves, ply) {
  if (!moves?.[ply - 1]) return null;
  const { events } = track(moves.slice(0, ply));
  return events.filter(e => e.from === events.at(-1).from).length;
}

function currentMoves(history) {
  const board = new Chess(), moves = [];
  try {
    for (const h of history) {
      const m = board.move(h.san);
      if (h.ply !== moves.length + 1 || h.color !== m.color || (h.uci && h.uci !== m.lan)) return [];
      moves.push(m);
    }
    return moves;
  } catch { return []; }
}

function receipt(m, ok, kind = 'earlier position') {
  return { token: m[0], span: [m.index, m.index + m[0].length], kind, ok: !!ok,
    via: ok ? 'earlier game record' : null, ...(!ok && { why: 'the recorded games do not support this comparison' }) };
}

function pawnIdentity(text, games, history, humanColor) {
  const pawn = /\b(my|your|the|that) (?:exact )?(?:([a-h][1-8])[- ])?pawn (?:that )?(?:took|ate|captured) (your|my|the) (knight|bishop|rook|queen|pawn) on ([a-h][1-8])/i.exec(text);
  const exact = /\bthat exact (knight|bishop|rook|queen|pawn) on ([a-h][1-8]).*?\b(?:taken|eaten|captured) by that exact pawn/i.exec(text);
  if ((!exact && !pawn) || !games.length) return [];
  const origin = /\b(?:started|began|originated|came) (?:on|from|at) ([a-h][1-8])/i.exec(text)?.[1];
  const human = pawn ? /^your$/i.test(pawn[1]) || /^my$/i.test(pawn[3]) : /\byour [a-h][1-8][- ]pawn/i.test(text);
  const square = exact?.[2] || pawn[5], victim = (exact?.[1] || pawn[4]).toLowerCase();
  const livePawn = /\b(my|your) ([a-h][1-8])[- ]pawn/i.exec(text)?.[2];
  const live = exact && track(currentMoves(history));
  const livePiece = sq => live.events.findLast(e => e.m.to === sq)?.m;
  const ok = games.length && games.every(g => {
    const moves = verifiedGame(g);
    if (!moves) return false;
    return track(moves).events.some(({ m, from, victim: id, sq }) => {
      if (m.piece !== 'p' || (m.color === g.humanColor) !== human || sq !== square || type(m.captured) !== victim) return false;
      if (exact) return live.at.get(square) === id && live.at.get(livePawn) === from
        && livePiece(livePawn)?.piece === 'p' && (livePiece(livePawn).color === humanColor) === human
        && type(livePiece(square)?.piece) === victim && (livePiece(square).color === humanColor) !== human;
      if (/^(my|your)$/i.test(pawn[1]) && /^your$/i.test(pawn[1]) !== human) return false;
      if (/^(my|your)$/i.test(pawn[3]) && /^your$/i.test(pawn[3]) === human) return false;
      return (!origin || origin === from) && (!pawn[2] || pawn[2] === from || pawn[2] === m.from);
    });
  });
  return [receipt({ index: 0, 0: text }, ok)];
}

const exposure = /\b(?:undefended|no defender|hung|hanging|en prise|exposed|unprotected)\b/i;
const capture = /\b(?:took|won|captured|ate|taken|eaten|lost|fell|disappeared)\b/i;
const immediate = /\b(?:immediately|straight away|right away|in reply|next move)\b/i;
const escape = /\b(?:escaped|got away|survived)\b/i;

function comparison(text, previous, toks, games) {
  const follow = /^(?:this|that|it|the same thing)\b.*\b(?:earlier games|last game|previous game|games ago|game \d+)/i.test(text);
  // A list after a colon supplies examples, not a new subject. An
  // explicit comparison to exposure alone doesn't imply a later loss.
  const subject = follow ? previous.split(':')[0] : text;
  const exposureOnly = /^(?:this|that) (?:exposure|hang|offer)\b/i.test(text);
  const named = /\b(?:your|my|the|a) (queen|knight|bishop|rook|pawn) (?:went|landed|was|hung|fell|escaped)\b/i.exec(subject);
  const move = new RegExp('\\b(?:a |the )?(queen|rook|knight|bishop|pawn) move on move (' + NW + ')', 'i').exec(text);
  const inherited = follow && toks.length && (exposureOnly || exposure.test(subject) || capture.test(subject) || escape.test(subject));
  if (!games.length || !(move || inherited)) return [];
  const ok = games.length && games.every(g => {
    const moves = verifiedGame(g);
    if (!moves) return false;
    const { events } = track(moves);
    const actor = !/\b(?:my (?:piece|knight|bishop|rook|queen)|you (?:took|captured|ate) it)\b/i.test(subject);
    const side = actor ? g.humanColor : g.rec.aiColor;
    const anchors = move ? [2 * numOf(move[2]) - 1 - Number(side === 'w')]
      : toks.filter(t => !t.where || t.where.games.includes(g)).map(t => g.moves.get(t.key)?.ply - 1);
    return anchors.length && anchors.every(i => {
      const start = events[i];
      const piece = move?.[1] || named?.[1];
      if (!start || start.m.color !== side || (piece && type(start.m.piece) !== piece.toLowerCase())) return false;
      const square = start.m.to;
      const board = new Chess(start.m.after);
      if ((exposureOnly || exposure.test(subject)) && (!board.isAttacked(square, board.turn()) || board.isAttacked(square, start.m.color))) return false;
      if (exposureOnly) return true;
      const rest = events.slice(i + 1);
      const next = rest.find(e => e.from === start.from || e.victim === start.from);
      if (capture.test(subject)) {
        const delayed = /\b(?:later|eventually|finally)\b/i.test(subject);
        if (next?.victim !== start.from || (immediate.test(subject) && next !== rest[0]) || (delayed && next === rest[0])) return false;
      }
      if (escape.test(subject) && (/entire game/i.test(subject) ? rest.some(e => e.victim === start.from) : next?.from !== start.from)) return false;
      return true;
    });
  });
  return [receipt({ index: 0, 0: text }, ok)];
}

export function comparisonChecks(text, previous, toks, games, facts, history) {
  const out = [...pawnIdentity(text, games, history, facts.current?.humanColor), ...comparison(text, previous, toks, games)];
  const ordinal = new RegExp('\\b(your|my) (' + OW + ') game (?:opening with|playing) it(?: on move (' + NW + '))?', 'i').exec(text);
  const trip = new RegExp("([KQRBN][a-h][1-8]), (?:the )?(knight|bishop|rook|queen)'s (" + OW + ") trip", 'i').exec(text);
  const copied = /\bstraight out of games?\b.*/i.exec(text);
  if (toks.length && (ordinal || copied)) {
    const tk = toks[0], human = !ordinal || /^your$/i.test(ordinal[1]);
    const has = (moves, color) => moves?.some((m, i) => i + 1 === tk.num * 2 - (tk.color === 'w' ? 1 : 0)
      && (m.color === color) === human && norm(m.san) === tk.san);
    const current = has(currentMoves(history), facts.current?.humanColor);
    if (ordinal) {
      const n = numOf(ordinal[2]), prior = facts.games.map(g => has(verifiedGame(g), g.humanColor));
      out.push(receipt(ordinal, current && prior.every(x => x != null) && n <= COUNT_CAP && n === 1 + prior.filter(Boolean).length
        && (!ordinal[3] || numOf(ordinal[3]) === tk.num), 'count'));
    } else out.push(receipt(copied, current && games.length && games.every(g => has(verifiedGame(g), g.humanColor))));
  }
  if (trip && games.length) {
    const matches = (moves, color) => {
      if (!moves) return false;
      return moves.some((m, i) => m.color === color && norm(m.san) === trip[1] && type(m.piece) === trip[2]
        && tripNumber(moves, i + 1) === numOf(trip[3]));
    };
    out.push(receipt(trip, matches(currentMoves(history), facts.current?.humanColor) && games.every(g => matches(verifiedGame(g), g.humanColor))));
  }
  return out;
}

const deadline = new RegExp('\\b(?:by |at |on |reached )move (' + NW + ')', 'i');
const total = new RegExp('\\ball (?:of )?(?:our )?(' + NW + ') (?:of our )?(previous |earlier |prior )?games\\b', 'i');
export function positionChecks(text, games, facts, history) {
  const when = deadline.exec(text);
  const home = [...text.matchAll(/\b([a-h][1-8]) (knight|bishop)\b/gi)];
  const castling = /\b(?:uncastled|castled|castling)\b/i.test(text);
  const all = total.exec(text);
  if (!when || (!castling && !home.length) || (!games.length && !all && !/earlier games|every game/i.test(text))) return [];
  const n = numOf(when[1]);
  const body = all && all.index > when.index ? text.slice(0, all.index) : text;
  const negative = /uncastled|without|hadn't|not |never/i.test(body);
  const human = !/\b(?:I(?:'ve)? (?:castled|reached|hadn't)|my king)/i.test(body);
  function matches(moves, color) {
    const side = human ? color : color === 'w' ? 'b' : 'w';
    const ply = 2 * n - (side === 'w' ? 1 : 0);
    if (!moves?.length || !moves[ply - 1]) return false;
    const before = moves.slice(0, ply).filter(m => m.color === side);
    const castle = before.find(m => /^O-O/.test(m.san));
    if (castling && (!!castle === negative || !negative && /^on /i.test(when[0]) && castle !== before.at(-1))) return false;
    const board = new Chess(before.at(-1).after);
    return home.every(([, sq, piece]) => board.get(sq)?.color === side && type(board.get(sq).type) === piece.toLowerCase());
  }
  const group = all || !games.length ? facts.games : games;
  const prior = group.map(g => {
    // Legacy compaction omitted unrelated replies. A personal castling
    // deadline needs all of that player's turns through the deadline.
    const side = human ? g.humanColor : g.rec.aiColor;
    const byPly = new Map([...g.moves.values()].map(m => [m.ply, m]));
    const turns = [];
    for (let i = 1; i <= n; i++) {
      const ply = i * 2 - Number(side === 'w');
      const m = verifiedMove(g, byPly.get(ply), human);
      if (!m) return false;
      turns[ply - 1] = m;
    }
    return matches(turns, g.humanColor);
  });
  const include = history.length > 0 && (all ? !all[2] : /every game|same story|picture we've seen/i.test(text));
  const ok = group.length && (all || games.length || /every game/i.test(text) ? prior.every(Boolean) : prior.some(Boolean))
    && (!include || matches(currentMoves(history), facts.current?.humanColor))
    && (!all || numOf(all[1]) === group.length + Number(include));
  return [receipt({ index: 0, 0: text.slice(0, all ? all.index + all[0].length : text.length) }, ok, all ? 'count' : 'earlier position')];
}

const offerCount = new RegExp('\\b(knight|bishop|rook|queen)s? on ([a-h][1-8]) (once|twice|thrice|' + NW + ' times)\\b', 'i');
// A count in this game can describe the same stationary piece twice.
// Restrict cross-game deduplication to a historical offer or repeated habit.
export function repeatedOffer(text) {
  return /\b(?:keep (?:leaving|offering)|across (?:our )?games|in earlier games|in our games)\b/i.test(text)
    && offerCount.test(text);
}

export function exposureChecks(text, facts, games, history) {
  const out = [];
  const all = /\b(?:hung (?:a |your )?(piece|bishop|knight|rook|queen)s?|left (piece|bishop|knight|rook|queen)s? hanging) in every game\b/i.exec(text);
  const offer = (games.length || repeatedOffer(text)) && offerCount.exec(text);
  const echo = /\b(knight|bishop|rook|queen) hung on ([a-h][1-8]).*?the one on ([a-h][1-8])/i.exec(text);
  if (!all && !offer && !echo) return out;
  const h = facts.habits.find(x => x.tag === 'hung_piece');
  const instances = [...(h?.instances || []), ...(h?.liveOne ? [h.liveOne] : [])];
  let live;
  function offered(g, piece, square) {
    return instances.filter(x => x.gameId === g.id && x.squares.some((sq, i) => {
      if (square && sq !== square || piece !== 'piece' && x.pieces[i] !== piece) return false;
      const move = g === facts.current ? (live ??= currentMoves(history))[x.ply - 1] : verifiedMove(g, x, true);
      if (!move || move.color !== g.humanColor || norm(move.san) !== norm(x.san)) return false;
      const board = new Chess(move.after);
      return board.get(sq)?.color === g.humanColor && type(board.get(sq).type) === x.pieces[i] && board.isAttacked(sq, board.turn());
    }));
  }
  const group = [...facts.games, ...(history.length && facts.current ? [facts.current] : [])];
  if (all) out.push(receipt(all, !/\bI(?:'ve)? (?:hung|left)/i.test(text) && facts.games.length
    && group.every(g => offered(g, all[1] || all[2]).length), 'count'));
  if (echo) out.push(receipt(echo, facts.current && offered(facts.current, echo[1], echo[2]).length
    && games.length && games.every(g => offered(g, echo[1], echo[3]).length)));
  if (offer && /\b(?:leaving|left|offered|hung|hanging|free pieces)\b/i.test(text)) {
    const n = numOf(offer[3].split(' ')[0]);
    const keys = new Set();
    for (const g of games.length ? games : group) for (const x of offered(g, offer[1], offer[2])) {
      keys.add(g.id + ':' + (x.keys?.[x.squares.indexOf(offer[2])] ?? x.ply));
    }
    out.push(receipt(offer, n <= COUNT_CAP && keys.size === n && !/\b(?:I|I've) (?:left|offered|hung)/i.test(text), 'count'));
  }
  return out;
}

// A move line can arrive before the result is stored. Count that game only
// when the played score itself ends in mate, never from a predicted line.
const score = new RegExp('\\b(?:(' + NW + ') games?(?:,? and|,)? )?(' + NW + ') (?:(?:straight|consecutive) )?wins?(?: for (me|you))?\\b', 'i');
const perfect = new RegExp('\\b(' + NW + ') for (' + NW + ')\\b', 'i');
const mates = new RegExp('\\blast (time|' + NW + ') (?:games? )?(?:I finished you off|ended) (?:in|with) (checkmate|your king in a net)', 'i');
const streak = /\b(?:my winning streak|your winning streak|the streak is still mine|a streak I'm|putting the streak on the line|keeping that streak alive)\b/i;
export function mentionsResults(text) {
  return score.test(text) || perfect.test(text) || mates.test(text) || streak.test(text);
}

function results(facts, history) {
  if (!facts?.current) return [];
  const list = [];
  const final = currentMoves(history).at(-1);
  if (final && new Chess(final.after).isCheckmate()) list.push({ human: final.color === facts.current.humanColor, mate: true });
  for (const [i, g] of facts.games.entries()) {
    if (g.num !== facts.current.num - i - 1 || g.rec.status !== 'over' || !['w', 'b'].includes(g.humanColor)) return [];
    const winner = g.rec.result === '1-0' ? 'w' : g.rec.result === '0-1' ? 'b' : null;
    if (!winner && g.rec.result !== '1/2-1/2') return [];
    list.push({ human: winner ? winner === g.humanColor : null, mate: g.rec.termination === 'checkmate', g });
  }
  return facts.current.num === facts.games.length + 1 ? list : [];
}

function resultClaim(text, list) {
  const pair = perfect.exec(text), wins = score.exec(text);
  if (!pair && !wins) return null;
  const n = numOf(pair?.[1] || wins[2]), total = numOf(pair?.[2] || wins?.[1]);
  const human = wins?.[3] ? /^you$/i.test(wins[3]) : /\b(?:you(?:'re| are)|your)\b/i.test(text.slice(0, (pair || wins).index));
  const count = list.filter(x => x.human === human).length;
  const straight = /straight|consecutive|in a row|streak/i.test(text);
  const ok = n > 0 && (total == null || total === list.length) && (straight && total == null
    ? list.findIndex(x => x.human !== human) === n || list.length === n && count === n
    : count === n && (!straight || list.slice(0, n).every(x => x.human === human)));
  return { match: pair || wins, n, total, human, ok };
}

export function resultChecks(text, facts, history) {
  if (!mentionsResults(text)) return [];
  const list = results(facts, history), out = [];
  const claim = resultClaim(text, list);
  if (claim) out.push(receipt(claim.match, claim.ok && claim.n <= COUNT_CAP && (claim.total == null || claim.total <= COUNT_CAP), 'count'));
  const run = streak.exec(text);
  if (run) out.push(receipt(run, list.length >= 2 && list.slice(0, 2).every(x => x.human === /^your/i.test(run[0])), 'count'));
  const mate = mates.exec(text);
  if (mate) {
    const n = /^time$/i.test(mate[1]) ? 1 : numOf(mate[1]);
    out.push(receipt(mate, n > 0 && n <= COUNT_CAP && list.length >= n && list.slice(0, n).every(x => {
      if (!x.mate || x.human !== false) return false;
      if (!x.g) return true;
      const last = verifiedGame(x.g)?.at(-1);
      return last && last.color !== x.g.humanColor && new Chess(last.after).isCheckmate();
    }), 'count'));
  }
  return out;
}

// Only replace a verified perfect record. The original still fails the
// numeric gate. The replacement and all remaining words go through it anew.
export function phraseStreak(text, { past, history = [] }) {
  if (!score.test(text) && !perfect.test(text)) return text;
  const claim = resultClaim(text, results(past?.callbacks, history));
  const consecutive = /\b(?:straight|consecutive) wins\b/i.test(claim.match[0]);
  if (!claim.ok || claim.n <= COUNT_CAP || !(claim.total === claim.n || consecutive && claim.total == null)) return text;
  const prefix = text.slice(0, claim.match.index);
  if (!/^(?:that makes |that's |I'm |you're )?$/i.test(prefix)) return text;
  if (claim.human && /the streak is still mine/i.test(text)) return text;
  const suffix = text.slice(claim.match.index + claim.match[0].length).replace(/^,? and the streak is still mine\b/i, '');
  return (claim.human ? 'Your' : 'My') + ' winning streak continues' + suffix;
}
