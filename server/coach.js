// Live coaching: the few plain sentences a player needs while choosing a move.
// Every sentence here is built from engine output and board facts, never from the LLM:
//  - his threat: what Voss would play if the player passed (null-move probe)
//  - the safety check: does the move the player is about to make hang something or ignore his threat
//  - move feedback: one sentence on the move just played, in those same terms
import { Chess } from 'chess.js';
import { engines, scoreCp, winChances, MATE_CP } from './engine.js';
import * as B from './chess/board.js';
import { analyzeMove, uciLineToSan, describeLine, formatLine } from './chess/motifs.js';
import { STATELESS } from './runtime.js';

// A free move is a real threat when it gains Voss at least this much (or mates).
export const THREAT_CP = 100;
// A centipawn value from scoreCp() that encodes a forced mate for the side it is measured from.
const isForcedMateCp = (cp) => cp >= MATE_CP - 1000;
const MISTAKE = new Set(['mistake', 'blunder']);
const amount = (n) => (n >= 5 ? 'a lot of material' : n >= 3 ? 'a piece' : n === 2 ? 'two pawns' : 'a pawn');
const sq = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4) });

// How far above THREAT_CP a measured gain must be before the Read names a threat. Two searches of different depth (or
// two networks) differ by a few tens of centipawns in a level position and by much more once one side is several pawns
// up, where the lite network's +6.5 is the full network's +8. A gain inside that band is not reliably above the cutoff,
// so the Read says "No direct threat" rather than name a threat the full engine may not see: a missed near-cutoff
// threat costs a hint, a wrong one teaches something false. Measured against Stockfish 19's full network with
// playtest/engine-agreement.mjs.
export const THREAT_MARGIN = { base: 45, perCp: 0.25, from: 300 };
export function threatCutoff(baseCp) {
  const m = THREAT_MARGIN;
  return THREAT_CP + m.base + m.perCp * Math.max(0, Math.abs(baseCp ?? 0) - m.from);
}

// Describe the null-move probe for Voss: `nf` is the position with Voss to move again, `line` the engine's best line there,
// `gain` how much that free move is worth to him compared with the real position, `cutoff` the gain that counts as a
// threat (THREAT_CP, or threatCutoff() for a measured gain).
export function describeThreat(nf, line, gain, cutoff = THREAT_CP) {
  if (!line?.pv?.length) return null;
  const sans = uciLineToSan(nf, line.pv, 4);
  if (!sans.length) return null;
  const first = analyzeMove(nf, sans[0]);
  const desc = describeLine(nf, sans, 4);
  const mate = line.score?.mate > 0 ? line.score.mate : null;
  const real = !!mate || gain >= cutoff;
  const san = first.san;
  let sentence;
  if (!real) sentence = 'No direct threat. You have a free move to improve your position.';
  else if (first.tags.includes('checkmate')) sentence = `He threatens checkmate with ${san}.`;
  else if (mate) sentence = `He threatens a mating attack, starting with ${san}.`;
  else if (first.captured && desc.materialSwing > 0) sentence = `He threatens ${san}, winning your ${B.NAMES[first.captured]} on ${first.to}.`;
  else if (first.tags.includes('fork') && desc.materialSwing > 0) sentence = `He threatens ${san}, a fork that wins material.`;
  else if (desc.materialSwing > 0) sentence = `He threatens ${san}, which wins ${amount(desc.materialSwing)}.`;
  else if (first.tags.includes('check')) sentence = `He threatens ${san} with check. What does it attack?`;
  else sentence = `He threatens ${san}. Look at what it attacks.`;
  return { san, uci: first.uci, ...sq(first.uci), real, mate, materialSwing: desc.materialSwing, sentence };
}

