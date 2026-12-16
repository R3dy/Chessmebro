// Player intelligence: evidence accumulated from engine-checked human moves across games.
// No invented scores: only counts, rates with sample sizes, and concrete examples.
import { hangingOutcome } from './callback-history.js';
import { listGames } from './store.js';
import { TAG_INFO, CATEGORY_LABEL, retagGame, hungByPly } from './chess/analysis.js';
import { SAN_RE } from './chess/motifs.js';
import { playedRefs, recordedMoves } from './verify.js';
import { gameNumbers } from './game-numbers.js';
import { piecesOfTag, pieceOfSan, subtypeOf, hungOfTag } from './habit-kinds.js';
import { COUNT_CAP } from './numwords.js';

const LESSON_TO_EVIDENCE = {
  tactics: ['tactical_oversights'], threat_awareness: ['missed_threats'], calculation: ['calculation'], development: ['development'],
  king_safety: ['king_safety'], pawn_structure: ['pawn_structure'], exchanges: ['exchanges'], piece_activity: ['positional_planning'],
  planning: ['positional_planning'], prophylaxis: ['missed_threats', 'positional_planning'], initiative: ['positional_planning'],
  endgame: ['endgame'], conversion: ['conversion'],
};

export function patternLabel(count, games) {
  if (count >= 3 && games >= 2) return 'recurring';
  if (count >= 2) return 'emerging';
  return 'isolated';
}

// excludeId: leave one game out (the game in progress), for a profile that stays fixed while it is played.
// Issue #29: games saved before the fix tagged "Allowed a forced mate" on the best move once mate was already forced.
// Those moves did not allow anything; leave the tag out of the profile.
const staleMateTag = (hm, t) => t.tag === 'allowed_mate' && (hm.isBest || ['best', 'great', 'brilliant'].includes(hm.classification) || (hm.bestCpHuman ?? 0) <= -9000);

