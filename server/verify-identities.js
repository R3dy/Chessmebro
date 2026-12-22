import { continuityChecks } from './verify-continuity.js';
// Preserve identity through captures, castling and promotion. Keep the
// events even after the promoted piece has left the board.
import { eventDate, eventTurn, moverType } from './verify-motion.js';
import { actorColor, proposition } from './verify-history.js';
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

// Parse both orders of "on c6 with my pawn", including a concrete SAN
// after "with". Keep the exact offsets for the scoped reply receipt.
function captureDetails(text, end, refs) {
  const details = {};
  for (let i = 0; i < 2; i++) {
    const tail = text.slice(end);
    const square = /^ on ([a-h][1-8])\b/i.exec(tail);
    const piece = /^ with (?:(my|your|the|a) )?(pawn|bishop|knight|rook|queen|king)\b/i.exec(tail);
    const ref = /^ with /i.test(tail) && refs.find(r => r.start === end + 6);
    if (square && !details.square) {
      details.square = square[1];
      end += square[0].length;
    } else if (piece && !details.piece) {
      details.piece = type(piece[2]);
      details.side = piece[1];
      end += piece[0].length;
    } else if (ref && !details.ref) {
      details.ref = ref;
      end = ref.end;
    } else break;
  }
  return { ...details, end };
}

