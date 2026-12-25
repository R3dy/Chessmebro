import { NAMES, nullMoveFen } from './chess/board.js';
import { moverType } from './verify-motion.js';
import { narrowInterval, narrowThen } from './verify-sequence.js';
import { nameAfterCut } from './verify-position.js';
import { parrySubjects } from './verify-history.js';
import { matchesRankSubject, rankSubjects, parryDetail, rankPly, repeatedParries } from './verify-choices.js';
import { defenseRate, mentionsTally } from './verify-tallies.js';
import { mentionsResults, repeatedOffer, narrowTarget, phraseStreak, withResults } from './verify-comparisons.js';
// The written review ranges over many positions. Only send sentences about
// game history through the callback gate. The final board alone cannot
// validate the prose attached to an arbitrary earlier ply of this game.
import { REF_RE, resolveRef } from './verify-callbacks.js';
import { lowerPawnMoves, splitSentences, verifyText } from './verify.js';
import { freeChecks, mentionsGainMove } from './verify-families.js';
import { currentClauses, linkedTurn } from './verify-claims.js';
import { boardEvidence, consequenceChecks, moveReferences, retainedTurn } from './verify-consequences.js';

function mentionsHistory(text, past) {
  const named = [...text.matchAll(REF_RE)].some((m) => !resolveRef(m[0], past.callbacks, text)?.current);
  return named || /\bgame with \d+\./i.test(text) || /both times a king move (?:ignored|stopped)|moving the same piece|castled yet again|different pawn this time|game after game|souvenirs from you|that pawn left [a-h][1-8] on move/i.test(text) || mentionsTally(text) || repeatedOffer(text) || mentionsResults(text) || /\b(?:games|round|game (?:opening with|playing) it|(?:every|each|earlier) game|every time we meet|between us|previously|before last)\b/i.test(text);
}