// The threat half of the Read: what Voss would play if the player could pass. `fen` is the real position (player to
// move), `baseCp` the evaluation of Voss's move from his side (his decision search). `top` (optional) is the Read's own
// search of the real position (game.js startRead topP), or a function returning it: it is only awaited when needed.
// The gain is the free move's score minus the real position's score. It is measured against two baselines, his
// decision search and, when the free move looks like a threat, the Read's search of the same position on the same
// engine, and the smaller gain counts. It must then clear threatCutoff(). A mate is always named.
export async function probeThreat({ fen, baseCp, top = null }) {
  const nf = B.nullMoveFen(fen);
  if (!nf) return null;
  const t = await engines.helper.analyze(nf, { multipv: 1, ...SEARCH.threat });
  const line = t?.lines?.[0];
  if (!line?.pv?.length) return null;
  const sans = uciLineToSan(nf, line.pv, 4);
  const nullCp = scoreCp(line.score);
  let gain = nullCp - baseCp;
  const cutoff = threatCutoff(baseCp);
  if (!(line.score.mate > 0) && gain >= cutoff && top) {
    const real = await Promise.resolve(typeof top === 'function' ? top() : top).catch(() => null);
    const l0 = real?.fen === fen ? real.lines?.[0] : null;
    if (l0) gain = Math.min(gain, nullCp + scoreCp(l0.score)); // l0 is from the player's side
  }
  const coach = describeThreat(nf, line, gain, cutoff);
  return { san: sans[0], uci: line.pv[0], to: line.pv[0].slice(2, 4), gain: Math.round(gain), line: formatLine(nf, sans),
    real: !!coach?.real, mate: coach?.mate ?? null, sentence: coach?.sentence || null };
}

// Engine check of a move the player is considering. `baseCp` is the evaluation before the move, from Voss's side.
// Warns only when the engine confirms a real drop (no warnings for small inaccuracies).
// When Voss's move gives check there is no null-move probe (the player cannot pass). The threat record is then the
// check itself: which piece(s) give it, from the board. ply/san/uci are the checking move. `check: true` marks it, so
// it is never read as a threat the player could parry or miss on the next move.
export function describeCheck(fen, m) {
  const pos = B.parseFen(fen);
  const k = B.kingSquare(pos.board, pos.turn);
  const by = k >= 0 ? B.attackersOf(pos.board, k, B.other(pos.turn)) : [];
  if (!by.length) return null;
  const who = by.map((i) => `the ${B.NAMES[pos.board[i].t]} on ${B.sqName(i)}`).join(' and ');
  const sentence = `${by.length > 1 ? 'Double check' : 'Check'} from ${who}. Every legal move must deal with it${by.length > 1 ? ': only a king move does' : ''}.`;
  return { ply: m.ply, check: true, san: m.san, uci: m.uci, to: m.uci.slice(2, 4), gain: 0, line: `${m.label} gives check`, real: true, mate: null, sentence };
}

// Search settings. Serverless runs the lite network on one shared vCPU, where a plain 300 ms search can end a few plies
// shallower than on a developer machine, and a short search's verdict can change with depth (4...Nxe4 is +1.4 for
// White at depth 16 and +2.0 at depth 18 on the lite network). So stateless searches have a depth floor: they run for
// their time and then on to minDepth, never past maxTime (engine.js). Locally the full network keeps plain movetimes.
export const SEARCH = STATELESS ? {
  threat: { movetime: 300, minDepth: 16, maxTime: 650 },
  safety: { movetime: 300, minDepth: 16, maxTime: 600 },
  confirm: { movetime: 500, minDepth: 18, maxTime: 1000 }, // the second look at a quiet verdict that may be wrong
  base: { movetime: 250, minDepth: 16, maxTime: 400 }, // the position before the move, measured again with it
} : {
  threat: { movetime: 500 },
  safety: { movetime: 300 },
  confirm: { movetime: 600 },
  base: { movetime: 300 },
};
// A depth-floored search that stopped at its time cap before reaching its floor (or returned nothing): its verdict is
// a shallow one. Plain movetime searches (locally) have no floor and always count as complete.
const ranOutOfTime = (res, o) => !res?.lines?.[0] || (o.minDepth != null && (res.depth ?? res.lines[0].depth ?? 0) < o.minDepth);
// The same search with twice the time (and twice the cap).
const longer = (o) => ({ ...o, movetime: o.movetime * 2, ...(o.maxTime ? { maxTime: o.maxTime * 2 } : {}) });
// Voss ahead by at least this much (his side): a warning about a mate first checks that the mate is not already forced.
const RECHECK_LOST_CP = 200;
// Within 90 cp of the 150 cp warning line (and not in a game already decided either way).
const nearWarn = (v) => v.drop >= 60 && v.wcDrop >= 0.04;
// Some piece of the side that moved can be won by static exchange after the move, and could not before it. A capture
// that is only half of a trade (the capturing piece can be taken back for no more than it took) does not count.
function leavesPieceEnPrise(fen, fenAfter, mv) {
  const me = B.parseFen(fen).turn;
  const taken = mv?.captured ? B.VALUES[mv.captured] : 0;
  const key = (h) => h.filter((x) => x.seeGain >= 2 && !(x.square === mv?.to && x.seeGain <= taken)).map((x) => x.square);
  const before = new Set(key(B.hangingPieces(B.parseFen(fen).board, me)));
  return key(B.hangingPieces(B.parseFen(fenAfter).board, me)).some((sqr) => !before.has(sqr));
}

