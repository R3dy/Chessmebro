// Claims that depend on the route taken, or on alternatives to the move.
// Only inspect earlier boards or enumerate alternatives for a matching claim.
import { Chess } from 'chess.js';
import { boardOf } from './verify-board.js';
import { idx, other, parseFen, see } from './chess/board.js';
import { extractSanTokens } from './chess/motifs.js';

const piece = { knight: 'n', bishop: 'b', rook: 'r', queen: 'q' };

function claimedColor(side, voss) {
  if (/^white/i.test(side)) return 'w';
  if (/^black/i.test(side)) return 'b';
  return /^your$/i.test(side) ? other(voss) : voss;
}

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

// Split only between complete pawn claims. This leaves "By 1.c4, ..."
// and "the e-pawn and f-pawn ..." intact and allows trailing bounds too.
function pawnClauses(text, pattern) {
  const claims = [...text.matchAll(pattern)];
  let start = 0;
  return claims.map((match, i) => {
    const next = claims[i + 1]?.index ?? text.length;
    const end = match.index + match[0].length;
    const gap = text.slice(end, next);
    const separator = /[;—]|\b(?:and|but|while|whereas|then)\b|,(?=\s*(?:by|after|since|before|at|as of)\b)/i.exec(gap);
    const cut = claims[i + 1] && separator ? end + separator.index : next;
    const clause = text.slice(start, cut);
    start = cut;
    return { match, clause };
  });
}

function interval(text, history, asOf, voss, event) {
  const next = /\b(?:(on|by) )?(my|your|our|white's|black's) next move\b/i.exec(text);
  let after = 0, through = Infinity, explicit = false;
  const baselines = new Set(), dates = new Set();
  function bound(word, ply, index) {
    explicit = true;
    // "At ply 1, on my next move" dates the starting position.
    // "On my next move, at ply 3" dates the event itself.
    if (next && index < next.index) baselines.add(ply);
    else if (next && /^(at|on)$/i.test(word)) dates.add(ply);
    else if (/^(after|since)$/i.test(word)) after = Math.max(after, ply);
    else {
      through = Math.min(through, ply - Number(/^before$/i.test(word)));
      if (event && /^(at|on)$/i.test(word)) after = Math.max(after, ply - 1);
    }
  }
  for (const m of text.matchAll(/\b(?:(after|since|before|by|at|on|as of|through)\s+)?ply\s+(\d+)\b/gi)) {
    if (!m[1] && !next) continue;
    if (!history.some(h => h.ply === +m[2])) return null;
    bound(m[1] || 'at', +m[2], m.index);
  }
  for (const t of extractSanTokens(text).filter(t => t.numbered)) {
    const start = t.index + t.token.length - t.raw.length;
    const when = /\b(after|since|before|by|at|on|as of|through)\s+$/i.exec(text.slice(0, start));
    if (!when && !next) continue;
    const move = history.find(h => h.label.replace(/[+#]/g, '') === t.raw.replace(/[+#\s]/g, ''));
    if (!move) return null;
    bound(when?.[1] || 'at', move.ply, start);
  }
  const trade = /\b(?:once|after) (?:the |both )?queens (?:came off|were traded|were exchanged)\b/i.exec(text);
  if (trade) {
    const last = history.find(m => m.captured === 'q' && m.fenAfter && !/q/i.test(m.fenAfter.split(' ')[0]));
    if (!last) return null;
    bound('after', last.ply, trade.index);
  }
  if (next) {
    if (!voss || baselines.size > 1 || dates.size > 1) return null;
    const [baseline = asOf] = baselines;
    const [date] = dates;
    if (baseline == null && date == null) return null;
    const color = claimedColor(next[2], voss);
    // Without a baseline an exact citation still identifies the event,
    // but an undated relative reference cannot select a board.
    const move = baseline == null ? history.find(m => m.ply === date)
      : history.find(m => m.ply > baseline && m.color === color);
    const ply = move?.ply ?? date ?? baseline;
    if (move?.color !== color || (date != null && date !== ply) || ply <= after || ply > through) {
      return { conflict: true, through: ply };
    }
    return { after: /^by$/i.test(next[1]) ? after : ply - 1, through: ply };
  }
  // A field's ply limits an otherwise undated observation. Explicit
  // retrospectives may describe later events in the recorded game.
  if (!explicit && asOf != null && !/\b(?:later|eventually|afterwards?|by (?:the )?end(?: of (?:the )?game)?)\b/i.test(text)) through = asOf;
  return { after, through };
}

// Universal claims need evidence for every legal alternative. Include
// interpositions, counterchecks and support by another piece. We can only
// certify an immediate profitable capture, never a deeper forced loss.
function forcedLoss(h, sq, type, color) {
  const board = new Chess(h.fenBefore);
  const p = board.get(sq);
  if (p?.type !== type || p.color !== board.turn()) return { ok: false, why: 'no such moving-side piece' };
  if (color && p.color !== color) return { ok: false, why: 'piece belongs to the other side' };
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

export function pathChecks(text, history, h, voss, add, asOf) {
  const march = /\b(?:(my|your|our|the|that|white's|black's) )?(?:original )?([a-h])(?:[- ]pawn|-(?= and))(?: (?:and|&) (?:(the|my|your) )?([a-h])[- ]pawns?)? (?:both |just |had )*(?:marched|went|passed|ran|came|pushed|advanced|made it) (?:through|via|to|onto) (?:your |my |the )?([a-h][1-8])\b/gi;
  for (const { match: m, clause } of pawnClauses(text, march)) {
    const range = interval(clause, history, asOf, voss, !/\bhad\b/i.test(m[0]));
    if (!range || !voss) continue;
    const anchor = range.through === Infinity ? history.at(-1) : history.find(step => step.ply === range.through);
    const span = [m.index, m.index + m[0].length];
    if (range.conflict) {
      add(m[0], anchor, { span, ok: false, why: 'the stated date does not match the next move by that side' });
      continue;
    }
    const named = [[m[1], m[2]]];
    if (m[4]) named.push([m[3] || m[1], m[4]]);
    const target = m[5].toLowerCase();
    const reached = [], missing = [];
    for (const [side, file] of named) {
      const color = claimedColor(side, voss);
      const visits = pawnVisits(history, color, target, range.after, range.through);
      if (!visits) continue;
      (visits.has(file.toLowerCase()) ? reached : missing).push(file + '-pawn');
    }
    if (missing.length) add(m[0], anchor, { span, ok: false, why: missing.join(' and ') + ' did not reach ' + target + ' in that interval' });
    else if (reached.length === named.length) add(m[0], anchor, { span, ok: true, via: reached.join(' and ') + ' reached ' + target + ' in that interval' });
  }
  if (!h?.fenBefore || !h.fenAfter) return;
  for (const m of text.matchAll(/\b(?:(my|our|your|white's|black's) )?(knight|bishop|rook|queen) on ([a-h][1-8]) (?:was (?:going to (?:die|fall|be lost)|doomed|lost (?:anyway|regardless))|(?:couldn['’]t|could not) be saved|had no way to survive)\b/gi)) {
    if (m[1] && !voss && !/^(white|black)/i.test(m[1])) continue;
    const color = m[1] && claimedColor(m[1], voss);
    add(m[0], h, forcedLoss(h, m[3], piece[m[2].toLowerCase()], color));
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