function matchesReply(details, color, piece, to, san, voss) {
  if (details.square && details.square !== to) return false;
  if (details.piece && details.piece !== piece) return false;
  if (/^(my|your)$/i.test(details.side) && owner(details.side, voss) !== color) return false;
  const token = details.ref?.t.token;
  return !token || (token === san || token === san.replace(/[+#]$/, ''));
}

function exchangeChecks(text, history, current, voss, boardAt, refs, check) {
  const recaptures = [];
  const events = [...text.matchAll(/\b(?:(I|you|white|black)|(my|your) (pawn|knight|bishop|rook|queen|king)) (?:just |then |now )?recaptured(?: (my|your|the) (pawn|knight|bishop|rook|queen)| it)?\b/gi)];
  const transition = /^,?\s*(?:(?:and|but|so) )?(?:then |now )?$/i;
  for (const [i, m] of events.entries()) {
    const details = captureDetails(text, m.index + m[0].length, refs);
    // A pronoun or omitted destination still describes a concrete
    // recapture. Keep a hypothetical out of the completed exchange.
    if (/\b(?:if|suppose|imagine) $/i.test(text.slice(0, m.index))) continue;
    const actor = actorColor(m[1] || m[2], voss);
    // "On b6" belongs to this capture. It must never become a pawn
    // move for the next clause, even if b6 was played earlier.
    const prior = recaptures.at(-1);
    const connected = prior && transition.test(text.slice(prior.end, m.index));
    const local = prior ? refs.filter(r => r.start >= prior.end) : refs;
    const following = events[i + 1];
    const startsPair = following && transition.test(text.slice(details.end, following.index));
    const base = connected ? prior.turn && history[history.indexOf(prior.turn) + 1]
      : startsPair ? history[history.indexOf(current) - 1] : current;
    const date = eventDate(text, m.index, details.end, history, actor, base, role => actorColor(role, voss));
    const event = { index: m.index, 0: text.slice(m.index, date.end) };
    const verb = details.ref ? { index: m.index, 0: text.slice(m.index, details.ref.start - 6) } : event;
    const turn = eventTurn(text, verb, history, date.turn, local, 'recapture');
    const previous = history[history.indexOf(turn) - 1];
    const to = turn?.uci?.slice(2, 4);
    // Sparse histories can omit the pre-capture board. Consecutive SAN
    // captures on one square still identify the victim, even on promotion.
    const victim = previous?.uci && (previous.uci[4] || moverType(previous));
    const ok = turn?.color === actor && (!connected || previous === prior.turn) &&
      date.matches(turn) && (!m[3] || type(m[3]) === moverType(turn)) && previous?.color === other(actor) && /x/.test(previous.san) && /x/.test(turn.san) &&
      to && previous.uci?.slice(2, 4) === to && (!turn.captured || turn.captured === victim) &&
      (!m[5] || (victim === type(m[5]) && (/^the$/i.test(m[4]) || owner(m[4], voss) === previous.color))) &&
      (!details.ref?.t.numbered || details.ref.move === turn) &&
      matchesReply(details, actor, moverType(turn), to, turn.label.replace(/^\d+\.+/, ''), voss);
    recaptures.push({ start: m.index, end: date.end, turn, previous });
    check(event, turn, ok, ok ? 'recapture on ' + turn.label : 'no matching recapture on this turn');
  }

  for (const m of text.matchAll(/\b(?:(I|you|white|black) (?:just |did |can )?)?(take|took|captured|ate|won|grabbed) one of (my|your) (queen|rook|bishop|knight|pawn)s\b/gi)) {
    const color = owner(m[3], voss), victim = type(m[4]);
    const actor = m[1] && actorColor(m[1], voss);
    const lead = text.slice(0, m.index);
    if (/\b(?:could|would|might|should|will|never|not|didn't)(?: have)? $/i.test(lead)) continue;
    const conditional = /\bif $/i.test(lead);
    const response = /\b(I|you|white|black) can (?:recapture|take back)\b/gi;
    const end = m.index + m[0].length;
    if (conditional || /\bcan take\b/i.test(m[0])) {
      const turn = eventTurn(text, m, history, current, refs);
      if (!actor || !turn?.fenAfter) continue;
      const board = boardAt(turn.fenAfter);
      let reply, details;
      if (conditional) {
        for (const r of text.matchAll(response)) {
          const d = captureDetails(text, r.index + r[0].length, refs);
          if ((r.index >= end && /^,? $/.test(text.slice(end, r.index))) ||
              (d.end <= m.index && /^,? if $/i.test(text.slice(d.end, m.index)))) {
            reply = r;
            details = d;
            break;
          }
        }
      }
      let back;
      const capture = board.turn() === actor && actor !== color && board.findPiece({ color, type: victim }).length > 1 &&
        board.moves({ verbose: true }).find(c => {
          if (c.captured !== victim) return false;
          if (!reply) return true;
          if (actorColor(reply[1], voss) !== color) return false;
          const after = boardAt(c.after);
          const date = details.ref?.t.numbered && /^(\d+)\.(\.\.)?/.exec(details.ref.t.raw);
          if (date && (+date[1] !== after.moveNumber() || (date[2] ? 'b' : 'w') !== color)) return false;
          back = after.moves({ verbose: true }).find(r => r.captured && r.to === c.to &&
            matchesReply(details, color, r.piece, r.to, r.san, voss));
          return !!back;
        });
      const via = capture ? 'available capture ' + capture.san + (back ? ' ' + back.san : '') : 'no matching legal capture sequence';
      const index = reply ? Math.min(m.index, reply.index) : m.index;
      check({ index, 0: text.slice(index, Math.max(end, details?.end ?? end)) }, turn, capture, via);
      if (details?.ref) check({ 0: details.ref.t.raw, index: details.ref.start }, turn, capture, via);
      continue;
    }
    if (/^take$/i.test(m[2]) && !/\bdid take\b/i.test(m[0]) && !/\bdid $/i.test(lead)) continue;
    // A bare capture joined to its recapture names the preceding ply.
    // Explicit SAN on either side of the capture still has to agree.
    const paired = recaptures.find(r => (r.start > end && /^,? (?:and |then |and then )?$/i.test(text.slice(end, r.start))) ||
      (r.end < m.index && /^,? after $/i.test(text.slice(r.end, m.index))));
    const turn = eventTurn(text, m, history, paired ? paired.previous : current, refs, actor ? 'capture' : 'subject');
    const before = turn?.fenBefore || history[history.indexOf(turn) - 1]?.fenAfter;
    const after = turn?.fenAfter || history[history.indexOf(turn) + 1]?.fenBefore;
    // The captured side did not move. If only the resulting board is
    // available, add the recorded victim back to its surviving siblings.
    const n = before ? boardAt(before).findPiece({ color, type: victim }).length
      : after && turn?.captured === victim && boardAt(after).findPiece({ color, type: victim }).length + 1;
    const ok = turn && (!paired || turn === paired.previous) && (!actor || actor === turn.color) &&
      turn.color !== color && turn.captured === victim && n > 1;
    check(m, turn, ok, ok ? n + ' before ' + turn.label : 'the capturer, victim or pre-capture count disagrees with the record');
  }
}

function captureList(text, turn, record, voss, check, history) {
  // The same type and colour can describe more than one physical piece.
  // Consume each capture once in the history of one candidate.
  const list = /\b(my|your|that|the same) (bishop|rook|knight|queen|pawn)(?: of (mine|yours))? (?:(?:never )?(?:ate|took|captured)|did(?: not|n['’]t) (?:eat|take|capture)) ([a-h][1-8](?:(?:, |,? and )(?:then )?[a-h][1-8])+)( in (?:that|this|reverse) order)?\b/gi;
  for (const m of text.matchAll(list)) {
    const { claim, denied } = proposition(text, m, /\b(?:never|did|didn['’]t)\b/i.test(m[0]));
    const squares = m[4].toLowerCase().match(/[a-h][1-8]/g);
    if (/reverse/i.test(m[5])) squares.reverse();
    const ordered = m[5] || /then/i.test(m[4]);
    const side = m[3] || (/my|your/i.test(m[1]) && m[1]);
    const log = turn && record(turn);
    const candidates = log?.events.filter(e => e.type === type(m[2]) && e.victim &&
      (!side || e.piece.color === owner(side, voss))) ?? [];
    const found = candidates.find(e => {
      const hits = candidates.filter(x => x.piece === e.piece).map(x => x.to);
      return squares.every(s => {
        const i = hits.indexOf(s);
        if (i < 0) return false;
        hits.splice(ordered ? 0 : i, ordered ? i + 1 : 1);
        return true;
      });
    });
    const complete = log && history[turn.ply - 1]?.ply === turn.ply &&
      history.slice(0, turn.ply).every((h, i) => h.ply === i + 1 && h.fenAfter &&
        (!i || h.fenBefore === history[i - 1].fenAfter));
    check(claim, turn, complete && !!found !== denied,
      !complete ? 'missing capture history' : found ? 'one ' + m[2] + ' from ' + found.piece.origin : 'no single piece made these captures as stated');
  }
}

// Compare event objects, never the last occupant of a destination. A pawn
// remains the same object after promotion, but each step keeps its old type.
function captureSequences(text, turn, record, voss, check) {
  const piece = '(pawn|knight|bishop|rook|queen|horse)';
  const kind = w => /^horse$/i.test(w) ? 'n' : type(w);
  const captures = (name, side) => record(turn)?.events.filter(e =>
    e.type === kind(name) && e.piece.color === side && e.victim) ?? [];
  for (const m of text.matchAll(/\b(the same|two different) (knight|bishop|rook|queen|pawn)s? (?:took|captured) (?:both )?(my|your) (rook|bishop|knight)s\b/gi)) {
    const events = captures(m[2], other(owner(m[3], voss))).filter(e => e.victim.type === type(m[4]));
    const ok = events.some(a => events.some(b => a.victim !== b.victim && (a.piece === b.piece) === /same/i.test(m[1])));
    check(m, turn, ok, 'capturers from ' + events.map(e => e.piece.origin).join(', '));
  }
  for (const m of text.matchAll(/\b(my|your) (rook|bishop|knight|queen) (?:took|captured) (my|your) (rook|bishop|knight|queen|pawn) on ([a-h][1-8])\b/gi)) {
    const event = captures(m[2], owner(m[1], voss)).find(e => e.to === m[5] &&
      e.victim.color === owner(m[3], voss) && e.victim.type === type(m[4]));
    check(m, event?.h ?? turn, event, event?.h.label ?? 'no matching victim');
  }
  const pair = new RegExp(String.raw`\b(?:(the same|one|two different|different|two separate) )${piece}s? (?:took|captured|won) (my|your) ${piece}s? on ([a-h][1-8]) and (?:(?:(my|your) )?${piece} on )?([a-h][1-8])\b`, 'gi');
  for (const m of text.matchAll(pair)) {
    const victim = owner(m[3], voss), events = captures(m[2], other(victim));
    const hit = (name, sq) => events.filter(e => e.to === sq && e.victim.type === kind(name));
    const same = /same|one/i.test(m[1]);
    const ok = (!m[6] || owner(m[6], voss) === victim) && hit(m[4], m[5]).some(a =>
      hit(m[7] || m[4], m[8]).some(b => a !== b && (a.piece === b.piece) === same));
    check(m, turn, ok, ok ? 'capture history on ' + m[5] + ' and ' + m[8] : 'different capture history');
  }

  const fileCapture = new RegExp(String.raw`\b(my|your|that|the) ([a-h])-pawn(?: of (mine|yours))?[^.;!?]{0,42}?\b(?:ate|took|captured) (my|your) ${piece} on ([a-h][1-8])\b`, 'gi');
  for (const m of text.matchAll(fileCapture)) {
    const side = other(owner(m[4], voss));
    const event = captures('pawn', side).find(e => e.to === m[6] && e.victim.type === kind(m[5]) &&
      e.piece.origin[0] === m[2] && e.piece.origin[1] === (side === 'w' ? '2' : '7'));
    const actor = m[3] || m[1];
    const ok = event && (/^(the|that)$/i.test(actor) || owner(actor, voss) === side);
    check(m, event?.h ?? turn, ok, ok ? 'pawn from ' + event.piece.origin : 'wrong pawn or capture');
  }
  for (const m of text.matchAll(/\b(?:taking|took|captured|capturing) (my|your) (rook|knight|bishop|queen|pawn) on ([a-h][1-8])[^.;!?]{0,55}?\b(?:promoted to|became|ended (?:it )?as) a (queen|rook|knight|bishop) on ([a-h][18])\b/gi)) {
    const events = captures('pawn', other(owner(m[1], voss)));
    const origin = /\b([a-h])-pawn\b[^.!?;]{0,55}$/i.exec(text.slice(0, m.index));
    const ok = events.some(e => (!origin || e.piece.origin[0] === origin[1]) && e.to === m[3] && e.victim.type === type(m[2]) && e.piece.steps.some(p =>
      p.h.ply >= e.h.ply && p.to === m[5] && p.h.uci[4] === type(m[4])));
    check(m, turn, ok, ok ? 'same pawn captured and promoted' : 'no matching promotion by the capturing pawn');
  }
  for (const m of text.matchAll(/\b(?:both (?:of )?(my|your) (rooks|knights|bishops) (?:just )?(?:collected|taken|won) by (?:the|one|a single) (horse|knight|bishop|rook|queen|pawn)|(my|your) (?:[\w-]+ )?(knight|bishop|rook|queen|pawn) (?:retires |retired )?with (two|both|one) (rooks?|bishops?|knights?) (?:banked|taken|collected))\b/gi)) {
    const side = m[1] ? other(owner(m[1], voss)) : owner(m[4], voss);
    const events = captures(m[3] || m[5], side);
    const target = type((m[2] || m[7]).replace(/s$/i, ''));
    const last = record(turn)?.events.find(e => e.h === turn);
    const retires = /retire/i.test(m[0]);
    // A recap need not follow either capture. Explicit current acts and
    // retirements still identify the mover and the victim respectively.
    const recap = m[1] && !/\bjust\b/i.test(m[0]) && !/\b(?:just|now|that['’]s)\s*$/i.test(text.slice(0, m.index));
    const totals = new Map();
    for (const e of events) {
      if (e.victim.type === target) totals.set(e.piece, (totals.get(e.piece) ?? 0) + 1);
    }
    const count = recap ? Math.max(0, ...totals.values()) :
      totals.get(retires ? last?.victim : last?.piece) ?? 0;
    const currentCapture = m[1] && !recap;
    if (currentCapture && last?.victim?.type !== target) {
      check(m, turn, false, 'no matching capture on this move');
    } else {
      check(m, turn, count === (/one/i.test(m[6]) ? 1 : 2), count + ' captured by this piece');
    }
  }
}

export function identityChecks(text, history, h, voss, add, boardAt, refs, current, previous) {
  if (!history.length) return captureList(text, null, record, voss, check, history);
  if (!voss || !/\b(?:queens?|pawns?|recaptured|rooks?|bishops?|knights?|king|back|left|remaining|queened|promoted)\b/i.test(text)) return;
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
  exchangeChecks(text, history, current, voss, boardAt, refs, check);
  for (const m of text.matchAll(escape)) {
    const color = owner(m[1], voss);
    const turn = history.find(s => s.color === color && s.num === numOf(m[3]));
    const from = turn?.uci?.slice(0, 2), to = turn?.uci?.slice(2, 4);
    const ok = from && turn.fenBefore && turn.fenAfter && boardAt(turn.fenBefore).get(from)?.type === type(m[2])
      && boardAt(turn.fenBefore).isAttacked(from, other(color)) && (type(m[2]) === 'k' ? !boardAt(turn.fenAfter).isAttacked(to, other(color))
        : see(parseFen(turn.fenAfter).board, idx(to), other(color), { pins: true }) <= 0);
    check(m, turn, ok, ok ? 'escaped attack with ' + turn.label : 'no such escape on the named turn');
  }

  const traces = new Map();
  function record(turn) {
    if (!traces.has(turn)) traces.set(turn, trace(history, turn.ply));
    return traces.get(turn);
  }
  const end = history.at(-1);
  let turn = current ?? h ?? end;
  const retirement = /\b(my|your) (knight|rook|bishop|queen) retire[sd] with\b/i.exec(text);
  if (retirement && !current) {
    const candidates = record(end)?.events.filter(e => e.victim?.type === type(retirement[2]) &&
      e.victim.color === owner(retirement[1], voss));
    const move = previous && candidates?.find(e => e.victim.steps.at(-1)?.h === h);
    if (move || candidates?.length === 1) turn = (move || candidates[0]).h;
  }
  // The same pawn must survive every step from the antecedent through
  // promotion. A new occupant of a shared square cannot inherit it.
  for (const m of text.matchAll(/\b(?:it|that pawn) (?:became|promoted (?:to|into)) a (queen|rook|knight|bishop) on ([a-h][18])\b/gi)) {
    const source = m.index ? text.slice(0, m.index) : previous || '';
    if (m.index && /\b(?:taking|took|captured|capturing)\b/i.test(source)) continue; // captureSequences
    const labels = [...source.matchAll(/\b(\d+)\.(\.\.)?\s*([a-h](?:x[a-h])?[1-8])\b/g)];
    const moves = history.filter(x => labels.some(([,num,black,san]) =>
      x.num === +num && x.color === (black ? 'b' : 'w') && x.san === san));
    const log = record(end);
    const start = moves.length === 1 && log?.events.find(e => e.h === moves[0] && e.type === 'p');
    const promoted = start && log.promotions.find(e => e.piece === start.piece && e.to === m[2] &&
      e.h.ply >= start.h.ply && e.piece.type === type(m[1]));
    check(m, promoted?.h ?? turn, promoted, promoted ? 'same pawn from ' + start.from : 'no matching promotion of the cited pawn');
  }
  for (const m of text.matchAll(/\b(the|my|your) (rook|bishop|knight|queen|pawn) on ([a-h][1-8])(?: (?:guarding|protecting|covering) (my|your) (queen|rook|king|knight|bishop|pawn))? (?:is|was) (?:the (?:same )?(?:piece|one|rook|bishop|queen|knight|pawn) )?(?:that )?(I|you) (fed|gave|handed|played|moved)(?: me| you)?(?: back)? on move (\d+)\b/gi)) {
    const log = record(turn), piece = log?.live.get(m[3]), actor = owner(m[6], voss);
    const event = log?.events.find(e => e.h.num === +m[8] && e.h.color === actor);
    const donated = /^(fed|gave|handed)$/i.test(m[7]);
    const board = boardAt(turn.fenAfter);
    const guards = !m[4] || board.findPiece({ color: owner(m[4], voss), type: type(m[5]) })
      .some(s => piece?.color === owner(m[4], voss) && board.attackers(s, piece.color).includes(m[3]));
    check(m, event?.h ?? turn, piece?.type === type(m[2]) && guards &&
      (/^the$/i.test(m[1]) || piece.color === owner(m[1], voss)) &&
      (donated ? event?.victim : event?.piece) === piece, 'piece identity at move ' + m[8]);
  }
  for (const m of text.matchAll(/\b(?:dropped|lost|gave up) (\w+|\d+) pawns?\b/gi)) {
    const steps = refs.filter(r => r.start < m.index && r.t.numbered).map(r => r.move);
    if (!steps.length || !Number.isFinite(numOf(m[1]))) continue;
    const log = record(end);
    const pawns = new Set(steps.map(x => log?.events.find(e => e.h === x && e.type === 'p')?.piece));
    const lost = log?.events.filter(e => e.victim && pawns.has(e.victim) && e.victim.type === 'p');
    check(m, steps.at(-1), !pawns.has(undefined) && lost?.length === numOf(m[1]), 'captured members of the named pawn group');
  }
  for (const m of text.matchAll(/\b(my|your) (rook|bishop|knight|queen) on ([a-h][1-8]) started on ([a-h][1-8])\b/gi)) {
    const p = record(turn)?.live.get(m[3]);
    check(m, turn, p?.type === type(m[2]) && p.color === owner(m[1], voss) && p.origin === m[4], 'recorded origin ' + p?.origin);
  }
  for (const m of text.matchAll(/\bthe pawn from ([a-h][27]) promoted on ([a-h][18])\b/gi)) {
    const promotion = record(turn)?.promotions.find(e => e.piece.origin === m[1] && e.to === m[2]);
    check(m, promotion?.h ?? turn, promotion, promotion?.h.label ?? 'no promotion from that origin');
  }
  for (const m of text.matchAll(/\b(my|your) ([a-h])-pawn (survived|was captured) on ([a-h][1-8])\b/gi)) {
    const log = record(turn), from = m[2] + (owner(m[1], voss) === 'w' ? '2' : '7');
    const ok = /^survived/i.test(m[3]) ? log?.live.get(m[4])?.origin === from :
      log?.events.some(e => e.victim?.origin === from && e.to === m[4]);
    check(m, turn, ok, 'pawn path from ' + from);
  }
  captureList(text, turn, record, voss, check, history);
  captureSequences(text, turn, record, voss, check);
  continuityChecks(text, history, current ?? h ?? history.at(-1), voss, boardAt, record, add);
  if (!/\b(?:back to|returned to|home on|pawn|queened|promoted|queen on|did the same)\b/i.test(text)) return;
  for (const m of text.matchAll(/\b(my|your) (king|queen|knight|rook|bishop)(?:'s| is| went| came| has)? (?:\w+ )?(?:back to|returned to|home on) ([a-h][1-8])\b/gi)) {
    const turn = at(m), p = record(turn)?.live.get(m[3]);
    if (/\b(?:could|would|if|might)\b[^,;]*$/i.test(text.slice(0, m.index))) continue;
    const last = p?.steps.at(-1);
    if (/steps? back/i.test(m[0]) && last?.h === turn && (last.from[1] - last.to[1]) * (p.color === 'w' ? 1 : -1) > 0) {
      check(m, turn, p.type === type(m[2]) && p.color === owner(m[1], voss), 'retreat from ' + last.from);
      continue;
    }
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
    const actor = /\b(I|you|white|black)(?:['’]ve|['’]s)? (?:have |has |had |already |also |just |then |finally )*$/i.exec(lead);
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
    const claim = actor ? { index: m.index - actor[0].length, 0: actor[0] + m[0] } : m;
    check(claim, found?.h ?? turn, found, found ? 'recorded promotion ' + found.h.label : 'promotion path, owner or timing does not match');
    prior = found;
  }
}
