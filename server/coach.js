// Live coaching: the few plain sentences a player needs while choosing a move.
// Every sentence here is built from engine output and board facts, never from the LLM:
//  - his threat: what Voss would play if the player passed (null-move probe)
//  - the safety check: does the move the player is about to make hang something or ignore his threat
//  - move feedback: one sentence on the move just played, in those same terms
import { Chess } from 'chess.js';
import { engines, scoreCp, winChances, MATE_CP } from './engine.js';
import * as B from './chess/board.js';
import { analyzeMove, uciLineToSan, describeLine } from './chess/motifs.js';

// A free move is a real threat when it gains Voss at least this much (or mates).
export const THREAT_CP = 100;
// A centipawn value from scoreCp() that encodes a forced mate for the side it is measured from.
const isForcedMateCp = (cp) => cp >= MATE_CP - 1000;
const MISTAKE = new Set(['mistake', 'blunder']);
const amount = (n) => (n >= 5 ? 'a lot of material' : n >= 3 ? 'a piece' : n === 2 ? 'two pawns' : 'a pawn');
const sq = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4) });

// Describe the null-move probe for Voss: `nf` is the position with Voss to move again, `line` the engine's best line there,
// `gain` how much that free move is worth to him compared with the real position.
export function describeThreat(nf, line, gain) {
  if (!line?.pv?.length) return null;
  const sans = uciLineToSan(nf, line.pv, 4);
  if (!sans.length) return null;
  const first = analyzeMove(nf, sans[0]);
  const desc = describeLine(nf, sans, 4);
  const mate = line.score?.mate > 0 ? line.score.mate : null;
  const real = !!mate || gain >= THREAT_CP;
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
  const res = await engines.helper.analyze(fenAfter, { multipv: 1, movetime: 300 });
  const line = res?.lines?.[0];
  if (!line?.pv?.length) return { warn: false };
  const replyCp = scoreCp(line.score); // Voss to move: his side
  const drop = replyCp - baseCp;
  const wcDrop = winChances(replyCp) - winChances(baseCp);
  const allowsMate = line.score.mate > 0;
  if (!allowsMate && !(drop >= 150 && wcDrop >= 0.1)) return { warn: false };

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
  return { warn: true, sentence, reply, move: mv.san };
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
