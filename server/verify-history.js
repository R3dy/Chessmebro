// Current-game claims whose evidence spans multiple moves, or whose named
// pieces must be located on the resulting board of the cited move.
import { Chess } from 'chess.js';
import { nullMoveFen, other, parseFen, pinsAgainst } from './chess/board.js';
import { numOf, NW, OW } from './numwords.js';

const types = { knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k', pawn: 'p' };
const type = name => types[name.toLowerCase()];
const side = (name, voss) => !/^(my|your)$/i.test(name) || !voss ? null : /^your$/i.test(name) ? other(voss) : voss;
const norm = san => san?.replace(/[+#!?]/g, '');
const from = m => m?.uci?.slice(0, 2);
const to = m => m?.uci?.slice(2, 4);
const evidence = (ok, detail) => ok ? { ok: true, via: detail } : { ok: false, via: null, why: detail };
const moved = m => m?.fenBefore && from(m) && new Chess(m.fenBefore).get(from(m))?.type;
const hypothetical = lead => /\b(?:if|could|would|might|never|not|don't|didn't)\b[^,;.!?]{0,35}$/i.test(lead);

function captures(text, history, h, voss, add) {
  for (const m of text.matchAll(new RegExp("\\b(my|your) (" + OW + ") (rook|bishop|knight|pawn|queen)(?: on ([a-h][1-8]))?\\b", 'gi'))) {
    const lead = text.slice(0, m.index), tail = text.slice(m.index + m[0].length);
    if (hypothetical(lead) || !(/\b(?:took|ate|bagged|won|grabbed|captured|lost|removed|takes|loses|snapped up|picked off|picked up) (?:even |just )?$/i.test(lead)
      || /^(?:'s worth of [\w -]+)? (?:is |was |has |just |now |been )*(?:gone|lost|taken|captured|fell|falls|down)\b/i.test(tail))) continue;
    const color = side(m[1], voss), piece = type(m[3]);
    const taken = history.filter(x => x.color !== color && x.captured === piece && (!h || x.ply <= h.ply));
    const event = h ?? (m[4] ? taken.find(x => to(x) === m[4]) : taken.at(-1));
    const ok = event && taken[numOf(m[2]) - 1] === event && (!m[4] || to(event) === m[4]);
    add(m[0], event, evidence(ok, taken.length + ' matching captures through the cited turn'));
  }

  // "Your queen came to e4 where my d5-pawn took it". Bind both
  // halves to adjacent plies. An unrelated queen loss cannot qualify.
  for (const m of text.matchAll(/\b(my|your|the) (queen|rook|bishop|knight|pawn) (?:walked|came|went|landed|moved|stepped|arrived|sat|was|stood|put|ran)?\s*(?:to|on|at) ([a-h][1-8]),? (?:where|and|then|so) (my|your|the) (?:([a-h][1-8])[- ])?(pawn|knight|bishop|rook|queen|king)(?: (?:on|from) ([a-h][1-8]))? (?:just |then |simply )?(?:ate|took|captured|snapped up|swallowed|gobbled up|grabbed) it\b/gi)) {
    if (hypothetical(text.slice(0, m.index))) continue;
    const date = /\bmove (\d+),? (?:when |after )?$/i.exec(text.slice(0, m.index));
    const victim = side(m[1], voss) || (side(m[4], voss) && other(side(m[4], voss)));
    const candidates = history.filter(x => (!date || x.num === +date[1]) && (!victim || x.color === victim) &&
      to(x) === m[3] && moved(x) === type(m[2]));
    const arrival = candidates.includes(h) ? h : candidates.length === 1 ? candidates[0] : null;
    const reply = arrival && history[history.indexOf(arrival) + 1];
    const source = m[5] || m[7], actor = side(m[4], voss);
    const ok = reply && (!actor || reply.color === actor) && (!source || from(reply) === source) &&
      to(reply) === m[3] && moved(reply) === type(m[6]) && reply.captured === type(m[2]);
    add(m[0], reply, { ...evidence(ok, ok ? reply.label : 'no matching capture on the next turn'),
      captureSpan: [m.index, m.index + m[0].length] });
  }
}

// Count actual first departures of minor pieces, even if subsequently
// captured. A knight returning home and going out again isn't new.
function develops(move) {
  const rank = move.color === 'w' ? '1' : '8';
  return from(move)?.[1] === rank && (/[bg]/.test(move.uci[0]) && move.san.startsWith('N') ||
    /[cf]/.test(move.uci[0]) && move.san.startsWith('B'));
}

function development(text, previous, history, h, voss, add) {
  const first = /\b(?:(?:finally|at last),? (?:a |some )?(?:developing move|development)|(?:(my|your) )?first developing move|(?:you|I) finally develop(?:ed)?)\b/i.exec(text);
  if (first && h && !hypothetical(text.slice(0, first.index))) {
    const color = side(first[1], voss) || (/^you /i.test(first[0]) ? other(voss) : /^I /i.test(first[0]) ? voss : h.color);
    const earliest = history.find(x => x.color === color && develops(x));
    add(first[0], h, evidence(earliest === h, earliest ? 'first development at ' + earliest.label : 'no development recorded'));
  }
  const none = /\b(I|you) (?:didn't (?:even )?(?:have to )?develop|hadn't (?:even )?developed|never developed|had yet to develop)\b/i.exec(text);
  if (!none || /^ (?:my|your|the|a|either|both)\b/i.test(text.slice(none.index + none[0].length))) return;
  const color = /^I$/i.test(none[1]) ? voss : other(voss);
  // For a recollection of winning material, stop at the capture, not
  // the end of the game. Prefer an explicit destination in the account.
  const account = (previous || '') + ' ' + text.slice(0, none.index);
  const square = [...account.matchAll(/\b(?:knight|bishop|rook|queen|pawn) on ([a-h][1-8])\b/gi)].at(-1)?.[1];
  const wins = history.filter(x => x.color === color && x.captured && (!square || to(x) === square));
  const count = /\b(one|two|three|four|\d+) pieces?\b/i.exec(text);
  const material = square ? wins.at(-1) : wins.filter(x => x.captured !== 'p')[count ? numOf(count[1]) - 1 : 0];
  const end = /\bto do (?:it|that)\b/i.test(text) ? material : h || history.at(-1);
  if (!end) return;
  const early = history.find(x => x.color === color && x.ply <= end.ply && develops(x));
  add(none[0], end, evidence(!early, early ? 'already developed at ' + early.label : 'no prior minor piece development'));
}

function turningPoint(text, history, engine, voss, add) {
  const event = '(?:(my|your|the) (knight|bishop|rook|pawn|queen|king) (?:came|went|landed|arrived|moved|stepped|jumped|hopped|got|went back) (?:to|on|at) ([a-h][1-8])|(?:(\\d+)\\.(\\.\\.)?)?([KQRBN]?[a-h]?x?[a-h][1-8][+#]?))';
  const verdict = '(?:(?:the )?(?:party|game|fight|contest) (?:was|is) (?:all |already |effectively )?(?:over|decided|lost|finished)|it was (?:all )?over|you were (?:lost|done|finished))';
  const m = new RegExp('(?:once|when|after|as soon as) ' + event + ',? ' + verdict, 'i').exec(text)
    || new RegExp(verdict + ' (?:once|when|after|as soon as) ' + event, 'i').exec(text);
  if (!m || hypothetical(text.slice(0, m.index))) return;
  const who = side(m[1], voss);
  const matches = history.filter(x => m[6]
    ? x.san === norm(m[6]) && (!m[4] || x.num === +m[4] && x.color === (m[5] ? 'b' : 'w'))
    : (!who || x.color === who) && to(x) === m[3] && moved(x) === type(m[2]));
  const move = matches.length === 1 ? matches[0] : null;
  if (!move) {
    if (!matches.length) add(m[0], null, evidence(false, 'no matching move in the game'));
    return;
  }
  // Human grades and the per-ply graph have opposite perspectives.
  const score = x => engine?.evals?.find(e => e.ply === x?.ply)?.cpVoss;
  const i = history.indexOf(move);
  const before = move.bestCpHuman != null ? -move.bestCpHuman : score(history[i - 1]);
  const after = move.playedCpHuman != null ? -move.playedCpHuman : score(move) ?? -history[i + 1]?.bestCpHuman;
  if (!Number.isFinite(after)) return;
  const final = engine?.evals?.at(-1)?.cpVoss;
  const winner = /you were|game was lost/i.test(m[0]) ? 1 : Math.sign(final ?? after);
  if (after * winner < 300 || before != null) {
    add(m[0], move, evidence(after * winner >= 300 && before * winner < 300, 'evaluation across ' + move.label + ': ' + before + ' to ' + after));
  }
}

export function historyChecks(text, { history, h, voss, engine, previous, links, refs, stopped, add }) {
  if (!history.length || !voss) return;
  captures(text, history, h, voss, add);
  development(text, previous, history, h, voss, add);
  turningPoint(text, history, engine, voss, add);
  const numbered = refs.filter(r => r.cited && r.t.numbered);
  for (const { t, lead, move } of numbered) {
    const mate = /\b(?:checkmate|mated|mate)(?: (?:at|on|with|by))? $/i.test(lead);
    const capture = /\b(?:took|captured|recaptured|ate|took back)(?: it| back)? (?:with|on|by) $/i.test(lead);
    if ((!mate && !capture) || hypothetical(lead)) continue;
    const valid = move && (mate ? move.label.endsWith('#') : /x/.test(move.san)) &&
      (!/[+#]$/.test(t.token) || move.label.endsWith(t.token.at(-1)));
    add(t.raw, move, evidence(valid, valid ? 'recorded ' + move.label : 'no such recorded finish or capture'));
  }

  const best = /\b(?:top|best|first|number one) (?:engine )?(?:choice|pick|move|reply)\b/i.exec(text);
  const all = /\b(?:every (?:single )?(?:time|move|turn)|each (?:time|move|turn)|every one|without exception|all (?:the way|of them)|always)\b/i.test(text);
  const range = numbered.findIndex((ref, i) => i > 0 &&
    /^\s*(?:to|through|until|[-–])\s*$/i.test(text.slice(numbered[i - 1].end, ref.start)));
  if (best && all && range > 0 && !hypothetical(text.slice(0, best.index))) {
    const a = numbered[range - 1].move, b = numbered[range].move;
    const moves = a && b && a.color === b.color && a.ply <= b.ply
      ? history.filter(x => x.color === a.color && x.ply >= a.ply && x.ply <= b.ply) : [];
    if (!moves.length || moves.length !== b.num - a.num + 1) add(best[0], a, evidence(false, 'incomplete move range'));
    for (const move of moves) {
      // Later entries in top include near ties. Only the first is the engine pick.
      const pick = engine?.positions?.find(p => p.fen === move.fenBefore)?.top?.[0];
      add(best[0], move, evidence(pick && norm(pick) === move.san, move.label + ' vs recorded choice ' + (pick || 'unknown')));
    }
  }

  const defence = /\b(?:precise|exact|correct|perfect|right) (?:defen[cs]e|answer|response|antidote)\b/i.exec(text)
    || /\b(?:each|both|all) (?:correctly |successfully )?(?:answered|parried|neutralized|stopped) (?:my |the |direct |immediate )*threats?\b/i.exec(text);
  if (defence && /\bthreats?\b/i.test(text) && !hypothetical(text.slice(0, defence.index))) {
    const moves = numbered.length ? numbered.map(r => r.move) : links?.length
      ? links.map(l => history.find(x => x.ply === l.ply)) : [h];
    for (const move of moves) {
      if (move || numbered.length || links?.length) add(defence[0], move, stopped(move, move?.threat, voss));
    }
  }
}

export function boardClaims(text, h, voss, add) {
  if (!voss || !/\b(?:pawn|knight|bishop|rook|queen|king)\b/i.test(text)) return;
  if (!/\b(?:stuck|stranded|trapped|rooted|boxed|marooned|penned|off|eyeing|eyes|watching|watches|attacks?|attacking|staring|targeting|aimed|pinned|bodyguards?|defenders?|protectors?|attackers?|times)\b/i.test(text)) return;
  const board = new Chess(h.fenAfter);
  const is = (sq, name, owner) => {
    const p = board.get(sq);
    return p?.type === type(name) && (!owner || p.color === owner);
  };
  for (const m of text.matchAll(/\b(?:(my|your|the) )?king(?:'s| is| was| remains)? (?:stuck|stranded|trapped|boxed in|marooned|penned in|rooted) (?:on|at|in) ([a-h][1-8])\b/gi)) {
    if (hypothetical(text.slice(0, m.index))) continue;
    const sq = m[2], color = board.get(sq)?.color;
    const fen = board.turn() === color ? h.fenAfter : nullMoveFen(h.fenAfter);
    if (!fen) continue;
    const position = new Chess(fen);
    const exits = position.moves({ square: sq });
    add(m[0], h, evidence(is(sq, 'king', side(m[1], voss)) && !exits.length,
      exits.length ? 'legal exits include ' + exits.join(', ') : 'king mobility at ' + sq));
  }
  for (const m of text.matchAll(/\b(?:(my|your|the) )?(queen|rook|bishop|knight|pawn|king) (?:is |was |now |just |moved |stepped |got |came )*off ([a-h][1-8])\b(?!'s)/gi)) {
    if (!h.fenBefore || hypothetical(text.slice(0, m.index))) continue;
    const owner = side(m[1], voss);
    const ok = (!owner || owner === h.color) && from(h) === m[3] && moved(h) === type(m[2]);
    add(m[0], h, evidence(ok, 'departure recorded as ' + h.label));
  }
  for (const m of text.matchAll(/\b(my|your|that|the) (?:([a-h][1-8]) (pawn|queen|rook|bishop|knight|king)|(pawn|queen|rook|bishop|knight|king) on ([a-h][1-8])) (?:is |keeps |still |now |was )*(?:eyeing|eyes|watching|watches|attacks?|attacking|staring (?:straight )?at|targeting|aimed at) (?:(my|your) (?:([a-h][1-8]) )?(queen|rook|knight|bishop|pawn|king)(?: on ([a-h][1-8]))?|([a-h][1-8]))\b/gi)) {
    if (hypothetical(text.slice(0, m.index))) continue;
    const source = m[2] || m[5], target = m[7] || m[9] || m[10], color = board.get(source)?.color;
    const targets = target ? [target] : board.findPiece({ type: type(m[8]), color: side(m[6], voss) });
    const ok = is(source, m[3] || m[4], side(m[1], voss)) && targets.some(sq =>
      (!m[8] || is(sq, m[8], side(m[6], voss))) && board.attackers(sq, color).includes(source));
    add(m[0], h, evidence(ok, ok ? 'direct attack on the board' : 'no direct attack by that piece'));
  }
  for (const m of text.matchAll(/\b(?:(my|your) )?pinned (bishop|rook|knight|queen|pawn) on ([a-h][1-8])\b/gi)) {
    if (hypothetical(text.slice(0, m.index))) continue;
    const ok = is(m[3], m[2], side(m[1], voss)) &&
      pinsAgainst(parseFen(h.fenAfter).board, board.get(m[3]).color).some(p => p.pinned === m[3]);
    add(m[0], h, evidence(ok, ok ? 'pin on the board' : 'no such pinned piece'));
  }
  const count = new RegExp("\\b(?:(my|your|that|the) )?(?:([a-h][1-8]) (pawn|queen|rook|bishop|knight)|(pawn|queen|rook|bishop|knight) on ([a-h][1-8]))(?:,? which)? (?:has|is|gets) (?:(hit|attacked|defended|guarded) )?(" + NW + ") (bodyguards?|defenders?|protectors?|attackers?|times)\\b", 'gi');
  for (const m of text.matchAll(count)) {
    if (hypothetical(text.slice(0, m.index))) continue;
    const sq = m[2] || m[5], color = board.get(sq)?.color;
    const attacking = /hit|attack/i.test(m[6] || m[8]);
    const sources = color && board.attackers(sq, attacking ? other(color) : color);
    const ok = is(sq, m[3] || m[4], side(m[1], voss)) && sources.length === numOf(m[7]);
    add(m[0], h, evidence(ok, 'supporting squares: ' + (sources?.join(', ') || 'none')));
  }
}
