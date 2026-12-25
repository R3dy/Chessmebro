import { narrowInterval, narrowThen } from './verify-sequence.js';
import { nullMoveFen } from './chess/board.js';
import { nameAfterCut } from './verify-position.js';
import { namesEngineRank, parryDetail, rankPly, repeatedParries } from './verify-choices.js';
import { narrowTarget, phraseStreak, questionAlternative, withResults } from './verify-comparisons.js';
// Fact-checking of generated speech: every move token must be legal somewhere relevant,
// appear in a verified line, or exist in the game history (with the right move number),
// every stated material balance must match the board (see verifyMaterial below), and every stated
// attack, defence or check must hold on the board (see verifyRelations below).
import { Chess } from 'chess.js';
import { extractSanTokens } from './chess/motifs.js';
import { boardOf, attacksSquare } from './verify-board.js';
import { threatToken, reviewSubject, retainedTurn, moveReferences, INVALID_PROPOSAL, REPLY_LIMIT } from './verify-consequences.js';
import { linkedTurn, verifyClaims, currentClauses } from './verify-claims.js';
import { recordedRank, verifyEngineClaims } from './verify-engine.js';
import { callbackTallies, verifyCallbacks, REF_RE, resolveRef } from './verify-callbacks.js';
import { pastMoves } from './verify-past-moves.js';
import { familyChecks, alternativeMove, mentionsGainMove } from './verify-families.js';
import { NW, OW, numOf } from './numwords.js';

