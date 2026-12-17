// Preserve identity through captures, castling and promotion. Keep the
// events even after the promoted piece has left the board.
import { actorColor } from './verify-history.js';
import { boardOf } from './verify-board.js';
import { idx, other, parseFen, see } from './chess/board.js';
import { NW, numOf } from './numwords.js';

const types = { queen: 'q', rook: 'r', bishop: 'b', knight: 'n', pawn: 'p', king: 'k' };
const type = name => types[name.toLowerCase()];
const owner = (word, voss) => /^you/i.test(word) ? other(voss) : voss;

function trace(history, through) {
  if (!history[0]?.fenBefore) return;
  const live = new Map(), promotions = [], events = [];
  for (const [origin, p] of Object.entries(boardOf(history[0].fenBefore))) {
    live.set(origin, { ...p, origin, steps: [] });
  }
  for (const h of history) {
    if (h.ply > through) break;
    if (!h.uci) return;
    const from = h.uci.slice(0, 2), to = h.uci.slice(2, 4);
    const piece = live.get(from);
    if (!piece || piece.color !== h.color) return;
    const target = piece.type === 'p' && from[0] !== to[0] && !live.has(to) ? to[0] + from[1] : to;
    const victim = live.get(target);
    live.delete(target);
    function relocate(p, a, b) {
      if (!p) return;
      const step = { h, from: a, to: b, piece: p, type: p.type, victim };
      events.push(step);
      p.steps.push(step);
      live.delete(a);
      live.set(b, p);
      return step;
    }
    const step = relocate(piece, from, to);
    if (piece.type === 'p' && h.uci[4]) {
      piece.type = h.uci[4];
      promotions.push(step);
    }
    if (/^O-O/.test(h.san)) {
      const long = /^O-O-O/.test(h.san);
      const rook = (long ? 'a' : 'h') + from[1];
      relocate(live.get(rook), rook, (long ? 'd' : 'f') + from[1]);
    }
  }
  return { live, promotions, events };
}

const remaining = new RegExp(`\\b(${NW}) (queen|rook|knight|bishop|pawn)s? (?:still )?(?:left|remaining)(?: on the board)?(?:,? and (?:she|he|it|they) answers? to (me|you))?\\b`, 'gi');
const possession = new RegExp(`\\b(I|you) (?:now |still )?have (?:now |just |only )?(${NW}) (queen|rook|bishop|knight|pawn)s?\\b`, 'gi');
const escape = new RegExp(`\\b(my|your) (queen|rook|bishop|knight|king) (?:escaped|got away|got out|fled) (?:on|at) move (${NW})\\b`, 'gi');
const residence = new RegExp(`\\b(my|your) ([a-h])[- ]pawn (?:has |had )?been (?:parked |sitting |standing )?on ([a-h][1-8]) since move (${NW})\\b`, 'gi');
const promotionCount = new RegExp(`\\b(I|you)(?:'ve| have)? (promoted|queened) (once|twice|thrice|(?:${NW}) times)\\b`, 'gi');
const promotion = new RegExp(`\\b(?:was a queen|(?:retired|promoted) (?:as|to) a queen|queened|did the same(?: thing)?) on ([a-h][18])(?: (by|on) move (${NW}))?`, 'gi');

