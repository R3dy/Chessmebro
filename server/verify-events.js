// A transition needs evidence at both endpoints. A final evaluation or
// the legality of a nearby move cannot supply either missing snapshot.
import { locationModifiers, sourcePrep } from './verify-capture-origin.js';
import { actorColor, proposition } from './verify-history.js';
import { VALUES, other, pinsAgainst, parseFen, nullMoveFen, see, idx } from './chess/board.js';
import { numOf } from './numwords.js';

export function evaluationEvents(text, { engine, refs, history, voss, add }) {
  if (!/\b(?:eval(?:uation)?|score|winning position)\b/i.test(text)) return;
  const score = (ply, who) => {
    const cp = engine?.evals?.find(x => x.ply === ply)?.cpVoss;
    if (Number.isFinite(cp) && voss) return actorColor(who, voss) === voss ? cp : -cp;
  };
  function check(m, turn, ok, detail) {
    add(m[0], turn, { span: [m.index, m.index + m[0].length], ok: !!ok,
      ...(ok ? { via: detail } : { why: 'unsupported evaluation at the cited turn: ' + detail }) });
  }
  for (const m of text.matchAll(/\b(?:eval(?:uation)?|score) (?:(?:never )?(?:flipped|swung|went)|did(?: not|n['’]t) (?:flip|swing|go)) from (me|you|white|black) (?:being )?(better|winning) to (me|you|white|black) (?:being )?(?:completely |clearly )?(better|winning)\b/gi)) {
    const dated = /\bafter (\d+\.(?:\.\.)?\S+?),? (?:the )?$/i.exec(text.slice(0, m.index));
    const turn = dated ? history.find(h => h.label === dated[1]) : refs.findLast(r => r.end <= m.index)?.move;
    const before = score(turn?.ply - 1, m[1]), after = score(turn?.ply, m[3]);
    const threshold = word => /^winning$/i.test(word) ? 150 : 40;
    const { claim, denied } = proposition(text, m, /\b(?:never|did|didn['’]t)\b/i.test(m[0]));
    const known = turn && Number.isFinite(before) && Number.isFinite(after);
    const flipped = before >= threshold(m[2]) && after >= threshold(m[4]);
    check(claim, turn, known && flipped !== denied,
      m[1] + ' before ' + before + ' cp, ' + m[3] + ' after ' + after + ' cp');
  }
  for (const m of text.matchAll(/\b(I|you|white|black) (?:was|were) (close to |about )?(\w+) pawns? (up|down) in eval(?:uation)?\b/gi)) {
    const turns = refs.filter(r => r.end <= m.index && r.t.numbered && !/[;!?]/.test(text.slice(r.end, m.index)));
    for (const { move } of turns) {
      const cp = score(move?.ply, m[1]);
      const target = numOf(m[3]) * (/up/i.test(m[4]) ? 100 : -100);
      check(m, move, move && Math.abs(cp - target) <= (m[2] ? 50 : 0), m[1] + ' at ' + cp + ' cp');
    }
  }
  for (const m of text.matchAll(/\b(I|you|white|black) had a winning position after\b/gi)) {
    const turn = refs.find(r => r.start >= m.index + m[0].length)?.move;
    const cp = score(turn?.ply, m[1]) ?? (Number.isFinite(turn?.playedCpHuman) ?
      turn.playedCpHuman * (actorColor(m[1], voss) === voss ? -1 : 1) : undefined);
    check(m, turn, turn && cp >= 150, m[1] + ' at ' + cp + ' cp');
  }
}

const types = { pawn: 'p', bishop: 'b', knight: 'n', rook: 'r', queen: 'q', king: 'k' };
const fileDistance = (a, b) => Math.abs(a.charCodeAt(0) - b.charCodeAt(0));
const distance = (a, b) => Math.max(fileDistance(a, b), Math.abs(a[1] - b[1]));

// A pin can persist only across the stated transition. If a save omitted
// the input position, the preceding record must join this move exactly.
function priorBoard(turn, history, positions) {
  const previous = history.filter(h => h.ply === turn.ply - 1);
  if (previous.length > 1 || history.filter(h => h.ply === turn.ply).length > 1) return;
  const prior = previous[0]?.fenAfter;
  const before = turn.fenBefore || prior;
  if (!before || prior && prior !== before || !turn.uci || !turn.san) return;
  try {
    const played = positions.legal(before).find(m => m.lan === turn.uci);
    const suffix = /[+#]/.exec(turn.recordedSan || turn.san)?.[0];
    if (played && (!suffix || played.san.endsWith(suffix)) && played.after === turn.fenAfter && played.color === turn.color &&
        played.san.replace(/[+#]$/, '') === turn.san.replace(/[+#]$/, '')) return before;
  } catch {
    // An unreadable position supplies no evidence for either polarity.
  }
}

// In "still not pinned" the negative applies at both endpoints.
// In "not still pinned" it applies to the continuation itself.
function pinState(qualifier, now, prior) {
  if (/no longer/i.test(qualifier)) return prior && !now;
  if (/still not|(?:stays|remains) not/i.test(qualifier)) return !prior && !now;
  const persists = /still|stays|remains/i.test(qualifier);
  const negative = /not|n['’]t/i.test(qualifier);
  return (now && (!persists || prior)) !== negative;
}

// A second predicate can share the pin subject, repeat it, or introduce
// a different piece. Keep the auxiliary and its polarity in the receipt.
const locatedSubject = /\b(?:the )?(?:(my|your|white(?:['’]s)?|black(?:['’]s)?) )?(?:(pawn|knight|bishop|rook|queen) on )?([a-h][1-8]) (?:(pawn|knight|bishop|rook|queen) )?/;
const pins = new RegExp(locatedSubject.source + String.raw`((?:(?:is|was|stays|remains) )?(?:no longer |still (?:not )?|not (?:still )?)?|(?:is|was)n['’]t (?:still )?)(absolutely |relatively )?pinned\b`, 'gi');
const namedSubject = /\b(?:the )?(?:(my|your|white(?:['’]s)?|black(?:['’]s)?) )?(pawn|knight|bishop|rook|queen) /;
const victimSubject = `(?:${locatedSubject.source}(?:on ([a-h][1-8]) )?|${namedSubject.source})`;
// Consume the full location before matching a legal source. Otherwise
// "bishop over on d2" can stop at "bishop" and borrow another origin.
const takerSubject = new RegExp(
  String.raw`(?: to (?:the )?(?:(my|your|white(?:['’]s)?|black(?:['’]s)?) )?(?:([a-h][1-8]) )?(pawn|knight|bishop|rook|queen|king)\b` +
  String.raw`(?:${locationModifiers}(?: (?:sitting|standing|waiting|parked|camped)${locationModifiers})? ${sourcePrep} ([a-h][1-8])\b)?)?`);
const hangingPredicate = /(?:(?:now|also|still|not) )*(?:left )?hanging\b(?: on ([a-h][1-8])\b)?/;
const directHanging = new RegExp(victimSubject + String.raw`is(?:n['’]t)? ` + hangingPredicate.source + takerSubject.source, 'gi');
const coordinatedHanging = new RegExp(
  String.raw`^,?\s+(?:and|but|yet)\s+((?:${victimSubject}|it )?(?:also )?(?:(?:is|was)(?:n['’]t)? |remains )?${hangingPredicate.source}${takerSubject.source})`, 'i');

export function positionEvents(text, turn, voss, positions, add, proposals, history = [], dated = false) {
  if (!turn?.fenAfter || !voss) {
    // Past "was/left hanging" claims use the game history, even when
    // the review turn itself is missing a snapshot.
    if (turn && (/\bpinned\b/i.test(text) || text.search(directHanging) !== -1)) {
      add(text.trim(), turn, { ok: false, why: 'missing board for position claim' });
    }
    return;
  }
  const { fenBefore, fenAfter, uci } = turn;
  const color = word => actorColor(word, voss);
  const board = () => positions.board(fenAfter);
  const squares = (side, type) => board().findPiece({ color: side, type });
  function check(m, ok, detail) {
    add(m[0], turn, { span: [m.index, m.index + m[0].length], ok: !!ok,
      ...(ok ? { via: detail } : { why: 'not supported at ' + turn.label + ': ' + detail }) });
  }
  if (/there first|(?:danger|threat).*?-pawn/i.test(text)) {
    const failed = raceChecks(text, board(), voss);
    if (failed) check(failed, false, 'unsupported race on this board');
  }
  // A named source and target must belong to the same line. Consume both
  // complements before applying persistence, local negation or outer denial.
  const endpoint = /^(,?\s+(?:and|but) not)?\s+(by|to|against)\s+(?:the\s+)?(?:(my|your|white(?:['’]s)?|black(?:['’]s)?)\s+)?(?:([a-h][1-8])(?:\s+(king|rook|queen|bishop|knight|pawn))?|(king|rook|queen|bishop|knight|pawn)(?:\s+(?:(?:over )?on|at|from)\s+([a-h][1-8]))?)\b/i;
  const handled = new Set();
  for (const m of text.matchAll(pins)) {
    const [, whose, type, sq, suffix, qualifier, mode] = m;
    const endpoints = [];
    let end;
    while ((end = endpoint.exec(text.slice(m.index + m[0].length)))) {
      const [phrase, excluded, prep, owner, origin, post, name, location] = end;
      endpoints.push({ excluded, source: /^by$/i.test(prep), owner, type: post || name, square: origin || location });
      m[0] += phrase;
    }
    const loose = coordinatedHanging.exec(text.slice(m.index + m[0].length));
    const piece = board().get(sq);
    const owned = (owner, side) => !owner || side === color(owner);
    function relation(fen) {
      return pinsAgainst(parseFen(fen).board, piece.color)
        .find(p => p.pinned === sq && (!mode || p.absolute === /^absolute/i.test(mode)) &&
          endpoints.every(({ excluded, source, owner, type, square }) => !!excluded !== (
            (!square || square === (source ? p.pinner : p.to)) &&
            (!type || types[type.toLowerCase()] === (source ? p.pinnerPiece : p.toPiece)) &&
            owned(owner, source ? other(piece.color) : piece.color))));
    }
    const temporal = /still|stays|remains|no longer/i.test(qualifier);
    const before = temporal && priorBoard(turn, history, positions);
    const earlier = before && positions.board(before).get(sq);
    const valid = piece && owned(whose, piece.color) &&
      (!type || piece.type === types[type.toLowerCase()]) && (!suffix || piece.type === types[suffix.toLowerCase()]) &&
      (!temporal || earlier?.color === piece.color && earlier.type === piece.type);
    const pin = valid && relation(fenAfter);
    const prior = valid && before && relation(before);
    const { claim, denied } = proposition(text, m);
    const pinned = pinState(qualifier, !!pin, !!prior);
    const describe = p => p ? p.pinner + ' through ' + sq + ' to ' + p.to : 'no matching pin through ' + sq;
    const detail = !valid ? 'unverified piece or board' : temporal ?
      'before ' + describe(prior) + ', after ' + describe(pin) : describe(pin);
    if (!loose) {
      check(claim, valid && pinned !== denied, detail);
      continue;
    }

    const [tail, phrase, ...subject] = loose;
    const { square, wins, evidence } = victimEvidence(subject, sq);
    const price = wins !== /\bnot\b|n['’]t\b/i.test(phrase);
    const endIndex = m.index + m[0].length + tail.length;
    handled.add(endIndex);
    // A denial of a shared conjunction needs both observations before
    // negation. A change of subject starts an independent claim.
    if (denied && square === sq) {
      check({ 0: claim[0] + tail, index: claim.index }, valid && wins != null && !(pinned && price), detail + ', ' + evidence);
    } else {
      check(claim, valid && pinned !== denied, detail);
      check({ 0: phrase, index: endIndex - phrase.length }, wins != null && price, evidence);
    }
  }
  function hanging(sq) {
    const victim = board().get(sq);
    if (!victim) return false;
    const side = other(victim.color);
    const fen = board().turn() === side ? fenAfter : nullMoveFen(fenAfter);
    return fen && positions.legal(fen).some(move => move.to === sq && move.captured)
      && see(parseFen(fen).board, idx(sq), side, { pins: true }) > 0;
  }
  function victimEvidence([owner, noun, location, kind, second, namedOwner, name, post, by, origin, taker, from], previous) {
    const side = color(owner || namedOwner);
    const matches = sq => {
      const piece = board().get(sq);
      return piece && (!side || piece.color === side) &&
        [noun, kind, name].every(word => !word || piece.type === types[word.toLowerCase()]);
    };
    // An elided subject or a matching repeated noun can refer back to the
    // pin. A different noun needs its own unique victim on this board.
    let square = location;
    if (!square && previous && (!name || matches(previous))) square = previous;
    if (!square && name) {
      const candidates = post ? [post] : (side ? [side] : ['w', 'b']).flatMap(c => squares(c, types[name.toLowerCase()]));
      if (candidates.length === 1) square = candidates[0];
    }
    const consistent = square && (!second || second === square) && (!post || post === square);
    const valid = consistent && matches(square);
    if (valid && taker) {
      // Price the named capture itself. A different profitable attacker
      // (or the same piece on a later board) cannot establish this claim.
      const victim = board().get(square);
      const side = other(victim.color);
      const source = origin || from;
      const type = types[taker.toLowerCase()];
      const fen = board().turn() === side ? fenAfter : nullMoveFen(fenAfter);
      if (!fen || by && side !== color(by) || origin && from && origin !== from ||
          source && !squares(side, type).includes(source)) {
        return { square, wins: null, evidence: 'unverified capturer' };
      }
      const win = positions.legal(fen, type).find(move => (!source || move.from === source) &&
        move.to === square && move.captured && VALUES[victim.type] >
          see(parseFen(move.after).board, idx(square), victim.color, { pins: true }));
      return { square, wins: !!win, evidence: win ? win.san + ' from ' + win.from : 'no matching winning capture on ' + square };
    }
    const wins = valid ? hanging(square) : null;
    const evidence = wins == null ? 'unverified victim or capture' :
      (wins ? 'legal winning capture on ' : 'no winning capture on ') + square;
    return { square, wins, evidence };
  }
  for (const m of text.matchAll(directHanging)) {
    if (handled.has(m.index + m[0].length)) continue;
    // Undated general piece claims may concern a proposal or an earlier game.
    if (!m[3] && !m[8] && !dated) continue;
    const { claim, denied } = proposition(text, m, /\bnot\b|n['’]t\b/i.test(m[0]));
    const { square, wins, evidence } = victimEvidence(m.slice(1));
    const ok = wins != null && wins !== denied;
    // A bad attribution should not erase the separately verified loss.
    const [, , taker] = m.slice(9);
    if (!ok && !denied && taker && square && victimEvidence(m.slice(1, 9)).wins) {
      check({ 0: m[0].split(/ to /i)[0], index: m.index }, true, 'legal winning capture on ' + square);
    }
    check(claim, ok, evidence);
  }
  for (const m of text.matchAll(/\b(my|your) ([a-h][1-8]) (knight|pawn|rook|bishop|queen) (?:still )?dangles\b/gi)) {
    check(m, squares(color(m[1]), types[m[3].toLowerCase()]).includes(m[2]) && hanging(m[2]), 'legal winning capture on ' + m[2]);
  }
  for (const m of text.matchAll(/\b(my|your) king (?:has )?(?:just )?lost (?:its |all )?castling rights\b/gi)) {
    const rights = fen => (color(m[1]) === 'w' ? /[KQ]/ : /[kq]/).test(fen.split(' ')[2]);
    check(m, fenBefore && rights(fenBefore) && !rights(fenAfter), 'castling flags ' + fenBefore?.split(' ')[2] + ' → ' + fenAfter.split(' ')[2]);
  }
  for (const m of text.matchAll(/\b(my|your) king(?:'s| is) (?:busy |still )?in the cent(?:er|re)\b/gi)) {
    const king = squares(color(m[1]), 'k')[0];
    check(m, /^[c-f][3-6]$/.test(king), 'king on ' + king);
  }
  for (const m of text.matchAll(/\b(my|your) ([a-h][1-8]) pawn (?:is )?(?:still )?(?:wedged |directly )?in front of (my|your) ([a-h][1-8]) pawn\b/gi)) {
    const side = color(m[3]);
    check(m, squares(color(m[1]), 'p').includes(m[2]) && squares(side, 'p').includes(m[4]) &&
      m[2] === m[4][0] + (+m[4][1] + (side === 'w' ? 1 : -1)), 'forward square of ' + m[4]);
  }
  for (const m of text.matchAll(/\bcreated an isolated pawn on ([a-h][1-8])\b/gi)) {
    const isolated = (fen, sq) => !positions.board(fen).findPiece({ type: 'p', color: turn.color }).some(s => fileDistance(s, sq) === 1);
    check(m, fenBefore && uci?.slice(2, 4) === m[1] && board().get(m[1])?.type === 'p' &&
      isolated(fenAfter, m[1]) && !isolated(fenBefore, uci.slice(0, 2)), 'new isolation on ' + m[1]);
  }
  for (const m of text.matchAll(/\bshuts? (my|your) (?:own )?bishop on ([a-h][1-8]) in\b/gi)) {
    const routes = fen => positions.board(fen).moves({ square: m[2] });
    const side = color(m[1]);
    const after = board().turn() === side ? fenAfter : nullMoveFen(fenAfter);
    check(m, fenBefore && after && turn.color === side && squares(side, 'b').includes(m[2])
      && routes(fenBefore).length && !routes(after).length, 'bishop exits lost on ' + m[2]);
  }
  for (const m of text.matchAll(/\b(?:it|the rook) walks? away from ([a-h][1-8])\b/gi)) {
    const guarded = (fen, sq) => positions.board(fen).attackers(m[1], turn.color).includes(sq);
    check(m, fenBefore && uci && guarded(fenBefore, uci.slice(0, 2)) && !guarded(fenAfter, uci.slice(2, 4)), 'withdrawal of guard from ' + m[1]);
  }
  for (const m of text.matchAll(/\b(my|your) bishops on ([a-h][1-8]) and ([a-h][1-8]) (?:plus|and) both rooks are all (?:pointed|aimed) at (?:that|the) king\b/gi)) {
    const side = color(m[1]), king = squares(other(side), 'k')[0], rooks = squares(side, 'r');
    const attackers = king ? board().attackers(king, side) : [];
    check(m, rooks.length === 2 && m[2] !== m[3] && [m[2], m[3]].every(s => squares(side, 'b').includes(s))
      && [m[2], m[3], ...rooks].every(s => attackers.includes(s)), 'attackers ' + attackers.join(', '));
  }
  for (const m of text.matchAll(/\b(my|your) (king|queen|bishop|rook|knight|pawn)(?: on ([a-h][1-8]))? is (?:right )?next to (?:([a-h][1-8])|(my|your) king)\b/gi)) {
    const target = m[4] ?? squares(color(m[5]), 'k')[0];
    const sources = squares(color(m[1]), types[m[2].toLowerCase()]);
    check(m, target && sources.some(s => (!m[3] || s === m[3]) && distance(s, target) === 1), 'adjacency to ' + target);
  }
  for (const m of text.matchAll(/\b(?:there are no pawns next to|your last pawn beside) (my|your) king(?: is gone)?\b/gi)) {
    const side = color(m[1]), king = squares(side, 'k')[0];
    check(m, king && !squares(side, 'p').some(s => distance(king, s) === 1), 'pawn cover of ' + king);
  }
  for (const m of text.matchAll(/\b(my|your) ([a-h][1-8]) pawn is (passed|doubled)\b/gi)) {
    const side = color(m[1]), pawns = squares(side, 'p'), sq = m[2];
    const passed = !squares(other(side), 'p').some(s => fileDistance(s, sq) <= 1 && (side === 'w' ? s[1] > sq[1] : s[1] < sq[1]));
    check(m, pawns.includes(sq) && (/passed/i.test(m[3]) ? passed : pawns.some(s => s !== sq && s[0] === sq[0])), 'pawn structure at ' + sq);
  }
  for (const m of text.matchAll(/\b(my|your) (?:([a-h][1-8]) )?(pawn|queen|rook|bishop|knight|king) (?:now )?(?:occupies|sits on) ([a-h][1-8])\b/gi)) {
    if (!m[2] && !/ now /i.test(m[0])) continue; // positionFacts handles simple occupancy
    check(m, (!m[2] || m[2] === m[4]) && squares(color(m[1]), types[m[3].toLowerCase()]).includes(m[4]), 'occupant of ' + m[4]);
  }
  for (const m of text.matchAll(/\b(my|your) ([a-h][1-8]) pawn defended by (my|your) (rook|queen|king|knight|bishop)\b/gi)) {
    const move = /([KQRBN][a-h]?[1-8]?x?[a-h][1-8]) left $/.exec(text.slice(0, m.index));
    check(m, (!move || turn.san === move[1]) && squares(color(m[1]), 'p').includes(m[2]) && color(m[1]) === color(m[3]) &&
      board().attackers(m[2], color(m[3])).some(s => board().get(s).type === types[m[4].toLowerCase()]), 'defenders at ' + m[2]);
  }
  for (const m of text.matchAll(/\b(my|your) (bishop|rook|queen|knight) (can still|can|cannot) take (my|your) (rook|bishop|queen|knight|pawn)\b/gi)) {
    const side = color(m[1]);
    const guard = /\b(my|your) (queen|rook|knight|bishop) (?:covers|guards) ([a-h][1-8]) (?:so|but) $/i.exec(text.slice(0, m.index));
    const target = guard?.[3];
    const defended = !guard || color(guard[1]) === color(m[4]) && board().get(target)?.type === types[m[5]] &&
      board().get(target).color === color(m[4]) && board().attackers(target, color(m[4])).some(s => board().get(s).type === types[guard[2]]);
    const legal = positions.legal(fenAfter, types[m[2].toLowerCase()]).some(r => r.captured === types[m[5].toLowerCase()] && (!guard || r.to === target));
    check(m, defended && board().turn() === side && side !== color(m[4]) && legal !== /^cannot$/i.test(m[3]), 'capture options for ' + m[2]);
  }
  for (const m of text.matchAll(/\b(my|your) only escapes are (Kx?[a-h][1-8]) and (Kx?[a-h][1-8])\b/gi)) {
    const legal = positions.legal(fenAfter).map(x => x.san.replace(/[+#]/g, ''));
    check(m, board().turn() === color(m[1]) && legal.length === 2 && m[2] !== m[3] &&
      legal.includes(m[2]) && legal.includes(m[3]), 'legal replies ' + legal.join(', '));
  }
  for (const m of text.matchAll(/\b(I|you|white|black|neither queen) can play ([KQRBN][a-h]?[1-8]?x?[a-h][1-8][+#]?) (?:right )?now\b/gi)) {
    // A live proposal already checks this actor and SAN on its own board.
    if (proposals?.has(m.index + m[0].indexOf(m[2]))) continue;
    const legal = board().moves().some(s => s === m[2] || s.replace(/[+#]/g, '') === m[2]);
    const neither = /^neither/i.test(m[1]);
    check(m, neither ? /^Q/.test(m[2]) && !legal : board().turn() === color(m[1]) && legal,
      (legal ? 'legal' : 'unavailable') + ' on the recorded turn');
  }
  for (const m of text.matchAll(/\b(my|your) (rook|bishop|knight|queen) attacks ([a-h][1-8]) from ([a-h][1-8])\b/gi)) {
    check(m, board().get(m[4])?.type === types[m[2].toLowerCase()] && board().attackers(m[3], color(m[1])).includes(m[4]), 'attack from ' + m[4]);
  }
  for (const m of text.matchAll(/\b(I|you) have no (pawns|knights|rooks|bishops|queens) left\b/gi)) {
    check(m, squares(color(m[1]), types[m[2].slice(0, -1)]).length === 0, 'remaining ' + m[2]);
  }
  for (const m of text.matchAll(/\b(I am|I'm|you are) (?:a|one) (knight|bishop|rook|queen) up for a pawn\b/gi)) {
    const side = color(m[1]);
    const delta = t => squares(side, t).length - squares(other(side), t).length;
    check(m, delta('p') === -1 && ['n','b','r','q'].every(t => delta(t) === Number(t === types[m[2]])), 'piece surplus and pawn deficit');
  }
  for (const m of text.matchAll(/\b(I am|I'm|you are) ahead by (\d+) points\b/gi)) {
    const side = color(m[1]);
    const lead = parseFen(fenAfter).board.reduce((n, p) => p ? n + (p.c === side ? 1 : -1) * VALUES[p.t] : n, 0);
    check(m, lead === +m[2], 'material difference ' + lead);
  }
}

// Follow the exchange to a quiet square. Every branch removes one piece.
// Stop with no verdict if the local tree exceeds the verification budget.
function exchangeEnds(fen, square, positions, line, pawns) {
  const ends = [];
  let budget = 48;
  function visit(position, depth, remaining) {
    if (--budget < 0) return false;
    const takes = positions.legal(position).filter(m => m.captured && m.to === square);
    const named = line[depth];
    const branches = named ? takes.filter(m => m.san === named || m.san.replace(/[+#]$/, '') === named) : takes;
    if (named && !branches.length) return false;
    if (branches.length) return branches.every(m => visit(m.after, depth + 1,
      remaining.filter(s => s !== m.to).map(s => s === m.from ? m.to : s)));
    if (depth < 2) return false;
    ends.push({ board: positions.board(position), remaining });
    return true;
  }
  return visit(fen, 0, pawns) ? ends : [];
}

export function tradeEvents(text, turn, history, refs, voss, positions, add) {
  if (!voss) return;
  for (const m of text.matchAll(/\b(?:trade|exchange|swap) on ([a-h][1-8])[^.!?]*?\b(I(?:'m| am)|you(?:'re| are)) (?:left |still )?(?:a |the )?(?:full )?exchange up(?: with (?:an? |my |your )?(?:fresh )?([a-h])-pawn)?\b/gi)) {
    const side = actorColor(m[2], voss);
    const lead = /\bif (I|you|white|black) (?:play |start with )?([^;.!?]+?) (?:and |then )(?:we )?$/i.exec(text.slice(0, m.index));
    const line = ((lead?.[2] ?? '') + ' ' + m[0]).match(/\b(?:[KQRBN][a-h1-8]?|[a-h])x[a-h][1-8][+#]?/g) ?? [];
    const fen = turn?.fenAfter;
    const board = fen && positions.board(fen);
    // Track the original pawn through the line. A different pawn which
    // later arrives on its file cannot replace it as the witness.
    const pawns = board && m[3] ? board.findPiece({ color: side, type: 'p' }).filter(s => s[0] === m[3]) : [];
    const ends = board && (!lead || line.length && board.turn() === actorColor(lead[1], voss))
      && exchangeEnds(fen, m[1], positions, line, pawns);
    const ok = ends?.length > 0 && ends.every(({ board, remaining }) => {
      const count = (color, type) => board.findPiece({ color, type }).length;
      const extra = type => count(side, type) - count(other(side), type);
      return extra('r') > 0 && 5 * extra('r') + 3 * (extra('n') + extra('b')) + 9 * extra('q') >= 2 &&
        (!m[3] || remaining.length > 0);
    });
    const start = lead?.index ?? m.index, end = m.index + m[0].length;
    add(text.slice(start, end), turn, { ok, span: [start, end],
      ...(ok ? { via: 'material after recaptures on ' + m[1] } : { why: 'no such surviving balance after the full trade' }) });
  }
  for (const m of text.matchAll(/\bdropped (my|your) (queen|rook|bishop|knight)\b/gi)) {
    const move = refs.findLast(r => r.t.numbered && r.end <= m.index)?.move;
    if (!move) continue;
    const reply = history.find(h => h.ply === move.ply + 1);
    const recovery = history.find(h => h.ply === move.ply + 2);
    const victim = types[m[2].toLowerCase()];
    const ok = move.color === actorColor(m[1], voss) && reply?.captured === victim && !!recovery &&
      (!recovery.captured || VALUES[recovery.captured] < VALUES[victim]);
    add(m[0], move, { ok, span: [m.index, m.index + m[0].length],
      ...(ok ? { via: reply.label + ' without equal recovery' } : { why: 'no verified net loss after the reply' }) });
  }
}

// Compare the two sides of the claimed onset. A later visit to the same
// square is not proof of when an attack began.
export function datedEvents(text, history, refs, voss, positions, add, anchor) {
  function recorded(ref) {
    if (!ref || ref.invalid) return;
    if (ref.move) return ref.move;
    const san = ref.t.token.replace(/[+#]/g, '');
    if (anchor?.san === san) return anchor;
    const matches = history.filter(h => h.san === san);
    if (matches.length === 1) return matches[0];
  }
  function check(m, turn, ok, detail) {
    add(m[0], turn, { span: [m.index, m.index + m[0].length], ok: !!ok,
      ...(ok ? { via: detail } : { why: 'no matching event: ' + detail }) });
  }
  // A recovered observation is verified again even after its introductory
  // list was removed. Matching SAN alone cannot prove the mover or mate.
  for (const m of text.matchAll(/\b(\d+\.(?:\.\.)?\S+) was (?:played by (white|black|me|you)|checkmate)\b/gi)) {
    const turn = history.find(h => h.label === m[1]);
    const ok = m[2] ? turn?.color === actorColor(m[2], voss)
      : turn?.fenAfter && positions.board(turn.fenAfter).isCheckmate();
    check(m, turn, turn && ok, 'recorded move and result at ' + m[1]);
  }
  for (const m of text.matchAll(/\b(my|your) (?:([a-h][1-8]) )?(pawn|rook|queen|bishop|knight) (?:started attacking|has attacked) (?:(my|your) (pawn|rook|queen|bishop|knight) on )?([a-h][1-8]) (?:on|since) move (\w+)\b/gi)) {
    const color = actorColor(m[1], voss);
    const turn = history.find(h => h.num === numOf(m[7]) && h.color === color);
    function attacks(fen) {
      if (!fen) return false;
      const b = positions.board(fen), target = b.get(m[6]);
      return (!m[5] || target?.type === types[m[5]] && target.color === actorColor(m[4], voss)) &&
        b.attackers(m[6], color).some(s => (!m[2] || m[2] === s) && b.get(s).type === types[m[3]]);
    }
    const ok = turn?.fenBefore && attacks(turn.fenAfter) && (/started/i.test(m[0]) ?
      !attacks(turn.fenBefore) : history.filter(h => h.ply >= turn.ply).every(h => attacks(h.fenAfter)));
    check(m, turn, ok, 'attack history at move ' + m[7]);
  }
  for (const m of text.matchAll(/\b(my|your) ([a-h][1-8]) (pawn|rook|bishop|knight|queen) had (no|one|two|\d+) defenders? before\b/gi)) {
    const ref = refs.find(r => r.start >= m.index + m[0].length);
    const turn = recorded(ref);
    // A repeated bare move can be disambiguated by the named
    // occupant. Never choose a turn by the requested defender count.
    const side = actorColor(m[1], voss);
    const candidates = turn ? [turn] : ref && !ref.invalid && !ref.t.numbered ? history.filter(h => h.san === ref.t.token) : [];
    const possible = candidates.filter(h => {
      const piece = h.fenBefore && positions.board(h.fenBefore).get(m[2]);
      return piece?.color === side && piece.type === types[m[3].toLowerCase()];
    });
    const ok = possible.length && possible.every(h =>
      positions.board(h.fenBefore).attackers(m[2], side).length === (/no/i.test(m[4]) ? 0 : numOf(m[4])));
    check(m, possible.length === 1 ? possible[0] : turn, ok, 'defenders before ' + possible.map(h => h.label).join(', '));
  }
  for (const m of text.matchAll(/\bafter ([^ ,;]+) (I|you|white|black) (can still|can no longer|cannot) play ([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8][+#]?)(?![\w+#])/gi)) {
    const turn = recorded(refs.find(r => r.start === m.index + 6));
    const b = turn?.fenAfter && positions.board(turn.fenAfter);
    const allowed = b && b.moves().some(san => san === m[4] || san.replace(/[+#]/g, '') === m[4]);
    check(m, turn, b && b.turn() === actorColor(m[2], voss) && allowed === /still/i.test(m[3]), 'legal replies after ' + m[1]);
  }
  for (const m of text.matchAll(/\bimmediately (?:won|gained) (?:a |the )?(queen|rook|bishop|knight|pawn)\b/gi)) {
    const ref = refs.findLast(r => r.end <= m.index && r.t.numbered);
    if (!ref) continue;
    const turn = recorded(ref);
    check(m, turn, turn && turn.captured === types[m[1].toLowerCase()] && turn.san === ref.t.token.replace(/[+#]/g, ''), 'victim at ' + turn?.label);
  }
}

// Refute a promised first arrival when the opponent can get there on
// this very turn. No preference or search score establishes move order.
function bishopRace(board, side) {
  const diagonal = sq => Math.abs(sq.charCodeAt(0) - 100.5) === Math.abs(+sq[1] - 4.5);
  const there = color => board.findPiece({ color, type: 'b' }).some(diagonal);
  if (there(side)) return !there(other(side));
  return board.turn() === side && !there(other(side)) &&
    board.moves({ piece: 'b', verbose: true }).some(m => diagonal(m.to));
}

// A king-and-pawn race can have a clear runner even when an enemy
// pawn blocks its file now. Test the legal clearance, not a guessed PV.
function outsideRunner(board, side, file) {
  if (board.board().flat().some(p => p && !'kp'.includes(p.type))) return false;
  const goal = side === 'w' ? 8 : 1;
  const king = board.findPiece({ color: other(side), type: 'k' })[0];
  return board.findPiece({ color: side, type: 'p' }).some(sq => {
    if (!king || sq[0] !== file) return false;
    const ahead = board.board().flat().filter(p => p?.square[0] === file && p.type === 'p' &&
      Math.abs(goal - p.square[1]) < Math.abs(goal - sq[1]));
    if (!ahead.length) return distance(king, file + goal) > Math.abs(goal - sq[1]);
    return ahead.length === 1 && board.turn() === side && board.moves({ piece: 'k', verbose: true })
      .some(m => m.to === ahead[0].square && m.captured === 'p' && distance(m.to, file + goal) === 1 && distance(king, file + goal) > 2);
  });
}

export function raceChecks(text, board, voss) {
  const race = /\b(my|your) bishop [^.;!?]*?long diagonal[^.;!?]*?(?:getting|gets|arrives?) there first\b/i.exec(text);
  if (race && !bishopRace(board, actorColor(race[1], voss))) return race;
  const dismissed = /\b(my|your) [^.;!?,]*?pawns? (?:are|is) (?:the )?(?:real )?(?:danger|threat)[^.;!?]*?\bnot (?:that |the )?([a-h])-pawn\b/i.exec(text);
  if (dismissed && outsideRunner(board, actorColor(dismissed[1], voss), dismissed[2])) return dismissed;
}
