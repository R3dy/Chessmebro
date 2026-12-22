// Claims about a move's effect need both positions. Keep the actor and
// source fixed, including when the named piece did not make the move.
import { nullMoveFen, other } from './chess/board.js';
import { motion, moverType } from './verify-motion.js';
import { actorColor } from './verify-history.js';
import { captureCost } from './verify-reply.js';

const types = { king: 'k', knight: 'n', pawn: 'p', queen: 'q', rook: 'r', bishop: 'b' };
const type = word => types[word.toLowerCase()];
const owner = (word, voss, fallback) => /^(my|your|white|black)/i.test(word) ? actorColor(word, voss) : fallback;

function routes(fen, color, piece, positions) {
  const active = positions.board(fen).turn() === color ? fen : nullMoveFen(fen);
  return active && positions.legal(active, piece);
}

function gained(turn, positions, color, piece, square, source) {
  const before = routes(turn.fenBefore, color, piece, positions);
  const after = routes(turn.fenAfter, color, piece, positions);
  if (!before || !after) return;
  return after.find(m => (!square || m.to === square) && (!source || source === m.from) &&
    (piece !== 'k' || !m.isKingsideCastle() && !m.isQueensideCastle()) &&
    positions.board(turn.fenBefore).get(m.from)?.type === piece &&
    !before.some(old => old.from === m.from && old.to === m.to));
}

// Follow the actual capturing unit until it is lost. A different rook
// disappearing, even on the next turn, does not complete this exchange.
function traded(history, index) {
  const capture = history[index];
  let square = capture.uci.slice(2, 4);
  for (const h of history.slice(index + 1)) {
    if (!h.uci) return;
    if (h.color !== capture.color) {
      if (h.captured && h.uci.slice(2, 4) === square) return h;
    } else {
      const step = motion(h, moverType(capture));
      if (step?.from === square) square = step.to;
    }
  }
}

const gainKing = /\b(my|your|the) king (?:also |now )?(?:gets|gains|picks up|has gained) (?:an? (?:new )?(?:breathing|escape|flight) square(?: on ([a-h][1-8]))?|([a-h][1-8]))\b/gi;
const opening = /\b(?:opens?|opened|frees?|freed)(?: up)? ([a-h][1-8]) for (my|your|that|the) (?:([a-h][1-8]) )?(knight|bishop|rook|queen|king)\b/gi;
const guard = /\b(my|your|the) (?:([a-h][1-8]) )?(rook|bishop|knight|queen|king|pawn)(?: and (?:([a-h][1-8]) )?(rook|bishop|knight|queen|king|pawn))? (?:still )?(?:(?:standing|stands?|on) guard(?: behind it)?|as its bodyguard|guarding (?:it|the pawn|[a-h][1-8]))\b/gi;
const exchange = /\b(?:(I|you) (?:traded|exchanged)|trading|exchanging) (?:a|my|your) (rook|bishop|knight|queen) for (?:a|my|your) (rook|bishop|knight|queen|pawn)\b/gi;
const offered = /\b(that|your|my|the) (knight|bishop|rook|queen|pawn)(?: on ([a-h][1-8]))?(?:'s| is) (not )?(?:sitting there |there )?(?:for )?free\b/gi;

export function effectChecks(text, { turn, history, positions, voss }, add) {
  if (!turn?.fenAfter || !turn.fenBefore || !turn.uci) return;
  const square = turn.uci.slice(2, 4);
  const board = () => positions.board(turn.fenAfter);
  const put = (m, via) => add(m[0], turn, { ok: !!via, span: [m.index, m.index + m[0].length],
    ...(via ? { via } : { why: 'unsupported effect at ' + turn.label }) });
  for (const m of text.matchAll(gainKing)) {
    const move = gained(turn, positions, owner(m[1], voss, turn.color), 'k', m[2] ?? m[3]);
    put(m, move && 'new legal king move ' + move.san);
  }
  for (const m of text.matchAll(opening)) {
    const move = gained(turn, positions, owner(m[2], voss, turn.color), type(m[4]), m[1], m[3]);
    put(m, move && move.from + ' can now play ' + move.san);
  }
  for (const m of text.matchAll(guard)) {
    const target = /[a-h][1-8]$/.exec(m[0])?.[0] ?? square;
    const color = owner(m[1], voss, turn.color);
    const guards = board().attackers(target, color);
    const found = new Set();
    for (const [sq, name] of [[m[2], m[3]], [m[4], m[5]]]) {
      if (!name) continue;
      const from = guards.find(s => !found.has(s) && (!sq || sq === s) && board().get(s).type === type(name));
      if (from) found.add(from);
    }
    const ok = board().get(target)?.color === color && found.size === (m[5] ? 2 : 1);
    put(m, ok && [...found].join(' and ') + ' defend ' + target);
  }
  for (const m of text.matchAll(exchange)) {
    if (/\b(?:if|consider|avoid|try|plan|instead of|without)\b[^,;]*$/i.test(text.slice(0, m.index))) continue;
    const turns = history.slice(0, history.indexOf(turn) + 1);
    const i = turns.findLastIndex(h => h.uci && h.captured === type(m[3]) && moverType(h) === type(m[2]) &&
      (!m[1] || h.color === actorColor(m[1], voss)));
    const loss = i >= 0 && traded(turns, i);
    put(m, loss && turns[i].label + ' and ' + loss.label);
  }
  for (const m of text.matchAll(offered)) {
    const target = m[3] ?? square;
    const color = owner(m[1], voss, turn.color);
    const victim = board().get(target);
    if (victim?.color !== color || victim.type !== type(m[2]) || board().turn() !== other(color)) {
      put(m, false);
      continue;
    }
    const tool = /\b(my|your) (?:([a-h][1-8]) )?(bishop|knight|rook|queen|pawn)\b/i.exec(text.slice(m.index + m[0].length));
    const moves = positions.legal(turn.fenAfter).filter(r => r.to === target && r.captured &&
      (!tool || actorColor(tool[1], voss) === r.color && (!tool[2] || tool[2] === r.from) && type(tool[3]) === r.piece));
    // When answering check the opponent's other threats cannot be
    // discounted as if passing were a legal alternative.
    const prices = moves.map(r => captureCost(r, board().isCheck()));
    const free = moves.find((_, i) => prices[i]?.gain === 0);
    put(m, m[4] ? !free && moves.length && prices.every(Boolean) && moves[0].san + ' allows ' + prices[0].line.join(' ')
      : free?.san);
  }
}