// Walk the mapped fields once. Neither a current-game failure nor a
// historical failure may change the position for the next sentence.
export function checkReview(review, ctx) {
  ctx = withResults(ctx);
  const { history, voss, past } = ctx;
  const positions = boardEvidence();
  // A recovered single rank can be the remnant of a longer account.
  // Rebuild only the details the author actually cited. The normal
  // consequence checks below still have to prove the resulting sentence.
  function reviewDetail(raw, sentence, links) {
    // Linked lists can establish the cited first choices independently
    // of a collective assertion about the threats each move answered.
    if (links?.length > 1 && /^\d+\./.test(raw) && /\b(?:all|each)\b.*\bthreat\w*\b.*\b(?:top|first) choice/i.test(raw)
        && !/\b(?:never|not|neither|none|no|if|would)\b/i.test(raw)) {
      const group = raw.match(/\b\d+\.+[KQRBN]?[a-h1-8]?x?[a-h][1-8][+#]?/g) ?? [];
      const turns = group.map(label => history.find(h => h.label === label));
      if (turns.length === links.length && turns.every((h, i) => h && h.color !== voss &&
          (!i || h.ply > turns[i - 1].ply) && links.some(l => l.ply === h.ply &&
          (!l.label || l.label === h.label) && (!l.fenBefore || l.fenBefore === h.fenBefore)))) {
        const proof = consequenceChecks(raw, { history, voss, links, written: true, positions, engine: ctx.engine });
        if (proof.some(c => !c.ok)) return rankedGroup(group, turns.at(-1), links) ?? sentence;
      }
    }
    const rank = /^(\d+\.+\S+) was the engine's top choice\.$/.exec(sentence);
    if (!rank || sentence === raw) return sentence;
    const move = history.find(h => h.label === rank[1]);
    if (!move || move.color === voss) return sentence;
    if (links?.some(l => l.ply === move.ply) && move.threat &&
        /\b(?:parry|parried|answered|stopped) (?:my )?threats?\b/i.test(raw) &&
        move.tags?.some(t => t.tag === 'parried_threat')) {
      const detail = move.label + ' parried my threat of ' + move.threat + '.';
      const proof = consequenceChecks(detail, { history, voss, links, written: true, positions, engine: ctx.engine });
      if (proof.length && proof.every(c => c.ok)) return detail;
    }
    // Use only explicit dates in order. Near ties in the grade's top
    // tier do not establish first place.
    const labels = raw.match(/\b\d+\.+[KQRBN]?[a-h1-8]?x?[a-h][1-8][+#]?/g) ?? [];
    return rankedGroup(labels.slice(0, labels.indexOf(move.label) + 1), move, links) ?? sentence;
  }

  function rankedGroup(labels, move, links) {
    if (!move || move.color === voss) return;
    const group = [];
    for (const label of labels) {
      const h = history.find(t => t.label === label);
      const grade = h && ctx.engine?.positions?.find(p => p.fen === h.fenBefore);
      if (h && h.color === move.color && grade?.top?.[0]?.replace(/[+#]$/, '') === h.san &&
          (!links?.length || links.some(l => l.ply === h.ply)) && h.ply > (group.at(-1)?.ply ?? 0)) group.push(h);
    }
    if (group.length < 2 || group.at(-1) !== move) return;
    return group.slice(0, -1).map(h => h.label).join(', ') + ' and ' + move.label + " were the engine's first choices.";
  }

  function clean(item, key, strength = false) {
    if (!item?.[key]) return;
    const ply = item.ply ?? (item.refs?.length === 1 ? item.refs[0].ply : null);
    const links = item.ply == null ? item.refs : [{ ply }];
    const reviewLinks = !item.refs?.length ? links : item.ply == null || item.refs.every(r => r.ply === item.ply)
      ? item.refs : [...links, ...item.refs];
    const adviceLink = reviewLinks?.length ? linkedTurn(reviewLinks, history, past?.callbacks?.current) ?? null : undefined;
    const linked = ply == null ? null : history.find(m => m.ply === ply);
    let subject = linked;
    // Distinguish sentence endings like "at ply 24." from "24. Nc3".
    const sentences = splitSentences(item[key]).flatMap(s => s.split(/(?<=\bply \d+\.)\s+|(?<=\d\.)\s+(?=[A-Z][a-z]{2,}\b)/i));
    const kept = [];
    let antecedents = [];
    let prior, rankTurn, cut, lastRaw;
    for (let raw of sentences) {
      // Only adjacent accepted sentences can supply an implied subject.
      const previous = prior, priorPly = rankTurn, previousCut = cut;
      rankTurn = rankPly(raw, undefined, priorPly);
      prior = undefined;
      // A narrowed or missing observation no longer supplies the
      // antecedent for a claim about a recurring pattern.
      if ((!previous || /\b(?:top choice|first choices|parried my threat of)\b/i.test(previous)) &&
          /^(?:that|this|it)(?: is|['’]s) (?:a |the )?(?:pattern|habit)\b.*\bgames\b/i.test(raw)) {
        // A legacy strength may contain just the orphaned callback.
        // Its own dated links can still substantiate a current-game
        // observation. Never infer recurrence from those links.
        if (!strength || sentences.length !== 1 || !(links?.length >= 2)) continue;
        const moves = links.map(l => history.find(h => h.ply === l.ply &&
          (!l.label || h.label === l.label) && (!l.fenBefore || h.fenBefore === l.fenBefore)));
        if (moves.some(h => !h)) continue;
        raw = rankedGroup(moves.map(h => h.label), moves.at(-1), links);
        if (!raw) continue;
      }
      // A cut earlier sentence may have supplied the antecedents. Restore
      // explicit names from the two links, then check both recorded ranks.
      const dated = narrowThen(raw, lastRaw, history);
      lastRaw = raw;
      let named = narrowInterval(narrowTarget(nameAfterCut(dated, cut), previous), history, voss);
      const development = /^(\d+\.+Q[a-h][1-8][+#]? .+?) while (?:my|your) pieces were undeveloped[.!]?$/i.exec(named);
      if (development && consequenceChecks(named, { history, voss, links, written: true, positions })
          .some(c => !c.ok && /pieces were undeveloped/i.test(c.token))) named = development[1] + '.';
      const stopped = /^(\d+\.+\S+) (?:stopped|answered|parried) my (\S+) (?:idea|threat) and cost you (?:very little|almost nothing)[.!]?$/i.exec(named);
      if (stopped && linked?.label === stopped[1] && linked.color !== voss && linked.threat === stopped[2] &&
          linked.fenBefore && linked.fenAfter && linked.uci && linked.realThreat &&
          Number.isFinite(linked.bestCpHuman) && Number.isFinite(linked.playedCpHuman)) {
        const from = linked.uci.slice(0, 2), to = linked.uci.slice(2, 4);
        const reply = positions.legal(linked.fenAfter).find(m => m.san === stopped[2]);
        const prior = nullMoveFen(linked.fenBefore);
        const threat = prior && positions.legal(prior).find(m => m.san === stopped[2]);
        // The reply may remain legal but lose its attack on this unit.
        if (reply && threat && reply.lan === threat.lan && positions.board(threat.after).attackers(from, voss).includes(threat.to)
            && !positions.board(reply.after).attackers(to, voss).includes(reply.to)) {
          named = linked.label + ' moved your ' + NAMES[moverType(linked)] + ' out of the line of ' + reply.san + '.';
        }
      }
      cut = raw;
      if (/^Both were the (?:engine|computer|stockfish)['’]s (?:first|top) choice[.!]?$/i.test(raw)) {
        const moves = links?.map(l => history.find(h => h.ply === l.ply));
        const labels = moves?.map(h => h?.label);
        if (labels?.length !== 2 || !labels.every(Boolean) || labels[0] === labels[1]) continue;
        if (antecedents.length && (antecedents.length !== 2 ||
            !moves.some((h, i) => matchesRankSubject(antecedents[0], h, voss) &&
              matchesRankSubject(antecedents[1], moves[1 - i], voss)))) continue;
        named = raw.replace(/^Both/i, labels.join(' and '));
      }
      // A recorded first place can support praise for finding a move,
      // even when the engine did not evaluate every alternative.
      const praise = /^(\d+\.(?:\.\.)?\S+) was the only (?:good|reasonable|strong) (?:move|option)(?: in (?:the|this) position)?,? and (you|I) found it[.!]?$/.exec(named);
      const narrower = praise && linked?.label === praise[1] && (linked.color === voss) === (praise[2] === 'I')
        ? named.replace(/only .+?(?=,? and )/, "engine's top choice") : named;
      let sentence = phraseStreak(narrower, { ...ctx, reviewLinks: links }, adviceLink, previous, previousCut, positions);
      sentence = reviewDetail(raw, sentence, links);
      // A separately named group can fail without discrediting the
      // earlier, individually dated move. Check the retained prefix anew.
      if (/\b(?:each|both|all|never|neither)\b.*\bthreats?\b/i.test(sentence)) {
        const clause = currentClauses(sentence, past);
        const refs = moveReferences(clause, history, voss);
        const groups = parrySubjects(clause, refs.refs, voss);
        if (groups.some(g => g.cut != null)) {
          const checks = consequenceChecks(clause, { history, voss, subject, linked, engine: ctx.engine,
            links, written: true, positions, resolved: refs });
          const failed = groups.find(g => checks.some(c => !c.ok && c.span &&
            (c.span[0] === g.span[0] || g.parts.some(p => p.interval?.span[0] === c.span[0] ||
              p.interval?.anchor?.span[0] === c.span[0] ||
              p.owners.some(owner => owner.span[0] === c.span[0])))));
          if (failed?.cut != null) sentence = sentence.slice(0, failed.cut).trimEnd() + '.';
        }
      }
      let detail = parryDetail(sentence, history, voss, links, priorPly);
      if (detail?.narrow) {
        sentence = detail.narrow;
        detail = parryDetail(sentence, history, voss, links, priorPly);
      }
      const text = sentence.replace(/’/g, "'");
      const current = currentClauses(text, past);
      const resolved = moveReferences(current, history, voss);
      // Keep explicit subjects across short asides, even if the sentence
      // was cut. Links may supply dates, never substitute different moves.
      const subjects = rankSubjects(resolved.refs);
      if (subjects.length) antecedents = subjects;
      const nominations = [];
      let replyStarts, checks;

      // A frequency followed by worked examples has two scopes.
      // Check the rate against all grades, and each reply against
      // its own numbered board, just as for a standalone example.
      const rate = defenseRate(text);
      const examples = rate && text.indexOf(':', rate.index + rate[0].length);
      const datedExamples = examples > 0 && resolved.refs.some(r => r.t.numbered);
      if (datedExamples && (mentionsHistory(text.slice(examples + 1), past) ||
          !verifyText(sentence.slice(0, examples), ctx).ok ||
          resolved.refs.some(r => r.t.numbered && (!r.move || r.invalid)))) continue;
      if (!datedExamples && mentionsHistory(text, past)) {
        // Full speech verification also checks the current clauses.
        const verdict = verifyText(sentence, { ...ctx, previous, priorPly, reviewTurn: subject, reviewLinks });
        if (!verdict.ok) continue;
        checks = verdict.checked;
        // Only replies already verified on a hypothetical continuation
        // must avoid a second legality check on the actual game board.
        replyStarts = new Set(verdict.checked.filter(c => c.ok && c.origin && c.after && c.span).map(c => c.span[0]));
      } else {
        if (repeatedParries(current, history, voss, true, links, detail)?.ok === false) continue;
        checks = consequenceChecks(current, { history, voss, subject, linked, previous,
          engine: ctx.engine, links, written: true, positions, resolved, nominations });
        if (checks.some(c => !c.ok)) continue;
      }
      // Proposals and explicit played moves have a specific board to replay.
      // A general material claim cannot be checked on the final board.
      if ((mentionsGainMove(current) || nominations.length) && freeChecks(lowerPawnMoves(current).text, {
        history, voss, subject: linked ?? subject, links, nominations, previous, proposalsOnly: true, replyStarts,
      }).some(c => !c.ok)) continue;
      subject = retainedTurn(current, history, subject, voss, resolved);
      kept.push(sentence);
      prior = sentence;
      rankTurn = rankPly(current, checks, priorPly, { history, voss, links, resolved });
      cut = undefined;
    }
    if (kept.length !== sentences.length || kept.some((s, i) => s !== sentences[i])) item[key] = kept.join(' ');
  }
  clean(review, 'headline');
  clean(review, 'summary');
  for (const m of review.keyMoments || []) {
    // The modal renders the saved label. A legacy record can omit it,
    // but conflicting metadata cannot identify the subject of praise.
    const turn = history.find(h => h.ply === m.ply);
    if (turn) {
      if ((m.label && m.label !== turn.label) || (m.fenBefore && m.fenBefore !== turn.fenBefore)) m.comment = '';
      m.label = turn.label;
    }
    clean(m, 'comment');
  }
  for (const s of review.strengths || []) clean(s, 'text', true);
  for (const i of review.improvements || []) {
    for (const key of ['focus', 'why', 'habit']) clean(i, key);
  }
}
