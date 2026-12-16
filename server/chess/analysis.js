// Turning engine numbers + board features into judgements: move classification,
// evidence tags for the player profile, significance, prediction matching, diffs.
import { winChances, scoreCp, MATE_CP } from '../engine.js';
import * as B from './board.js';
import { leftEnPrise } from './motifs.js';

export const TAG_INFO = {
  hung_piece: { category: 'tactical_oversights', polarity: -1, label: 'Left a piece en prise' },
  dropped_pawn: { category: 'tactical_oversights', polarity: -1, label: 'Dropped a pawn' },
  walked_into_tactic: { category: 'tactical_oversights', polarity: -1, label: 'Walked into a tactic' },
  allowed_mate: { category: 'tactical_oversights', polarity: -1, label: 'Allowed a forced mate' },
  missed_tactic: { category: 'tactical_oversights', polarity: -1, label: 'Missed a winning tactic' },
  found_tactic: { category: 'tactical_oversights', polarity: 1, label: 'Found a winning tactic' },
  missed_threat: { category: 'missed_threats', polarity: -1, label: "Missed the opponent's threat" },
  parried_threat: { category: 'missed_threats', polarity: 1, label: "Correctly parried the opponent's threat" },
  calculation_error: { category: 'calculation', polarity: -1, label: 'Forcing sequence that backfired' },
  only_move: { category: 'calculation', polarity: 1, label: 'Found the only good move' },
  bad_exchange: { category: 'exchanges', polarity: -1, label: 'Unfavourable exchange' },
  development_issue: { category: 'development', polarity: -1, label: 'Development problem' },
  good_development: { category: 'development', polarity: 1, label: 'Healthy development' },
  king_safety_issue: { category: 'king_safety', polarity: -1, label: 'Weakened own king' },
  pawn_structure_issue: { category: 'pawn_structure', polarity: -1, label: 'Created a pawn weakness' },
  positional_inaccuracy: { category: 'positional_planning', polarity: -1, label: 'Aimless/positional inaccuracy' },
  strong_quiet_move: { category: 'positional_planning', polarity: 1, label: 'Strong quiet move' },
  endgame_error: { category: 'endgame', polarity: -1, label: 'Endgame technique error' },
  conversion_failure: { category: 'conversion', polarity: -1, label: 'Let a winning position slip' },
  converted_advantage: { category: 'conversion', polarity: 1, label: 'Converted a winning position' },
};

export const CATEGORY_LABEL = {
  missed_threats: 'Missed opponent threats', tactical_oversights: 'Tactical oversights', calculation: 'Calculation',
  positional_planning: 'Positional planning', development: 'Piece development', king_safety: 'King safety',
  pawn_structure: 'Pawn structure', exchanges: 'Exchange decisions', conversion: 'Converting winning positions', endgame: 'Endgame technique',
};

const clampCp = (cp) => Math.max(-1500, Math.min(1500, cp));

// cps are from the mover's point of view
export function classifyMove({ bestCp, playedCp, isBest, secondCp, isRecapture, isSacrifice }) {
  const wcLoss = Math.max(0, winChances(bestCp) - winChances(playedCp));
  const cpLoss = Math.max(0, clampCp(bestCp) - clampCp(playedCp));
  let cls;
  if (isBest || cpLoss <= 8) cls = 'best';
  else if (wcLoss >= 0.3) cls = 'blunder';
  else if (wcLoss >= 0.2) cls = 'mistake';
  else if (wcLoss >= 0.1) cls = 'inaccuracy';
  else if (cpLoss <= 30) cls = 'good';
  else cls = 'okay';
  // Win-chance grading barely moves once a game is already decided; material still counts.
  // Unless the mover is still clearly winning after the move, large concrete losses are graded on centipawns too.
  const rank = ['best', 'good', 'okay', 'inaccuracy', 'mistake', 'blunder'];
  const atLeast = (c) => { if (rank.indexOf(cls) < rank.indexOf(c)) cls = c; };
  if (cls !== 'best' && playedCp < 400) {
    if (cpLoss >= 250) atLeast('mistake');
    else if (cpLoss >= 120) atLeast('inaccuracy');
  }
  const gap = secondCp == null ? 0 : winChances(bestCp) - winChances(secondCp);
  const only = cls === 'best' && gap >= 0.15 && !isRecapture;
  if (only) cls = isSacrifice && playedCp > -100 ? 'brilliant' : 'great';
  return { classification: cls, wcLoss: +wcLoss.toFixed(3), cpLoss: Math.round(cpLoss), onlyMoveGap: +gap.toFixed(3) };
}

