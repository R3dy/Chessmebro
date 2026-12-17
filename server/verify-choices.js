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

// The named option and the turn on which it was available are independent.
// In particular, an unplayed numbered option has no ref.move. Never replace
// its date with the last grade where that SAN happened to be available.
function rankClaim(m, text, { refs, history, subject, linked, links, engine, voss, positions, add }, put) {
  const lead = text.slice(0, m.index), end = m.index + m[0].length;
  const tail = text.slice(end);
  let left = lead.split(/[,;]|\b(?:but|then|and|while)\b/i).at(-1);
  // An appositive ranks the preceding action ("played e4, the engine's
  // top choice"). A new predicate after the comma starts its own claim.
  if (/^\s*(?:which (?:was|wasn't) )?(?:the )?$/i.test(left) && lead.endsWith(',' + left)) {
    const previous = lead.slice(0, -left.length - 1).split(/[,;]|\b(?:but|then|and|while)\b/i).at(-1);
    if (refs.some(r => r.end === m.index - left.length - 1)) left = previous + ',' + left;
  }
  const right = tail.split(/[,;]|\b(?:but|then|and|while)\b/i)[0];
  const before = refs.findLast(r => r.end <= m.index && r.start >= m.index - left.length);
  const after = refs.find(r => r.start >= end && r.end <= end + right.length);
  const gap = after && text.slice(end, after.start);
  const namedAfter = after && /^\s*(?:(?:here|there|actually|really|still|also|instead|clearly|certainly|definitely|simply|just|in fact|of course|not|never|was|is|wasn't|isn't|would have been|on (?:move|ply) \d+|my|your)\s+|[:—–-]\s*)+$/i.test(gap);
  const ref = namedAfter ? after : before;
  const date = ref?.t.numbered && /^(\d+)\.(\.\.)?/.exec(ref.t.raw);
  const prefix = /\b(?:on|at) (?:ply|move) \d+,\s*$/i.exec(lead.slice(0, lead.length - left.length))?.[0] ?? '';
  const suffix = /^,\s*(?:on|at) (?:ply|move) \d+\b/i.exec(tail.slice(right.length))?.[0] ?? '';
  const dates = [...(prefix + left + right + suffix).matchAll(/\b(ply|move) (\d+)\b/gi)];
  const player = /\b(I|you|white|black) (?:[\w']+ ){0,3}(?:played|play|found|find|missed|miss|chose|choose)\b/i.exec(left);
  const owner = ref && /\b(my|your|white's|black's) $/i.exec(ref.lead)?.[1];
  const color = word => /^white/i.test(word) ? 'w' : /^black/i.test(word) ? 'b' : voss && side(word, voss);
  const matches = h => (!date || h.num === +date[1] && h.color === (date[2] ? 'b' : 'w')) &&
    dates.every(d => (/ply/i.test(d[1]) ? h.ply : h.num) === +d[2]) &&
    (!links?.length || links.some(l => l.ply === h.ply)) && (!linked || linked.ply === h.ply) &&
    (!player || h.color === color(player[1])) && (!owner || h.color === color(owner));
  let turn = linked ?? subject ?? (history.length === 1 ? history[0] : null);
  if (date || dates.length) {
    const turns = history.filter(matches);
    turn = turns.length === 1 ? turns[0] : turns.find(h => h.ply === turn?.ply);
  }
  if (!turn?.fenBefore || !matches(turn) || ref?.invalid) {
    put(m, null, false, 'rank has no matching mover, date and position');
    return;
  }
  const board = positions.board(turn.fenBefore);
  const named = ref?.t.token ?? turn.san;
  const top = engine?.positions?.find(p => p?.fen === turn.fenBefore)?.top?.[0];
  const legal = board.moves();
  const available = san => legal.some(move => norm(move) === norm(san) && (!/[+#]$/.test(san) || move.endsWith(san.at(-1))));
  if (!top || !named || board.turn() !== turn.color || board.moveNumber() !== turn.num || !available(top) || !available(named)) {
    put(m, turn, false, 'no legal option and recorded first choice at this turn');
    return;
  }
  const played = norm(named) === norm(turn.san);
  const first = norm(named) === norm(top);
  const negative = /\b(?:not|never|\w+n't)\b/i;
  const negated = negative.test(left + (namedAfter ? gap : ''));
  const missed = /\bmiss(?:ed)?\b/i.test(left);
  // "Did not play the top choice" evaluates the actual move. When an
  // option is named as well, both its rank and the play assertion matter.
  const action = /\b(?:play(?:ed)?|chose|choose|found|find|missed|miss)\b/i.test(left);
  const affirmative = missed ? negated : !negated;
  const deniedRank = before && negative.test(lead.slice(before.end));
  const ok = action && ref
    ? first !== !!deniedRank && played === (deniedRank ? !missed : affirmative)
    : first === affirmative;
  if (ref && !played) {
    add(ref.t.raw, turn, { ok: true, origin: turn.fenBefore, via: 'legal', span: [ref.start, ref.end] });
  }
  put(m, turn, ok, turn.label + ', recorded first choice ' + top);
}

export function choiceChecks(text, context) {
  const { refs, subject, linked, links, voss, positions, add } = context;
  const put = (m, turn, ok, detail) => add(m[0], turn, { ok: !!ok, ...(ok ? { via: detail } : { why: detail }),
    span: [m.index, m.index + m[0].length] });
  for (const re of [exclusive, rank]) {
    for (const m of text.matchAll(re)) {
      const lead = text.slice(0, m.index);
      // A grade total or an entire range has no single subject. Ranges
      // are checked separately by historyChecks.
      if (re === rank && /(?:\bmoves graded: \d+|\bmove\(s\) matched|\bfrom \d+\.[^,;]+ (?:through|to) \d+\.[^,;]+) (?:the )?$/i.test(lead)) continue;
      if (/\b(?:look for|whether|what is|don't assume that's|(?:try to |need to |should )find) (?:the |your |my )?$/i.test(lead) ||
          /^find (?:the |your )?$/i.test(lead) || /\?$/.test(text)) continue;
      if (re === rank) {
        rankClaim(m, text, context, put);
        continue;
      }
      if (/\b(?:not|never|isn't|wasn't) (?:the |your |my )?$/i.test(lead)) continue;
      const before = refs.findLast(r => r.end <= m.index && !/[,;]|\b(?:but|then)\b/i.test(lead.slice(r.end)));
      const after = refs.find(r => r.start >= m.index && /^\s*(?:(?:is|was)\s+|[:—-]\s*)$/i.test(text.slice(m.index + m[0].length, r.start)));
      const ref = after ?? before;
      const turn = ref?.move ?? subject;
      const clause = lead.split(/[,;]|\b(?:but|then)\b/i).at(-1) + text.slice(m.index).split(/[,;]|\b(?:but|then)\b/i)[0];
      const dates = [...clause.matchAll(/\b(ply|move) (\d+)\b/gi)];
      const actor = /\b(my|your) $/i.exec(lead)?.[1] ?? (ref && /\b(my|your|I played|you played) $/i.exec(ref.lead)?.[1]) ?? /^ (you|I) (?:had|found|played)\b/i.exec(text.slice(m.index + m[0].length))?.[1];
      const date = ref?.t.numbered && /^(\d+)\.(\.\.)?/.exec(ref.t.raw);
      const matches = turn?.fenBefore && (!date || turn.num === +date[1] && turn.color === (date[2] ? 'b' : 'w')) &&
        !ref?.invalid && (!ref || norm(ref.t.token) === norm(turn.san)) &&
        (!links?.length || links.some(l => l.ply === turn.ply)) && dates.every(d => (/ply/i.test(d[1]) ? turn.ply : turn.num) === +d[2]) && (!linked || turn.ply === linked.ply) && (!actor || voss && side(actor, voss) === turn.color);
      const moves = matches && positions.board(turn.fenBefore).moves();
      const sole = moves?.length === 1 && norm(moves[0]) === norm(turn.san);
      const evaluation = /\b(?:good|winning|safe|saving|viable|decent|reasonable|playable|strong|sensible|way to)\b/i.test(m[0]) ||
        /^ (?:that|which|to) (?:kept|keeps?|held|holds?|save[ds]?|wins?|won)\b/i.test(text.slice(m.index + m[0].length));
      const ok = sole && (!evaluation || /#$/.test(moves[0]));
      put(m, turn, ok, ok ? 'sole legal move' : 'alternatives or outcome not ruled out at this turn');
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
    const dates = [...text.matchAll(/\b(move|ply) (\d+)\b/gi)];
    const ok = dates.every(d => +d[2] === (/ply/i.test(d[1]) ? h.ply + 1 : board.moveNumber())) &&
      queens.length === 1 && (!m[1] || /^the$/i.test(m[1]) || side(m[1], voss) === color) &&
      replies.length && replies.every(r => r.from === queens[0]);
    put(m, h, ok, ok ? 'all legal replies move the queen' : 'no proof the queen must move');
  }
}