const norm = (s) => (s || '').replace(/[+#!?]/g, '');

// Is a piece of the SAN letter's kind (either colour, or `color`) on the token's square, e.g. "Bc3"?
function standsOn(fen, token, color = null) {
  const p = boardOf(fen)[token.slice(1)];
  return !!p && p.type === token[0].toLowerCase() && (!color || p.color === color);
}

// The game so far, one entry per move. `uci` lets history claims about a piece ("it has not moved since move one")
// be checked against where pieces actually went.
export function buildHistory(rec) {
  // Lite turn requests keep aiThreats, but omit older aiThreatBefore copies.
  const threats = new Map((rec.aiThreats || []).filter(t => !t.check).map(t => [t.ply + 1, t.san]));
  const worries = new Map((rec.decisions || []).map(d => [d.ply + 1, d.intent?.predictions?.worry?.map(p => norm(p.move))]));
  const grades = new Map((rec.humanMoves || []).map(a => [a.ply, a]));
  return rec.moves.map((m) => ({ fenBefore: m.fenBefore, fenAfter: m.fenAfter, realThreat: grades.get(m.ply)?.aiThreatBefore?.real,
    bestReply: grades.get(m.ply)?.aiReply?.san, threat: grades.get(m.ply)?.aiThreatBefore?.san || threats.get(m.ply),
    onlyMoveGap: grades.get(m.ply)?.onlyMoveGap, tags: grades.get(m.ply)?.tags, ...(grades.get(m.ply)?.tagsUnknown && { tagsUnknown: true }),
    worries: worries.get(m.ply), bestCpHuman: grades.get(m.ply)?.bestCpHuman, playedCpHuman: grades.get(m.ply)?.playedCpHuman,
    // Keep an explicit check suffix for replay even though token matching ignores it.
    at: m.at, recordedSan: m.san, label: m.label, san: norm(m.san), num: Number(m.label.match(/^(\d+)/)[1]), color: m.color, uci: m.uci || null,
    ply: m.ply ?? null, captured: capturedBy(m) }));
}
// The piece type a recorded move captured ('p', 'n', ...), or null; read from the position before it.
function capturedBy(m) {
  if (!m.fenBefore || !m.uci || !/x/.test(m.san || '')) return null;
  const to = m.uci.slice(2, 4);
  const p = boardOf(m.fenBefore)[to];
  return p ? p.type : 'p'; // an empty target square on a capture is en passant
}

// past: moves actually played in earlier games ({ labels, sans } sets, from playedRefs) plus the evidence text.
// "B3, a quiet luft", "Fxg3, the move I was dreading": a pawn move written with a capital at the start of a sentence.
// A capital that is no piece letter (A, C-H), or B before a bare rank ("B3" is no bishop move), is read as the pawn
// move. The text is lower-cased there (same length, so spans still match) and the token is checked as a move.
const CAP_PAWN_RE = /(?<![\w.\-])(?:[AC-H](?=x[a-h][1-8])|[A-H](?=[1-8](?:=[QRBN])?[+#!?]*(?![\w\-])))/g;
export function lowerPawnMoves(text) {
  const at = new Set();
  const out = String(text).replace(CAP_PAWN_RE, (c, i) => { at.add(i); return c.toLowerCase(); });
  return { text: out, at };
}
// "my Ne6", "your Qb3": a move named with an owner must be one that side can play (or played, or stands as)
const OWNED_RE = /\b(my|our|your)\s+(?:own\s+)?$/i;
function ownerOf(text, at, voss) {
  if (!voss) return null;
  const m = OWNED_RE.exec(text.slice(Math.max(0, at - 12), at));
  return !m ? null : /your/i.test(m[1]) ? (voss === 'w' ? 'b' : 'w') : voss;
}

// An answer can discuss alternatives at the last decision, even several
// plies later. Only the actual last move supplies a before/after pair.
export function answerBoards(current, lastMove, decision) {
  return {
    fens: [lastMove?.fenBefore, current].filter(Boolean),
    moveFens: [decision?.fenBefore, current].filter(Boolean),
    answer: { current, decision: decision?.fenBefore, last: lastMove?.label },
  };
}

const reviewMoves = Symbol('review moves');

export function verifyText(text0, { [reviewMoves]: shared, readResults, replay, previous = '', priorPly = rankPly(previous), review = false, reviewTurn, reviewLinks, fens = [], moveFens = fens, answer = null, lines = [], history = [], past = null, voss = null, engine = null }) {
  const { text, at: capAt } = lowerPawnMoves(text0);
  const baseline = review && previous && reviewTurn === undefined
    ? retainedTurn(currentClauses(previous, past), history, undefined, voss) : reviewTurn;
  const subject = review ? reviewSubject(currentClauses(text, past), history, baseline, voss) : undefined;
  if (subject?.fenBefore && subject?.fenAfter) moveFens = [subject.fenBefore, subject.fenAfter];
  const legal = new Set(), threat = new Set();
  // Keep the actual moves by exact FEN. Sibling route predicates can
  // share that enumeration, never a union of legal or threat moves.
  const optionsByFen = new Map();
  const legalOptions = (fen, board) => {
    if (!optionsByFen.has(fen)) {
      let moves = shared?.get(fen);
      if (!moves) {
        moves = board.moves({ verbose: true });
        if (shared) {
          // Only immutable move facts cross a sentence boundary. Keep the
          // full FEN, including turn, castling rights and en passant.
          moves = Object.freeze(moves.map(({ san, from, to, color, piece }) =>
            Object.freeze({ san, from, to, color, piece })));
          shared.set(fen, moves);
        }
      }
      optionsByFen.set(fen, moves);
    }
    return optionsByFen.get(fen);
  };
  const legalBy = { w: new Set(), b: new Set() }; // moves each side can play in some context position
  for (const f of moveFens) {
    try { const c = new Chess(f); for (const m of legalOptions(f, c)) { legal.add(norm(m.san)); legalBy[m.color].add(norm(m.san)); } } catch {}
    // a move of the side not to move: a threat that was on ("you dodged my dxc3", "Rg2+ is off the table")
    try { const p = f.split(' '); p[1] = p[1] === 'w' ? 'b' : 'w'; p[3] = '-'; const flipped = p.join(' '); for (const m of legalOptions(flipped, new Chess(flipped))) { threat.add(norm(m.san)); legalBy[m.color].add(norm(m.san)); } } catch {}
  }
  const inLines = new Set(lines.flat().map(norm));
  // who plays each line move, where the line replays from a context position
  const lineBy = { w: new Set(), b: new Set() };
  for (const f of moveFens) for (const line of lines) {
    if (!line?.length) continue;
    try { const c = new Chess(f); for (const san of line) { const mv = c.move(san); lineBy[mv.color].add(norm(mv.san)); } } catch {}
  }
  const branches = answer ? answerVariations(text, answer, voss, history, past?.callbacks) : [];
  const steps = new Map(branches.flatMap(b => b.steps.map(step => [step.index, step])));
  const hist = new Set(history.map((h) => h.san));
  const checked = [], bad = [];
  const extracted = extractSanTokens(text);
  const excluded = past?.callbacks && questionAlternative(text);
  const tokens = excluded ? extracted.filter(t => t.index + t.token.length !== excluded.end) : extracted;
  const tallies = callbackTallies(text, past?.callbacks, history, replay);
  const { scoped, priorBoards, present, priorRanks = [], scopedPlays = [] } = pastMoves(text, tokens, past?.callbacks, history, tallies.moves, replay?.game);
  const unsupported = [];
  // A live option's rank or exclusivity must not be reinterpreted as
  // a verdict on the last recorded turn or on the preceding SAN.
  // Preserve offsets for all independent claims.
  let remaining = text;
  // A contrast can retain a prior game's explicitly dated move. Do
  // not grade that same occurrence again against the live score.
  for (const [a, b] of scopedPlays) remaining = remaining.slice(0, a) + ' '.repeat(b - a) + remaining.slice(b);
  // An earlier rank needs that turn's own grade. Neither the current
  // engine context nor a review link can supply it.
  for (const { token, span, annotation, grades, game } of priorRanks) {
    const [a, b] = span;
    remaining = remaining.slice(0, a) + ' '.repeat(b - a) + remaining.slice(b);
    // A denial needs the same positive evidence of a consistent ranking.
    const denied = /\b(?:not|never|wasn['’]t)\b/i.test(token);
    const exact = /\b(?:top|first choice)\b/i.test(token);
    const [grade] = grades;
    const rank = recordedRank(grade, exact);
    const ok = !!rank && rank.matches !== denied && grades.slice(1).every(g => {
      const other = recordedRank(g, exact);
      return other?.leader === rank.leader && other.matches === rank.matches;
    });
    checked.push({ token, span, annotation, kind: 'which game', ok, via: ok ? `recorded grade in game ${game}, ply ${grade.ply}` : null });
    if (!ok) bad.push(token);
  }
  const rankedEnds = new Set();
  for (const { end, predicate } of present.values()) {
    if (predicate?.preference && !predicate.rank && namesEngineRank(text.slice(end, end + predicate.length))) {
      rankedEnds.add(end);
      continue;
    }
    if (predicate?.exclusive || predicate?.preference) {
      remaining = remaining.slice(0, end) + ' '.repeat(predicate.length) + remaining.slice(end + predicate.length);
    }
  }
  const nominations = [];
  const more = verifyClaims(remaining, { nominations, priorBoards, scoped, present, previous, fens, lines, history, past, voss, engine, review, subject: baseline, links: reviewLinks });
  // A named free capture has one board, actor and date for both the
  // move receipt and the material check. Other move tokens stay independent.
  const offers = new Map();
  // The current score and material count do not describe a dated
  // assessment. Mask only its verified span, leaving other offsets intact.
  let familyText = text;
  for (const c of more.checked) {
    if (!c.datedEvaluation || !c.ok) continue;
    const [a, b] = c.span;
    const gap = ' '.repeat(b - a);
    familyText = familyText.slice(0, a) + gap + familyText.slice(b);
    remaining = remaining.slice(0, a) + gap + remaining.slice(b);
  }
  const fam = familyChecks(familyText, { fens, lines, history, past, voss, engine, subject: reviewTurn ?? subject, links: reviewLinks,
    offers, nominations, previous, current: mentionsGainMove(text) ? currentClauses(text, past) : text });
  const detail = parryDetail(remaining, history, voss, reviewLinks, priorPly);
  const parries = repeatedParries(remaining, history, voss, review, reviewLinks, detail);
  if (parries) {
    checked.push(parries);
    if (parries.ok && detail?.evaluation) checked.push(detail.evaluation);
    if (!parries.ok) bad.push(parries.token);
  }
  const callbacks = verifyCallbacks(text, {
    link: review && reviewLinks?.length ? linkedTurn(reviewLinks, history, past?.callbacks?.current) ?? null : undefined,
    tallies, scoped, present, review, readResults, replay, previous, history, past, voss, fens });
  const continuations = new Map(), replacements = new Set();
  let anchor = null; // the last numbered move this sentence took from an earlier game ("your 8.Nd5 ... cxd5")
  for (const t of tokens) {
    const san = norm(t.token);
    const tokenStart = t.index + t.token.length - t.raw.length;
    // A real move may still be the wrong answer. Its scoped
    // check already verifies the SAN, turn and actor for this occurrence.
    if (callbacks.some(c => (c.kind === 'opening' || c.kind === 'move') &&
        c.span?.[0] === tokenStart && c.token === t.raw)) continue;
    // A scoped proposal that fails on its selected board cannot earn
    // an independent live receipt for the same occurrence.
    if (more.checked.some(c => (c.why === REPLY_LIMIT || c.why === INVALID_PROPOSAL) &&
        c.span[0] === tokenStart && c.token === t.raw)) continue;
    const earlier = scoped.get(tokenStart);
    // A plan for a later turn cannot be illustrated from the board
    // before the move just made. Leave it unverified until a reply exists.
    const planLead = text.slice(0, t.index);
    const plan = /\bnext up,?\s*$|\bnext (?:I'd|I’d|I would|I want|I plan)\b[^;!?]*$|\b(?:plan|job)\b[^;!?]*:\s*(?:[KQRBN][a-h][1-8],?\s*)*$|\b(?:my |the )?plan is\b[^;!?]*\bwith\s*\.{0,3}$/i.test(planLead);
    const shelved = /^\s+(?:just )?(?:got |was |is )?(?:shelved|postponed|on hold)\b/i.test(text.slice(t.index + t.token.length));
    if (!earlier && !t.numbered && voss && !t.bareSquare && (shelved || plan && history.at(-1)?.color === voss)) {
      unsupported.push({ text: t.raw, kind: 'future plan' });
      continue;
    }
    if (earlier) {
      if (earlier.record) checked.push({ ...earlier, ok: true, via: 'earlier game record', kind: 'which game' });
      // Legacy contexts can lack callback facts. Keep the played-score
      // guard, but never use current legality as a substitute.
      else if (!past?.callbacks && past?.games?.length) {
        const label = norm(t.raw).replace(/\s/g, '');
        const ok = t.numbered ? past.labels.has(label) : past.sans.has(san) && (!anchor || followsIn(past.games, anchor, san));
        if (t.numbered) anchor = label;
        if (!ok || past.games.length === 1) checked.push({ ...earlier, ok, via: ok ? 'earlier game record' : null });
        else unsupported.push({ text: t.raw, span: earlier.span, kind: 'earlier move' });
        if (!ok) bad.push(t.raw);
      } else if (earlier.contradiction) {
        // Prefer the failure that also names the conflicting date.
        if (callbacks.some(c => !c.ok && c.kind === 'which game' && c.span &&
            (c.span[0] === tokenStart && c.token.startsWith(t.raw + ' … ') ||
             c.span[1] === earlier.span[1] && c.token.endsWith(' … ' + t.raw)))) continue;
        if (more.checked.some(c => !c.ok && c.span?.[0] === tokenStart && c.token === t.raw)) continue;
        checked.push({ token: t.raw, span: earlier.span, ...(earlier.annotation && { annotation: earlier.annotation }), ok: false, via: null, kind: 'which game' });
        bad.push(t.raw);
      } else unsupported.push({ text: t.raw, span: earlier.span, kind: 'earlier move' });
      continue;
    }
    const live = present.get(tokenStart);
    if (live?.qualifier) continue;
    if (live?.invalidPlay) {
      checked.push({ token: t.raw, span: [tokenStart, t.index + t.token.length], ok: false, via: null, annotation: live.invalidPlay });
      bad.push(t.raw);
      continue;
    }
    // The named capture and subsequent occupants belong to the proposal.
    // Its dated receipt already covers this occurrence, even in a review
    // where the final position or move history does not contain it.
    if (more.checked.some(c => c.proposedToken === t.raw && c.span[0] <= tokenStart &&
        c.span[1] >= tokenStart + t.raw.length)) continue;
    const predicted = more.checked.some(c => c.prediction === t.raw);
    const span = scoped.size || live || predicted ? { span: [tokenStart, t.index + t.token.length] } : {};
    const step = steps.get(t.index);
    if (step) {
      const ok = !!step.origin;
      const end = t.index + t.token.length;
      checked.push({ token: t.raw, span: [end - t.raw.length, end], origin: step.origin, ok, via: ok ? 'legal' : null });
      if (!ok) bad.push(t.raw);
      continue;
    }
    const offer = offers.get(t.index);
    const predicate = live?.predicate;
    const rank = predicate?.rank;
    if (predicate?.preference && !rank) {
      const end = live.end + predicate.length;
      const from = live.end + (predicate.offset || 0);
      const start = predicate.recommendation ? from + text.slice(from, end).search(/\S/) : tokenStart;
      if (!rankedEnds.has(live.end)) unsupported.push({ text: text.slice(start, end), span: [start, end], kind: 'move preference' });
      if (!predicate.recommendation) continue;
    }
    const qualified = predicate?.actors?.length || predicate?.plies?.length || predicate?.turns?.length;
    if (offer && !rank && !qualified && !predicate?.destinationPiece && !predicate?.exclusive && !predicate?.denied &&
        live?.replyTo == null && !live?.alternative && !live?.replacement) {
      const end = t.index + t.token.length;
      const before = offer.beforeSpan != null && checked.at(-1)?.span?.[0] === offer.beforeSpan;
      checked.splice(before ? -1 : checked.length, 0, { token: t.raw, span: [end - t.raw.length, end], ok: !!offer.move,
        ...(offer.origin || live?.legalHere && offer.move ? { origin: offer.origin ?? offer.move.before } : {}),
        ...(offer.move ? { via: offer.recorded ? 'history' : 'legal' } : { via: null, why: offer.why }) });
      if (!offer.move) bad.push(t.raw);
      else if (live?.hasReply) continuations.set(tokenStart, { fen: offer.move.after, label: offer.move.san });
      continue;
    }
    if (live?.legalHere) {
      // A conditional occupancy claim already checked this exact move
      // and actor on the field's board. Keep separate qualifications.
      if (!predicate && !live.hasReply && live.replyTo == null &&
          more.checked.some(c => c.kind === 'consequence' && c.via === 'legal' && c.origin && c.span?.[0] === tokenStart && c.token === t.raw)) continue;
      const parent = continuations.get(live.replyTo);
      const origin = live.replyTo == null ? moveFens.at(-1) : parent?.fen;
      for (const predicate of live.predicates || [live.predicate]) {
        const denied = !rank && predicate?.denied;
        const destinationPiece = predicate?.destinationPiece;
        const origins = predicate?.origins || [];
        const source = origins.length === 1 ? origins[0] : undefined;
        let legal, board, label, legalCount, routes, conflict;
        const matchesActor = actor => {
          if (!actor) return true;
          if (/^(white|black)$/i.test(actor)) return actor[0].toLowerCase() === board.turn();
          return voss ? /^(I|my|me)$/i.test(actor) === (voss === board.turn()) : undefined;
        };
        try {
          board = origin && new Chess(origin);
          const recorded = subject?.fenAfter || history.at(-1)?.fenAfter;
          if (board && (parent || !recorded || recorded === origin) && !predicate?.dated) {
            const actors = [live.actor, ...(predicate?.actors || [])].map(matchesActor);
            label = board.moveNumber() + (board.turn() === 'w' ? '.' : '...');
            // A wrong actor or turn contradicts a positive proposal. It
            // cannot prove a denial on a different player's turn.
            if (actors.includes(false)) conflict = 'wrong mover';
            else if (predicate?.plies?.some(n => n !== 2 * board.moveNumber() - Number(board.turn() === 'w')) ||
                predicate?.viaTurn && predicate.viaTurn !== label || predicate?.turns?.some(n => n !== board.moveNumber()) ||
                t.numbered && t.raw.replace(/\s/g, '') !== label + t.token) conflict = 'wrong turn';
            const resolved = !predicate?.unresolved && origins.every(sq => {
              const piece = board.get(sq);
              return piece?.type === PIECE_TYPE[destinationPiece] && piece.color === board.turn();
            });
            if (!conflict && resolved && !actors.includes(undefined)) {
              if (destinationPiece) {
                // A named route must reach the destination. Explicit
                // pawn pushes must also match SAN, excluding captures.
                routes = legalOptions(origin, board)
                  .filter(m => m.to === t.token && m.piece === PIECE_TYPE[destinationPiece] &&
                    (!predicate.viaSan || m.san === predicate.viaSan || norm(m.san) === predicate.viaSan) &&
                    (!predicate.pawnRoute || norm(m.san) === t.token) && (!origins.length || origins.includes(m.from)))
                  .map(({ san, from }) => ({ san, from }));
                legal = routes.length > 0;
              } else {
                const options = optionsByFen.get(origin)?.map(m => m.san) ?? board.moves();
                legalCount = options.length;
                legal = options.some(m => m === t.token || norm(m) === t.token);
              }
            }
          }
        } catch {}
        const after = parent && { after: parent.label };
        const end = live.end + (predicate?.length || 0);
        const token = text.slice(live.end + (predicate?.offset || 0), end).trimStart();
        const qualification = token && !predicate.recommendation && { annotation: { token, span: [end - token.length, end] } };
        if (legal == null && (denied || predicate?.exclusive || destinationPiece && !conflict)) {
          unsupported.push({ text: text.slice(tokenStart, end), span: [tokenStart, end], kind: 'move legality' });
          continue;
        }
        const ok = predicate?.exclusive ? legal && (denied ? legalCount > 1 : legalCount === 1)
          : denied ? !legal : !!legal;
        if (rank) {
          // The option belongs to this exact live position. A missing
          // grade fails the nomination, without erasing legal SAN or
          // using a grade for an adjacent move in the same sentence.
          const event = subject ?? history.at(-1);
          const linked = !reviewLinks?.length || reviewLinks.some(l => l.ply === event?.ply);
          const turn = event?.ply != null && event.fenAfter === origin && linked ? event.ply + 1 : undefined;
          const agrees = c => c.kind === 'mover' ? matchesActor(c.value)
            : c.value === (c.kind === 'ply' ? turn : board?.moveNumber());
          const option = { ...span, token: t.raw, kind: 'consequence', ply: turn, ok,
            ...(ok ? { origin, via: 'legal' } : { why: conflict || 'illegal option' }) };
          if (rank.personal) {
            // Opinion changes the quality judgment only. Preserve each
            // factual qualifier separately, even for a negated opinion.
            checked.push(option);
            let start = live.end;
            const leaveOpinion = end => {
              const part = text.slice(start, end).replace(/^[,\s]+|[,\s]+$/g, '');
              if (!part || /^and$/i.test(part)) return;
              const at = text.indexOf(part, start);
              unsupported.push({ text: part, span: [at, at + part.length], kind: 'move preference' });
            };
            for (const c of rank.constraints) {
              leaveOpinion(c.span[0]);
              start = c.span[1];
              const valid = !!turn && !!board && !!agrees(c);
              checked.push({ token: c.token, span: c.span, kind: 'consequence', ply: turn, ok: valid,
                ...(valid ? { via: 'after ' + event.label } : { why: 'wrong or unconfirmed ' + c.kind }) });
              if (!valid) bad.push(c.token);
            }
            leaveOpinion(end);
            if (!ok) bad.push(t.raw);
            continue;
          }
          const mismatch = board && rank.constraints.find(c => !agrees(c));
          let rankConflict = mismatch && 'wrong ' + mismatch.kind + ' for rank';
          const grades = turn && engine?.positions?.filter(p => p?.fen === origin && p.top?.[0]);
          const top = grades?.[0]?.top[0];
          if (top && grades.some(p => norm(p.top[0]) !== norm(top))) rankConflict = 'conflicting first choices';
          const known = !rankConflict && ok && top && legalOptions(origin, board).some(m => m.san === top || norm(m.san) === top);
          const matches = !!known && (norm(top) === san) !== rank.denied;
          const detail = known ? 'after ' + event.label + ', recorded first choice ' + top
            : rankConflict || 'no legal option and recorded first choice at this turn';
          checked.unshift(option);
          checked.push({ token: rank.token, span: rank.span, kind: 'consequence', ply: turn, ok: matches,
            ...(matches ? { via: detail } : { why: detail }) });
          if (!matches) bad.push(rank.token);
        } else if (destinationPiece) {
          checked.push({ ...span, ...after, ...qualification, token: t.raw, kind: 'legality',
            destinationPiece, ...(source && { source }), ...(origins.length > 1 && { origins }), routes, checkedFrom: origin,
            ...(conflict ? { why: conflict } : { legal }), ok, via: ok ? 'legal destinations' : null });
        } else if (predicate?.exclusive) {
          checked.push({ ...span, ...after, ...qualification, token: t.raw, kind: 'legality', legalCount,
            legal, checkedFrom: origin, ok, via: ok ? 'legal move count' : null });
        } else if (denied) {
          checked.push({ ...span, ...after, ...qualification, token: t.raw, kind: 'legality', deniedFrom: origin, ok,
            ...(ok ? { via: 'not legal on this turn' } : { via: null, why: 'legal on this turn' }) });
        } else {
          if (ok && live.hasReply) {
            const move = board.move(t.token);
            continuations.set(tokenStart, { fen: board.fen(), label: label + move.san });
          }
          checked.push({ ...span, ...after, ...qualification, token: t.raw, ok, via: ok ? 'legal' : null,
            ...(ok ? { origin } : { checkedFrom: origin, ...(conflict && { why: conflict }) }) });
        }
        if (!ok) bad.push(t.raw);
      }
      continue;
    }
    if (more.checked.some(c => c.origin && c.span?.[0] === t.index + t.token.length - t.raw.length && c.token === t.raw)) continue;
    if (t.numbered) {
      const m = t.raw.match(/^(\d+)\.(\.\.)?/);
      const num = Number(m[1]), color = m[2] ? 'b' : 'w';
      const inHist = history.some((h) => h.num === num && h.color === color && h.san === san);
      // An explicitly current proposal is scoped to the named turn.
      // Its replacement, if any, is the move that must appear in the score.
      if (live?.replacement) {
        const ok = replacements.has(live.proposal);
        checked.push({ ...span, token: t.raw, ok, via: ok ? 'history' : null });
        if (!ok) bad.push(t.raw);
        continue;
      }
      if (live?.alternative) {
        const turn = history.find(h => h.num === num && h.color === color);
        const linked = !reviewLinks?.length || reviewLinks.some(r => r.ply === turn?.ply);
        const actor = !live.actor || (voss && /^you$/i.test(live.actor) === (color !== voss));
        const named = live.replaces?.replace(/\s/g, '');
        const matches = !named || named === turn?.label || named === norm(turn?.label);
        const ok = !!(turn?.fenBefore && (!offer || offer.move?.before === turn.fenBefore) && turn.san !== san && linked && actor && matches &&
          alternativeMove(text, t, { history, engine, source: turn.fenBefore }));
        if (ok && live.replaces) replacements.add(tokenStart);
        checked.push({ ...span, token: t.raw, ok, via: ok ? 'alternative at that move (legal there, not losing)' : null,
          ...(ok && { origin: turn.fenBefore, insteadOf: turn.label }) });
        if (!ok) bad.push(t.raw);
        continue;
      }
      // A proposed reply can be legal on the named turn even when a
      // different move was played. Keep actual history as separate evidence.
      const start = t.index + t.token.length - t.raw.length;
      if (more.checked.some(c => (!inHist || c.via === 'history') && c.kind === 'consequence' && c.span?.[0] === start && c.token === t.raw)) continue;
      // The callback pass resolved the date, so an earlier score or
      // engine line cannot fill a gap in the explicitly current record.
      const current = callbacks.find(c => c.kind === 'current move' && c.span[0] === start);
      if (current) {
        checked.push(current);
        if (!current.ok) bad.push(current.token);
        continue;
      }
      // numbered references may also point into a verified future line (e.g. "after 15.Nd5 Qxd5")
      const inLine = inLines.has(san);
      const inPast = !live && !!past?.labels?.has(`${num}${color === 'b' ? '...' : '.'}${san}`);
      // "when 8.Nxd6+ was winning": a move not played at that number, named as the alternative (#83)
      const alt = !inHist && !inLine && !inPast && alternativeMove(text, t, { history, past, engine });
      const ok = inHist || inLine || inPast || !!alt;
      anchor = !inHist && !inLine && inPast ? `${num}${color === 'b' ? '...' : '.'}${san}` : null;
      checked.push({ ...span, token: t.raw, ok, via: inHist ? 'history' : inLine ? 'line' : inPast ? 'earlier game record' : alt ? 'alternative at that move (legal there, not losing)' : null });
      if (!ok) bad.push(t.raw);
      continue;
    }
    // A scoped reply already checked this SAN against its own turn,
    // including the speaker and check suffix. The review's final board
    // cannot provide additional evidence for it.
    if (more.checked.some(c => c.kind === 'consequence' && c.span?.[0] === t.index && c.token === t.raw)) continue;
    if (more.checked.some(c => c.kind === 'consequence' && c.span && c.span[0] <= t.index &&
        c.span[1] >= t.index + t.token.length && /\bcan play \S+ (?:right )?now$/i.test(c.token))) continue;
    if (t.bareSquare && !capAt.has(t.index)) continue; // "the f7 square" is not a move claim ("B3, a quiet move" is)
    const shown = capAt.has(t.index) ? text0.slice(t.index, t.index + t.token.length) : t.token;
    // a bare move named after a numbered move of an earlier game is read as what followed it there: it must have been
    // played within the next two plies of a game that has that move ("8.Nd5 ... take it with cxd5" when 8...a5 was
    // played and cxd5 only came at move 14 does not verify)
    // A list of home squares before a comparison is a placement on
    // this board. An identically spelled move in a prior score cannot
    // supply that location.
    const atHome = !t.numbered && /^[KQRBN][a-h][18]$/.test(t.token) &&
      /^(?:,? (?:and )?[KQRBN][a-h][18])* (?:still )?(?:sit|remain|stand) at home\b/.test(text.slice(t.index + t.token.length));
    const inPast = !atHome && !live && !!past?.sans?.has(san) && (!anchor || followsIn(past.games, anchor, san));
    const own = ownerOf(text, t.index, voss);
    if (own) {
      // "my Ne6 idea": that side can play it, it is in a line on that side's turn, that side played it here, or that
      // side's piece stands there; a move only the other side can make does not count (#69)
      const ownLegal = legalBy[own].has(san);
      const ownLine = lineBy[own].has(san) || (inLines.has(san) && !lineBy.w.has(san) && !lineBy.b.has(san));
      const ownHist = history.some((h) => h.san === san && h.color === own);
      const ownHere = /^[KQRBN][a-h][1-8]$/.test(t.token) && moveFens.some((f) => standsOn(f, t.token, own));
      const ok = ownLegal || ownLine || ownHist || inPast || ownHere;
      checked.push({ ...span, token: shown, ok, via: ownLegal ? 'legal' : ownLine ? 'line' : ownHist ? 'history' : inPast ? 'earlier game record' : ownHere ? 'piece stands there' : null, ...(ok ? {} : { why: `not a move of ${own === voss ? 'Voss' : "the player"}'s side` }) });
      if (!ok) bad.push(shown);
      continue;
    }
    // "now Bc3 is eyeing f6": a piece letter and square naming where that piece already stands is a location
    const here = !legal.has(san) && /^[KQRBN][a-h][1-8]$/.test(t.token) && moveFens.some((f) => standsOn(f, t.token));
    // A recalled mating threat belongs immediately before the named
    // defence. Replay both sides of that defence on its own boards.
    const recall = /^ mate (?:lined up|threatened)[^.;!?]*?with (\d+\.(?:\.\.)?[a-zA-Z0-9=+#-]+)/i.exec(text.slice(t.index + t.token.length));
    if (recall) {
      const defence = history.find(h => norm(h.label) === norm(recall[1]));
      const fen = defence?.fenBefore && nullMoveFen(defence.fenBefore);
      const mates = f => legalOptions(f, new Chess(f)).some(m => m.color === voss && norm(m.san) === san && m.san.endsWith('#'));
      const ok = !!(fen && defence.fenAfter && mates(fen) && !mates(defence.fenAfter));
      checked.push({ ...span, token: shown, ok, via: ok ? 'mate prevented by ' + defence.label : null });
      if (!ok) bad.push(shown);
      continue;
    }
    const isThreat = !legal.has(san) && threat.has(san) && threatToken(text, t);
    const ok = legal.has(san) || inLines.has(san) || hist.has(san) || inPast || here || isThreat;
    checked.push({ ...span, token: shown, ok, via: legal.has(san) ? 'legal' : inLines.has(san) ? 'line' : hist.has(san) ? 'history' : inPast ? 'earlier game record' : here ? 'piece stands there' : isThreat ? 'threat (legal for the side not to move)' : null });
    if (!ok) bad.push(shown);
  }
  const captures = more.checked.filter(c => c.outcomes);
  const mat = verifyMaterial(text, { fens, lines, voss, answer, branches, history, captures });
  for (const c of captures) delete c.outcomes;
  checked.push(...mat.checked); bad.push(...mat.bad);
  // Resolve a coordinated subject once. Reading the second piece in
  // isolation would discard its owner and could bind it to a later move.
  let relations = text;
  for (const c of more.checked) {
    // An explicit attack from a named square has already been resolved
    // on its dated board. Do not test that span again on the live board.
    if (!c.coordinated && !(c.kind === 'consequence' && /\battacks [a-h][1-8] from [a-h][1-8]$/i.test(c.token))) continue;
    const [a, b] = c.span;
    relations = relations.slice(0, a) + ' '.repeat(b - a) + relations.slice(b);
    delete c.coordinated;
  }
  const rel = verifyRelations(relations, { fens: moveFens, lines, voss });
  checked.push(...rel.checked); bad.push(...rel.bad);
  // Occupancy can replay the very same two moves as the move verifier.
  // Keep the move verifier's reply context, counting each legal step once.
  // A failed reply or subsequent branch can leave no two-step
  // variation on the square, even after both moves were checked.
  const replayedReply = more.checked.some(c => c.variation?.moves?.length === 2 ||
    c.why === INVALID_PROPOSAL || (c.via ?? c.why) === 'current square occupancy') ||
    more.checked.filter(c => c.kind === 'consequence' && c.via === 'legal' && c.origin).length > 1;
  const repeatedStep = c => replayedReply && c.kind === 'consequence' && c.via === 'legal' && c.origin && c.span &&
    checked.some(m => m.ok && m.via === 'legal' && m.origin === c.origin && m.token === c.token &&
      m.span?.[0] === c.span[0] && m.span[1] === c.span[1]);
  // The receipt illustrates the first eligible move. Prefer the option
  // with the verified rank position over another SAN in the same sentence
  // (for example, "d4, not Nh4"). Keep each check's original text span.
  const ranked = more.checked.find(c => c.kind === 'consequence' && c.origin);
  if (ranked && !repeatedStep(ranked)) checked.unshift(ranked);
  for (const check of more.checked) {
    if (check === ranked || repeatedStep(check)) continue;
    // Historical board replay and the callback can prove the same hanging
    // fact. Keep the dated proof only for an exact, successful occurrence.
    if (check.ok && check.via === 'positions of the earlier game on record' && check.span &&
        callbacks.some(c => c.ok && c.kind === 'earlier position' && c.token === check.token &&
          c.span?.[0] === check.span[0] && c.span[1] === check.span[1])) continue;
    checked.push(check);
  }
  bad.push(...more.bad);
  // claim families (#84): free material, material and evaluation words, mobility, tactics, development
  for (const c of fam) {
    // A priced reply already checked its mover, victim and cost. The
    // generic noun match can otherwise price the instrument as the victim.
    if (c.kind === 'free material' && c.span && more.checked.some(x => x.pricedCapture &&
        x.span[0] <= c.span[0] && x.span[1] >= c.span[1])) continue;
    if (c.kind === 'mobility' && more.checked.some(x => x.forcedMate && x.span[0] === c.span[0] && x.span[1] === c.span[1])) continue;
    const move = c.span && present.get(c.span[0]);
    // The dated alternative already checks material on the named turn.
    // A generic tactic receipt can also read other games for this SAN.
    if (move?.alternative && c.kind === 'tactic' && c.span[1] === move.end) continue;
    checked.push(c);
    if (!c.ok) bad.push(c.token);
  }
  // a count of this game's moves that the board itself confirms ("your queen on f3 twice", #80; "two loose pieces",
  // #83) stands for the callback count of the same words
  const boardCount = [...more.checked, ...fam].filter((c) => c.kind === 'count this game' && c.ok);
  const cb = callbacks.filter(c => c.kind !== 'current move')
    // A repeated defense is a current-game event, not an earlier habit.
    .filter(c => !(parries && c.kind === 'repeat' && c.span &&
      c.span[0] >= parries.span[0] && c.span[1] <= parries.span[1]))
    // A quantified gain already checked on this board isn't a callback tally.
    .filter(c => !(c.kind === 'count' && c.span && fam.some(f => f.kind === 'free material' &&
      f.span?.[0] === c.span[0] && f.span[1] === c.span[1])))
    .map((c) => (!c.ok && !c.why && c.kind === 'count' && c.span && boardCount.some((b) => c.span[0] < b.span[1] && c.span[1] > b.span[0]) ? { ...c, ok: true, via: 'positions of this game' } : c));
  for (const c of cb) { checked.push(c); if (!c.ok) bad.push(c.token); }
  const eng = verifyEngineClaims(remaining, { engine, voss, checks: more.checked });
  checked.push(...eng.checked); bad.push(...eng.bad);
  for (const c of earlierDetailGuard(text, checked, past)) { checked.push(c); bad.push(c.token); }
  return { checked, bad, ok: bad.length === 0, unchecked: uncheckedClaims(text, checked, [...eng.unchecked, ...unsupported]) };
}

// Item 3 of #84: a clause about an earlier game that names a move, a square, a piece or a count needs a check that read
// that game (which game, a count, the earlier position, the earlier record, a repeat); a clause none of them read is
// withheld, since it cannot be checked. Arbiter (21b9bb5): 28 of 47 shown callbacks had no check at all.
const DETAIL_RE = new RegExp(`(?:\\b\\d+\\.(?:\\.\\.)?\\s?)?\\b(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8]|O-O(?:-O)?)(?![\\w-])|\\b[a-h][1-8]\\b|\\b(?:queen|rook|bishop|knight|pawn)s?\\b|\\b(?:${NW}|${OW}|twice|thrice)(?![\\w-])`, 'gi');
const CB_KINDS = ['which game', 'count', 'earlier position', 'earlier location', 'repeat', 'count this game'];
const CB_VIA = /earlier game|earlier position|game \d|positions of the earlier|count|habit on record|position before/i;
function earlierDetailGuard(text0, checked, past) {
  const facts = past?.callbacks;
  if (!facts || !('games' in facts)) return [];
  let text = String(text0).replace(/[’]/g, "'");
  if (/\?\s*$/.test(text) && !/[.!]/.test(text)) {
    // Match the assertion prefix used by verifyCallbacks. A question
    // after a colon does not withdraw the preceding historical claim.
    const cut = text.lastIndexOf(':');
    if (cut < 0) return [];
    text = text.slice(0, cut);
  }
  // clauses, and which name an earlier game
  const cuts = [0, ...[...text.matchAll(/[,;:—–]|\s-\s/g)].map((m) => m.index + m[0].length), text.length + 1];
  const clauses = [];
  for (let i = 0; i + 1 < cuts.length; i++) clauses.push({ start: cuts[i], end: cuts[i + 1] - 1 });
  const refs = [...text.matchAll(REF_RE)].map((m) => ({ at: m.index, end: m.index + m[0].length, w: resolveRef(m[0], facts, text) })).filter((r) => r.w && !r.w.current);
  if (!refs.length) return [];
  // "..., six games ago.": a reference standing alone as the last clause is about the whole sentence
  const lastRef = refs.at(-1);
  const trailing = /^\s*[.!]*\s*$/.test(text.slice(lastRef.end)) && clauses.some((c) => c.start <= lastRef.at && lastRef.end <= c.end
    && /^\s*(?:(?:that\s+was|this\s+was|all\s+the\s+way)\s+)?(?:back\s+)?(?:in\s+)?$/i.test(text.slice(c.start, lastRef.at)));
  const hasRef = (c) => refs.some((r) => r.at >= c.start && r.end <= c.end);
  const earlier = clauses.map((c, i) => {
    // a clause that continues one naming an earlier game: "last game, when 17.Nc5 left ...", "..., where you parked ..."
    const cont = i > 0 && hasRef(clauses[i - 1]) && /^\s*(?:when|where|with|after|the\s+one|the\s+(?:bishop|knight|rook|queen|pawn)\s+you)\b/i.test(text.slice(c.start, c.end));
    return hasRef(c) || cont || trailing ? { ...c, i } : null;
  }).filter(Boolean);
  const spans = checked.filter((c) => CB_KINDS.includes(c.kind) || CB_VIA.test(c.via || '')).map((c) => {
    if (c.span) return c.span;
    const parts = String(c.token).toLowerCase().split(/\s*…\s*/).filter(Boolean);
    const a = text.toLowerCase().indexOf(parts[0]);
    return a < 0 ? null : [a, a + parts[0].length];
  }).filter(Boolean);
  const out = [];
  for (const c of earlier) {
    const body = text.slice(c.start, c.end);
    // the details: not the game reference itself ("two games ago", "game eleven"), not a move number ("on move six" is
    // read by the move-number check, which covers its clause)
    const details = [...body.matchAll(DETAIL_RE)].map((m) => ({ at: c.start + m.index, end: c.start + m.index + m[0].length, text: m[0] }))
      .filter((d) => !refs.some((r) => d.at >= r.at && d.end <= r.end) && !/\b(?:move|moves|game|games)\s+$/i.test(text.slice(Math.max(0, d.at - 7), d.at)));
    if (!details.length) continue;
    // read by a check in this clause or the clause next to it ("last game your bishop sat on e3 ..., and I finally
    // obliged with 12...dxe3")
    const near = clauses.slice(Math.max(0, c.i - 1), c.i + 2);
    if (spans.some(([a, b]) => near.some((k) => a < k.end && b > k.start))) continue;
    out.push({ token: body.trim(), ok: false, via: null, span: [c.start, c.end], kind: 'earlier detail', why: 'a detail from an earlier game that no check could read' });
  }
  return out;
}

// Claim words that no check covered (issue #34): the receipts must not call a sentence "all passed" when its
// attack, pin, material, best-move or evaluation claim was never parsed. Each is { text, kind, why? }.
const CLAIM_WORDS = [
  ['move consequence', /\b(?:forced(?! mate)|only legal (?:reply|move|response)|stopped|neutralized|parried|(?:trade|swap|exchange) it)\b/gi],
  ['elapsed moves', /\bmoves?\s+later\b/gi],
  ['attack', /\b(?:attack(?:s|ed|ing)?|hit(?:s|ting)?|eye(?:s|ing)?|star(?:e|es|ing)\s+(?:at|down|right\s+back)|look(?:s|ing)?\s+at|aim(?:s|ing)?\s+at|target(?:s|ing)?|threat(?:en|ens|ening)?)\b/gi],
  ['defence', /\b(?:defend(?:s|ed|ing)?|guard(?:s|ed|ing)?|protect(?:s|ed|ing)?|cover(?:s|ed|ing)?|backup|undefended|unprotected)\b/gi],
  ['pin / fork / skewer', /\b(?:pin(?:s|ned|ning)?|fork(?:s|ed|ing)?|skewer(?:s|ed|ing)?|discovered)\b/gi],
  ['hanging', /\b(?:hang(?:s|ing)?|en\s+prise|loose|trapped)\b/gi],
  ['material', /\b(?:up|down|ahead|behind)\s+(?:a|an|one|two|three|four|five|six|seven|eight|nine|\d+)\s+(?:pawns?|pieces?|knights?|bishops?|rooks?|queens?|points?|exchange)\b|\b(?:pawns?|pieces?|exchange|queen|rook)\s+(?:up|down)\b/gi],
  ['mate', /\b(?:mate|checkmate|mating)\b/gi],
  ['best move', /\b(?:best|strongest|only|top)\s+(?:move|choice|reply|response|option|answer)\b/gi],
  // what is said about earlier games: a game named from them, a running count, a run of games (verify-callbacks.js
  // checks the forms it parses; any other is listed, not passed silently)
  ['earlier game', new RegExp(`\\b(?:last|previous|prior)\\s+game\\b|\\b(?:${NW})\\s+games?\\s+ago\\b|\\bgame\\s+before\\s+(?:last|that)\\b|(?:${OW})(?<!first)\\s+(?:time|game\\s+in\\s+a\\s+row)\\b|\\bgames\\s+in\\s+a\\s+row\\b|\\b(?:across|in|over|from)\\s+(?:all\\s+)?(?:of\\s+)?our\\s+(?:(?:${NW})\\s+)?games\\b|\\bbetween\\s+us\\b|\\b(?:piece|pawn|knight|bishop|rook|queen)\\s+number\\s+(?:${NW})|\\bevery\\s+(?:single\\s+)?(?:one\\s+of\\s+our\\s+)?games?\\b`, 'gi')],
  ['evaluation', /\b(?:winning|losing|lost|better|worse|equal|level)\b(?!\s+(?:its|his|her|their|a|an|the|some|my|your|our|yet|job|move|moves|square|piece|pieces|than|to|with|of|on))/gi],
];
function uncheckedClaims(text, checked, extra = []) {
  const t = String(text).replace(/[’]/g, "'"), low = t.toLowerCase();
  // where each checked token sits ("your knight … with zero backup" covers everything between its parts)
  const spans = [];
  for (const c of checked) {
    if (c.annotation) spans.push(c.annotation.span);
    if (c.span) { spans.push(c.span); continue; }
    const parts = String(c.token).toLowerCase().split(/\s*…\s*/).filter(Boolean);
    const a = low.indexOf(parts[0]);
    if (a < 0) continue;
    const lastPart = parts.at(-1), b = low.indexOf(lastPart, a);
    spans.push([a, (b < 0 ? a + parts[0].length : b + lastPart.length)]);
  }
  const covered = (i, j) => spans.some(([a, b]) => i >= a && j <= b);
  // an earlier-game phrase in the same clause as a callback check is part of what that check read ("the seventeenth
  // piece you've left hanging across our games")
  const cbSpans = checked.filter((c) => c.span && ['count', 'which game', 'earlier position', 'earlier location', 'repeat'].includes(c.kind)).map((c) => c.span);
  const clause = (i) => { const a = Math.max(0, ...[...t.slice(0, i).matchAll(/[,;:—–]/g)].map((x) => x.index + 1)); const e = t.slice(i).search(/[,;:—–]/); return [a, e < 0 ? t.length : i + e]; };
  const inCbClause = (i) => { const [a, b] = clause(i); return cbSpans.some(([x, y]) => x < b && y > a); };
  const out = [...extra];
  for (const [kind, re] of CLAIM_WORDS) for (const m of t.matchAll(re)) {
    if (covered(m.index, m.index + m[0].length)) continue;
    if (kind === 'earlier game' && inCbClause(m.index)) continue;
    if (out.some((u) => u.text.toLowerCase().includes(m[0].toLowerCase()))) continue;
    out.push({ text: m[0], kind });
  }
  return out;
}

// Split into sentences without breaking "12...Rd8" or "1.e4".
// A move number can precede spaced SAN. An explicit date can end a sentence.
function moveNumber(piece) {
  return /\b\d+\.{1,3}$/.test(piece) && !/\b(?:ply|move|game)\s+\d+\.$/i.test(piece);
}

export function splitSentences(text) {
  const out = [];
  let buf = '';
  const re = /([.!?…]+["”')\]]?)(\s+)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    const end = m.index + m[1].length;
    const piece = text.slice(last, end);
    if (moveNumber(piece)) continue;
    buf += piece;
    out.push(buf.trim()); buf = '';
    last = end + m[2].length;
  }
  const rest = text.slice(last).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

// Index every check by the sentence that produced it, including passing
// subclaims of a withheld sentence. Spans are local to that sentence.
export function recordSentence({ checks, removed, unchecked }, sentence, shownIndex, result, rechecked = false) {
  const origin = result.ok ? { shownIndex } : { removedIndex: removed.length };
  for (const check of result.checked) checks.push({ ...check, ...origin });
  if (!result.ok) removed.push({ sentence, bad: result.bad, ...(rechecked ? { rechecked: true } : {}) });
  else if (result.unchecked.length) unchecked.push({ sentence, shownIndex, claims: result.unchecked });
  return result.ok;
}

// A cut leaves the review turn intact, but breaks adjacency. Never
// resolve a dependent gain through it to an older accepted sentence.
export function sentenceVerifier(ctx) {
  const moves = ctx?.review ? new Map() : null;
  let previous = '', priorPly, reviewTurn = null, cut;
  let interval;
  function verify(raw, current = ctx) {
    const sentence = verify.prepare(raw, current);
    interval = raw;
    const result = verifyText(sentence, { ...current, previous, priorPly, reviewTurn, [reviewMoves]: current?.review ? moves : null });
    if (result.ok) {
      previous = sentence;
      cut = undefined;
      let context;
      if (current.review || priorPly != null || current.reviewLinks?.length) {
        const { history = [], voss, reviewLinks: links } = current;
        const clause = currentClauses(sentence, current.past);
        const resolved = moveReferences(clause, history, voss);
        context = { history, voss, links, resolved };
        if (current.review) reviewTurn = retainedTurn(clause, history, reviewTurn, voss, resolved) ?? null;
      }
      priorPly = rankPly(sentence, result.checked, priorPly, context);
    } else verify.skip(raw);
    return { ...result, sentence };
  }
  verify.phrase = (raw, current = ctx) => {
    const { review, reviewLinks, history, past } = current;
    const link = review && reviewLinks?.length ? linkedTurn(reviewLinks, history, past?.callbacks?.current) ?? null : undefined;
    return phraseStreak(raw, current, link, previous, cut);
  };
  verify.prepare = (raw, current = ctx) => {
    const dated = narrowThen(raw, interval, current?.history ?? []);
    const text = narrowInterval(narrowTarget(nameAfterCut(dated, cut), previous), current?.history ?? [], current?.voss);
    return parryDetail(text, current?.history ?? [], current?.voss, current?.reviewLinks, priorPly)?.narrow ?? text;
  };
  verify.skip = raw => { previous = ''; priorPly = rankPly(raw, undefined, priorPly); cut = raw; };
  return verify;
}

// Remove sentences that contain unverifiable move claims.
export function scrubText(text, ctx) {
  ctx = withResults(ctx);
  const kept = [], removed = [], checks = [], unchecked = [];
  const verify = sentenceVerifier(ctx);
  for (const raw of splitSentences(text)) {
    const v = verify(verify.phrase(raw)), s = v.sentence;
    if (recordSentence({ checks, removed, unchecked }, s, kept.length, v)) kept.push(s);
  }
  return { text: kept.join(' '), removed, checks, unchecked };
}

// Split a growing buffer into complete sentences; `rest` is the untouched tail (whitespace preserved).
export function takeSentences(text, final = false) {
  const ready = [];
  const re = /([.!?…]+["”')\]]?)(\s+)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    const end = m.index + m[1].length;
    if (moveNumber(text.slice(last, end))) continue;
    const sentence = text.slice(last, end).trim();
    if (sentence) ready.push(sentence);
    last = end + m[2].length;
  }
  let rest = text.slice(last);
  if (final) { if (rest.trim()) ready.push(rest.trim()); rest = ''; }
  return { ready, rest };
}

// Moves actually played in earlier games: a move token verifies via an earlier game only if it was played there, with
// the right number and colour when numbered, never because evidence text mentions it ("best reply Rxd1 wins it" names
// a move nobody played). Compact records (stateless: the browser sends earlier games without their move list) carry
// only the human's own moves, so Voss's moves from those games are not verifiable.
export function playedRefs(games = []) {
  const labels = new Set(), sans = new Set(), seqs = [];
  for (const g of games) {
    const seq = [];
    for (const mv of recordedMoves(g)) {
      const san = norm(mv.san);
      if (!san) continue;
      sans.add(san);
      const m = String(mv.label || '').match(/^(\d+)\.(\.\.)?/);
      if (m) { const l = `${m[1]}${m[2] ? '...' : '.'}${san}`; labels.add(l); seq.push(l); }
    }
    seqs.push(seq);
  }
  return { labels, sans, games: seqs };
}
// The moves a record has on file: all of them, or for a compact record (the browser's history) the player's moves
// plus Voss's reply to each tagged one (`reply`), so an earlier game can say "I took it with 9...dxe3".
export function recordedMoves(g) {
  if (g?.moves?.length) return g.moves;
  return (g?.humanMoves || []).flatMap((h) => [h, ...(h.reply?.san ? [{ ply: h.ply + 1, ...h.reply }] : [])]);
}
function followsIn(games = [], anchor, san) {
  const at = labelPly(anchor);
  return games.some((seq) => seq.includes(anchor) && seq.some((l) => { const d = labelPly(l) - at; return d >= 1 && d <= 2 && l.replace(/^\d+\.(\.\.)?/, '') === san; }));
}
const labelPly = (l) => { const m = l.match(/^(\d+)\.(\.\.)?/); return (Number(m[1]) - 1) * 2 + (m[2] ? 2 : 1); };

// What the verifier knows about earlier games: `played` move sets (playedRefs) for move tokens, and the evidence text,
// so a claim about an earlier game ("last game it was the rook on d1") can be checked against what was recorded.
// Text alone never makes a move token pass.
export function pastRefs(played, ...texts) {
  return { labels: new Set(played?.labels || []), sans: new Set(played?.sans || []), games: played?.games || [], text: texts.map((t) => String(t || '')).join('\n') };
}
// The same, with the callback facts (callbacks.js) for checking which game, how many times and what the board was.
export function pastWith(callbacks, played, ...texts) {
  return { ...pastRefs(played, ...texts), callbacks };
}

// ---- Material claims -------------------------------------------------------------------------
// A sentence that states a material count or balance ("a piece down", "up the exchange", "three
// pawns up", "my extra queen") is checked against the board (P=1, N=B=3, R=5, Q=9). A claim that
// does not match the balance in any position of the context is a failed check, like an
// unverifiable move. `voss` is the speaker's colour ('w' or 'b'); without it claims cannot be
// attributed, so they are not checked.

const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9 };
function fenMaterial(fen) {
  const counts = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const ch of String(fen).split(' ')[0]) {
    const t = ch.toLowerCase();
    if (t in VAL) counts[ch === t ? 'b' : 'w'][t]++;
  }
  const pts = (c) => Object.entries(counts[c]).reduce((s, [t, n]) => s + VAL[t] * n, 0);
  return { counts, points: { w: pts('w'), b: pts('b') } };
}

const NUMS = { a: 1, an: 1, one: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const NOUN = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', piece: 'piece', 'minor piece': 'piece', exchange: 'x', point: 'pt' };
const NUM_RE = `(?:a|an|one|single|two|three|four|five|six|seven|eight|nine|ten|\\d+)`;
const NOUN_RE = `(?:minor\\s+piece|pawn|knight|bishop|rook|queen|piece|exchange|point)(?:s'|'s|s)?`;
// "a clean 25 pawns": an adjective may also stand between "a" and the number
const UNIT_RE = `(?:(?:${NUM_RE}|the)\\s+)?(?:(?:full|whole|clean|entire|extra)\\s+)?(?:${NUM_RE}\\s+)?${NOUN_RE}`;
// "a piece and a pawn", "a rook and change", "two queens' worth", "the exchange and a pawn"
// "a full rook and more" (#80): at least that much
const AMT_RE = `${UNIT_RE}(?:\\s+(?:and|plus)\\s+${UNIT_RE})*(?:\\s+worth)?(?:\\s+(?:and|plus)\\s+(?:some\\s+)?change|\\s+(?:and|or)\\s+more(?=\\s*[,;:.!?…—–]|\\s*$))?(?:\\s+of\\s+material)?`;
const BE = `(?:i'm|im|i\\s+am|you're|youre|you\\s+are|we're|white's|black's|white\\s+is|black\\s+is|is|are|was|were|be|been|being|stay|stays|remain|remains|still|now|already|just|only|even|clearly|easily|i|you)`;
const UP = `(?:up|ahead|down|behind)`;
const CLAIM_RES = [
  // "I'm up a piece", "still down a rook and change", "Up a queen, I trade."
  { re: new RegExp(`(?:^|\\b${BE}\\s+)(?:not\\s+|no\\s+longer\\s+)?(?:(?:by|a\\s+full|fully)\\s+)?(${UP})\\s+(?:by\\s+)?(${AMT_RE})`, 'gi'), dir: 1, amt: 2 },
  // "a piece and pawn up", "you're still a bishop down", "A queen down and ...", "a clean 25 pawns up before the mate"
  { re: new RegExp(`(?:^|\\b${BE}\\s+)(?:not\\s+|no\\s+longer\\s+)?(${AMT_RE})\\s+(${UP})(?=\\s*$|\\s*[,;:.!?…—-]|\\s+(?:and|now|here|already|still|anymore|any\\s+more|again|like\\s+this|in\\s+material|on\\s+material|before|after|since|with|overall|right\\s+now|at\\s+the\\s+end|by\\s+the\\s+end)\\b)`, 'gi'), dir: 2, amt: 1 },
  // "I'm three pieces' worth of comfortable", "a rook's worth of cushion": an amount ahead (#69)
  { re: new RegExp(`(?:^|\\b${BE}\\s+)(${UNIT_RE}(?:\\s+(?:and|plus)\\s+${UNIT_RE})*\\s+worth)\\s+of\\s+(?:comfortable|comfort|cushion|advantage|lead|edge|surplus|extra\\s+material|material)\\b`, 'gi'), up: true, amt: 1 },
  // "my extra queen", "an extra piece", "two extra pawns"
  { re: new RegExp(`\\b(?:(${NUM_RE})\\s+)?(extra|spare)\\s+(${NOUN_RE})`, 'gi'), dir: 2, amt: 3, extra: true },
  // "your queen-down army", "a piece-up endgame" (#80)
  { re: /\b((?:minor\s+)?(?:pawn|knight|bishop|rook|queen|piece|exchange))-(up|down)\b/gi, dir: 2, amt: 1 },
];

function parseAmount(s) {
  const t = s.toLowerCase().replace(/[’]/g, "'");
  const change = /\b(?:and|plus)\s+(?:some\s+)?change\b/.test(t);
  const more = /\b(?:and|or)\s+more\b/.test(t);
  let value = 0, pawnsOnly = true, exchange = false, units = 0;
  const unitRe = new RegExp(`(?:(${NUM_RE}|the)\\s+)?(?:(?:full|whole|clean|entire|extra)\\s+)?(?:(${NUM_RE})\\s+)?(minor\\s+piece|pawn|knight|bishop|rook|queen|piece|exchange|point)`, 'g');
  let m;
  while ((m = unitRe.exec(t))) {
    const w = m[2] || m[1]; // "a clean 25 pawns": the number nearest the noun counts
    const n = w && w !== 'the' ? (NUMS[w] ?? Number(w)) : 1;
    const k = NOUN[m[3].replace(/\s+/g, ' ')];
    units++;
    if (k === 'x') { exchange = true; value += 2 * n; pawnsOnly = false; continue; }
    if (k === 'pt') { value += n; continue; } // points are counted exactly
    if (k !== 'p') pawnsOnly = false;
    value += (k === 'piece' ? 3 : VAL[k]) * n;
  }
  if (!units) return null;
  const pointsOnly = /\bpoints?\b/.test(t) && !/\b(?:pawn|knight|bishop|rook|queen|piece|exchange)/.test(t);
  // accepted balance range for the claimant: exact for pawns and points, an understatement of at most
  // one pawn for pieces, one to three pawns more for "and change", and ±1 for "the exchange".
  // Queen-sized amounts (9 or more) are rough: "a queen up" means at least 8 and "two queens' worth"
  // at least 17. Smaller amounts stay exact below, so +3 is not "a piece and a pawn" and +4 not "a rook".
  let lo = value, hi = value;
  if (change) { lo = value + 1; hi = value + 3; }
  else if (more) hi = Infinity;
  else if (exchange) { lo = value - 1; hi = value + 1; }
  else if (value >= 9 && !pointsOnly) { lo = value - 1; hi = Infinity; }
  else if (!pawnsOnly && !pointsOnly) hi = value + 1;
  // "a piece down" with no "full" or "whole": players say it when down a piece for a pawn, too
  const pm = /^(?:(a|an|one|two|three)\s+)?(?:minor\s+)?pieces?$/.exec(t.trim());
  const loosePieces = pm ? (pm[1] ? NUMS[pm[1]] : 1) : null;
  return { value, lo, hi, exchange, loosePieces, text: s.trim() };
}

const SUBJ = [
  { re: /\b(?:i|i'm|im|i've|i'll|me|my|mine|myself|we|we're|our)\b/gi, who: 'voss' },
  { re: /\b(?:you|you're|youre|you've|you'll|your|yours|yourself)\b/gi, who: 'human' },
  { re: /\bwhite(?:'s)?\b/gi, who: 'w' },
  { re: /\bblack(?:'s)?\b/gi, who: 'b' },
];
function subjects(text) {
  const out = [];
  for (const { re, who } of SUBJ) for (const m of text.matchAll(re)) out.push({ at: m.index, who });
  return out.sort((a, b) => a.at - b.at);
}

// Clause-level claims: [{ claim, side: 'voss'|'human'|'w'|'b'|null, sign: +1|-1, negated, future, extra }]
export function materialClaims(sentence) {
  // vocatives ("my friend") address the listener; they are not the subject of a claim
  const text = String(sentence).replace(/[’]/g, "'").replace(/\bmy\s+(?:friend|dear|man|boy|guy|pal)\b/gi, m => ' '.repeat(m.length));
  const sentSubj = [...new Set(subjects(text).map((s) => s.who))];
  const claims = [];
  let offset = 0;
  for (const clause of text.split(/\s*(?:[,;:()—–]|\s-\s|\bbut\b|\bwhile\b|\bwhereas\b|\bbecause\b|\bso\b)\s*/i)) {
    if (!clause) continue;
    const start = text.indexOf(clause, offset);
    offset = start + clause.length;
    // "when you're a piece up, trade": a generic "you", not a claim about this board
    // ("when you're two pawns up like this" is about this board after all)
    if (/^(?:when|whenever)\s+(?:you're|you\s+are|youre)\b/i.test(clause) && !/\b(?:like\s+this|right\s+now|here|in\s+this\s+position|at\s+the\s+moment)\b/i.test(clause)) continue;
    const subj = subjects(clause);
    // a negation counts before the amount only ("five points down ... isn't a comeback" is not "not five down", #83)
    const negBefore = (at) => /\b(?:not|no\s+longer|never)\b|n't\b/i.test(clause.slice(0, at));
    const future = /\b(?:if|would|will|'ll|after|once|when|unless|could|might|going\s+to)\b|'ll\b/i.test(clause);
    for (const spec of CLAIM_RES) {
      spec.re.lastIndex = 0;
      for (const m of clause.matchAll(spec.re)) {
        const dirWord = spec.extra || spec.up ? 'up' : m[spec.dir].toLowerCase();
        const amt = parseAmount(spec.extra ? `${m[1] || 'a'} ${m[spec.amt]}` : m[spec.amt]);
        if (!amt) continue;
        // "One bishop down, and I'm shopping for the next piece": a countdown of pieces taken, not a balance (#75)
        if (!spec.extra && clause === text.split(/\s*[,;:—–]\s*/)[0] && /^\s*one\s+(?:pawn|knight|bishop|rook|queen|piece)\s+down$/i.test(clause)
          && /\b(?:next|another|to\s+go)\b/i.test(text)) continue;
        const at = m.index + m[0].indexOf(m[spec.amt]);
        const before = subj.filter((s) => s.at < at);
        const after = subj.filter((s) => s.at >= at);
        // "an extra pawn in my pocket": the owner named right after the amount (#75: "your center" came before it)
        const pocket = spec.extra ? /^\s+(?:in|up|on)\s+(my|our|your)\b/i.exec(clause.slice(m.index + m[0].length)) : null;
        const side = pocket ? (/^your$/i.test(pocket[1]) ? 'human' : 'voss') : before.length ? before[before.length - 1].who : after.length ? after[0].who : sentSubj.length === 1 ? sentSubj[0] : null;
        const phrase = m[0].trim(), index = start + m.index + m[0].indexOf(phrase);
        claims.push({ span: [index, index + phrase.length], phrase, ...amt, side, sign: /up|ahead/.test(dirWord) ? 1 : -1, negated: negBefore(at), future, extra: !!spec.extra, noun: spec.extra ? m[spec.amt].toLowerCase().replace(/s$|'s$|s'$/, '') : null, count: spec.extra ? (NUMS[(m[1] || 'a').toLowerCase()] ?? Number(m[1])) : null });
      }
    }
  }
  // the same words can match two patterns; keep one claim per phrase position
  const seen = new Set();
  return claims.filter((c) => { const k = c.span.join('-'); if (seen.has(k)) return false; seen.add(k); return true; });
}

function claimHolds(c, mat, voss) {
  const colors = c.side === 'voss' ? [voss] : c.side === 'human' ? [voss === 'w' ? 'b' : 'w'] : c.side === 'w' || c.side === 'b' ? [c.side] : ['w', 'b'];
  return colors.some((col) => {
    const opp = col === 'w' ? 'b' : 'w';
    const bal = (mat.points[col] - mat.points[opp]) * c.sign;
    let ok = bal >= c.lo && bal <= c.hi;
    if (c.exchange) ok = ok && (mat.counts[col].r - mat.counts[opp].r) * c.sign > 0;
    // "a piece down" when down a bishop for a pawn: that many pieces fewer, and at most one pawn back per piece
    if (!ok && c.loosePieces) {
      const pieces = ['n', 'b', 'r', 'q'].reduce((s, t) => s + mat.counts[col][t] - mat.counts[opp][t], 0) * c.sign;
      ok = pieces === c.loosePieces && bal >= 2 * c.loosePieces && bal <= c.hi;
    }
    // A named surplus describes the pieces still on the board, even
    // with pawn compensation. Do not relax a stated point total.
    const minor = /^(?:a|one) (knight|bishop|piece)$/i.exec(c.text);
    if (!ok && minor && bal > 0 && mat.counts[col].q === mat.counts[opp].q && mat.counts[col].r === mat.counts[opp].r) {
      const surplus = t => (mat.counts[col][t] - mat.counts[opp][t]) * c.sign;
      ok = surplus('n') + surplus('b') === 1 && (minor[1] === 'piece' || surplus(NOUN[minor[1]]) === 1);
    }
    if (c.extra && !ok) { // "my extra bishop": also true when that piece type is simply outnumbered
      const k = NOUN[c.noun];
      const n = c.count || 1;
      if (k && k in VAL) ok = mat.counts[col][k] - mat.counts[opp][k] >= n;
      else if (k === 'piece') ok = ['n', 'b', 'r', 'q'].reduce((s, t) => s + mat.counts[col][t] - mat.counts[opp][t], 0) >= n;
    }
    return c.negated ? !ok : ok;
  });
}

// Positions reached along verified lines that start from one of the context positions.
function linePositions(fens, lines) {
  const out = [];
  for (const f of fens) for (const line of lines) {
    if (!line?.length) continue;
    try { const c = new Chess(f); for (const san of line) { c.move(san); out.push(c.fen()); } } catch {}
  }
  return out;
}

// A hypothetical is local to its clause. Keep the offset of each move
// because identical SAN can refer to different turns in the same answer.
const MOVE_DATE = new RegExp(`\\bmove\\s+(${NW})|\\b(${OW})\\s+move\\b`, 'gi');

// Recognize the action independently of its actor. A modifier or a phrase
// such as "decide to" can separate them, and the object can have a
// different owner ("you replied to my capture with ...").
const MOVE_ACTION = /\b(?:play(?:s|ed)?|mov(?:e|es|ed)|push(?:es|ed)?|go|goes|went|cho(?:ose|oses|se)|opt(?:s|ed)?\s+for|repl(?:y|ies|ied)|answer(?:s|ed)?|respond(?:s|ed)?|counter(?:s|ed)?|(?:re)?captur(?:e|es|ed)|take|takes|took)\b/gi;
const MOVE_ACTOR = /\b(?:I|we|you|white|black)\b(?!['’]s)|\b(?:my|our|your|white['’]s|black['’]s)\s+(?:pawn|knight|bishop|rook|queen|king)\b/gi;
function actorColor(text, voss) {
  const actor = text && subjects(text)[0]?.who;
  return actor === 'voss' ? voss : actor === 'human' ? (voss === 'w' ? 'b' : 'w') : actor;
}

function moveAction(gap, voss) {
  const verb = [...gap.matchAll(MOVE_ACTION)].findLast(m =>
    !/\b(?:a|the|my|our|your|their|his|her|white['’]s|black['’]s)\s+$/i.test(gap.slice(0, m.index)));
  const prefix = verb ? gap.slice(0, verb.index) : '';
  // Prefer the acting pronoun over a possessive noun in a modifier
  // ("you, after considering my queen, decide to play ...").
  const local = prefix.replace(/,[^,]+,/g, ' ').split(/[,;]|\b(?:and|before)\b/i).at(-1);
  const candidates = [...local.matchAll(MOVE_ACTOR)].filter(m =>
    !/\b(?:of|to|at|for|on|with|despite|against|from|over|under|by)\s+$/i.test(local.slice(0, m.index)));
  const subject = candidates.findLast(m => !/\s/.test(m[0])) || candidates.at(-1);
  const side = actorColor(subject?.[0], voss) || ownerOf(gap, gap.length, voss);
  return { side, verb, tail: verb && gap.slice(verb.index + verb[0].length) };
}

// Attach reply language to this occurrence only. In particular the owner
// in "as your reply" is distinct from the subject of the following balance.
const REPLY_NOUN = String.raw`(?:(my|our|your|white['’]s|black['’]s|the|a)\s+)?(?:reply|response|recapture|answer)\b`;
const BEFORE_REPLY = new RegExp(String.raw`\b${REPLY_NOUN}(?:\s+(?:of|with|is))?\s*$`, 'i');
const AFTER_REPLY = new RegExp(String.raw`^\s+(?:as|in)\s+${REPLY_NOUN}`, 'i');

// The owner in "my reply to your last move" describes the actor before
// "to" and the referenced move after it. Keep the latter out of moveAction.
const REPLY_TARGET = /\b(repl(?:y|ies|ied)|respond(?:s|ed)?|response|answer)\s+(to\s+(?:(my|our|your|white['’]s|black['’]s|the|that)\s+)?(?:(last|previous|actual|recorded|proposed|hypothetical)\s+)?(?:(pawn|knight|bishop|rook|queen|king)\s+)?(move|capture|recapture))\b/i;

function replyTarget(m, voss) {
  if (!m) return null;
  const role = !m[4] ? null : /proposed|hypothetical/i.test(m[4]) ? 'variation' : 'record';
  return { role, color: actorColor(m[3], voss), piece: PIECE_TYPE[m[5]?.toLowerCase()], capture: /capture/i.test(m[6]) };
}

function matchesTarget(target, move, role) {
  if (!move?.san || (target.role && target.role !== role)) return false;
  const piece = /^O-O/.test(move.san) ? 'k' : /^[KQRBN]/.test(move.san) ? move.san[0].toLowerCase() : 'p';
  return (!target.color || target.color === move.color) && (!target.piece || target.piece === piece)
    && (!target.capture || move.san.includes('x'));
}

// A decision FEN names the turn about to be played. The preceding
// move is White's on the same number or Black's on the previous one.
function moveBeforeDecision(fen, history) {
  const [, side, , , , number] = fen.split(' ');
  const color = side === 'b' ? 'w' : 'b';
  const num = side === 'b' ? +number : +number - 1;
  return history.find(move => move.num === num && move.color === color);
}

function replyCues(gap, suffix, side, voss) {
  const before = BEFORE_REPLY.exec(gap), after = AFTER_REPLY.exec(suffix);
  const by = /^\s+by\s+(me|you|white|black)\b/i.exec(suffix.slice(after?.[0].length || 0));
  const owners = new Set([side, actorColor(before?.[1], voss), actorColor(after?.[1], voss),
    actorColor(by?.[1], voss)].filter(Boolean));
  return {
    reply: !!(before || after || /\b(?:recaptur\w*|repl(?:y|ies|ied)|(?:take|took) back)\b/i.test(gap)),
    side: owners.values().next().value,
    conflict: owners.size > 1,
  };
}

function variationMoves(condition, voss) {
  const moves = [];
  let from = 0;
  for (const token of extractSanTokens(condition)) {
    const prev = moves.at(-1);
    const rawGap = condition.slice(from, token.index + token.token.length - token.raw.length);
    const suffix = condition.slice(token.index + token.token.length);
    const before = REPLY_TARGET.exec(rawGap);
    const marker = AFTER_REPLY.exec(suffix);
    const match = marker && REPLY_TARGET.exec(suffix);
    const after = match && match.index < marker[0].length ? match : null;
    const gap = before ? rawGap.replace(before[0], before[1]) : rawGap;
    const { side, verb, tail } = moveAction(gap, voss);
    if (token.bareSquare && !token.numbered) {
      // "with e4 occupied" describes the board. "choose e4" names
      // a move even if the actor is implicit or the push is illegal.
      const adjacent = prev && /^[\s,]*(?:and\s+)?(?:then\s+)?$/i.test(gap);
      const introduced = /\b(?:after|if|once|when|followed by)\s+$/i.test(gap)
        || (verb && /^(?:\s+|\s+[^,;]*?\bwith\s+)$/i.test(tail));
      if (!adjacent && !introduced && !BEFORE_REPLY.test(gap)) continue;
    }
    const label = /^(\d+)\.(\.\.)?/.exec(token.raw);
    const cues = replyCues(gap, suffix, side, voss);
    const target = replyTarget(before || after, voss);
    if (before && after) cues.conflict = true;
    // A trailing reference belongs to this move alone.
    from = token.index + token.token.length + (after ? after.index + after[0].length : 0);
    moves.push({ ...token, ...cues, target, turn: label && { number: +label[1], color: label[2] ? 'b' : 'w' } });
  }
  return moves;
}

// A capture on the previous target is only a fallback clue. A numbered
// turn or stated actor can identify two different moves from one board.
function continuesLine(previous, token, clause, lead, dates) {
  if (!previous?.fen || !/^after\b/i.test(lead)) return false;
  const [, color, , , , number] = previous.fen.split(' ');
  if (token.turn) return token.turn.color === color && token.turn.number === +number;
  if (dates.some(n => n !== +number)) return false;
  if (token.reply) return true;
  if (token.side) return token.side === color;
  if (/^\s*(?:whereas|while|or|alternatively)\b/i.test(clause) || /\binstead\b/i.test(clause)) return false;
  return /x([a-h][1-8])/.exec(token.token)?.[1] === previous.to;
}

// Split a conjunction introducing a game reference without breaking
// "and you played ..." or changing offsets used by the receipt.
const GAME_JOIN = new RegExp(`\\band\\s+(?=(?:(?:back\\s+)?in|during)?\\s*(?:${REF_RE.source}))`, 'gi');
function answerVariations(text, answer, voss, history, callbacks = { games: [] }) {
  const branches = [];
  // Keep commas inside a sequence ("After Qxg2, Bxg2, ...").
  const clauses = /[^;—–]+?(?=$|[;—–]|\b(?:but|whereas|while)\b|,\s*(?=now\b|currently\b|today\b)|\b(?:and|or)\s+(?=now\b|currently\b|today\b|after\b|if\b))/gi;
  const scoped = text.replace(GAME_JOIN, join => ';' + ' '.repeat(join.length - 1));
  for (const part of scoped.matchAll(clauses)) {
    const clause = part[0];
    const intro = /\b(?:after|if|once|when)\b/i.exec(clause);
    if (!intro) continue;
    // Resolve references per clause so a callback cannot consume a
    // separate hypothetical about this game in the same sentence.
    if ([...clause.matchAll(REF_RE)].some(m => {
      const ref = resolveRef(m[0], callbacks, text);
      return ref && !ref.current;
    })) continue;
    // A recollection ("when 1.e4 was played") belongs to the history
    // verifier, even when neither available position permits that move.
    if (!/\b(?:if|would|could|will|might|instead|now|currently|today)\b/i.test(clause)
        && !materialClaims(clause).length) continue;
    const tokens = variationMoves(clause.slice(intro.index), voss);
    if (!tokens.length) continue;
    const lead = clause.slice(intro.index, intro.index + tokens[0].index);
    const start = part.index + intro.index;
    const prior = branches.at(-1);
    const branch = { start, end: part.index + clause.length, steps: [] };
    branches.push(branch);
    // "Play Nf6 now" dates the move. "I am now down two" dates
    // the resulting balance, which can follow the recorded last move.
    const end = intro.index + tokens[0].index + tokens[0].token.length;
    const now = /\b(?:now|currently|today|this turn)\b/i.test(clause.slice(0, end))
      || /^\s+(?:now|currently|today|this turn)\b/i.test(clause.slice(end));
    const comparing = prior?.end === part.index && /\b(?:but|whereas|while|or|alternatively)\b/i.test(clause.slice(0, intro.index));
    const past = /\bhad\b/i.test(lead) || /\b(?:would have|back then)\b/i.test(clause)
      || (!comparing && /\binstead\b/i.test(clause));
    const dates = [...clause.matchAll(MOVE_DATE)].map(m => numOf(m[1] || m[2]));
    const side = tokens[0].side;
    // An actual last move already produced the current board.
    const last = /^(\d+)\.(\.\.)?(.+)$/.exec(answer.last || '');
    if (last && !tokens[0].target && !tokens[0].conflict && !now && !past && /^after\b/i.test(lead) && tokens.length === 1
        && (!side || side === (last[2] ? 'b' : 'w')) && dates.every(n => n === +last[1])
        && norm(tokens[0].raw.replace(/\s/g, '')) === norm(tokens[0].numbered ? answer.last : last[3])) {
      branch.recorded = answer.current;
      continue;
    }
    // A reply may introduce a second balance across a contrast. Only
    // continue an adjacent line when the wording explicitly links them.
    const preceding = prior?.end === part.index && prior.steps.at(-1);
    const first = tokens[0];
    const fitsTime = fen => fen && (!now || fen === answer.current) && (!past || fen === answer.decision);
    let continuation, origins;
    if (first.target) {
      // A named target limits us to boards immediately after that move.
      // Require exactly one match. An undated reply still refers to the
      // current game position or the preceding variation.
      const recorded = last && { color: last[2] ? 'b' : 'w', san: last[3] };
      const historical = answer.decision && (past || first.turn || dates.length)
        && moveBeforeDecision(answer.decision, history);
      const matches = [
        { move: historical, role: 'record', fen: answer.decision },
        { move: recorded, role: 'record', fen: answer.current },
        { move: preceding, role: 'variation', fen: preceding?.fen },
      ].filter(({ move, role, fen }) => {
        if (!fitsTime(fen) || !matchesTarget(first.target, move, role)) return false;
        const [, color, , , , number] = fen.split(' ');
        return (!first.side || first.side === color) && dates.every(n => n === +number)
          && (!first.turn || (first.turn.color === color && first.turn.number === +number));
      });
      continuation = matches.length === 1 && matches[0].role === 'variation';
      origins = matches.length === 1 ? [matches[0].fen] : [];
    } else {
      continuation = !now && !past && continuesLine(preceding, first, clause, lead, dates);
      origins = continuation ? [preceding.fen] : [answer.current, answer.decision];
    }
    for (const origin of origins) {
      if (!fitsTime(origin)) continue;
      const board = new Chess(origin);
      if (dates.some(n => n !== board.moveNumber())) continue;
      const steps = [];
      for (const t of tokens) {
        if (steps.length && t.target && !matchesTarget(t.target, steps.at(-1), 'variation')) break;
        if (t.conflict || (t.side && board.turn() !== t.side)) break;
        if (t.turn && (t.turn.number !== board.moveNumber() || t.turn.color !== board.turn())) break;
        const before = board.fen();
        const index = start + t.index;
        try {
          const move = board.move(t.token, { strict: true });
          steps.push({ index, end: index + t.token.length, origin: before, san: move.san, color: move.color, to: move.to, fen: board.fen() });
        } catch { break; }
      }
      // The first legal move fixes the origin. A later illegal reply
      // must not select a different starting board for earlier claims.
      if (!steps.length) continue;
      branch.steps = steps;
      break;
    }
    // Keep proven prefixes. A failed step invalidates all subsequent
    // positions, including material claims that follow the failed move.
    for (const t of tokens.slice(branch.steps.length)) {
      const index = start + t.index;
      branch.steps.push({ index, end: index + t.token.length, origin: null });
    }
    if (continuation) {
      prior.steps.push(...branch.steps);
      prior.end = branch.end;
      branches.pop();
    }
  }
  return branches;
}

// Each move and claim uses offsets in the original sentence. A later
// reply still needs to be legal, but it cannot change an earlier balance.
function variationAt(branches, at) {
  const branch = branches.find(b => b.start <= at && at < b.end);
  if (!branch) return null;
  if (branch.recorded) return { fen: branch.recorded };
  const prefix = branch.steps.filter(step => step.end <= at);
  if (!prefix.at(-1)?.fen) return { fen: null };
  return { origin: prefix[0].origin, moves: prefix.map(step => step.san), fen: prefix.at(-1).fen };
}

export function verifyMaterial(text, { captures = [], fens = [], lines = [], voss = null, answer = null, history = [], branches = answer ? answerVariations(text, answer, voss, history) : [] } = {}) {
  const checked = [], bad = [];
  if (!voss || !fens.length) return { checked, bad };
  const claims = materialClaims(text);
  if (!claims.length) return { checked, bad };
  const boards = answer ? [answer.current] : fens;
  const now = boards.map(fenMaterial);
  let later = null;
  for (const c of claims) {
    const variation = variationAt(branches, c.span[0]);
    // present-tense claims are checked against the current positions; a future or conditional claim
    // ("after Nxe5 I'll be a piece up") may also match a position along a verified line
    const holds = m => claimHolds(c, m, voss);
    let ok = variation ? !!variation.fen && holds(fenMaterial(variation.fen)) : now.some(holds);
    // A retrospective gift names the offered piece. Follow it only
    // until it moves or falls, never through a later replacement.
    const gift = /^(?: after (my|your) (\d+\.(?:\.\.)?\S+) gift)\b/i.exec(text.slice(c.span[1]));
    if (gift && !variation) {
      const offered = history.find(h => norm(h.label) === norm(gift[2]));
      const sq = offered?.uci?.slice(2, 4);
      const next = sq && history.find(h => h.ply > offered.ply && (h.uci?.startsWith(sq) || h.uci?.slice(2, 4) === sq));
      ok = !!(offered && offered.color === actorColor(gift[1], voss) && next?.captured && next.color !== offered.color &&
        next.fenAfter && (holds(fenMaterial(next.fenAfter)) ||
          (/^a full piece$/i.test(c.text) && !c.negated && c.sign === 1 &&
           c.side === 'voss' && next.color === voss && /[bn]/.test(next.captured) &&
           claimHolds({ ...c, text: 'a piece' }, fenMaterial(next.fenAfter), voss))));
    }
    if (!gift && !ok && !variation && c.future) {
      later ??= linePositions(boards, lines).map(fenMaterial);
      ok = later.some(holds);
    }
    // A conditional capture supplies its own positions, distinct from
    // either the present board or an unrelated candidate line.
    const capture = captures.find(x => x.span[0] <= c.span[0] && x.span[1] >= c.span[1]);
    if (capture && !variation) ok = capture.ok && capture.outcomes.every(f => holds(fenMaterial(f)));
    checked.push({ token: c.phrase, span: c.span, ok, via: ok ? 'material on the board' : null,
      ...(ok && variation?.moves?.length && { variation }) });
    if (!ok) bad.push(c.phrase);
  }
  return { checked, bad };
}

// ---- Attack, defence and check claims ---------------------------------------------------------
// A sentence that says a named piece attacks, hits, guards, defends, protects or covers a named
// square or piece, or checks the king ("your knight on f4 hits my bishop", "the queen guards f5
// and e8", "your queen checking it from h6"), is checked against the board. Only a piece noun with
// an optional owner and square, a short run of allowed helper words, one of those verbs and a list
// of squares or pieces is parsed; anything else (past tense, questions, "nothing guards f3",
// "my knight defends the king") is not a claim here and passes. A parsed claim passes when it holds
// for some reading in some position of the context: either owner when none is named, any piece of
// the named kind when no square is named, and also positions after a move named in the sentence and,
// for future or conditional claims, along the verified lines. "From <square>" puts the piece on that
// square, so "your knight won't hit my bishop from f4" is checked as a knight standing on f4.

const PIECE_TYPE = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };
const R_SQ = '[a-h][1-8]';
const R_PIECE = '(pawn|knight|bishop|rook|queen|king)(?:s)?';
const R_OWNER = "(my|our|your|white's|black's|white|black|the|this|that|his)";
// helper words allowed between the piece and the verb; anything else (a comma, "was", "in") ends the parse
const R_FILL = "(?:\\s+(?:is|are|isn't|aren't|now|still|already|also|just|alone|both|then|can|can't|cannot|could|couldn't|will|won't|would|wouldn't|'ll|get|gets|to|not|never|no|longer|takes|back|and|does|doesn't|do|don't|going|suddenly|simply|currently|there|here|really|actually|clearly|easily|even)){0,6}";
// "eyeing", "staring at", "looking at", "aiming at", "sniping at", "targeting": attack claims in other words
const R_VERB = '(attack(?:s|ing)?|hit(?:s|ting)?|guard(?:s|ing)?|defend(?:s|ing)?|protect(?:s|ing)?|cover(?:s|ing)?|check(?:s|ing)?|gives?\\s+check|giving\\s+check|eye(?:s|ing)?|stare(?:s)?\\s+(?:at|down)|staring\\s+(?:at|down)|look(?:s|ing)?\\s+at|aim(?:s|ing)?\\s+at|point(?:s|ing)?\\s+at|target(?:s|ing)?|snip(?:e|es|ing)\\s+at)';
const RELATION_RE = new RegExp(`\\b(?:${R_OWNER}\\s+)?${R_PIECE}(?:'s)?(?:\\s+(?:on|from|at|in)\\s+(${R_SQ}))?(${R_FILL})\\s+${R_VERB}\\b`, 'gi');
// a square ("f7"), a piece ("my bishop on g6"), or both in the other order ("my d5 pawn", "your e3 square")
const TARGET_RE = new RegExp(`\\s*(?:both\\s+)?(?:(?:${R_OWNER}\\s+)?(${R_SQ})(?:\\s+|-)(?:square|(pawn|knight|bishop|rook|queen))\\b|(${R_SQ})\\b(?![-=])|(?:${R_OWNER}\\s+)?${R_PIECE}(?:\\s+on\\s+(${R_SQ}))?\\b)`, 'yi');
// ", and" starts a new clause, so it does not continue a list
const TARGET_SEP_RE = /\s*,(?!\s*and\b)\s*|\s+and\s+|\s*&\s*/y;
// a later list item must end the clause or be followed by a word that keeps the list going, so
// "hits f7 and my knight takes" does not read "my knight" as a second target
const TARGET_END_RE = /(?=\s*$|\s*[,.;:!?)—–]|\s+(?:and|at|from|too|now|both|simultaneously|together|as|for|while|with)\b)/y;
const CHECK_OBJ_RE = /\s+(?:it|him|me|you|(?:my|your|the|his|white's|black's)\s+king)\b/yi;
const FROM_RE = new RegExp(`(?:\\s+(?:at\\s+once|now|too|again|already|still|instantly))*\\s+from\\s+(${R_SQ})\\b`, 'yi');

function ownerColor(word, voss) {
  const w = (word || '').toLowerCase();
  const human = voss === 'w' ? 'b' : voss === 'b' ? 'w' : null;
  if (w === 'my' || w === 'our') return voss || null;
  if (w === 'your') return human;
  if (w.startsWith('white')) return 'w';
  if (w.startsWith('black')) return 'b';
  return null;
}

// Parse the attack, defence and check claims in one sentence.
const SAN_PIECE = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };
export function relationClaims(sentence, voss = null) {
  // "Now Nb8 is still guarding d7": a piece letter and square as the subject is "the knight on b8"
  const text = String(sentence).replace(/[’]/g, "'")
    .replace(/\b([KQRBN])([a-h][1-8])\b(?=\s+(?:is|are|isn't|now|still|already|also|just|keeps|will|won't|can|can't|doesn't|does|no)\b)/g, (m, p, sq) => `the ${SAN_PIECE[p]} on ${sq}`)
    // "my d3 pawn eyes c2": the square before the piece name is where it stands
    .replace(/\b(my|your|his|their|the|that|this)\s+([a-h][1-8])[-\s](pawn|knight|bishop|rook|queen|king)\b(?=\s+(?:is|are|isn't|now|still|already|also|just|eyes|eyeing|hits|hitting|attacks|attacking|guards|guarding|defends|defending|protects|covers|stares|looks|aims|points|targets|can|can't|will|won't|doesn't|does)\b)/gi, (m, o, sq, pc) => `${o} ${pc} on ${sq.toLowerCase()}`);
  if (/\?/.test(text)) return []; // questions assert nothing
  const claims = [];
  for (const m of text.matchAll(RELATION_RE)) {
    let [, owner, noun, onSq, fill] = m;
    const verbRaw = m[5];
    const verb = verbRaw.toLowerCase();
    // "hitting your f4 bishop and eyeing c3", "sitting on your bishop and eyeing d2": the noun is the object of an
    // earlier verb, not the subject of the -ing one
    if (/\band\b/i.test(fill) && /ing\b/.test(verb.split(/\s/)[0])) continue;
    // "your knight escaped my king, grabbed a pawn and now guards g4" (#83): a noun right before "and" is the object of
    // an earlier verb ("the queen takes back and guards f5" keeps its subject); the claim is read with the piece that
    // opens an earlier clause instead, or not at all
    if (/^\s+and\b/i.test(fill)) {
      const sm = [...text.slice(0, m.index).matchAll(/(?:^|[,;:]\s*(?:and\s+|but\s+|so\s+)?)(my|our|your|white's|black's|the|this|that)\s+(pawn|knight|bishop|rook|queen|king)\b(?:\s+on\s+([a-h][1-8]))?/gi)].at(-1);
      if (!sm) continue;
      [owner, noun, onSq] = [sm[1], sm[2], sm[3]];
      fill = fill.replace(/^\s+and\b/i, '');
    }
    // "Keep my queen checking" is an instruction about later play.
    if (verb === 'checking' && /\bkeep\s+$/i.test(text.slice(0, m.index))) continue;
    const isCheck = /check/.test(verb);
    // bare "check" is a verb only after "to" ("is check", "in check" are not claims)
    if (verb === 'check' && !/\bto$/i.test(fill.trim())) continue;
    // "no knight checks", "any rook attacks": a quantifier, not one piece
    if (!owner && /\b(?:no|any|every|each|neither|without)\s*$/i.test(text.slice(0, m.index))) continue;
    let pos = m.index + m[0].length;
    const targets = [];
    let checkObj = false;
    if (isCheck) {
      CHECK_OBJ_RE.lastIndex = pos;
      const o = CHECK_OBJ_RE.exec(text);
      if (o) { pos = CHECK_OBJ_RE.lastIndex; checkObj = true; }
    } else {
      let bad = false;
      for (;;) {
        TARGET_RE.lastIndex = pos;
        const t = TARGET_RE.exec(text);
        if (!t) break;
        if (t[2]) targets.push(t[3] ? { type: PIECE_TYPE[t[3].toLowerCase()], sq: t[2].toLowerCase(), color: ownerColor(t[1], voss) } : { squares: [t[2].toLowerCase()] });
        else if (t[4]) targets.push({ squares: [t[4].toLowerCase()] });
        else {
          const type = PIECE_TYPE[t[6].toLowerCase()];
          if (type === 'k') { bad = true; break; } // "defends the king" is usually not about one square
          targets.push({ type, sq: t[7]?.toLowerCase() || null, color: ownerColor(t[5], voss) });
        }
        pos = TARGET_RE.lastIndex;
        TARGET_SEP_RE.lastIndex = pos;
        if (!TARGET_SEP_RE.exec(text)) break;
        const sepEnd = TARGET_SEP_RE.lastIndex;
        TARGET_RE.lastIndex = sepEnd;
        if (!TARGET_RE.test(text)) break; // "hits f7 and wins": the list ends here
        TARGET_END_RE.lastIndex = TARGET_RE.lastIndex;
        if (!TARGET_END_RE.test(text)) break;
        pos = sepEnd;
      }
      if (bad || !targets.length) continue;
    }
    FROM_RE.lastIndex = pos;
    const from = FROM_RE.exec(text);
    const fromSq = from ? from[1].toLowerCase() : null;
    if (onSq && fromSq && onSq.toLowerCase() !== fromSq) continue;
    // "your rook checks" is often the noun; a check claim needs an object or a square
    if (isCheck && !checkObj && !onSq && !fromSq) continue;
    const clauseStart = Math.max(0, ...[',', ';', ':', '—', '–'].map((c) => text.lastIndexOf(c, m.index) + 1));
    const lead = text.slice(clauseStart, m.index);
    claims.push({
      phrase: text.slice(m.index, from ? FROM_RE.lastIndex : pos).trim(),
      type: PIECE_TYPE[noun.toLowerCase()],
      color: ownerColor(owner, voss),
      sq: (onSq || fromSq || '').toLowerCase() || null,
      // "my knight on b8" says a knight stands on b8; "from f4" only places it there for the claim
      standsOn: !!onSq,
      kind: isCheck ? 'check' : /guard|defend|protect|cover/.test(verb) ? 'defend' : 'attack',
      targets,
      negated: /\b(?:not|never|no\s+longer|cannot)\b|n't\b/i.test(fill),
      future: /\b(?:if|would|will|'ll|after|once|when|unless|could|might|going\s+to)\b|'ll\b|won't|wouldn't|couldn't/i.test(lead + fill),
    });
  }
  return claims;
}

// One result per reading (attacking piece) in this position: true when every target is attacked.
function relationResults(c, board) {
  const colors = c.color ? [c.color] : ['w', 'b'];
  let subjects;
  if (c.sq) {
    const occ = board[c.sq];
    // a present claim about "the knight on b8" needs a knight there (a future one may be about a piece that goes there)
    if (c.standsOn && !c.future && !c.negated && (occ?.type !== c.type || (c.color && occ.color !== c.color))) return [];
    const cols = !c.color && occ?.type === c.type ? [occ.color] : colors;
    subjects = cols.map((color) => ({ type: c.type, color, sq: c.sq }));
  } else {
    subjects = Object.entries(board).filter(([, p]) => p.type === c.type && colors.includes(p.color)).map(([sq, p]) => ({ ...p, sq }));
  }
  return subjects.map((s) => {
    const opp = s.color === 'w' ? 'b' : 'w';
    const targets = c.kind === 'check'
      ? [{ squares: Object.keys(board).filter((q) => board[q].type === 'k' && board[q].color === opp) }]
      : c.targets.map((t) => t.squares ? t : {
        squares: t.sq ? [t.sq] : Object.keys(board).filter((q) => board[q].type === t.type && board[q].color === (t.color || (c.kind === 'attack' ? opp : s.color))),
      });
    return targets.every((t) => t.squares.some((q) => attacksSquare(board, s, q)));
  });
}

export function verifyRelations(text, { fens = [], lines = [], voss = null } = {}) {
  const checked = [], bad = [];
  if (!fens.length) return { checked, bad };
  const claims = relationClaims(text, voss);
  if (!claims.length) return { checked, bad };
  // positions after a move named in the sentence ("Qxd6 and the queen guards f5")
  const moved = [], movedInfo = [];
  for (const f of fens) for (const t of extractSanTokens(text)) {
    try { const c = new Chess(f); const mv = c.move(t.token); moved.push(c.fen()); movedInfo.push(mv); } catch {}
  }
  // A present-tense claim is about the position now: the last context position (after the move just played) and
  // positions after a move the sentence names. The position before the move is not enough ("my knight on b8 guards
  // d7" after the knight left b8 is false).
  const current = [fens[fens.length - 1], ...moved].map(boardOf);
  const all = [...fens.map(boardOf), ...moved.map(boardOf)];
  let later = null;
  for (const c0 of claims) {
    // "after Nf4 your knight ...": the knight is the one that moved there
    const mv = !c0.sq && movedInfo.find((m) => m.piece === c0.type && (!c0.color || m.color === c0.color));
    const c = mv ? { ...c0, sq: mv.to, color: c0.color || mv.color } : c0;
    let ok;
    if (c.negated) {
      // "your knight won't hit my bishop from f4" is about the position after the move: an earlier
      // position where it happens to be true does not make it true (the context also holds fenBefore).
      // A negated claim with no such piece is trivially true.
      const boards = moved.length ? moved.map(boardOf) : [current[0]];
      ok = boards.some((b) => { const results = relationResults(c, b); return !results.length || results.some((r) => !r); });
    } else {
      const boards = c.future ? (later ??= [...all, ...linePositions(fens, lines).map(boardOf)]) : current;
      // a positive claim with no such piece is false
      ok = boards.flatMap((b) => relationResults(c, b)).some(Boolean);
    }
    checked.push({ token: c.phrase, ok, via: ok ? 'attacks on the board' : null });
    if (!ok) bad.push(c.phrase);
  }
  return { checked, bad };
}

// The position with the other side to move, when that is a legal position (the side to move is not in
// check). Used where only a final position is known, so a player's own next moves can be verified.
export function bothSides(fen) {
  const out = [fen];
  try {
    if (new Chess(fen).inCheck()) return out;
    const p = fen.split(' ');
    p[1] = p[1] === 'w' ? 'b' : 'w';
    p[3] = '-';
    const flipped = p.join(' ');
    new Chess(flipped);
    out.push(flipped);
  } catch {}
  return out;
}
