import { NW, numOf } from './numwords.js';
import { branchChecks } from './verify-branches.js';
import { geometry, guard, guardSources, pressure } from './verify-geometry.js';
import { choiceTail, rankPredicate } from './verify-choices.js';
import { Chess } from 'chess.js';
// Claims about a move's effect need both positions. Keep the actor and
// source fixed, including when the named piece did not make the move.
import { nullMoveFen, other, pinsAgainst, parseFen, VALUES } from './chess/board.js';
import { motion, moverType, piecePath } from './verify-motion.js';
import { actorColor, proposition } from './verify-history.js';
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

// Resolve only the clause governed by the proposal. A present-tense
// contrast and a separate proposal must not inherit its post-move board.
function routeTurn(text, claim, turn, positions, voss) {
  const before = text.slice(0, claim.index).split(/[;!?]|\bbut\b/i).at(-1);
  const plan = /\b(?:if (I|you) play|(I|you) plan to play) (\S+?)(?:, (?:then )?| so (?:that )?)(.*)$/i.exec(before);
  if (!plan) return turn;
  if (!voss || !/(?:^|\band )(?:it )?$/i.test(plan[4])) return;
  if (/\b(?:now|currently)\b/i.test(claim[0])) return turn;
  const color = actorColor(plan[1] ?? plan[2], voss);
  const move = positions.legal(turn.fenAfter).find(m => m.color === color && m.san === plan[3]);
  if (move) return { fenBefore: move.before, fenAfter: move.after, color };
}

// Follow the actual capturing unit until it is lost. A different rook
// disappearing, even on the next turn, does not complete this exchange.
function traded(history, index) {
  const capture = history[index];
  // Some historical contexts only retain fenBefore. Replay every
  // transition, requiring any supplied after board to agree as well.
  if (!capture.fenBefore) return;
  const board = new Chess(capture.fenBefore);
  let square;
  for (const h of history.slice(index)) {
    if (board.fen() !== h.fenBefore) return;
    let played;
    try { played = board.move(h.san); } catch { return; }
    if (played.lan !== h.uci || played.color !== h.color ||
        (h.fenAfter && played.after !== h.fenAfter) || (played.captured ?? null) !== h.captured) return;
    if (h === capture) {
      square = played.to;
    } else if (h.color !== capture.color) {
      if (played.captured && played.to === square) return played.captured === moverType(capture) && h;
    } else {
      const step = motion(h, moverType(capture));
      if (step?.from === square) square = step.to;
    }
  }
}

