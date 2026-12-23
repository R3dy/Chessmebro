// Enumerate only the legal replies required by a concrete assertion.
// A recorded continuation proves occurrence, never uniqueness.
import { NAMES, VALUES, nullMoveFen, other } from './chess/board.js';
import { datedTurn } from './verify-sequence.js';
import { actorColor } from './verify-history.js';
import { moverType, piecePath } from './verify-motion.js';
import { NW, numOf } from './numwords.js';

const promotion = /\b(\d+\.+[KQRBN][a-h1-8]?x?[a-h][1-8][+#]?) (?:put|parked|placed|left) (my|your) (rook|bishop|queen|knight) on (the (?:one|only)|a) square (?:which|that) (?:let|allowed) (?:it|the pawn) (?:to )?(?:take|capture) and (?:become a queen|promote)/gi;
const margin = new RegExp(String.raw`\b(?:(I'm|you're|I am|you are|White is|Black is) )?(${NW}) pawns? (up|ahead|down) (?:now|here)\b`, 'ig');
const capture = /\bif (you|I) (?:grab|take|capture) (my|your) ([a-h][1-8]) (pawn|knight|bishop|queen|rook)(?: back)?,? (I|you)(?:'m|'re| (?:am|are|remain|(?:still )?(?:walk|come) away)) (?:a |an |one )(?:full )?(rook|bishop|knight|pawn|queen) (?:up|ahead)(?: with ([KQRBN]?[a-h]?x?[a-h][1-8][+#]?) (?:coming )?next)?/ig;
const pawns = (b, color) => b.findPiece({color, type:'p'});
const net = (board, side) => board.board().flat().reduce((n,p) => !p ? n :
  n + (p.color === side ? 1 : -1) * VALUES[p.type], 0);
const san = m => m.san.replace(/[+#]$/, '');

function promotionSquares(event, reply, positions) {
  if (!event?.fenBefore || !event.uci || !reply?.uci || event.fenAfter !== reply.fenBefore ||
      event.ply + 1 !== reply.ply || reply.uci[4] !== 'q') return [];
  const moves = positions.legal(event.fenBefore, moverType(event)).filter(m => m.from === event.uci.slice(0, 2));
  if (!moves.some(m => m.lan === event.uci && m.after === event.fenAfter) ||
      !positions.legal(reply.fenBefore, 'p').some(m => m.lan === reply.uci && m.after === reply.fenAfter)) return [];
  return moves.filter(move => positions.legal(move.after, 'p').some(hit =>
    hit.from === reply.uci.slice(0, 2) && hit.to === move.to && hit.captured === move.piece &&
    hit.promotion === 'q')).map(m => m.to);
}

export function branchChecks(text, { history, turn, positions, voss, links }, put) {
  if (!turn?.fenAfter || !turn.uci || !voss || /\b(?:previous game|last game|game \d+)\b/i.test(text)) return;
  for (const m of text.matchAll(promotion)) {
    const h = datedTurn(history, m[1]);
    const reply = h && history[history.indexOf(h) + 1];
    const squares = promotionSquares(h, reply, positions);
    // If a march is also cited, follow the pawn that actually
    // promoted. A different pawn on that file earlier is irrelevant.
    const march = /\b(?:([a-h])[- ])?pawn (?:marched|advanced|went|moved) from ([a-h][1-8]) (?:all the way )?to ([a-h][1-8])\b/i.exec(text.slice(0, m.index));
    if (march) {
      const source = reply?.uci?.slice(0, 2);
      const path = source ? piecePath(history.slice(0, history.indexOf(reply)), source, reply.color) : [];
      const start = path.find(p => p.h.uci.slice(0, 2) === march[2])?.h;
      const ok = source === march[3] && (!march[1] || march[1] === source[0]) && start &&
        moverType(start) === 'p' && history.slice(history.indexOf(start), history.indexOf(reply))
          .every((t, i) => t.ply === start.ply + i && t.fenAfter && t.fenAfter === history[history.indexOf(start) + i + 1].fenBefore);
      put(march, ok, 'path of the promoting pawn', null, start);
    }
    const actual = h?.color === actorColor(m[2], voss) && NAMES[moverType(h)] === m[3] &&
      (!links?.length || links.some(l => l.ply === h.ply)) &&
      squares.includes(h.uci.slice(2,4)) && reply.uci.slice(2,4) === h.uci.slice(2,4);
    put(m, actual && (m[4] === 'a' || squares.length === 1), 'legal capture-promotions from the same pawn',
      actual && text.replace(m[0], m[0].replace(m[4] + ' square', 'a square')), h);
  }
  const fen = turn.fenAfter, square = turn.uci.slice(2,4);
  const moves = () => positions.legal(fen);
  const board = () => positions.board(fen);
  for (const m of text.matchAll(capture)) {
    const side = actorColor(m[1], voss), victim = board().get(m[3]), beneficiary = actorColor(m[5], voss);
    const hits = moves().filter(move => move.to === m[3] && move.captured);
    const type = Object.keys(NAMES).find(t => NAMES[t] === m[6].toLowerCase());
    const ok = side === board().turn() && victim?.color === actorColor(m[2], voss) &&
      NAMES[victim.type] === m[4].toLowerCase() && hits.length && hits.every(hit =>
        [VALUES[type], VALUES[type] + (type === 'p' ? 0 : 1)].includes(net(positions.board(hit.after), beneficiary)) &&
        (!m[7] || positions.legal(hit.after).some(reply => reply.san === m[7] || san(reply) === m[7])));
    const prefix = text.slice(0, m.index).replace(/,? (?:and |but )?$/, '');
    put(m, ok, 'material after each legal capture', prefix && !/\b(?:if|unless)\b/i.test(prefix) && prefix + '.', turn, hits.map(hit => hit.after));
  }
  for (const m of text.matchAll(margin)) {
    const side = actorColor(m[1] || 'I', voss);
    const diff = pawns(board(), side).length - pawns(board(), other(side)).length;
    const n = numOf(m[2]) * (/down/i.test(m[3]) ? -1 : 1);
    put(m, diff === n, 'pawn count', diff * n > 0 && text.replace(m[0], m[0].replace(/\b\S+ pawns?\b/i,
      Math.abs(diff) === 1 ? 'One pawn' : Math.abs(diff) + ' pawns')));
  }
  for (const m of text.matchAll(/\b(?:whatever|whichever piece) (?:you|I) (?:recapture|take back) with, (my|your) (queen|king)side pawns\b/ig)) {
    const side = actorColor(m[1], voss);
    const hits = moves().filter(r => r.to === square && r.captured);
    const changes = hits.length && hits.every(r => r.piece === 'p' &&
      (m[2] === 'queen' ? 'abcd' : 'efgh').includes(r.from[0]));
    put(m, turn.captured && side === board().turn() && changes, 'all legal recaptures change the pawn structure');
  }
  for (const m of text.matchAll(/\b([KQRBN][a-h][1-8]) and ([KQRBN][a-h][1-8]) are next\b/g)) {
    const next = board().turn() === voss ? fen : nullMoveFen(fen);
    const possible = [m[1],m[2]].filter(s => next && positions.legal(next).some(r => san(r) === s));
    put(m, possible.length === 2, 'available next moves', possible.length === 1 &&
      text.replace(m[0], possible[0] + ' is next'));
  }
  for (const m of text.matchAll(/\b([a-h][1-8]) (?:stays|remains) (?:a dream|impossible|off limits)\b/ig)) {
    const controlled = board().attackers(m[1], turn.color).includes(square);
    put(m, controlled && !moves().some(r => san(r) === m[1]), 'pawn advance unavailable',
      controlled && text.replace(m[0], m[1] + ' is covered'));
  }
  // Don't equate clearing one side's pawns with opening a file. Follow
  // the nominated capture and pawn recapture before inspecting the file.
  for (const m of text.matchAll(/(?<!half-)\bopen ([a-h])-file\b/ig)) {
    const file = m[1];
    // "Down the file at the king" describes the ray between two
    // squares. A pawn behind the attacker cannot obstruct that ray.
    const ray = /^ (?:straight )?(?:at|to|toward) (my|your) king\b/i.exec(text.slice(m.index + m[0].length));
    if (ray && /\b(?:down|up|along) the $/i.test(text.slice(0, m.index))) {
      const side = actorColor(ray[1], voss);
      const king = board().findPiece({ color: side, type: 'k' })[0];
      put(m, side !== turn.color && square[0] === file && king?.[0] === file &&
        board().attackers(king, turn.color).includes(square), 'clear ray to the king');
      continue;
    }
    const request = /\bif you (?:want to |decide to )?(?:capture|take) on ([a-h][1-8])/i.exec(text);
    let candidates = [];
    if (request && board().turn() !== voss) {
      candidates = moves().filter(r => r.to === request[1] && r.captured).map(r => r.after);
    } else if (!request && /\b(?:I'll|will)\b/i.test(text) && turn.captured && turn.color !== voss) candidates.push(fen);
    const boards = candidates.map(f => positions.legal(f, 'p').find(r =>
      r.from[0] === file && r.to === (request?.[1] || square) && r.captured)?.after);
    if (!boards.length || boards.includes(undefined)) {
      if (request) {
        put(m, false, 'missing capture and recapture');
        continue;
      }
      if (/\b(?:will|I'll|would)\b/i.test(text)) continue;
      boards.splice(0, boards.length, fen);
    }
    const clear = color => boards.every(f => !pawns(positions.board(f), color).some(s => s[0] === file));
    const own = clear(voss), enemy = clear(other(voss));
    put(m, own && enemy, 'file free of pawns', own && !enemy && text.replace(m[0], 'half-' + m[0]));
  }
  for (const m of text.matchAll(/\btrade queens and (I'm|you're|I am|you are) (?:a |one )full rook (?:up|ahead)\b/ig)) {
    const side = actorColor(m[1], voss);
    const exchanges = moves().filter(r => r.piece === 'q' && r.captured === 'q')
      .flatMap(r => positions.legal(r.after).filter(hit => hit.to === r.to && hit.captured === 'q'));
    const ok = exchanges.length && exchanges.every(hit => {
      const b = positions.board(hit.after);
      const diff = type => b.findPiece({ type, color: side }).length - b.findPiece({ type, color: other(side) }).length;
      return diff('r') >= 1 && diff('n') + diff('b') >= 0 && diff('p') >= 0;
    });
    put(m, ok, 'uncompensated rook after direct queen exchange');
  }
}
