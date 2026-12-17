// Engine rank belongs to one position. A score gap between sampled moves
// is never a certificate about all legal alternatives.
import { other } from './chess/board.js';

const exclusive = /\bonly (?:(?:good|decent|reasonable|viable|winning|saving|sensible|strong|playable|safe|real|legal|possible) )?(?:move|reply|response|option|choice|try|defen[cs]e|answer|way to (?:hold|save|keep|win))\b/gi;
const rank = /\b(?:engine|computer|stockfish)['’]s (?:first|top) (?:choice|move|pick)\b/gi;
const norm = s => s?.replace(/[+#!?]/g, '');
const side = (word, voss) => /^you/i.test(word) ? other(voss) : voss;

// Keep a standalone supported clause. The resulting sentence still goes
// through verification, including the exact engine position and fresh spans.
export function narrowChoice(text) {
  if (!/\bonly move that\b/i.test(text)) return text;
  return text
    .replace(/(engine['’]s (?:first|top) choice) and the only move that kept (?:my|your|the) (?:edge|advantage)(?=[.!]?$)/i, '$1')
    .replace(/\bit was the only move that kept (?:you|me) in (?:this|it), and it (?=uncovered )/i, (_, i) => i ? 'it ' : 'It ')
    .replace(/\b([KQRBN][a-h]?x?[a-h][1-8][+#]?) was the only move that held, (?=(?:your|my) )/i, '$1, ');
}

export function choiceChecks(text, { refs, subject, linked, links, engine, written, voss, positions, add }) {
  const put = (m, turn, ok, detail) => add(m[0], turn, { ok: !!ok, ...(ok ? { via: detail } : { why: detail }),
    span: [m.index, m.index + m[0].length] });
  for (const re of [exclusive, rank]) {
    for (const m of text.matchAll(re)) {
      const lead = text.slice(0, m.index);
      // A grade total or an entire range has no single subject. Ranges
      // are checked separately by historyChecks.
      if (re === rank && /(?:\bmoves graded: \d+|\bmove\(s\) matched|\bfrom \d+\.[^,;]+ (?:through|to) \d+\.[^,;]+) (?:the )?$/i.test(lead)) continue;
      if (/\b(?:not|never|isn't|wasn't|find|look for|whether|what is) (?:the |your |my )?$/i.test(lead) || /\?$/.test(text)) continue;
      const before = refs.findLast(r => r.end <= m.index && !/[,;]|\b(?:but|then)\b/i.test(lead.slice(r.end)));
      const after = refs.find(r => r.start >= m.index && /^\s*(?:(?:is|was)\s+|[:—-]\s*)$/i.test(text.slice(m.index + m[0].length, r.start)));
      const ref = after ?? before;
      const turn = ref?.move ?? subject;
      const clause = lead.split(/[,;]|\b(?:but|then)\b/i).at(-1) + text.slice(m.index).split(/[,;]|\b(?:but|then)\b/i)[0];
      const dates = [...clause.matchAll(/\b(ply|move) (\d+)\b/gi)];
      const actor = /\b(my|your) $/i.exec(lead)?.[1] ?? (ref && /\b(my|your|I played|you played) $/i.exec(ref.lead)?.[1]) ?? /^ (you|I) (?:had|found|played)\b/i.exec(text.slice(m.index + m[0].length))?.[1];
      const matches = turn?.fenBefore && !ref?.invalid && (!ref || norm(ref.t.token) === norm(turn.san)) &&
        (!links?.length || links.some(l => l.ply === turn.ply)) && dates.every(d => (/ply/i.test(d[1]) ? turn.ply : turn.num) === +d[2]) && (!linked || turn.ply === linked.ply) && (!actor || voss && side(actor, voss) === turn.color);
      if (re === rank) {
        // Leave hypothetical choices without a played subject to the engine verifier.
        if (!written && !ref?.move && !subject) continue;
        const top = matches && engine?.positions?.find(p => p?.fen === turn.fenBefore)?.top?.[0];
        put(m, turn, top && norm(top) === norm(turn.san), top ? 'recorded first choice ' + top : 'no matching first choice at this turn');
      } else {
        const moves = matches && positions.board(turn.fenBefore).moves();
        const sole = moves?.length === 1 && norm(moves[0]) === norm(turn.san);
        const evaluation = /\b(?:good|winning|safe|saving|viable|decent|reasonable|playable|strong|sensible|way to)\b/i.test(m[0]) ||
          /^ (?:that|which|to) (?:kept|keeps?|held|holds?|save[ds]?|wins?|won)\b/i.test(text.slice(m.index + m[0].length));
        const ok = sole && (!evaluation || /#$/.test(moves[0]));
        put(m, turn, ok, ok ? 'sole legal move' : 'alternatives or outcome not ruled out at this turn');
      }
    }
  }

  for (const m of text.matchAll(/\buncovered (my|your) ([a-h][1-8]) rook on (my|your) ([a-h][1-8]) (knight|bishop|pawn|queen|rook)\b/gi)) {
    const h = subject, color = side(m[1], voss);
    const b = h?.fenAfter && positions.board(h.fenAfter), prior = h?.fenBefore && positions.board(h.fenBefore);
    const target = { knight: 'n', bishop: 'b', pawn: 'p', queen: 'q', rook: 'r' }[m[5].toLowerCase()];
    const ok = prior && b && h.color === color && color !== side(m[3], voss) &&
      [prior, b].every(board => board.get(m[2])?.type === 'r' && board.get(m[4])?.type === target && board.get(m[4]).color !== color) &&
      b.attackers(m[4], color).includes(m[2]) && !prior.attackers(m[4], color).includes(m[2]);
    put(m, h, ok, ok ? 'rook attack opened by ' + h.label : 'no such discovered attack');
  }
  for (const m of text.matchAll(/\b(?:(my|your|the) queen|she(?:'s the one who)?) (?:has to|must|is forced to) move\b/gi)) {
    const h = subject;
    if (!h?.fenAfter) { put(m, h, false, 'no position'); continue; }
    const board = positions.board(h.fenAfter), color = board.turn();
    const queens = board.findPiece({ type: 'q', color });
    const replies = positions.legal(h.fenAfter);
    const ok = queens.length === 1 && (!m[1] || /^the$/i.test(m[1]) || side(m[1], voss) === color) &&
      replies.length && replies.every(r => r.from === queens[0]);
    put(m, h, ok, ok ? 'all legal replies move the queen' : 'no proof the queen must move');
  }
}