export async function safetyCheck({ fen, from, to, promotion, baseCp, threat }) {
  const chess = new Chess(fen);
  // An only move cannot be avoided, so a warning would teach nothing.
  if (chess.moves().length <= 1) return { warn: false, onlyMove: true };
  const piece = chess.get(from);
  let mv;
  try {
    const needsPromo = piece?.type === 'p' && (to[1] === '8' || to[1] === '1');
    mv = chess.move({ from, to, ...(needsPromo ? { promotion: promotion || 'q' } : {}) });
  } catch { return { warn: false, illegal: true }; }
  if (chess.isGameOver()) return { warn: false };
  const fenAfter = chess.fen();
  if (baseCp == null) {
    const before = await engines.helper.analyze(fen, { multipv: 1, movetime: 250 });
    if (!before?.lines?.[0]) return { warn: false };
    baseCp = -scoreCp(before.lines[0].score);
  }
  // Voss already has a forced mate: no move holds, so every move would "allow mate". Stay quiet
  // rather than call the best move a blunder (the threat line already says mate is coming).
  if (isForcedMateCp(baseCp)) return { warn: false, alreadyLost: true };
  const judge = (res, base = baseCp) => {
    const l = res?.lines?.[0];
    if (!l?.pv?.length) return null;
    const replyCp = scoreCp(l.score); // Voss to move: his side
    const drop = replyCp - base, wcDrop = winChances(replyCp) - winChances(base), allowsMate = l.score.mate > 0;
    return { line: l, drop, wcDrop, allowsMate, warn: allowsMate || (drop >= 150 && wcDrop >= 0.1) };
  };
  let v = judge(await engines.helper.analyze(fenAfter, { multipv: 1, ...SEARCH.safety }));
  if (!v) return { warn: false };
  // A quiet verdict is searched again, deeper, when it is close to the line or the board says it should not be (the
  // move leaves a piece en prise). A missed blunder is worse than a slower check. The confirmation also measures the
  // position before the move again on the same engine, since a short baseline can be off by as much as the drop is
  // short of the line (lite network: 4...Nxe4 is +2.0 after the move at depth 18, and the position before it +0.1 deep
  // but +0.6 in a 250 ms multipv search). The larger drop counts.
  const recheck = v.warn ? null : nearWarn(v) ? 'near' : leavesPieceEnPrise(fen, fenAfter, mv) ? 'en prise' : null;
  // On a busy CPU the confirmation can hit its time cap before its depth floor (Arbiter's live smoke of 21b9bb5, load
  // 3.5-5.5: 4...Nxe4 came back {warn:false, recheck:"near"} once in 10). A quiet verdict from a search that ran out of
  // time is not trusted: it is searched once more with twice the time, and if that also runs out while the verdict is
  // still near the line, the warning is given. A near miss under load costs a slower check, never a missed blunder.
  let outOfTime = false;
  if (recheck) {
    const confirm = async (c, bs) => {
      const res = await engines.helper.analyze(fenAfter, { multipv: 1, ...c });
      const before = await engines.helper.analyze(fen, { multipv: 1, ...bs });
      const b = before?.lines?.[0] ? -scoreCp(before.lines[0].score) : baseCp;
      return { again: judge(res, isForcedMateCp(b) ? baseCp : Math.min(baseCp, b)), short: ranOutOfTime(res, c) || ranOutOfTime(before, bs) };
    };
    let c = await confirm(SEARCH.confirm, SEARCH.base);
    if (!c.again?.warn && c.short) c = await confirm(longer(SEARCH.confirm), longer(SEARCH.base));
    if (c.again?.warn) v = c.again;
    else if (c.short && nearWarn(c.again || v)) { v = { ...(c.again || v), warn: true }; outOfTime = true; }
  }
  if (!v.warn) return { warn: false, ...(recheck ? { recheck } : {}) };
  // "Allows mate" from a position that is already mate against the player breaks the rule above, but a short baseline
  // can miss that mate (Arbiter's live check of e64ff80, s43: 28.Nc3 was warned "lets him start a mating attack" with a
  // baseline of +27 pawns; the lite network's deeper search, and the full network, see mate on the board). So when Voss
  // is already ahead, measure the position before the move again, deeper, before warning about a mate. If Voss already
  // mates there, every move allows it: stay quiet. Not when he is not ahead: a hidden forced mate is unlikely there, and
  // the second search would delay the commonest warning ("allows checkmate in one") by up to a second.
  // A warning given because the searches ran out of time is checked the same way: a slow search in a lost position
  // may not have found the mate that makes every move lose.
  if ((v.allowsMate || outOfTime) && baseCp >= RECHECK_LOST_CP) {
    const before = await engines.helper.analyze(fen, { multipv: 1, ...SEARCH.confirm });
    const l0 = before?.lines?.[0];
    if (l0 && isForcedMateCp(-scoreCp(l0.score))) return { warn: false, alreadyLost: true };
  }
  const line = v.line, allowsMate = v.allowsMate;

  const sans = uciLineToSan(fenAfter, line.pv, 6);
  const first = analyzeMove(fenAfter, sans[0]);
  const desc = describeLine(fenAfter, sans, 6);
  const reply = { san: first.san, uci: first.uci, ...sq(first.uci) };
  let sentence;
  if (allowsMate && first.tags.includes('checkmate')) sentence = 'Careful: this allows checkmate in one.';
  else if (allowsMate) sentence = 'Careful: this lets him start a mating attack.';
  else if (threat?.real && threat.uci === first.uci) sentence = "Careful: this doesn't stop his threat.";
  else if (first.captured && first.to === mv.to && desc.materialSwing > 0) sentence = `Careful: your ${B.NAMES[mv.promotion || mv.piece]} on ${mv.to} can be won.`;
  else if (first.captured && desc.materialSwing > 0) sentence = `Careful: this leaves your ${B.NAMES[first.captured]} on ${first.to} hanging.`;
  else if (desc.materialSwing > 0) sentence = 'Careful: this loses material.';
  else sentence = 'Careful: this gives him a strong answer.';
  return { warn: true, sentence, reply, move: mv.san, ...(recheck ? { recheck } : {}), ...(outOfTime ? { outOfTime: true } : {}) };
}