// Issue #38: a tag is written before Voss replies ("left the queen on d1 en prise; best reply Rxd1 wins it"), and
// read later as if the capture happened ("16.Qd1 handed me a queen" when Voss played 16...Ra8). Evidence states what
// Voss actually played next: "left the queen on d1 en prise; I did not take it (I played 16...Ra8)". A move the
// engine only suggested is not named, so it cannot be quoted back as played.
// `played` (earlier-game evidence only): the game's played moves ({ labels, sans } sets, as from playedRefs). With it,
// a reply that is not on record is not named, and any other move the text names but nobody played there (the engine's
// suggestion, a threat) is dropped, so old stored text ("best reply Rxd1 wins it") cannot reach a prompt.
export function outcomeDetail(t, hm, moves, played = null) {
  const out = outcomeText(t, hm, moves, played);
  return played ? scrubUnplayed(out, played) : out;
}
function outcomeText(t, hm, moves, played) {
  const d = String(t.detail || '');
  const unknown = '(my reply is not on record)';
  const next = (moves || []).find((m) => m.ply === hm.ply + 1);
  const outcome = (sq) => {
    const { capture, escaped, unknown } = hangingOutcome(moves, hm.ply, sq);
    if (capture === next) return `I took it with ${next.label}`;
    if (capture) return `I played ${next.label} first, then took it with ${capture.label}`;
    if (escaped) return `I played ${next.label} and it got away with ${escaped.label}`;
    if (unknown) return `I played ${next.label} instead of taking it immediately; later outcome unknown`;
    return `I did not take it (I played ${next.label})`;
  };
  let m;
  // "...; gxh6 wins it" (issue #72): the capture wins it, though the engine's top reply was another move
  if (t.tag === 'hung_piece' && (m = /^(.*?) left the (\w+) on ([a-h][1-8]) en prise; (best reply )?(\S+) wins it$/.exec(d))) {
    const [, label, piece, sq, best, reply] = m;
    if (!next) return played ? `${label} left the ${piece} on ${sq} en prise ${unknown}` : `${label} left the ${piece} on ${sq} en prise (${best ? "the engine's best reply " : ''}${reply} would win it)`;
    return `${label} left the ${piece} on ${sq} en prise; ${outcome(sq)}`;
  }
  if (t.tag === 'dropped_pawn' && (m = /^(.*?) dropped the pawn on ([a-h][1-8]) to (\S+)$/.exec(d))) {
    const [, label, sq, reply] = m;
    if (!next) return played ? `${label} left the pawn on ${sq} en prise ${unknown}` : `${label} left the pawn on ${sq} en prise (the engine's best reply ${reply} would win it)`;
    return `${label} left the pawn on ${sq} en prise; ${outcome(sq)}`;
  }
  if (t.tag === 'walked_into_tactic' && (m = /^(.*?) allowed (\S+?),? (?:\(([^)]*)\)|which wins material a few moves later)/.exec(d))) {
    const [, label, reply, motifs] = m;
    const what = motifs ? `a ${motifs.split(', ')[0].replace(/_/g, ' ')}` : 'a tactic that wins material';
    if (!next) return played ? `${label} allowed ${what} ${unknown}` : `${label} allowed ${what} (the engine's best reply ${reply} would start it)`;
    return next.san.replace(/[+#]/g, '') === reply.replace(/[+#]/g, '') ? `${label} allowed ${what}, and I played it: ${next.label}` : `${label} allowed ${what}; I did not play it (I played ${next.label})`;
  }
  if (t.tag === 'missed_threat' && (m = /^Before (.*?), I was threatening (\S+); it still works afterwards$/.exec(d))) {
    const [, label, threat] = m;
    if (!next) return played ? `Before ${label}, I was threatening a move that still worked afterwards ${unknown}` : d;
    return next.san.replace(/[+#]/g, '') === threat.replace(/[+#]/g, '') ? `${d}, and I played it: ${next.label}` : `Before ${label}, I was threatening a move that still worked afterwards; I did not play it (I played ${next.label})`;
  }
  if (played && t.tag === 'missed_tactic' && (m = /^Missed \S+ \(([^)]*)\) — played (.*) instead$/.exec(d))) return `Missed a stronger move (${m[1]}) — played ${m[2]} instead`;
  if (played && t.tag === 'parried_threat' && (m = /^(.*?) dealt with my threat of \S+$/.exec(d))) return `${m[1]} dealt with my threat`;
  if (played && t.tag === 'allowed_mate' && (m = /^(.*?) allowed a forced mate/.exec(d))) return `${m[1]} allowed a forced mate`;
  // "By move 10: Nb1, Bc1 undeveloped": pieces at home, not moves, so the scrub below must not drop them
  if (played && t.tag === 'development_issue') return d.replace(/\b([NB])([a-h][18])\b(?=[^:]*(?:undeveloped|still at home))/g, (m, p, sq) => `the ${sq} ${p === 'N' ? 'knight' : 'bishop'}`);
  if (played) return d.replace(/ cp worse than \S+?(\)?)$/, " cp worse than the engine's choice$1");
  return d;
}

// Drop move names from earlier-game text that were not played in that game: numbered ones must match number, colour
// and move; bare ones must have been played by someone in the game. Squares ("the queen on d1") are kept.
export function scrubUnplayed(text, played) {
  return String(text || '').replace(new RegExp(SAN_RE.source, 'g'), (all, tok) => {
    if (/^[a-h][1-8][+#]?$/.test(tok)) return all;
    const san = tok.replace(/[+#!?]/g, '');
    const m = all.match(/^(\d+)\.(\.\.)?/);
    const ok = m ? played.labels.has(`${m[1]}${m[2] ? '...' : '.'}${san}`) : played.sans.has(san);
    return ok ? all : 'another move';
  });
}

// all: the games to build it from (default: every stored game).
export function buildProfile(excludeId = null, all = listGames()) {
  all = all.map(retagGame); // games stored before #72 get the hung-piece tags they are missing
  const nums = gameNumbers(all);
  const games = all.filter((g) => g.humanMoves?.length && g.id !== excludeId);
  const evidence = [];
  const perGame = [];
  const moves = [];
  games.forEach((g) => {
    const n = nums.get(g.id);
    const played = playedRefs([g]);
    const date = g.createdAt.slice(0, 10);
    const gs = { gameId: g.id, game: n, date, result: g.result, humanColor: g.humanColor, status: g.status, humanMoves: g.humanMoves.length, negatives: {}, positives: {} };
    let lists = null;
    const push = (hm, t) => {
      const info = TAG_INFO[t.tag] || {};
      const e = { id: `G${n}-${hm.ply}-${t.tag}`, gameId: g.id, game: n, date, ply: hm.ply, label: hm.label, san: hm.san, best: hm.bestSan,
        cpLoss: hm.cpLoss, tag: t.tag, tagLabel: info.label, category: info.category, polarity: info.polarity, detail: outcomeDetail(t, hm, recordedMoves(g), played), fen: hm.fenBefore, at: hm.at,
        // the pieces it is about (for a hung piece, each piece left en prise) and its kind, for "usually" and "most often"
        pieces: hm.san ? hungOfTag(t, hm, t.tag === 'hung_piece' ? (lists ||= hungByPly(g)).get(hm.ply) : null, recordedMoves(g).find((m) => m.ply === hm.ply + 1)).pieces : [], kind: subtypeOf(t) };
      evidence.push(e);
      const bucket = info.polarity > 0 ? gs.positives : gs.negatives;
      bucket[info.category] = (bucket[info.category] || 0) + 1;
    };
    for (const hm of g.humanMoves) {
      moves.push({ game: n, at: hm.at, phase: hm.phase, cpLoss: hm.cpLoss, classification: hm.classification });
      for (const t of hm.tags || []) if (!staleMateTag(hm, t)) push(hm, t);
    }
    for (const gt of g.gameTags || []) push(gt, gt);
    perGame.push(gs);
  });

  const byTag = {};
  for (const e of evidence) {
    const t = (byTag[e.tag] ||= { tag: e.tag, label: e.tagLabel, category: e.category, polarity: e.polarity, count: 0, games: new Set(), examples: [] });
    t.count++; t.games.add(e.game); t.examples.push(e);
  }
  // counts by piece and by kind (Arbiter, 6c04da2: the report called the queen "the usual victim" of 33 hung pieces when
  // 17 were bishops and 7 queens; the examples it was shown are the costliest, which are queens)
  const countBy = (list, f) => Object.entries(list.reduce((o, e) => { for (const k of f(e)) o[k] = (o[k] || 0) + 1; return o; }, {})).sort((a, b) => b[1] - a[1]);
  const tags = Object.values(byTag).map((t) => ({ ...t, games: t.games.size, pattern: patternLabel(t.count, t.games.size),
    byPiece: countBy(t.examples, (e) => (e.pieces?.length ? e.pieces : e.san ? [pieceOfSan(e.san)] : [])),
    byKind: countBy(t.examples, (e) => (e.kind ? [e.kind] : [])),
    examples: t.examples.sort((a, b) => b.cpLoss - a.cpLoss).slice(0, 4) }));
  tags.sort((a, b) => b.count - a.count);

  const phaseStats = {};
  for (const m of moves) {
    const p = (phaseStats[m.phase] ||= { moves: 0, totalLoss: 0, blunders: 0, mistakes: 0 });
    p.moves++; p.totalLoss += Math.min(m.cpLoss || 0, 1000);
    if (m.classification === 'blunder') p.blunders++;
    if (m.classification === 'mistake') p.mistakes++;
  }
  for (const p of Object.values(phaseStats)) p.avgCpLoss = Math.round(p.totalLoss / Math.max(1, p.moves));

  const threatsMissed = byTag.missed_threat?.count || 0, threatsParried = byTag.parried_threat?.count || 0;

  // lessons taught and what happened afterwards
  const lessons = [];
  games.forEach((g) => {
    for (const d of g.decisions || []) {
      if (d.lesson?.teach && d.lesson.category !== 'none') {
        lessons.push({ id: `L${nums.get(g.id)}-${d.ply}`, game: nums.get(g.id), gameId: g.id, ply: d.ply, at: d.at, category: d.lesson.category, concept: d.lesson.concept, takeaway: d.lesson.takeaway });
      }
    }
  });
  const followUps = [];
  const seenCats = new Set();
  for (const l of lessons) {
    if (seenCats.has(l.category)) continue;
    seenCats.add(l.category);
    const cats = LESSON_TO_EVIDENCE[l.category] || [];
    const rel = evidence.filter((e) => cats.includes(e.category));
    const before = rel.filter((e) => e.at < l.at), after = rel.filter((e) => e.at > l.at);
    const movesBefore = moves.filter((m) => m.at < l.at).length, movesAfter = moves.filter((m) => m.at > l.at).length;
    const count = (arr, pol) => arr.filter((e) => e.polarity === pol).length;
    followUps.push({ lessonId: l.id, concept: l.concept, category: l.category, taughtIn: `game ${l.game}, ply ${l.ply}`,
      movesBefore, movesAfter, mistakesBefore: count(before, -1), mistakesAfter: count(after, -1), goodBefore: count(before, 1), goodAfter: count(after, 1),
      evidenceAfter: after.slice(-4).map((e) => e.id) });
  }

  return { games: perGame, gamesCount: games.length, humanMoves: moves.length, tags, evidence, phaseStats,
    threats: { missed: threatsMissed, parried: threatsParried }, lessons, followUps };
}

// "x4 across 3 game(s)"; above five no number (#77: Voss gives no exact running count above five)
const capped = (t) => (t.count > COUNT_CAP ? `more than ${COUNT_CAP} times (give no number; say it is a repeat in your own words)` : `x${t.count}`)
  + ` across ${t.games > COUNT_CAP ? `more than ${COUNT_CAP}` : t.games} game(s)`;
// Compact text for in-game prompts.
export function profileSummaryText(profile, currentGameId) {
  const prev = profile.games.filter((g) => g.gameId !== currentGameId);
  if (!prev.length && !profile.evidence.some((e) => e.gameId === currentGameId)) return 'No previous games recorded with this player.';
  const lines = [`Games recorded with this player: ${profile.gamesCount} (${profile.humanMoves} of their moves analysed).`];
  const neg = profile.tags.filter((t) => t.polarity < 0 && t.pattern !== 'isolated').slice(0, 5);
  const pos = profile.tags.filter((t) => t.polarity > 0 && t.count >= 2).slice(0, 3);
  for (const t of neg) {
    const ex = t.examples.slice(0, 2).map((e) => `game ${e.game} ${e.label}: ${e.detail}`).join(' | ');
    lines.push(`- ${t.pattern.toUpperCase()} weakness: ${t.label} ${capped(t)}. e.g. ${ex}`);
  }
  for (const t of pos) lines.push(`- Strength: ${t.label} ${capped(t)}.`);
  if (profile.threats.missed + profile.threats.parried >= 2) lines.push(`- Threat awareness: parried ${profile.threats.parried} of ${profile.threats.missed + profile.threats.parried} serious threats.`);
  const lastLessons = profile.lessons.slice(-3).map((l) => `game ${l.game}: "${l.concept}"`);
  if (lastLessons.length) lines.push(`- Lessons you already taught: ${lastLessons.join('; ')}.`);
  if (lines.length === 1) lines.push('- No recurring patterns yet (too little evidence).');
  return lines.join('\n');
}

// Previous instances of the same negative tag (for "you did this before" callbacks), most recent first, each game
// named the way the player sees it ("last game (game 3)"), with the exact count before this move.
export function tendencyMatches(profile, tags, gameId, ply) {
  const out = [];
  const earlier = profile.games.filter((g) => g.gameId !== gameId).sort((a, b) => b.game - a.game);
  const ago = new Map(earlier.map((g, i) => [g.gameId, i + 1]));
  const name = (e) => { const n = ago.get(e.gameId); return `${n === 1 ? 'last game' : `${n} games ago`} (game ${e.game})`; };
  for (const t of tags.filter((x) => x.polarity < 0)) {
    const prior = profile.evidence.filter((e) => e.tag === t.tag && !(e.gameId === gameId && e.ply >= ply));
    const recent = [...prior].sort((a, b) => (a.gameId === gameId ? 0 : ago.get(a.gameId) ?? 1e9) - (b.gameId === gameId ? 0 : ago.get(b.gameId) ?? 1e9) || b.ply - a.ply);
    if (prior.length) out.push({ tag: t.tag, label: TAG_INFO[t.tag]?.label, priorCount: prior.length, priorGames: new Set(prior.map((e) => e.gameId)).size,
      instances: recent.slice(0, 4).map((e) => ({ id: e.id, where: e.gameId === gameId ? `earlier this game, ${e.label}` : `${name(e)}, ${e.label}`, detail: e.detail })) });
  }
  return out;
}

export function reportInput(profile) {
  const lines = [`Games: ${profile.gamesCount}. Human moves analysed: ${profile.humanMoves}.`];
  for (const g of profile.games) lines.push(`Game ${g.game} (${g.date}, played ${g.humanColor === 'w' ? 'White' : 'Black'}, ${g.status === 'over' ? 'result ' + (g.result || '?') : 'unfinished'}, ${g.humanMoves} moves): mistakes by category ${JSON.stringify(g.negatives)}; good signs ${JSON.stringify(g.positives)}`);
  lines.push('\nPhase stats (average centipawn loss per move, counts):');
  for (const [p, s] of Object.entries(profile.phaseStats)) lines.push(`- ${p}: ${s.moves} moves, avg loss ${s.avgCpLoss}, blunders ${s.blunders}, mistakes ${s.mistakes}`);
  lines.push(`\nThreat handling: parried ${profile.threats.parried}, missed ${profile.threats.missed}.`);
  lines.push('\nEvidence by tag (pattern labels are computed: recurring = 3+ times across 2+ games):');
  for (const t of profile.tags) {
    lines.push(`- [${t.polarity > 0 ? 'STRENGTH' : 'WEAKNESS'}] ${t.label} (${CATEGORY_LABEL[t.category]}): ${t.count}x in ${t.games} game(s) -> ${t.pattern}`);
    if (t.byPiece?.length && t.count >= 3) lines.push(`    by ${t.tag === 'hung_piece' ? 'piece left en prise (a move can leave two)' : 'piece moved'}: ${t.byPiece.map(([p, n]) => `${p} ${n}`).join(', ')}; most often: ${mostOften(t.byPiece)}`);
    if (t.byKind?.length && t.count >= 3) lines.push(`    by kind: ${t.byKind.map(([k, n]) => `${k} ${n}`).join(', ')}; most often: ${mostOften(t.byKind)}`);
    for (const e of t.examples) lines.push(`    ${e.id}: game ${e.game}, ${e.label} — ${e.detail}${e.best && e.best !== e.san ? ` (engine preferred ${e.best})` : ''}`);
  }
  lines.push('\nLessons taught and what happened after (same category):');
  if (!profile.followUps.length) lines.push('- none yet');
  for (const f of profile.followUps) lines.push(`- ${f.lessonId} "${f.concept}" [${f.category}] taught ${f.taughtIn}: before = ${f.mistakesBefore} mistakes / ${f.goodBefore} good signs in ${f.movesBefore} moves; after = ${f.mistakesAfter} mistakes / ${f.goodAfter} good signs in ${f.movesAfter} moves. Evidence after: ${f.evidenceAfter.join(', ') || 'none'}`);
  return lines.join('\n');
}

// "bishop", or "bishop and knight" on a tie
const mostOften = (counts) => counts.filter(([, n]) => n === counts[0][1]).map(([k]) => k).join(' and ');

// The piece a hung-piece tag (or another tag) was about most often, from the profile's counts: [piece, ...ties].
export function topPieces(profile, tag = 'hung_piece') {
  const t = profile.tags.find((x) => x.tag === tag);
  if (!t?.byPiece?.length) return [];
  return t.byPiece.filter(([, n]) => n === t.byPiece[0][1]).map(([p]) => p);
}