const gainKing = /\b(my|your|the) king (?:also |now )?(?:gets|gains|picks up|has gained) (?:an? (?:new )?(?:breathing|escape|flight) square(?: on ([a-h][1-8]))?|([a-h][1-8]))\b/gi;
const opening = /\b(?:opens?|opened|frees?|freed)(?: up)? ([a-h][1-8]) for (my|your|that|the) (?:([a-h][1-8]) )?(knight|bishop|rook|queen|king)\b/gi;
const exchange = /\b(?:(I|you) (?:traded|exchanged)|trading|exchanging) (?:a|my|your) (rook|bishop|knight|queen) for (?:a|my|your) (rook|bishop|knight|queen|pawn)\b/gi;
const offered = /\b(that|your|my|the) (knight|bishop|rook|queen|pawn)(?: on ([a-h][1-8]))?(?:'s| is) (not )?(?:sitting there |there )?(?:for )?free\b/gi;

const diagonal = /\b(my|your) king(?: on ([a-h][1-8]))? and (my|your) ([a-h][1-8]) (rook|queen|bishop|knight) (?:share a diagonal|(?:are|stand) (?:\w+ )?(?:on )?(?:one|the same) diagonal(?: again)?)\b/gi;

function alignedKing(board, m, voss) {
  const [, side, named, whose, sq, piece] = m;
  const [king] = board.findPiece({ type: 'k', color: actorColor(side, voss) });
  const p = board.get(sq);
  if (king && (!named || named === king) && p?.color === actorColor(whose, voss) &&
      p.type === type(piece) && Math.abs(king.charCodeAt(0) - sq.charCodeAt(0)) === Math.abs(king[1] - sq[1])) {
    return king;
  }
}

const predictionJoin = /[,;]?\s+(?:and|but|yet|though|although|however),?\s+/i;
const predictionForm = new RegExp(
  String.raw`^(?:(?:that was|this was|exactly|just) |([KQRBN]?[a-h1-8]*x?[a-h][1-8][+#]), )?(the check I (?:expected|predicted))(?:(${predictionJoin.source})(.+?))?[.!]?$`, 'i');
const parry = /\bstopping my ([KQRBN]x?[a-h][1-8][+#]?) (?:idea|threat)\b/i;
function predictedCheck(turn, voss) {
  return turn.recordedSan && turn.color !== voss && turn.worries?.includes(turn.san) &&
    new Chess(turn.fenAfter).isCheck();
}

function confirmsCapture(turn, predicate, voss) {
  if (!predicate?.[4] || !turn?.uci || !turn.fenBefore || !turn.fenAfter) return false;
  const [, who, piece, victimSide, victim] = predicate;
  const color = actorColor(who, voss);
  return turn.color === color && actorColor(victimSide, voss) === other(color) &&
    moverType(turn) === type(piece) && turn.captured === type(victim) &&
    (!predicate.groups.target || turn.uci.slice(2, 4) === predicate.groups.target);
}

export function effectChecks(text, { relations, counts = new Set(), turn, history, positions, voss, refs, links }, add) {
  if (!turn?.fenAfter || !turn.fenBefore || !turn.uci) return;
  const context = { turn, history, positions, voss, links };
  const selected = [];
  const record = (m, ok, via, edit, event = turn, outcomes) => {
    // A named count may also be recognized by a shorter history
    // predicate. One occurrence owns one count, even with a modifier.
    if (m.relation) selected.push([m.index, m.index + m[0].length]);
    if (ok && m.relation) relations?.push([m.index, m.index + m[0].length]);
    if (m.count) counts.add(m.index + m[0].length);
    const { claim, denied } = proposition(text, m);
    ok = !!ok && !denied;
    add(claim[0], event, { ok, span: [claim.index, claim.index + claim[0].length],
      // The dated continuation already proves this exact relation.
      ...(ok && m.separate && { coordinated: true }),
      ...(ok && (m.capture || m.proposedPiece) && { proposedToken: m.capture || m.proposedPiece }),
      ...(outcomes && { outcomes }), ...(ok ? { via } : { why: 'unsupported board consequence' }) });
  };
  branchChecks(text, context, record);
  geometry(text, context, record);
  const square = turn.uci.slice(2, 4);
  const board = () => positions.board(turn.fenAfter);
  const put = (m, via, coordinated = false) => {
    const { claim, denied } = proposition(text, m);
    // Missing evidence is not proof of a negation.
    const ok = !!via && !denied;
    add(claim[0], turn, { ok, ...(coordinated && { coordinated }), span: [claim.index, claim.index + claim[0].length],
      ...(ok ? { via } : { why: 'unsupported effect at ' + turn.label }) });
  };
  // A draft that could not be resolved to its own event must not pass
  // as an unchecked aside after its attempted rewrite.
  const datedParry = /\b(\d+\.(?:\.\.)?\S+) parried my threat of \S+/i.exec(text);
  if (datedParry && links?.length && !links.some(l =>
    history.some(h => h.ply === l.ply && h.label === datedParry[1]))) put(datedParry, false);
  const unresolved = parry.exec(text);
  if (unresolved) put(unresolved, false);
  const prediction = /\bthe (?:last )?check I (?:(?:never|hardly|did not) )?(?:expected|predicted|expect|predict)\b/i.exec(text);
  if (prediction) {
    const lead = text.slice(0, prediction.index);
    const asserted = /^the check I (?:expected|predicted)$/i.test(prediction[0]) &&
      !/\b(?:not|never|hardly)\b.*\b(?:expected|predicted|predict|expect)\b/i.test(text.slice(prediction.index + prediction[0].length));
    put(prediction, asserted && lead === turn.recordedSan + ', ' && predictedCheck(turn, voss) && 'recorded prediction');
  }
  const clause = choiceTail(text)?.claim ?? predictionForm.exec(text)?.[4];
  const tail = clause ?? text.replace(/[.!]$/, '');
  const predicate = rankPredicate.exec(tail);
  // A standalone capture with a destination already has an identity
  // witness anywhere in the game. Only an attached predicate needs
  // that capture to coincide with this particular prediction or rank.
  const located = predicate?.groups.target && /^(?:rook|bishop|knight|queen)$/i.test(predicate[2]);
  const [, who, piece, , victim, , modal, destination, defended] = predicate ?? [];
  if (clause && predicate || victim && !located || defended) {
    predicate.index = text.lastIndexOf(predicate[0]);
    const color = actorColor(who, voss);
    const kind = type(piece);
    if (victim) {
      const ok = confirmsCapture(turn, predicate, voss);
      // Identity checks already emit the receipt for a named square.
      if (!located || !ok) put(predicate, ok && 'capture on ' + turn.label);
    } else if (modal) {
      const sources = board().findPiece({ type: kind, color });
      const move = positions.legal(turn.fenAfter, kind).find(r => r.to === destination);
      const ok = board().turn() === color && sources.length === 1 && !!move === /^can$/i.test(modal);
      put(predicate, ok && (move?.san ?? 'no legal move to ' + destination));
    } else {
      const from = board().attackers(defended, color).find(s => board().get(s).type === kind);
      // This dated relation already covers the generic attack span.
      put(predicate, from && from + ' defends ' + defended, true);
    }
  }
  for (const m of text.matchAll(diagonal)) {
    const king = alignedKing(board(), m, voss);
    put(m, king && !/ again$/i.test(m[0]) && king + ' and ' + m[4] + ' share a diagonal');
  }
  for (const m of text.matchAll(gainKing)) {
    const at = routeTurn(text, m, turn, positions, voss);
    const move = at && gained(at, positions, owner(m[1], voss, at.color), 'k', m[2] ?? m[3]);
    put(m, move && 'new legal king move ' + move.san);
  }
  for (const m of text.matchAll(opening)) {
    const at = routeTurn(text, m, turn, positions, voss);
    const move = at && gained(at, positions, owner(m[2], voss, at.color), type(m[4]), m[1], m[3]);
    put(m, move && move.from + ' can now play ' + move.san);
  }
  for (const m of text.matchAll(guard)) {
    // A linked predicate, including a rejected one, already used the
    // position selected by its line. Never retry it on the base turn.
    if (selected.some(([a, b]) => a <= m.index && m.index + m[0].length <= b)) continue;
    const where = /([a-h][1-8]),? where (?:only )?$/i.exec(text.slice(0, m.index));
    const list = /\b(?:(my|your|the) )?([a-h][1-8])[- ](pawn|bishop|knight|rook|queen) has ((?:[a-h][1-8],? )+)and $/i.exec(text.slice(0, m.index));
    // A count introduces its own target for the coordinated defense.
    const counted = /guarding it$/i.test(m[0]) && pressure.exec(text.slice(0, m.index));
    const target = /[a-h][1-8]$/.exec(m[0])?.[0] ?? (counted ? counted[1] : where?.[1]) ?? list?.[2] ?? square;
    const color = owner(m[1], voss, turn.color);
    if (counted && !counts.has(counted.index + counted[0].length)) {
      const attackers = board().attackers(target, other(color));
      const n = /^no$/i.test(counted[2]) ? 0 : numOf(counted[2]);
      put(counted, board().get(target)?.color === color && attackers.length === n &&
        (attackers.join(' and ') || 'no attackers') + ' against ' + target);
    }
    const sources = list?.[4].match(/[a-h][1-8]/g) ?? [];
    const { guards, found } = guardSources(board(), target, color, m, sources);
    if (list) {
      m[0] = list[0] + m[0];
      m.index = list.index;
      if (owner(list[1], voss, color) !== color || board().get(target)?.type !== type(list[3]) ||
          sources.length !== new Set(sources).size || sources.some(s => !guards.includes(s))) {
        put(m, false);
        continue;
      }
    }
    const ok = board().get(target)?.color === color && found.size === sources.length + (m[5] ? 2 : 1) &&
      (!where || !/only/i.test(where[0]) || guards.length === 1) &&
      (!counted || !counted[3] || guards.length === found.size);
    put(m, ok && [...found].join(' and ') + ' defend ' + target);
  }
  for (const m of text.matchAll(exchange)) {
    const lead = text.slice(0, m.index);
    const line = /^(\S+) (\S+) would (?:mean|involve) $/i.exec(lead);
    if (line) {
      const first = positions.legal(turn.fenAfter).find(r => r.san === line[1] &&
        r.piece === type(m[2]) && r.captured === type(m[3]));
      const second = first && positions.legal(first.after).find(r => r.san === line[2] &&
        r.to === first.to && r.captured === first.piece);
      put(m, second && first.san + ' ' + second.san);
      continue;
    }
    if (/\b(?:if|consider(?:ing)?|avoid|try|plan|instead of|without)\b[^,;]*$/i.test(lead)) continue;
    const turns = history.slice(0, history.indexOf(turn) + 1);
    // The speaker may have made either capture. The participant
    // who took first is the one whose whereabouts we need to trace.
    const side = m[1] && actorColor(m[1], voss);
    const i = turns.findLastIndex((h, index) => {
      if (index === turns.length - 1 && turns[index - 1]?.captured &&
          h.uci?.slice(2, 4) === turns[index - 1].uci?.slice(2, 4)) return false;
      if (!h.uci || !h.captured) return false;
      const gives = side && h.color !== side ? type(m[3]) : type(m[2]);
      const takes = side && h.color !== side ? type(m[2]) : type(m[3]);
      return h.captured === takes && moverType(h) === gives;
    });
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
  // Preserve independent claims after a trailing explanation is removed.
  for (const m of text.matchAll(/\b([KQRBN][a-h][1-8]) (?:shields|protects|guards) the ([a-h][1-8]) (pawn|bishop|rook|queen|knight)\b/gi)) {
    const target = board().get(m[2]);
    const ok = m[1] === turn.san && target?.color === turn.color && target.type === type(m[3]) &&
      board().attackers(m[2], turn.color).includes(square);
    put(m, ok && square + ' defends ' + m[2]);
  }
  for (const m of text.matchAll(/\bputs (my|your) ([a-h][1-8]) (pawn|knight|rook|bishop|queen) (?:on the menu|under attack)\b/gi)) {
    const target = board().get(m[2]);
    const ok = target?.color === other(turn.color) && target.color === actorColor(m[1], voss) &&
      target.type === type(m[3]) && board().attackers(m[2], turn.color).includes(square);
    put(m, ok && square + ' attacks ' + m[2]);
  }
  for (const m of text.matchAll(/\bthe ([a-h][1-8]) (pawn|knight|rook|bishop|queen) gets a (?:bodyguard|defender)\b/gi)) {
    const target = board().get(m[1]);
    const ok = target?.color === turn.color && target.type === type(m[2]) &&
      board().attackers(m[1], turn.color).includes(square) &&
      !positions.board(turn.fenBefore).attackers(m[1], turn.color).includes(turn.uci.slice(0, 2));
    put(m, ok && square + ' now guards ' + m[1]);
  }
  for (const m of text.matchAll(/\b(my|your) (rook|knight|bishop|queen|pawn)(?:'s| is) gone\b/gi)) {
    const color = actorColor(m[1], voss);
    if (turn.captured === type(m[2]) && color !== turn.color) put(m, 'captured on ' + turn.label);
  }
  for (const m of text.matchAll(/\b(?:the|my|your) ([a-h])-pawn (?:starts moving|starts walking|advances)\b/gi)) {
    const color = owner(m[0].split(' ')[0], voss, turn.color);
    put(m, moverType(turn) === 'p' && turn.uci[0] === m[1] && turn.color === color && turn.label);
  }
  for (const m of text.matchAll(/\b(my|your) (knight|bishop|queen|rook|pawn) (?:falls|pays the toll|is taken) on ([a-h][1-8])\b/gi)) {
    put(m, turn.captured === type(m[2]) && actorColor(m[1], voss) !== turn.color &&
      m[3] === square && 'captured on ' + turn.label);
  }
  const before = () => positions.board(turn.fenBefore);
  const prior = () => history.slice(0, history.indexOf(turn));
  for (const m of text.matchAll(/(?:^|\b(?:(my|your) )?(king|knight|bishop|queen|rook)(?:'s| is| goes)? )back (?:to|on) ([a-h][1-8])\b/gi)) {
    if (!m[2] && !/^[?!.,]/.test(text.slice(m[0].length))) continue;
    const from = turn.uci.slice(0, 2);
    const path = piecePath(prior(), from, turn.color);
    const visit = path.find(p => motion(p.h, moverType(turn))?.from === square);
    const ok = visit && m[3] === square && (!m[2] || type(m[2]) === moverType(turn)) &&
      owner(m[1], voss, turn.color) === turn.color;
    put(m, ok && 'same piece left ' + square + ' on ' + visit.h.label);
  }
  for (const m of text.matchAll(/\b(my|your) ([a-h][1-8]) (bishop|rook|queen|knight) (?:gets to |can )?(?:develop|move|come out|stop sulking) next\b/gi)) {
    const color = actorColor(m[1], voss);
    const at = routeTurn(text, m, turn, positions, voss);
    const move = at && routes(at.fenAfter, color, type(m[3]), positions)?.find(r => r.from === m[2]);
    put(m, move?.san);
  }
  for (const m of text.matchAll(/\b([KQRBN][a-h][1-8]) (?:backs up|defends|supports|guards) (my|your|the) ([a-h][1-8]) (passer|pawn|bishop|rook|queen|knight)\b/gi)) {
    const target = board().get(m[3]);
    const color = owner(m[2], voss, turn.color);
    const ok = target?.color === color && target.type === (m[4] === 'passer' ? 'p' : type(m[4])) &&
      m[1] === turn.san && board().attackers(m[3], color).includes(square);
    put(m, ok && square + ' defends ' + m[3]);
  }
  for (const m of text.matchAll(/\b(my|your) (queen|rook|bishop|knight) (?:stops being a target|is no longer (?:attacked|a target))\b/gi)) {
    const color = actorColor(m[1], voss);
    const pieces = board().findPiece({ type: type(m[2]), color });
    const at = pieces[0], from = at === square ? turn.uci.slice(0, 2) : at;
    put(m, pieces.length === 1 && before().isAttacked(from, other(color)) && !board().isAttacked(at, other(color)) &&
      'attack on ' + from + ' ended');
  }
  for (const m of text.matchAll(/\b(?:dodging|evading|escaped) (my|your) (bishop|knight|rook|queen) by (?:hitting|attacking) ([a-h][1-8])\b/gi)) {
    const color = actorColor(m[1], voss);
    const threat = routes(turn.fenBefore, color, type(m[2]), positions)?.filter(r => r.captured && VALUES[r.captured] >= VALUES[r.piece]);
    const escaped = threat?.length && threat.every(r => !positions.legal(turn.fenAfter).some(a => a.lan === r.lan));
    put(m, escaped && board().attackers(m[3], turn.color).includes(square) && 'capture avoided on ' + threat[0].to);
  }
  for (const m of text.matchAll(/\b(bishop|knight|rook|queen) to ([a-h][1-8]),? (?:aiming at|targeting) (my|your) (king|queen|rook)\b/gi)) {
    const color = actorColor(m[3], voss);
    const hit = board().findPiece({ color, type: type(m[4]) }).find(t => board().attackers(t, turn.color).includes(square));
    put(m, color !== turn.color && type(m[1]) === moverType(turn) && m[2] === square && hit && square + ' attacks ' + hit);
  }
  for (const m of text.matchAll(/\b(?:the|my|your) ([a-h])-pawn(?:'s| is) (?:coming for|after) (my|your) (queen|rook|bishop|knight)\b/gi)) {
    const target = actorColor(m[2], voss), color = owner(m[0].split(' ')[0], voss, other(target));
    const move = routes(turn.fenAfter, color, 'p', positions)?.find(r => r.from[0] === m[1] && !r.captured &&
      board().findPiece({ color: target, type: type(m[3]) }).some(s => positions.board(r.after).attackers(s, color).includes(r.to)));
    put(m, color !== target && move?.san);
  }
  for (const m of text.matchAll(/\b(my|your) extra piece is back\b/gi)) {
    const color = actorColor(m[1], voss);
    const diff = t => board().findPiece({ color, type: t }).length - board().findPiece({ color: other(color), type: t }).length;
    const lead = ['q', 'r', 'n', 'b'].reduce((v, t) => v + VALUES[t] * diff(t), 0);
    put(m, lead >= VALUES.n && 'non-pawn material lead of ' + lead);
  }
  for (const m of text.matchAll(/\b(?:zero|no) pawns (?:left |remaining )?on the board\b/gi)) {
    put(m, !board().board().flat().some(p => p?.type === 'p') && 'pawnless position');
  }
  for (const m of text.matchAll(/\b(?:it|(?:my|your|the) (?:rook|bishop|knight|queen)) (?:can't|cannot) (?:step|move) off (?:that|the) file\b/gi)) {
    const pin = pinsAgainst(parseFen(turn.fenAfter).board, other(turn.color)).find(p => p.absolute && p.pinner === square);
    if (pin) put(m, pin.pinned[0] === square[0] && 'file pin on ' + pin.pinned);
  }
  for (const m of text.matchAll(/\b(?:walked|stepped|moved) into a pin\b/gi)) {
    const ref = refs.findLast(r => r.end <= m.index);
    const h = ref ? ref.move : turn;
    const pin = h?.fenAfter && pinsAgainst(parseFen(h.fenAfter).board, h.color)
      .find(p => [p.pinned, p.to].includes(h.uci.slice(2, 4)));
    add(m[0], h, { ok: !!pin, span: [m.index, m.index + m[0].length], via: pin ? pin.pinner + ' pins ' + pin.pinned : null });
  }
  for (const m of text.matchAll(/\b(?:in|during) (?:the|a) rook end(?:game|ing)\b/gi)) {
    const h = refs.find(r => r.start >= m.index + m[0].length)?.move ?? turn;
    const b = positions.board(h.fenBefore);
    const ok = ['w', 'b'].every(color => b.findPiece({ color, type: 'r' }).length) &&
      !b.board().flat().some(p => p && 'bnq'.includes(p.type));
    add(m[0], h, { ok, span: [m.index, m.index + m[0].length], via: ok ? 'rook ending before ' + h.label : null });
  }
  for (const m of text.matchAll(/\b(rook|bishop|queen|knight|pawn) check (?:like|such as|with) (\d+\.([.]{2})?([KQRBN]?[a-h1-8]?x?[a-h][1-8][+#]?))/gi)) {
    const ply = parseInt(m[2]) * 2 - Number(!m[3]);
    const h = history.find(t => t.ply === ply);
    const move = h && (!links?.length || links.some(l => l.ply === ply)) && positions.legal(h.fenBefore, type(m[1])).find(r => /[+#]$/.test(r.san) && (r.san === m[4] || r.san.slice(0, -1) === m[4]));
    const end = m.index + m[0].length;
    if (move && h.san !== move.san.replace(/[+#]$/, '')) {
      add(m[2], h, { ok: true, span: [end - m[2].length, end], origin: h.fenBefore, via: 'legal' });
    }
    add(m[0], h, { ok: !!move, span: [m.index, m.index + m[0].length], via: move?.san });
  }
  // A list of pieces claiming all the exits has to cover each legal
  // destination geometrically, including captures that vacate the king's
  // original square. Friendly occupants already prevent landing there.
  for (const m of text.matchAll(/\b(my|your) ((?:(?:[a-h][1-8] )?(?:pawn|knight|rook|bishop|queen|king)(?:, | and |, and )?){1,8}) (?:seal|cover|block) (?:every|all) exits?\b/gi)) {
    const color = actorColor(m[1], voss);
    const [king] = board().findPiece({ type: 'k', color: other(color) });
    const guards = [...m[2].matchAll(/(?:([a-h][1-8]) )?(pawn|knight|rook|bishop|queen|king)/gi)].map(g =>
      board().findPiece({ color, type: type(g[2]) }).filter(sq => !g[1] || g[1] === sq));
    const exits = [];
    for (const file of 'abcdefgh') for (const rank of '12345678') {
      const sq = file + rank;
      if (Math.abs(file.charCodeAt(0) - king.charCodeAt(0)) <= 1 && Math.abs(rank - king[1]) <= 1 &&
          board().get(sq)?.color !== other(color)) exits.push(sq);
    }
    const open = new Chess(turn.fenAfter);
    open.remove(king);
    const covered = guards.every(g => g.length === 1) &&
      exits.every(s => open.attackers(s, color).some(from => guards.some(g => g.includes(from))));
    put(m, covered && 'exits covered around ' + king);
  }
  for (const m of text.matchAll(/\b(my|your) (bishop|knight|rook|queen) (?:to )?choose between (?:dying|being taken) on ([a-h][1-8]) and (?:taking|capturing) (my|your) (knight|bishop|rook|queen|pawn)\b/gi)) {
    const color = actorColor(m[1], voss);
    const trigger = refs.findLast(r => r.end <= m.index)?.move ?? turn;
    const faced = positions.board(trigger.fenAfter);
    const piece = faced.get(m[3]);
    const options = positions.legal(trigger.fenAfter).filter(r => r.from === m[3]);
    const forced = piece?.color === color && piece.type === type(m[2]) && faced.isAttacked(m[3], other(color)) &&
      actorColor(m[4], voss) === other(color) && options.length && options.every(r => r.captured === type(m[5]));
    add(m[0], trigger, { ok: !!forced, span: [m.index, m.index + m[0].length], via: forced ? 'only departure is a capture' : null });
  }
}

// When a failed attack precedes an independent count and defense,
// keep the latter only on its own board. The retained clause still
// passes through the normal verifier and gets its own receipt spans.
export function narrowPressure(text, context) {
  if (!context.turn?.fenAfter || !context.voss) return text;
  const join = /(?:, [a-z]+)?[,;] (?:but|and|yet) (?=[a-h][1-8] )/i.exec(text);
  if (!join) return text;
  const tail = text.slice(join.index + join[0].length);
  const defense = tail.matchAll(guard).next().value;
  if (!defense || !/guarding it$/i.test(defense[0]) || !/^[.!]?$/.test(tail.slice(defense.index + defense[0].length)) ||
      pressure.exec(tail.slice(0, defense.index))?.index !== 0) return text;
  let failed = false;
  geometry(text.slice(0, join.index), context, (m, ok) => {
    if (!ok && !m.index && m[0].length === join.index) failed = true;
  });
  return failed ? tail : text;
}

// Only cut a trailing clause with a failed board check.
// The retained text goes through normal verification and receipt mapping.
export function narrowEffect(text, history, voss, positions) {
  const turn = history.at(-1);
  if (!turn?.fenAfter || !turn.uci || /\b(?:last game|earlier game|game \d|if|would|could|false|not true)\b/i.test(text)) return text;
  // A possessive inside a line description names the attacker, not
  // the loose unit. Resolve the moved pawn and its attacker separately.
  const loose = /\bthat pawn(?:'s| is) (?:sitting |standing )?on (my|your) ([a-h][1-8]) bishop's diagonal (unguarded|undefended)\b/i.exec(text);
  if (loose && moverType(turn) === 'p') {
    const b = positions.board(turn.fenAfter), sq = turn.uci.slice(2, 4);
    const side = actorColor(loose[1], voss);
    if (side !== turn.color && b.get(sq)?.type === 'p' && b.get(loose[2])?.type === 'b' &&
        b.attackers(sq, side).includes(loose[2]) && !b.attackers(sq, turn.color).length) {
      return text.replace(loose[0], 'the ' + sq + ' pawn is ' + loose[3] + ' on ' + loose[1] + ' ' + loose[2] + " bishop's diagonal");
    }
  }
  // Narrow a reversed attack to the independently attested move and
  // a legal ray, without attributing that ray to its target.
  const meeting = /^(Bishop|Rook|Queen) (?:moves? )?to ([a-h][1-8])[,;] (?:and )?(?:now )?(my|your) (rook|bishop|queen) (?:on|at) ([a-h][1-8]) (?:is )?(?:staring (?:at|down)|facing) (my|your) (rook|bishop|queen)(?: too)?[.!]?$/i.exec(text);
  if (meeting && moverType(turn) === type(meeting[1]) && type(meeting[7]) === moverType(turn) &&
      turn.uci.slice(2,4) === meeting[2] && turn.color === actorColor(meeting[6], voss)) {
    const b = positions.board(turn.fenAfter), target = b.get(meeting[5]);
    if (target?.color === actorColor(meeting[3], voss) && target.type === type(meeting[4]) &&
        target.color !== turn.color && b.attackers(meeting[5], turn.color).includes(meeting[2]) &&
        !b.attackers(meeting[2], target.color).includes(meeting[5])) {
      return meeting[1] + ' to ' + meeting[2] + ', attacking ' + meeting[3] + ' ' + meeting[4] + ' on ' + meeting[5] + '.';
    }
  }
  const trapped = /\b(?:that|the) ([a-h][1-8]) pawn is (?:looking at|facing) a (?:brand-new )?queen with nowhere to (?:go|hide)\b/i.exec(text);
  if (trapped && turn.uci[4] === 'q') {
    const b = positions.board(turn.fenAfter), pawn = b.get(trapped[1]);
    if (pawn?.type === 'p' && pawn.color !== turn.color &&
        b.attackers(trapped[1], turn.color).includes(turn.uci.slice(2,4)) &&
        !positions.legal(turn.fenAfter,'p').some(m => m.from === trapped[1])) {
      return text.replace(trapped[0], 'the ' + trapped[1] + " pawn can't move");
    }
  }
  // Preserve a destination without a false implication that this
  // particular unit has visited it before.
  const back = /^(king|knight|rook|bishop|queen)('s| is)? back (on|to) ([a-h][1-8]),/i.exec(text);
  if (back && type(back[1]) === moverType(turn) && turn.uci.slice(2, 4) === back[4] &&
      !piecePath(history.slice(0, -1), turn.uci.slice(0, 2), turn.color).some(p => motion(p.h, moverType(turn))?.from === back[4])) {
    return text.replace(/ back /i, ' ');
  }
  const count = / with (?:zero|no) pawns (?:left |remaining )?on the board[.!]?$/i.exec(text);
  if (count && positions.board(turn.fenAfter).isCheckmate() && positions.board(turn.fenAfter).board().flat().some(p => p?.type === 'p')) {
    return text.slice(0, count.index) + '.';
  }
  const join = /(?:, and |,? with | while |: |, )(?=[^,;:]*\b(?:guard|bodyguard|opens?|gets|stops|aiming|seal|cover)\b)/ig;
  const splits = [...text.matchAll(join)];
  if (!splits.length) return text;
  let cut;
  effectChecks(text, { turn, history, voss, positions, refs: [] }, (token, h, c) => {
    if (c.ok || cut != null) return;
    const split = splits.findLast(s => s.index < c.span[1] && s.index >= 5);
    if (!split) return;
    const prefix = text.slice(0, split.index);
    if (/(?:\b(?:if|when|although|since|because|unless)\b|[,;:]$)/i.test(prefix)) return;
    const piece = /\b(rook|knight|bishop|queen|king) to ([a-h][1-8])$/i.exec(prefix);
    if (piece && (type(piece[1]) !== moverType(turn) || turn.uci.slice(2, 4) !== piece[2])) return;
    if (c.span[0] < split.index && !piece) return;
    cut = prefix + '.';
  });
  return cut ?? text;
}

// Use concrete events when a draft also asserts a broader outcome. The
// resulting sentence is verified again, including any move it names.
export function recordedObservation(text, history, voss, review, links) {
  const linked = h => !links?.length || links.some(l => l.ply === h.ply);
  const last = history.at(-1);
  if (!last?.fenAfter || !last.uci || !voss || /\b(?:never|not|false|if|would|last game|previous game|game \d+)\b/i.test(text.split(',')[0])) return text;
  const prediction = predictionForm.exec(text);
  if (prediction) {
    const [, san, claim, join, tail] = prediction;
    if (tail && /\b(?:not|never|hardly)\b.*\b(?:expected|predicted|predict|expect)\b/i.test(tail)) return text;
    const candidates = review ? history.filter(h => linked(h) &&
      (san ? h.recordedSan === san : links?.length === 1)) : [last];
    const move = candidates.length === 1 && candidates[0];
    if (move?.fenAfter && (!san || san === move.recordedSan) && predictedCheck(move, voss)) {
      const fact = move.recordedSan + ', ' + claim[0].toLowerCase() + claim.slice(1);
      const keep = tail && confirmsCapture(move, rankPredicate.exec(tail), voss);
      return fact + (keep ? join + tail : '') + '.';
    }
  }
  const idea = parry.exec(text);
  if (idea) {
    const prefix = text.slice(0, idea.index);
    const named = /^(?:you played )?(\d+\.(?:\.\.)?(?:[KQRBN]?[a-h1-8]{0,2}x?[a-h][1-8](?:=[QRBN])?|O-O(?:-O)?)[+#]?)(?: was \w+)?[,]? $/i.exec(prefix);
    // A unique parry cannot override an explicit subject or a field link.
    const praise = !prefix || /\byou (?:were )?(?:defend|play)\w*[^,]*, and $/i.test(prefix) &&
      !/\d|\b(?:failed|instead|hardly|never|not|opposite)\b/i.test(prefix);
    const suffix = text.slice(idea.index + idea[0].length);
    if ((named || praise) && /^(?: was (?:\w+ )?\w+)?[.!]?$/i.test(suffix) &&
        !/\b(?:never|not|hardly|false|wrong|opposite)\b/i.test(suffix)) {
      const turns = history.filter(h => (review || h === last) && linked(h) && (!named || h.label === named[1]) &&
        h.color !== voss && (h.threat === idea[1] || h.threat?.replace(/[+#]$/, '') === idea[1]) &&
        h.tags?.some(t => t.tag === 'parried_threat'));
      if (turns.length === 1) {
        const h = turns[0], fen = h.fenBefore && nullMoveFen(h.fenBefore);
        if (fen && new Chess(fen).moves().includes(h.threat)) return h.label + ' parried my threat of ' + h.threat + '.';
      }
    }
  }
  if (review) {
    const ending = /\bin (?:the|a) rook end(?:game|ing) (\d+\.(?:\.\.)?\w+[+#]?)/i.exec(text);
    if (ending) {
      const h = history.find(h => h.label === ending[1]);
      if (h?.fenBefore && linked(h) && new Chess(h.fenBefore).board().flat().some(p => p && 'bnq'.includes(p.type))) {
        return text.replace(ending[0], ending[1]);
      }
    }
    const pair = /\b(?:twice|two times)\b[^.;]*\b(?:handed|gave|lost|dropped)\b[^.;]*? (\d+\.(?:\.\.)?\w+[+#]?) and (\d+\.(?:\.\.)?\w+[+#]?)(?:,|\.)/i.exec(text);
    if (pair && pair[1] !== pair[2] && /\byou\b/i.test(pair[0])) {
      const turns = pair.slice(1).map(label => history.find(h => h.label === label));
      if (turns.every(h => h?.uci && linked(h) && h.color === other(voss) && h.tags?.some(t => t.tag === 'hung_piece' &&
          t.pieces?.some(p => p.square === h.uci.slice(2, 4))) &&
          new Chess(h.fenAfter).moves({ verbose: true }).some(r => r.captured && r.to === h.uci.slice(2, 4)))) {
        return pair[1] + ' and ' + pair[2] + ' both left a piece en prise.';
      }
    }
    const mate = /\b(knight|rook|bishop|queen|pawn) on ([a-h][1-8]) (?:deliver|give) mate, (?:which|a)\b/i.exec(text);
    if (mate && linked(last) && last.uci.slice(2, 4) === mate[2] && moverType(last) === type(mate[1]) && new Chess(last.fenAfter).isCheckmate()) {
      return last.label + ' was checkmate.';
    }
  } else {
    // A repeat of this position is not necessarily a cross-game
    // habit. Retain just the current alignment, with an explicit king.
    const [line] = text.matchAll(diagonal);
    if (line?.index === 0 && / again$/i.test(line[0])) {
      const king = alignedKing(new Chess(last.fenAfter), line, voss);
      if (king) return line[1] + ' king on ' + king + ' and ' + line[3] + ' ' + line[4] + ' ' + line[5] + ' share a diagonal.';
    }
    const grab = /\b(my|your) (bishop|knight|queen|rook)(?:'s| is) gone, but (?:that|the) (bishop|knight|queen|rook) on ([a-h][1-8]) is (?:stranded|trapped|stuck)\b/i.exec(text);
    if (grab && last.captured === type(grab[2]) && last.color !== actorColor(grab[1], voss) &&
        moverType(last) === type(grab[3]) && last.uci.slice(2, 4) === grab[4]) {
      return text.slice(0, grab.index + grab[0].indexOf(',')) + '.';
    }
    const promotion = /\b(?:a new|a promoted) (queen|rook|bishop|knight) on ([a-h][18]) checks (you|me)\b/i.exec(text);
    if (promotion && last.color === actorColor(promotion[3], voss)) {
      const move = new Chess(last.fenAfter).moves({ verbose: true })
        .find(r => r.promotion === type(promotion[1]) && r.to === promotion[2] && /[+#]$/.test(r.san));
      if (move) return move.san + ' is check.';
    }
  }
  return text;
}