export function identityChecks(text, history, h, voss, add, boardAt, refs) {
  if (!voss || !history.length || !/\b(?:queens?|pawns?|recaptured|rooks?|bishops?|knights?|king|back|left|remaining|queened|promoted)\b/i.test(text)) return;
  const at = m => refs.findLast(r => r.move && r.end <= m.index)?.move ?? h ?? history.at(-1);
  function check(m, turn, ok, detail, kind) {
    add(m[0], turn, { ok: !!ok, ...(ok ? { via: detail } : { why: detail }),
      ...(kind ? { kind } : {}), span: [m.index, m.index + m[0].length] });
  }
  for (const m of text.matchAll(remaining)) {
    const turn = at(m);
    if (!turn.fenAfter) continue;
    const holder = /\b(I|you) (?:now |still )?have (?:now |just |only )?$/i.exec(text.slice(0, m.index));
    const pieces = Object.values(boardOf(turn.fenAfter)).filter(p => p.type === type(m[2]) &&
      (!holder || p.color === owner(holder[1], voss)));
    const ok = pieces.length === numOf(m[1]) && (!m[3] || pieces.every(p => p.color === owner(m[3], voss)));
    check(m, turn, ok, pieces.length + ' remaining, owners ' + pieces.map(p => p.color).join(', '), pieces.length <= 5 ? 'count this game' : undefined);
  }
  for (const m of text.matchAll(possession)) {
    if (/\b(?:if|once|when|would)\b[^,;]*$/i.test(text.slice(0, m.index))) continue;
    const turn = at(m);
    if (!turn.fenAfter) continue;
    const squares = boardAt(turn.fenAfter).findPiece({ color: owner(m[1], voss), type: type(m[3]) });
    check(m, turn, squares.length === numOf(m[2]), 'present squares ' + squares.join(', '));
  }
  for (const m of text.matchAll(/\b(?:(I|you|white|black) (?:just |did |can )?)?(take|took|captured|ate|won|grabbed) one of (my|your) (queen|rook|bishop|knight|pawn)s\b/gi)) {
    const turn = at(m), color = owner(m[3], voss), victim = type(m[4]);
    const actor = m[1] && actorColor(m[1], voss);
    const lead = text.slice(0, m.index);
    if (/\b(?:could|would|might|should|will|never|not|didn't)(?: have)? $/i.test(lead)) continue;
    const conditional = /\bif $/i.test(lead);
    if (conditional || /\bcan take\b/i.test(m[0])) {
      if (!actor || !turn.fenAfter) continue;
      const board = boardAt(turn.fenAfter);
      const reply = conditional && /^,? (I|you) can (?:recapture|take back)\b/i.exec(text.slice(m.index + m[0].length));
      const captures = board.turn() === actor && board.findPiece({ color, type: victim }).length > 1 &&
        board.moves({ verbose: true }).find(c => c.captured === victim && actor !== color &&
          (!reply || (actorColor(reply[1], voss) === color && boardAt(c.after).moves({ verbose: true }).some(r => r.captured && r.to === c.to))));
      check(m, turn, captures, captures ? 'available capture ' + captures.san : 'no matching legal capture sequence');
      continue;
    }
    if (!turn.fenBefore || (/^take$/i.test(m[2]) && !/\bdid take\b/i.test(m[0]) && !/\bdid $/i.test(lead))) continue;
    const n = boardAt(turn.fenBefore).findPiece({ color, type: victim }).length;
    const ok = (!actor || actor === turn.color) && turn.color !== color && turn.captured === victim && n > 1;
    check(m, turn, ok, ok ? n + ' before ' + turn.label : 'the capturer, victim or count disagrees with ' + turn.label);
  }
  for (const m of text.matchAll(/\b(I|you|white|black) recaptured on ([a-h][1-8])\b/gi)) {
    const turn = at(m), previous = history[history.indexOf(turn) - 1];
    const ok = actorColor(m[1], voss) === turn.color && turn.captured && previous?.captured &&
      turn.uci?.slice(2, 4) === m[2] && previous.uci?.slice(2, 4) === m[2];
    check(m, turn, ok, ok ? 'recapture on ' + turn.label : 'no matching recapture on this turn');
  }
  for (const m of text.matchAll(escape)) {
    const color = owner(m[1], voss);
    const turn = history.find(s => s.color === color && s.num === numOf(m[3]));
    const from = turn?.uci?.slice(0, 2), to = turn?.uci?.slice(2, 4);
    const ok = from && turn.fenBefore && turn.fenAfter && boardAt(turn.fenBefore).get(from)?.type === type(m[2])
      && boardAt(turn.fenBefore).isAttacked(from, other(color)) && (type(m[2]) === 'k' ? !boardAt(turn.fenAfter).isAttacked(to, other(color))
        : see(parseFen(turn.fenAfter).board, idx(to), other(color), { pins: true }) <= 0);
    check(m, turn, ok, ok ? 'escaped attack with ' + turn.label : 'no such escape on the named turn');
  }

  if (!/\b(?:back to|returned to|pawn|queened|promoted|queen on|did the same)\b/i.test(text)) return;
  const traces = new Map();
  function record(turn) {
    if (!traces.has(turn)) traces.set(turn, trace(history, turn.ply));
    return traces.get(turn);
  }
  for (const m of text.matchAll(/\b(my|your) (king|queen|knight|rook|bishop)(?:'s| is| went| came| has)? (?:\w+ )?(?:back to|returned to) ([a-h][1-8])\b/gi)) {
    const turn = at(m), p = record(turn)?.live.get(m[3]);
    if (/\b(?:could|would|if|might)\b[^,;]*$/i.test(text.slice(0, m.index))) continue;
    const ok = p?.type === type(m[2]) && p.color === owner(m[1], voss) && p.steps.some(s => s.from === m[3] && s.type === p.type);
    check(m, turn, ok, ok ? 'same piece previously left ' + m[3] : 'no prior visit by this piece');
  }
  // Count completed events independently of the current material.
  // Underpromotion is a promotion but never a queening.
  for (const m of text.matchAll(promotionCount)) {
    const turn = at(m), log = record(turn);
    if (!log) continue;
    const events = log.promotions.filter(s => s.piece.color === owner(m[1], voss) &&
      (!/^queened$/i.test(m[2]) || s.piece.type === 'q'));
    check(m, turn, events.length === numOf(m[3].replace(/ times$/i, '')),
      'promotion turns ' + (events.map(s => s.h.label).join(', ') || 'none'), events.length <= 5 ? 'count this game' : undefined);
  }
  for (const m of text.matchAll(residence)) {
    const turn = at(m), log = record(turn);
    if (!log) continue;
    const step = log.events.findLast(s => s.type === 'p' && s.piece.color === owner(m[1], voss) && s.piece.origin[0] === m[2]);
    const arrival = step?.h === turn && step.from === m[3] ? step.piece.steps.at(-2) : step;
    const ok = arrival?.to === m[3] && arrival.h.num === numOf(m[4]) &&
      (log.live.get(m[3]) === step.piece || (step.h === turn && step.from === m[3]));
    check(m, arrival?.h ?? turn, ok, ok ? 'arrival at ' + arrival.h.label : 'different pawn, square or arrival date');
  }
  for (const m of text.matchAll(/\b(my|your|that|the) ([a-h])[- ]pawn's (?:crown|queen) (?:finally |now )?has company\b/gi)) {
    const turn = at(m), log = record(turn);
    if (!log) continue;
    const queens = [...log.live.values()].filter(p => p.type === 'q');
    const ok = log.promotions.some(({ piece }) => piece.origin[0] === m[2] && queens.includes(piece) &&
      (!/^(my|your)$/i.test(m[1]) || piece.color === owner(m[1], voss)) &&
      queens.some(q => q !== piece && q.color === piece.color));
    check(m, turn, ok, ok ? 'promoted queen and another queen survive' : 'no such pair of surviving queens');
  }
  let cursor = 0, prior;
  for (const m of text.matchAll(promotion)) {
    const turn = at(m), log = record(turn);
    if (!log) continue;
    const lead = text.slice(cursor, m.index);
    cursor = m.index + m[0].length;
    const actor = /\b(I|you|white|black) (?:also |just |then |finally )*$/i.exec(lead);
    // A second explicit subject starts its own route. Keep the original
    // subject through a list of victims followed by "then queened".
    const subject = lead.split(/(?:, |\b(?:and|but) )(?=(?:my|your|that|the) (?:[a-h][- ])?pawn $)/i).at(-1);
    const pawn = !actor && /\b(my|your|that|the) (?:([a-h])[- ])?pawn\b/i.exec(subject);
    const file = pawn?.[2] || /from the ([a-h])-file/i.exec(lead)?.[1];
    const account = actor ? lead.slice(actor.index) : subject.slice(pawn?.index ?? 0);
    const route = [...account.matchAll(/\b[a-h][1-8]\b/g)].map(r => r[0]);
    const taking = /\b(?:took|captured|ate)\b/i.exec(account);
    const victims = taking ? [...account.slice(taking.index).matchAll(/\b(my|your) (?:([a-h])[- ])?(queen|rook|knight|bishop|pawn)\b/gi)] : [];
    const during = /^ while (my|your) (bishop|rook|knight|king|queen) (?:was )?(?:[a-z]+ ){0,3}on ([a-h][1-8])/i.exec(text.slice(cursor));
    const found = log.promotions.find(s => {
      if (s.to !== m[1] || s.piece.type !== 'q' || (file && s.piece.origin[0] !== file)) return false;
      if (actor && actorColor(actor[1], voss) !== s.piece.color) return false;
      if (pawn && /^(my|your)$/i.test(pawn[1]) && s.piece.color !== owner(pawn[1], voss)) return false;
      const captures = s.piece.steps.filter(step => step.type === 'p' && step.victim);
      let last = -1;
      for (const [, side, origin, name] of victims) {
        last = captures.findIndex(({ victim }, i) => i > last && victim.type === type(name) &&
          victim.color === owner(side, voss) && (!origin || victim.origin[0] === origin));
        if (last < 0) return false;
      }
      if (prior && /\bthen\b/i.test(lead) && (s.h.ply <= prior.h.ply || (!actor && !pawn && s.piece.color !== prior.piece.color))) return false;
      if (m[2] && (m[2] === 'by' ? s.h.num > numOf(m[3]) : s.h.num !== numOf(m[3]))) return false;
      if (during) {
        const p = boardAt(s.h.fenAfter).get(during[3]);
        if (p?.type !== type(during[2]) || p.color !== owner(during[1], voss)) return false;
      }
      const visited = [s.piece.origin, ...s.piece.steps.filter(step => step.type === 'p').map(step => step.to)];
      let i = -1;
      return route.every(sq => (i = visited.indexOf(sq, i + 1)) >= 0);
    });
    check(m, found?.h ?? turn, found, found ? 'recorded promotion ' + found.h.label : 'promotion path, owner or timing does not match');
    prior = found;
  }
}