export const CLASS_LABEL = { brilliant: 'Brilliant', great: 'Great move', best: 'Best', good: 'Good', okay: 'Okay', inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder' };

// The loss each cp-based tag needs. The spoken reaction comes from the quick look, before the deep search refines the
// grade; a tag near its threshold can go away then (run on 93024d9: "the third quiet drift" for 13.Bd2, tagged aimless at
// 60 cp on the quick look and graded 37 cp, untagged, by the deep search). Until then a move counts toward a habit only
// with a clear margin over the threshold.
const TAG_MIN_LOSS = { positional_inaccuracy: 50, pawn_structure_issue: 50, king_safety_issue: 50, development_issue: 40, bad_exchange: 60,
  dropped_pawn: 90, missed_threat: 100, endgame_error: 100, hung_piece: 150, walked_into_tactic: 150, calculation_error: 150, missed_tactic: 200 };
export const QUICK_MARGIN = 40;
export function firmTags(tags, cpLoss, refined) {
  if (refined) return tags || [];
  return (tags || []).filter((t) => { const min = TAG_MIN_LOSS[t.tag]; return min == null || /^By move 10\b/.test(t.detail || '') || (cpLoss ?? 0) >= min + QUICK_MARGIN; });
}

// The piece a move left en prise (motifs.js leftEnPrise), when the move cost enough for a hung piece: or null.
export function hungByExchange(list, cpLoss) {
  return (cpLoss ?? 0) >= TAG_MIN_LOSS.hung_piece && list?.length ? list[0] : null;
}

function addTag(list, tag, detail) { list.push({ tag, ...TAG_INFO[tag], detail }); }

// ctx: everything we know about one human move (see game.js)
export function tagHumanMove(ctx) {
  const tags = [];
  const { move, cls, bestCp, playedCp, bestSan, bestIsForcing, aiReply, aiThreatBefore, phase, humanFullmove,
    pawnsBefore, pawnsAfter, undevelopedAfter, castled, label } = ctx;
  const cpLoss = cls.cpLoss;
  const isForcing = move.captured || move.tags.includes('check');
  const negative = [];
  if (ctx.allowsForcedMate && !ctx.mateAlreadyForced) {
    const line = aiReply?.line || (aiReply?.sans || []).join(' ');
    addTag(negative, 'allowed_mate', `${label} allowed a forced mate${line ? ` (${line})` : ''}`);
  }
  // material left en prise and taken advantage of by the engine's best reply
  const replyMotifs = (aiReply?.motifs || []).filter((t) => ['fork', 'pin', 'skewer', 'discovered_attack'].includes(t));
  if (cpLoss >= 150 && aiReply?.capturedValue >= 3 && aiReply.capturedWasHanging) {
    addTag(negative, 'hung_piece', `${label} left the ${aiReply.capturedName} on ${aiReply.captureSquare} en prise; best reply ${aiReply.san} wins it`);
  } else if (cpLoss >= 150 && replyMotifs.length) {
    // the real damage is the tactic, even if its first move happens to take a pawn
    addTag(negative, 'walked_into_tactic', `${label} allowed ${aiReply.san} (${replyMotifs.join(', ')})`);
  } else if (cpLoss >= 90 && aiReply?.capturedValue === 1 && aiReply.capturedWasHanging) {
    addTag(negative, 'dropped_pawn', `${label} dropped the pawn on ${aiReply.captureSquare} to ${aiReply.san}`);
  } else if (cpLoss >= 150 && aiReply?.capturedValue >= 3 && aiReply.materialSwing > 0) {
    // the capture is a fair trade; the material is lost later in the line
    addTag(negative, 'walked_into_tactic', `${label} allowed ${aiReply.san}, which wins material a few moves later (${aiReply.line})`);
  } else if (cpLoss >= 150 && isForcing) {
    addTag(negative, 'calculation_error', `${label} started a forcing sequence that loses (${cls.cpLoss} cp worse than ${bestSan})`);
  }
  // opponent threat that existed before this move
  if (aiThreatBefore && aiThreatBefore.gain >= 150) {
    const sameIdea = aiReply && (aiReply.uci === aiThreatBefore.uci || aiReply.to === aiThreatBefore.to);
    if (cpLoss >= 100 && sameIdea) addTag(negative, 'missed_threat', `Before ${label}, I was threatening ${aiThreatBefore.san}; it still works afterwards`);
    // Not parried when the threat is still the best reply (28.a4 in a lost position kept a5+ on; issue #25)
    else if (cpLoss < 50 && !sameIdea) addTag(tags, 'parried_threat', `${label} dealt with my threat of ${aiThreatBefore.san}`);
  }
  // missed opportunity
  if (!ctx.isBest && bestIsForcing && bestCp - playedCp >= 200 && bestCp >= 150) {
    addTag(negative, 'missed_tactic', `Missed ${bestSan} (${(bestCp / 100).toFixed(1)}) — played ${label} instead`);
  }
  if (ctx.isBest && bestIsForcing && cls.onlyMoveGap >= 0.12 && bestCp >= 100) addTag(tags, 'found_tactic', `${label} was the winning shot`);
  else if (['great', 'brilliant'].includes(cls.classification)) addTag(tags, 'only_move', `${label} was the only move that holds/keeps the advantage`);
  // exchanges
  if (!negative.length && move.captured && cpLoss >= 60 && Math.abs(B.VALUES[move.captured] - B.VALUES[move.piece]) <= 0.5 && move.piece !== 'p') {
    addTag(negative, 'bad_exchange', `${label} traded into a worse position (${cpLoss} cp)`);
  }
  // development (opening only)
  if (phase === 'opening' && humanFullmove <= 12 && cpLoss >= 40 && !negative.length) {
    if (move.tags.includes('early_queen')) addTag(negative, 'development_issue', `${label}: early queen move while pieces are undeveloped`);
    else if (ctx.pieceAlreadyMoved && !move.captured && undevelopedAfter.length >= 2) addTag(negative, 'development_issue', `${label}: moved the same piece again with ${undevelopedAfter.join(', ')} still at home`);
  }
  if (humanFullmove === 10 && ctx.checkDevelopmentMilestone) {
    if (undevelopedAfter.length >= 2 && !castled) addTag(negative, 'development_issue', `By move 10: ${undevelopedAfter.join(', ')} undeveloped and king not castled`);
    else if (undevelopedAfter.length === 0 && castled) addTag(tags, 'good_development', 'All minor pieces developed and castled by move 10');
  }
  // king safety
  if (cpLoss >= 50 && (move.tags.includes('weakens_king_shelter') || (move.tags.includes('forfeits_castling') && phase !== 'endgame'))) {
    addTag(negative, 'king_safety_issue', `${label} ${move.tags.includes('weakens_king_shelter') ? 'loosened the pawn cover in front of the king' : 'gave up castling rights'}`);
  }
  // pawn structure
  if (cpLoss >= 50 && (move.piece === 'p' || move.captured)) {
    const created = [];
    for (const k of ['isolated', 'backward']) for (const s of pawnsAfter[k]) if (!pawnsBefore[k].includes(s)) created.push(`${k} pawn on ${s}`);
    for (const f of pawnsAfter.doubled) if (!pawnsBefore.doubled.includes(f)) created.push(`doubled pawns on the ${f}-file`);
    if (created.length) addTag(negative, 'pawn_structure_issue', `${label} created ${created.join(', ')}`);
  }
  if (phase === 'endgame' && cpLoss >= 100 && !negative.length) addTag(negative, 'endgame_error', `${label} in the endgame (${cpLoss} cp worse than ${bestSan})`);
  if (!negative.length && !isForcing && cpLoss >= 50 && cpLoss < 150 && phase !== 'endgame') {
    addTag(negative, 'positional_inaccuracy', `${label}: quiet move ${cpLoss} cp worse than ${bestSan}`);
  }
  if (ctx.isBest && !isForcing && cls.onlyMoveGap >= 0.06 && !tags.some((t) => t.tag === 'only_move')) addTag(tags, 'strong_quiet_move', `${label} was the strongest quiet move in a position with worse alternatives`);
  // Issue #72: a piece left en prise is a hung piece whether or not taking it is the engine's top reply (11.Bh6 left
  // the bishop to gxh6 for 559 cp; the top reply was 11...d3, so no tag, and every later count was one short). Added
  // last, so the other tags stay as they were and a stored game gets the same tag on load (retagGame).
  const enPrise = hungByExchange(ctx.leftEnPrise, cpLoss);
  if (enPrise && !negative.some((t) => t.tag === 'hung_piece')) addTag(negative, 'hung_piece', `${label} left the ${enPrise.name} on ${enPrise.square} en prise; ${enPrise.take} wins it`);
  return [...negative, ...tags];
}

// A stored game with the hung_piece tags the rule above gives (issue #72): games saved before it have no tag on a move
// that left a piece en prise when taking it was not the engine's top reply, so every later count was one short. Read
// from the stored position, move and loss; the game is returned unchanged when nothing is added. Each move's result
// is cached while its loss and tags stay the same (a live game's moves are re-graded in place).
const retagged = new WeakMap();
function retagMove(hm) {
  if (!hm || typeof hm !== 'object') return hm;
  const c = retagged.get(hm);
  if (c && c.cpLoss === hm.cpLoss && c.tags === hm.tags) return c.out;
  let out = hm;
  if (hm.fenBefore && hm.san && (hm.cpLoss ?? 0) >= TAG_MIN_LOSS.hung_piece && !(hm.tags || []).some((t) => t.tag === 'hung_piece')) {
    const p = hungByExchange(leftEnPrise(hm.fenBefore, hm.san), hm.cpLoss);
    if (p) {
      const tag = [];
      addTag(tag, 'hung_piece', `${hm.label || hm.san} left the ${p.name} on ${p.square} en prise; ${p.take} wins it`);
      const tags = hm.tags || [];
      const k = tags.findIndex((t) => (TAG_INFO[t.tag]?.polarity ?? -1) > 0);
      out = { ...hm, tags: k < 0 ? [...tags, ...tag] : [...tags.slice(0, k), ...tag, ...tags.slice(k)] };
    }
  }
  retagged.set(hm, { cpLoss: hm.cpLoss, tags: hm.tags, out });
  return out;
}
export function retagGame(g) {
  if (!g || typeof g !== 'object' || !Array.isArray(g.humanMoves)) return g;
  const humanMoves = g.humanMoves.map(retagMove);
  return humanMoves.some((hm, i) => hm !== g.humanMoves[i]) ? { ...g, humanMoves } : g;
}

// How much does this moment deserve to be talked about?
export function significance({ cls, move, prediction, tendency, evalSwing, ply, objectiveEvents = 0, phaseChange = false }) {
  let s = 0;
  const why = [];
  const add = (v, r) => { s += v; why.push(r); };
  const c = cls?.classification;
  if (c === 'blunder') add(0.65, 'blunder');
  else if (c === 'mistake') add(0.45, 'mistake');
  else if (c === 'inaccuracy') add(0.18, 'inaccuracy');
  else if (c === 'brilliant' || c === 'great') add(0.5, 'excellent move');
  if (prediction?.status === 'concerned') add(0.3, 'they found the reply I was worried about');
  else if (prediction?.status === 'hoped') add(0.25, 'they fell for what I hoped');
  else if (prediction?.status === 'surprise') add(0.12, 'unexpected move');
  if (move?.tags?.includes('checkmate')) add(1, 'checkmate');
  else if (move?.tags?.includes('check')) add(0.08, 'check');
  if (move?.captured) add(move.captured === 'p' ? 0.04 : 0.12, 'capture');
  if (move?.tags?.includes('castles')) add(0.06, 'castling');
  if (move?.tags?.includes('promotion')) add(0.4, 'promotion');
  if (tendency) add(0.25, 'repeats a recorded tendency');
  if (objectiveEvents) add(0.15 * objectiveEvents, 'affects my plan');
  if (phaseChange) add(0.12, 'phase change');
  if (Math.abs(evalSwing || 0) >= 150) add(0.1, 'big eval swing');
  if (ply <= 4 && c !== 'blunder' && c !== 'mistake') { s -= 0.15; }
  const level = s >= 0.6 ? 'major' : s >= 0.32 ? 'normal' : s >= 0.12 ? 'brief' : 'silent';
  return { score: +s.toFixed(2), level, why };
}

// Compare the move actually played with the intent recorded *before* the move.
export function matchPrediction(intent, san) {
  if (!intent) return { status: 'none' };
  const norm = (x) => (x || '').replace(/[+#!?]/g, '');
  const s = norm(san);
  const inList = (arr) => (arr || []).find((p) => norm(p.move) === s);
  const hoped = inList(intent.predictions?.hope);
  const worry = inList(intent.predictions?.worry);
  const likely = inList(intent.predictions?.likely);
  const engineExpected = norm(intent.engineExpectedReply) === s;
  let status = 'surprise';
  // a reply listed as both likely and worrying (e.g. a forced recapture) was expected, not a scare
  if (worry && !likely) status = 'concerned';
  else if (hoped) status = 'hoped';
  else if (likely || engineExpected) status = 'expected';
  return { status, hoped: hoped || null, worry: worry || null, likely: likely || null, engineExpected,
    recordedAt: intent.recordedAt, recordedPly: intent.ply, recordedLabel: intent.label };
}

export function evalText(cp, mate) {
  if (mate != null) return mate > 0 ? `forced mate in ${mate}` : `getting mated in ${-mate}`;
  const v = cp / 100;
  const a = Math.abs(v);
  const who = v > 0 ? 'better' : 'worse';
  if (a < 0.3) return `roughly equal (${v >= 0 ? '+' : ''}${v.toFixed(2)})`;
  if (a < 1) return `slightly ${who} (${v > 0 ? '+' : ''}${v.toFixed(2)})`;
  if (a < 2.5) return `clearly ${who} (${v > 0 ? '+' : ''}${v.toFixed(2)})`;
  return `${v > 0 ? 'winning' : 'losing'} (${v > 0 ? '+' : ''}${v.toFixed(2)})`;
}

// What changed between two feature snapshots, from the mover's viewpoint.
export function diffFeatures(fb, fa, mover) {
  const opp = B.other(mover);
  const C = B.COLOR_NAME;
  const out = [];
  if (fa.material.diff !== fb.material.diff) out.push(`Material balance moved from ${fb.material.diff} to ${fa.material.diff} (White minus Black).`);
  for (const c of [mover, opp]) {
    const hb = new Set(fb.tactics.hanging[c].map((h) => h.square));
    const newly = fa.tactics.hanging[c].filter((h) => !hb.has(h.square));
    if (newly.length) out.push(`${C[c]} now has en prise: ${newly.map((h) => `${B.LETTER[h.piece] || 'pawn '}${h.square}`).join(', ')}.`);
    const ha = new Set(fa.tactics.hanging[c].map((h) => h.square));
    const fixed = fb.tactics.hanging[c].filter((h) => !ha.has(h.square));
    if (fixed.length && c === mover) out.push(`${C[c]} no longer has ${fixed.map((h) => `${B.LETTER[h.piece] || 'pawn '}${h.square}`).join(', ')} en prise.`);
    const pk = (p) => `${p.pinned}>${p.to}`;
    const pb = new Set(fb.tactics.pins[c].map(pk));
    for (const p of fa.tactics.pins[c]) if (!pb.has(pk(p))) out.push(`New pin: ${C[c]} ${B.NAMES[p.pinnedPiece]} on ${p.pinned} pinned to the ${B.NAMES[p.toPiece]} on ${p.to}.`);
    const kb = fb.king[c], ka = fa.king[c];
    if (kb && ka) {
      if (!kb.castled && ka.castled) out.push(`${C[c]} castled ${ka.castled}.`);
      if (ka.shieldPawns < kb.shieldPawns && ka.castled) out.push(`${C[c]}'s king shelter got thinner (${kb.shieldPawns}→${ka.shieldPawns} shield pawns).`);
      if (ka.pressure - kb.pressure >= 4) out.push(`More pressure on the ${C[c]} king (${ka.attackers.join(', ')}).`);
    }
    const pa = fa.pawns[c], pbs = fb.pawns[c];
    for (const k of ['isolated', 'backward']) for (const s of pa[k]) if (!pbs[k].includes(s)) out.push(`${C[c]} now has a ${k} pawn on ${s}.`);
    for (const fl of pa.doubled) if (!pbs.doubled.includes(fl)) out.push(`${C[c]} now has doubled ${fl}-pawns.`);
    for (const fl of pbs.doubled) if (!pa.doubled.includes(fl)) out.push(`${C[c]} no longer has doubled ${fl}-pawns.`);
    for (const s of pa.passed) if (!pbs.passed.some((x) => x.square === s.square)) out.push(`${C[c]} has a new passed pawn on ${s.square}.`);
  }
  const newOpen = fa.files.open.filter((x) => !fb.files.open.includes(x));
  if (newOpen.length) out.push(`The ${newOpen.join(', ')}-file${newOpen.length > 1 ? 's are' : ' is'} now open.`);
  if (fb.phase !== fa.phase) out.push(`The game has moved into the ${fa.phase}.`);
  return out;
}

export { scoreCp, MATE_CP };
