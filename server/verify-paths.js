// Claims that depend on the route taken, or on alternatives to the move.
// Only inspect earlier boards or enumerate alternatives for a matching claim.
import { Chess } from 'chess.js';
import { boardOf } from './verify-board.js';
import { idx, other, parseFen, see } from './chess/board.js';
import { extractSanTokens } from './chess/motifs.js';

const piece = { knight: 'n', bishop: 'b', rook: 'r', queen: 'q' };

// Track original file, not the file a pawn happens to occupy now. A pawn
// visits its promotion square once. Later queen moves are not pawn moves.
function pawnVisits(history, color, target, after, through) {
  const origins = new Map(), visits = new Set();
  if (!history[0]?.fenBefore) return null;
  for (const [sq, p] of Object.entries(boardOf(history[0].fenBefore))) {
    if (p.color === color && p.type === 'p' && sq[1] === (color === 'w' ? '2' : '7')) origins.set(sq, sq[0]);
  }
  for (const m of history) {
    if (m.ply > through) break;
    if (!m.uci || !m.fenBefore) return null;
    const from = m.uci.slice(0, 2), to = m.uci.slice(2, 4);
    const file = origins.get(from);
    origins.delete(from);
    origins.delete(to);
    if (m.captured === 'p' && !boardOf(m.fenBefore)[to]) origins.delete(to[0] + from[1]); // en passant
    if (file) {
      if (to === target && m.ply > after) visits.add(file);
      if (m.uci.length === 4 && !/[18]$/.test(to)) origins.set(to, file);
    }
  }
  return visits;
}

function interval(text, history) {
  let after = 0, through = Infinity;
  for (const t of extractSanTokens(text).filter(t => t.numbered)) {
    const when = /\b(after|since|before|by)\s+$/i.exec(text.slice(0, t.index + t.token.length - t.raw.length));
    if (!when) continue;
    const move = history.find(h => h.label.replace(/[+#]/g, '') === t.raw.replace(/[+#\s]/g, ''));
    if (!move) return null;
    if (/after|since/i.test(when[1])) after = move.ply;
    else through = move.ply - Number(/^before$/i.test(when[1]));
  }
  if (/\b(?:once|after) (?:the |both )?queens (?:came off|were traded|were exchanged)\b/i.test(text)) {
    const last = history.find(m => m.captured === 'q' && m.fenAfter && !/q/i.test(m.fenAfter.split(' ')[0]));
    if (!last) return null;
    after = Math.max(after, last.ply);
  }
  return { after, through };
}

// Universal claims need evidence for every legal alternative. Include
// interpositions, counterchecks and support by another piece. We can only
// certify an immediate profitable capture, never a deeper forced loss.
function forcedLoss(h, sq, type) {
  const board = new Chess(h.fenBefore);
  const p = board.get(sq);
  if (p?.type !== type || p.color !== board.turn()) return { ok: false, why: 'no such moving-side piece' };
  const moves = board.moves({ verbose: true });
  for (const m of moves) {
    let target = m.from === sq ? m.to : sq;
    if (type === 'r' && m.isKingsideCastle() && sq[0] === 'h') target = 'f' + sq[1];
    if (type === 'r' && m.isQueensideCastle() && sq[0] === 'a') target = 'd' + sq[1];
    const reply = new Chess(m.after);
    if (!reply.isAttacked(target, reply.turn()) ||
        !reply.moves({ verbose: true }).some(r => r.to === target && r.captured === type) ||
        see(parseFen(m.after).board, idx(target), reply.turn(), { pins: true }) <= 0) {
      return { ok: false, why: m.san + ' allows no verified immediate gain on ' + target };
    }
  }
  return moves.length ? { ok: true, via: 'every legal alternative allows an immediate material gain' }
    : { ok: false, why: 'no move to compare' };
}

function advantage(fen, color, types) {
  return Object.values(boardOf(fen)).reduce((n, p) => n + (types.includes(p.type) ? p.color === color ? 1 : -1 : 0), 0);
}

export function pathChecks(text, history, h, voss, add) {
  const march = /\b(?:(my|your|our|the|that|white's|black's) )?(?:original )?([a-h])(?:[- ]pawn|-(?= and))(?: (?:and|&) (?:(the|my|your) )?([a-h])[- ]pawns?)? (?:both |just |had )*(?:marched|went|passed|ran|came|pushed|advanced|made it) (?:through|via|to|onto) (?:your |my |the )?([a-h][1-8])\b/gi;
  for (const m of text.matchAll(march)) {
    const range = interval(text, history);
    if (!range || !voss) continue;
    const named = [[m[1], m[2]]];
    if (m[4]) named.push([m[3] || m[1], m[4]]);
    const target = m[5].toLowerCase();
    const reached = [], missing = [];
    for (const [side, file] of named) {
      const color = /^your$/i.test(side) ? other(voss) : /^white/i.test(side) ? 'w' : /^black/i.test(side) ? 'b' : voss;
      const visits = pawnVisits(history, color, target, range.after, range.through);
      if (!visits) continue;
      (visits.has(file.toLowerCase()) ? reached : missing).push(file + '-pawn');
    }
    if (missing.length) add(m[0], h, { ok: false, why: missing.join(' and ') + ' did not reach ' + target });
    else if (reached.length === named.length) add(m[0], h, { ok: true, via: reached.join(' and ') + ' reached ' + target + ' in the game record' });
  }
  if (!h?.fenBefore || !h.fenAfter) return;
  for (const m of text.matchAll(/\b(knight|bishop|rook|queen) on ([a-h][1-8]) (?:was (?:going to (?:die|fall|be lost)|doomed|lost (?:anyway|regardless))|(?:couldn['’]t|could not) be saved|had no way to survive)\b/gi)) {
    add(m[0], h, forcedLoss(h, m[2], piece[m[1].toLowerCase()]));
  }
  for (const m of text.matchAll(/\b(queen|rook) (?:in the bag |won |up )?(?:on top of|in addition to|plus) (?:the |an? |my )?(?:extra |spare )?(?:minor )?piece\b/gi)) {
    const type = piece[m[1].toLowerCase()];
    if (!h.captured && !/on top of|in addition to/i.test(m[0])) continue;
    const ahead = fen => advantage(fen, h.color, 'bn') > 0;
    const ok = h.captured === type && ahead(h.fenBefore) && ahead(h.fenAfter) && advantage(h.fenAfter, h.color, type) > 0;
    add(m[0], h, ok ? { ok, via: 'net minor advantage retained through the capture' }
      : { ok, why: 'capture and cumulative material do not match' });
  }
  for (const m of text.matchAll(/\brook lift (?:that )?I (?:was )?(?:braced for|feared|worried about|dreading)\b/gi)) {
    if (!h.worries) continue;
    const board = new Chess(h.fenBefore);
    const lift = board.moves({ verbose: true, piece: 'r' }).some(r => h.worries.includes(r.san.replace(/[+#]/g, '')) &&
      r.from[0] === r.to[0] && r.from[1] === (h.color === 'w' ? '1' : '8') && !r.captured);
    add(m[0], h, lift ? { ok: true, via: 'recorded worry lifts a rook off its home rank' }
      : { ok: false, why: 'no legal rook lift in the recorded worries' });
  }
}
