// Immediate consequences of a played move. A SAN receipt anywhere in the
// game is not evidence that a reply works (or has stopped working) here.
import { pathChecks } from './verify-paths.js';
import { Chess } from 'chess.js';
import { analyzeMove, extractSanTokens } from './chess/motifs.js';
import { idx, nullMoveFen, other, parseFen, see, VALUES } from './chess/board.js';

const norm = s => s?.replace(/[+#!?]/g, '');
const types = { knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k', pawn: 'p' };
const owner = (word, voss) => !word || !voss ? null : /^your$/i.test(word) ? other(voss) : voss;
const result = (ok, detail) => ok ? { ok, via: detail } : { ok, via: null, why: detail };
const negated = lead => /(?:\bnot|\bnever|n't|\bwould|\bcould|\bmight)\s+(?:\w+\s+)?$/i.test(lead);

function moveAt(fen, san) {
  if (!fen) return null;
  try {
    const move = new Chess(fen).move(norm(san));
    return norm(move.san) === norm(san) ? move : null;
  } catch { return null; }
}

// Only credit a material refutation if a legal capture actually exists.
// A safe move or a zero engine loss for the defender proves no such thing.
function losesMaterial(move) {
  const c = new Chess(move.after);
  if (!c.isAttacked(move.to, c.turn())) return false;
  if (!c.moves({ verbose: true }).some(m => m.to === move.to && m.captured)) return false;
  const gain = (VALUES[move.captured] || 0) + (move.promotion ? VALUES[move.promotion] - 1 : 0);
  return see(parseFen(move.after).board, idx(move.to), c.turn(), { pins: true }) > gain;
}

// A quiet threat may still be played even though the defender has just
// prepared a forcing fork. Require a legal checking capture by that piece.
function allowsFork(h, reply) {
  if (!h.uci || reply.captured || reply.promotion || /[+#]/.test(reply.san)) return false;
  return new Chess(reply.after).moves({ square: h.uci.slice(2, 4), verbose: true })
    .some(m => m.captured && /[+#]/.test(m.san) && analyzeMove(reply.after, m.san)?.tags.includes('fork'));
}

function stopped(h, san, who, effect) {
  if (!h?.fenBefore || !h.fenAfter || !san) return result(false, 'missing move or threat evidence');
  const before = moveAt(nullMoveFen(h.fenBefore), san);
  const mate = /#/.test(san) || effect === 'mate';
  const check = mate || /\+/.test(san) || effect === 'check';
  const works = m => mate ? /#/.test(m.san) : !check || /[+#]/.test(m.san);
  if (!before || (who && who !== before.color) || !works(before)) return result(false, 'no such threat before the move');
  // Disambiguation and the check suffix can both change. Follow the
  // original piece even when SAN now needs a file or rank qualifier.
  const reply = new Chess(h.fenAfter).moves({ verbose: true }).find(m =>
    m.to === before.to && m.piece === before.piece && m.promotion === before.promotion &&
    (m.from === before.from || norm(m.san) === norm(san)));
  if (!reply) return result(true, 'reply no longer legal');
  if (effect === 'illegal') return result(false, reply.san + ' remains legal');
  if (!works(reply)) return result(true, mate ? 'reply no longer mates' : 'reply no longer checks');
  if (!effect && !mate && losesMaterial(reply) && !losesMaterial(before)) return result(true, 'legal reply now loses material on its destination');
  if (!effect && allowsFork(h, reply)) return result(true, 'legal reply allows a checking fork by the defender');
  return result(false, reply.san + ' remains available without a verified refutation');
}

function forcedReply(h, san) {
  if (!h?.fenBefore) return result(false, 'missing position before the cited move');
  const moves = new Chess(h.fenBefore).moves();
  const only = moves.length === 1 && norm(moves[0]) === norm(san);
  return result(only, only ? 'only legal reply' : moves.length + ' legal replies before the cited move');
}

const STOP = /\b(?:stop(?:s|ped|ping)?|prevent(?:s|ed|ing)?|kill(?:s|ed|ing)?|block(?:s|ed|ing)?|parr(?:y|ies|ied|ying)|handl(?:e|es|ed)|deal(?:s|ing)? with|dealt with|answer(?:s|ed)?|defus(?:e|es|ed)|neutrali[sz](?:e|es|ed)|shut(?:s|ting)? down|rul(?:e|ed|es) out|took away|cut off|warded off|headed off)\s+(?:(my|your|our|the|that|his)\s+)?(?:(?:direct )?(?:threat|idea)(?: of)?\s+)?$/i;
const DEAD = /^\s*(?:(push|advance|check|threat|idea)\s+)?(?:(?:is|was|has been|just|now)\s+)*(dies|died|dead|gone|off the table|no longer (?:possible|legal|available|works)|doesn't work anymore)\b/i;
const FORCED = /^\s+(?:is|was|looks|became)\s+(?:(?:the|your|my|our|absolutely|completely)\s+)*(?:forced|only (?:legal )?(?:move|reply|response|option|choice))\b(?! (?:that|which|to)\b)/i;
const PROPOSAL = /\b(?:(my|your|the) (?:answer|reply|response) is|(I|you) (?:can |will )?(?:answer|reply|respond)(?: with)?)\s+$/i;
const PRESENT_REPLY = /\b(?:my (?:answer|reply|response) is|I (?:answer|reply|respond)(?: with)?)\s+$/i;
const MUST = /\b(?:forced to (?:play|go)|had to play|no choice (?:but|except)(?: to play)?|only legal (?:move|reply|response) (?:was|is))\s+$/i;

// Only the move directly governed by the threat wording can use a
// hypothetical turn. In particular "my answer is ..." proposes a reply.
export function threatToken(text, t) {
  const lead = text.slice(0, t.index + t.token.length - t.raw.length);
  const tail = text.slice(t.index + t.token.length);
  if (PROPOSAL.test(lead) || /\bnext stop $/i.test(lead)) return false;
  return STOP.test(lead) || DEAD.test(tail) ||
    /\b(?:dodg\w*|avoid\w*|sidestep\w*|swerv\w*|threat(?:en\w*|s)?(?: of)?)\s+(?:(?:my|your|our|the)\s+)?$/i.test(lead);
}

// A conjunction alone can extend a list of alternatives. A new
// subject with an indicative verb resumes the played game instead.
function clauseLead(lead) {
  const factual = /(?:,|\b(?:and|yet|then)\b)\s*(?:instead\s+)?(?:you|I|we|white|black)\s+(?:(?:actually|instead|really|finally)\s+)?played\b/i;
  const clause = lead.split(/[;—]|\bbut\b/i).at(-1).split(factual).at(-1);
  // A past alternative can contrast with a recorded move ("could have
  // played A instead of B"). A list of proposed moves stays hypothetical.
  return /\b(?:could|would|might) have played\b/i.test(clause)
    ? clause.split(/\b(?:instead of|rather than)\b/i).at(-1) : clause;
}

const hypothetical = lead => /\b(?:if|would|could|after|suppose)\b/i.test(clauseLead(lead));

// In a move bubble the speaker can narrate the move just made. A future
// reply (or a reaction to the other side's move) still needs the next turn.
function replyEvidence(h, t, proposal, voss) {
  const actor = proposal[1] || (/^I$/i.test(proposal[2]) ? 'my' : 'your');
  const color = /^the$/i.test(actor) ? null : owner(actor, voss);
  const actual = h.color === voss && PRESENT_REPLY.test(proposal[0]);
  const move = moveAt(actual ? h.fenBefore : h.fenAfter, t.token);
  if (!move || (color && color !== move.color)) return result(false, 'unavailable to the stated side');
  if (/[+#]$/.test(t.token) && !move.san.endsWith(t.token.at(-1))) {
    return result(false, 'the move does not give the stated check or mate');
  }
  if (actual && (norm(h.san) !== norm(move.san) || (h.uci && move.lan !== h.uci) ||
    (t.numbered && norm(t.raw.replace(/\s/g, '')) !== norm(h.label)))) {
    return result(false, 'different move played on this turn');
  }
  return result(true, actual ? 'played by the speaker from the recorded position' : 'legal reply on this turn');
}

// A proposed continuation can mention a move that also happened to be
// played. It does not establish a new turn in the game record.
function conditional(lead) {
  const clause = clauseLead(lead);
  return /\b(?:if|suppose|imagine|considered|considering|could|would|might|(?:can|will) (?:play|try|reply|answer|respond))\b/i.test(clause);
}

// A first-person present reply can identify a turn in an unlinked
// review. A later citation must not change the board for earlier words.
export function reviewSubject(text, history, fallback, voss) {
  const ply = [...text.matchAll(/\bply (\d+)\b/gi)].find(m => !conditional(text.slice(0, m.index)));
  const linked = fallback ?? (history.length === 1 ? history[0] : undefined);
  const cited = ply && history.find(m => m.ply === +ply[1]);
  for (const t of extractSanTokens(text)) {
    if (ply && ply.index < t.index) return cited;
    if (threatToken(text, t)) continue;
    const lead = text.slice(0, t.index + t.token.length - t.raw.length);
    const actual = voss && PRESENT_REPLY.test(lead) && !hypothetical(lead);
    // A proposal before a new citation belongs to the incoming turn.
    if (!actual && PROPOSAL.test(lead)) return linked;
    if (conditional(lead)) continue;
    if (t.numbered) return history.find(m => norm(m.label) === norm(t.raw.replace(/\s/g, '')));
    if (actual && linked) return linked;
    if (!actual && !FORCED.test(text.slice(t.index + t.token.length)) && !MUST.test(lead) &&
      !/^(?:(?:you|I) played |after |with |my |your )?$/i.test(lead)) continue;
    if (fallback?.san === norm(t.token)) return fallback;
    const matches = history.filter(m => m.san === norm(t.token) && (!actual || m.color === voss));
    return matches.length === 1 ? matches[0] : undefined;
  }
  return ply ? cited : linked;
}

// The opening subject remains in force for the start of this sentence.
// Only commit its final actual citation once the whole sentence survives.
export function retainedTurn(text, history, fallback, voss) {
  let turn = reviewSubject(text, history, fallback, voss);
  let last = -1;
  for (const m of text.matchAll(/\bply (\d+)\b/gi)) {
    if (conditional(text.slice(0, m.index))) continue;
    const move = history.find(h => h.ply === +m[1]);
    if (move) { turn = move; last = m.index; }
  }
  for (const t of extractSanTokens(text)) {
    if (!t.numbered || t.index < last || threatToken(text, t)) continue;
    const lead = text.slice(0, t.index + t.token.length - t.raw.length);
    if (conditional(lead) || (PROPOSAL.test(lead) && !PRESENT_REPLY.test(lead))) continue;
    const move = history.find(h => norm(h.label) === norm(t.raw.replace(/\s/g, '')));
    if (move) turn = move;
  }
  return turn;
}

// Numbered moves are local anchors, including separate anchors within a
// single list. A field's sole linked ply supplies the subject of "It ...".
export function consequenceChecks(text, { history = [], fens = [], voss, subject, written = false }) {
  const checks = [];
  const add = (token, h, evidence) => checks.push({ token, kind: 'consequence', ply: h?.ply, ...evidence });
  const at = ply => history.find(h => h.ply === ply);
  const citation = /\bply (\d+)\b/i.exec(text);
  let h = written ? reviewSubject(text, history, subject, voss) : citation ? at(+citation[1]) : history.at(-1);
  if (!written && !citation && fens.length >= 2 && !h?.fenAfter) {
    h = { ...h, fenBefore: fens[0], fenAfter: fens.at(-1) };
  }
  // No review has been generated at game over. A concrete promise about
  // its contents cannot be substantiated, even if the named move happened.
  for (const m of text.matchAll(/\b(?:the |our |my )?review (?:will|is going to) (?:cover|mention|discuss|focus on|have [^.;!?]{1,32} to say about) [^.;!?]{0,30}\b(?:[KQRBN]?x?[a-h][1-8]|queen|bishop|rook|knight|pawn)\b/gi)) {
    add(m[0], h, { ok: false, why: 'future review topic is not guaranteed' });
  }
  const cited = [];
  const pronoun = /\b(?:it|that|this|the move) (?:was|is) (?:forced|(?:the|your|my) only legal (?:move|reply|option))\b/i.exec(text);
  if (pronoun) {
    const subjectMove = extractSanTokens(text.slice(0, pronoun.index)).findLast(t => t.numbered);
    const move = subjectMove ? history.find(m => norm(m.label) === norm(subjectMove.raw.replace(/\s/g, ''))) : h;
    if (move) add(pronoun[0], move, forcedReply(move, move.san));
  }
  let cursor = 0;
  for (const t of extractSanTokens(text)) {
    const start = t.index + t.token.length - t.raw.length;
    const lead = text.slice(0, start), tail = text.slice(t.index + t.token.length);
    const localPly = citation && [...text.slice(cursor, start).matchAll(/\bply (\d+)\b/gi)].at(-1);
    if (localPly && !conditional(text.slice(0, cursor + localPly.index))) h = at(+localPly[1]);
    else if (!written && !cursor && citation && citation.index > start) h = history.at(-1);
    cursor = t.index + t.token.length;
    const proposal = PROPOSAL.exec(lead);
    if (proposal && !hypothetical(lead)) {
      let evidence;
      if (h?.fenAfter) evidence = replyEvidence(h, t, proposal, voss);
      else if (written && voss && PRESENT_REPLY.test(proposal[0]) &&
        history.some(m => m.color === voss) && !history.some(m => m.color === voss && m.san === norm(t.token))) {
        evidence = result(false, 'no such reply played by the speaker');
      } else if (written && !h && /[+#]$/.test(t.token) && history.length && history.every(m => m.fenAfter)) {
        // Without a turn, only reject an effect impossible at every
        // candidate position. Do not award evidence for a guessed turn.
        if (!history.some(m => replyEvidence(m, t, proposal, voss).ok)) {
          evidence = result(false, 'no recorded turn permits that reply with the stated effect');
        }
      }
      if (evidence) add(t.raw, h, { ...evidence, span: [start, cursor] });
    }
    const stop = proposal ? null : STOP.exec(lead);
    const dead = DEAD.exec(tail);
    if (stop && /next $/i.test(lead.slice(0, stop.index))) continue;
    if (dead && t.bareSquare && !dead[1] && !/[+#]/.test(t.token)) continue;
    if (stop || dead) {
      if (written && !h) continue;
      const prefix = stop || /\b(my|your|our)\s+$/i.exec(lead);
      if (negated(lead.slice(0, prefix?.index ?? lead.length))) continue;
      const suffix = dead || /^\s+(?:from (?:giving|delivering) )?(check|mate|push|advance)\b/i.exec(tail);
      const effect = (stop && /push|advance/i.test(suffix?.[1] || '')) || /possible|legal|available/i.test(dead?.[2] || '') ? 'illegal'
        : /check|mate/i.test(suffix?.[1] || '') ? suffix[1].toLowerCase() : null;
      const who = /^(my|your|our)$/i.test(prefix?.[1]) ? owner(prefix[1], voss) : null;
      add((prefix?.[0] || '') + t.raw + (suffix?.[0] || ''), h, stopped(h, t.token, who, effect));
      continue;
    }
    if (t.numbered && !proposal && !conditional(lead)) {
      const n = /^(\d+)\.(\.\.)?/.exec(t.raw);
      h = history.find(m => m.num === +n[1] && m.color === (n[2] ? 'b' : 'w') && m.san === norm(t.token));
      if (h) cited.push(h);
    }
    const forced = FORCED.exec(tail), must = MUST.exec(lead);
    if ((forced || must) && (!written || h) && !negated(lead.slice(0, must?.index ?? lead.length))) {
      add((must?.[0] || '') + t.raw + (forced?.[0] || ''), h, forcedReply(h, t.token));
    }
  }
  // Same lost threshold as verify-engine. Compare the best available
  // defence with the played move, never the final score of the game.
  const loss = /\b(?:(each|both)(?: one| of them)? )?cost(?:s)? you the game(?: outright)?\b/i.exec(text);
  if (loss && !negated(text.slice(0, loss.index))) {
    for (const move of loss[1] && cited.length ? cited : [h]) {
      if (move?.bestCpHuman == null || move.playedCpHuman == null) continue;
      const turned = move.bestCpHuman > -300 && move.playedCpHuman <= -300;
      add(loss[0], move, result(turned, turned ? 'lost only after the move' : 'no transition to a lost position'));
    }
  }
  for (const m of text.matchAll(/\b(?:defended|answered|parried|stopped|neutralized)\b[^.;!?]{0,50}\bthreats?\b[^.;!?]{0,25}\bpl(?:y|ies)\s+((?:\d+(?:,\s*| and )?)+)/gi)) {
    for (const p of m[1].match(/\d+/g)) {
      const move = at(+p);
      add('threat at ply ' + p, move, stopped(move, move?.threat, voss));
    }
  }
  // An earlier citation can explain how we got here. An explicit return
  // to the present belongs to the current turn, not that earlier move.
  if (!written && /\b(?:so|but|and) now\b/i.test(text) && history.length) h = history.at(-1);
  pathChecks(text, history, h, voss, add, written ? subject?.ply : undefined);
  if (h?.fenAfter) {
    positionChecks(text, h, voss, add, history);
    balanceChecks(text, h, voss, add);
  }
  return checks;
}

// For a stated present balance, the board before a capture cannot
// substitute for the resulting board. Keep loose, unquantified claims
// with the general material verifier.
function balanceChecks(text, h, voss, add) {
  if (!voss) return;
  for (const m of text.matchAll(/\b(I'm|I am|you're|you are) (?:now |still )?(?:a|one) (?:whole|full) (?:minor )?piece (up|ahead|down|behind)(?: for (?:a|one) pawn)?\b/gi)) {
    if (/\b(?:if|when|once|unless)\b[^,;]*$/i.test(text.slice(0, m.index))) continue;
    const color = /^you/i.test(m[1]) ? other(voss) : voss;
    const ahead = /up|ahead/i.test(m[2]) ? color : other(color);
    const board = parseFen(h.fenAfter).board;
    const balance = pieces => board.reduce((n, p) => n + (p && pieces.includes(p.t) ? (p.c === ahead ? 1 : -1) : 0), 0);
    const pawns = balance('p');
    const ok = balance('nb') === 1 && !balance('r') && !balance('q') &&
      (/ for /i.test(m[0]) ? pawns === -1 : pawns >= 0);
    add(m[0], h, result(ok, ok ? 'piece and pawn counts after the move' : 'different material balance after the move'));
  }
}

function positionChecks(text, h, voss, add, history) {
  const to = h.uci?.slice(2, 4);
  if (!to || !/\b(?:knight|bishop|rook|queen|king|pawn|defender|guard|protector|doubly|triply|swap|trade|exchange)\b/i.test(text)) return;
  const board = new Chess(h.fenAfter);
  const from = h.uci.slice(0, 2);
  for (const m of text.matchAll(/\b(?:last|only) (?:guard|defender|protector) (?:of|on|for) ([a-h][1-8]) (?:is |was |now )*(?:gone|lost|removed)\b/gi)) {
    const color = board.get(m[1])?.color || board.turn();
    const before = new Chess(h.fenBefore).attackers(m[1], color);
    const after = board.attackers(m[1], color);
    add(m[0], h, result(before.length === 1 && !after.length, after.length ? 'still defended by ' + after.join(', ') : before.length === 1 ? 'last defender removed' : 'no sole defender before the move'));
  }
  for (const m of text.matchAll(/\b([a-h][1-8]) (?:is |now )*(doubly|triply) (?:covered|protected|defended|guarded)\b/gi)) {
    const n = board.attackers(m[1], board.get(m[1])?.color || h.color).length;
    add(m[0], h, result(n === (/doubly/i.test(m[2]) ? 2 : 3), n + ' defenders on the board'));
  }
  for (const m of text.matchAll(/\b(?:the|my|your) (queen|bishop|knight|rook|king|pawn) finally (?:props up|defends|covers|guards|protects) ([a-h][1-8])\b/gi)) {
    const added = board.get(to)?.type === types[m[1].toLowerCase()] && board.attackers(m[2], h.color).includes(to)
      && !new Chess(h.fenBefore).attackers(m[2], h.color).includes(from);
    add(m[0], h, result(added, added ? 'new defence by the moved piece' : 'no new defence by the moved piece'));
  }
  const piece = (sq, name, who) => {
    const p = board.get(sq);
    return p?.type === types[name.toLowerCase()] && (!who || p.color === who);
  };
  for (const m of text.matchAll(/\b(?:(my|your) )?(knight|bishop|queen|rook|king|pawn) on ([a-h][1-8]) (?:has |just |now )*(?:lost|ran out of|is out of) (?:all |its |his |her |the |safe )*(?:exits?|escapes?|retreats?|squares?|ways? out)\b/gi)) {
    const sq = m[3], p = board.get(sq);
    const fen = p && board.turn() !== p.color ? nullMoveFen(h.fenAfter) : h.fenAfter;
    if (!fen) continue;
    const escape = new Chess(fen).moves({ square: sq, verbose: true }).find(m => !losesMaterial(m));
    add(m[0], h, result(piece(sq, m[2], owner(m[1], voss)) && !escape, escape ? escape.san + ' is available' : 'no safe legal exit'));
  }
  // A single safe non-capturing retreat disproves a forced exchange.
  // Its absence does not prove the loss (there may be other defences).
  for (const m of text.matchAll(/\b(?:take|capture|swap) (?:it|that) or (?:you )?lose (?:the|your) (knight|bishop|queen|rook)\b/gi)) {
    const targets = board.findPiece({ type: types[m[1].toLowerCase()], color: board.turn() })
      .filter(sq => board.attackers(sq, h.color).includes(to));
    if (targets.length !== 1) continue;
    const escape = board.moves({ square: targets[0], verbose: true }).find(r => !r.captured && !losesMaterial(r));
    if (escape) add(m[0], h, result(false, escape.san + ' escapes without taking'));
  }
  // A clear ray today does not establish continuous pressure. Walk back
  // only as far as the last arrival of this piece on the named square.
  for (const m of text.matchAll(/\b(my|your) ([a-h][1-8]) (bishop|rook|queen|knight) (?:has been |was )?(?:staring (?:down the (?:long )?diagonal )?at|watching|attacking|covering) ([a-h][1-8]) (?:all along|the whole time|throughout)\b/gi)) {
    const sq = m[2], color = owner(m[1], voss);
    let holds = piece(sq, m[3], color) && history.includes(h);
    for (let i = history.indexOf(h); holds && i >= 0; i--) {
      const step = history[i];
      holds = step.fenAfter && new Chess(step.fenAfter).attackers(m[4], board.get(sq).color).includes(sq);
      if (step.uci?.slice(2, 4) === sq) break;
      if (i === 0 && holds) holds = step.fenBefore && new Chess(step.fenBefore).attackers(m[4], board.get(sq).color).includes(sq);
    }
    add(m[0], h, result(!!holds, holds ? 'continuous attack since arrival' : 'attack not continuous'));
  }
  for (const m of text.matchAll(/\b(corner|square|[a-h][1-8]) (?:that )?(my|your) ([a-h][1-8]) (bishop|rook|knight|pawn|queen|king) (?:already |still |now )*(?:watches|covers|attacks|controls|guards|eyes)\b/gi)) {
    const target = /corner|square/i.test(m[1]) ? to : m[1];
    const corner = !/corner/i.test(m[1]) || /^[ah][18]$/.test(to);
    const from = m[3];
    const hits = corner && piece(from, m[4], owner(m[2], voss)) && board.attackers(target, board.get(from).color).includes(from);
    add(m[0], h, result(hits, hits ? 'attack on the destination' : 'piece does not attack ' + target));
  }
  for (const m of text.matchAll(/\b(rook|bishop|knight|queen) (?:to|on) (?:the )?([a-h]-file|[a-h][1-8]),? (?:now )?(?:staring (?:down|at)|eyeing|watching|attacking|targeting) (my|your) (rook|bishop|knight|queen|king|pawn) on ([a-h][1-8])\b/gi)) {
    const location = m[2].endsWith('-file') ? to[0] === m[2][0] : to === m[2];
    const hits = location && piece(to, m[1], h.color) && piece(m[5], m[4], owner(m[3], voss)) && board.attackers(m[5], h.color).includes(to);
    add(m[0], h, result(hits, hits ? 'open attack from the moved piece' : 'no attack from ' + to));
  }
  for (const m of text.matchAll(/\b(?:offer(?:s|ed|ing)? (?:to |a )?(?:trade|swap|exchange) (?:with|for) (my|your|the) (bishop|knight|rook|queen|pawn) on ([a-h][1-8]))|^(?:you (?:can|may|could) (?:now )?)?(?:swap|trade|exchange) (?:it|them|off)\b/gi)) {
    if (negated(text.slice(0, m.index))) continue;
    const exchange = board.moves({ verbose: true }).some(r => r.to === to && r.captured &&
      (m[3] ? r.from === m[3] && piece(r.from, m[2], m[1] === 'the' ? null : owner(m[1], voss)) : r.piece === r.captured) &&
      new Chess(r.after).moves({ verbose: true }).some(back => back.to === to && back.captured));
    add(m[0], h, result(exchange, exchange ? 'legal capture and recapture on ' + to : 'no legal exchange on ' + to));
  }
}