// One plain sentence on the move just played. `a` is the human-move analysis record.
export function moveFeedback(a) {
  const threat = a.aiThreatBefore;
  const reply = a.aiReply;
  const replyIsThreat = threat?.real && reply?.uci && reply.uci === threat.uci;
  if (MISTAKE.has(a.classification)) {
    if (reply?.motifs?.includes('checkmate')) return { tone: 'bad', text: `That allows checkmate: ${reply.san}.` };
    if (a.playedCpHuman <= -9000) return { tone: 'bad', text: 'That lets him force checkmate.' };
    if (replyIsThreat) return { tone: 'bad', text: `You missed his threat: ${threat.san} still works.` };
    if (reply?.captureSquare && reply.capturedWasHanging) return { tone: 'bad', text: `That left your ${reply.capturedName} on ${reply.captureSquare} hanging to ${reply.san}.` };
    if (a.prediction?.status === 'hoped') return { tone: 'bad', text: `That's the move he was hoping for. Watch out for ${reply?.san || 'his reply'}.` };
    return { tone: 'bad', text: `That gives him a strong answer: ${reply?.san || 'look closely'}.` };
  }
  // only engine-checked worries count (checkPredictions drops weak ones before grading)
  if (a.prediction?.status === 'concerned' && a.prediction.worry?.engine) return { tone: 'good', text: 'You found the move he was afraid of.' };
  if (threat?.real && !replyIsThreat) return { tone: 'good', text: `Good: you dealt with his threat (${threat.san}).` };
  if (a.classification === 'inaccuracy') return { tone: 'meh', text: 'Playable, but it gives him an easier game. Look for more active ideas.' };
  if (a.classification === 'great' || a.classification === 'brilliant') return { tone: 'good', text: 'Strong move: the alternatives were clearly worse.' };
  return { tone: 'good', text: 'Solid move. Nothing hangs.' };
}
