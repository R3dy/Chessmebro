// Lesson advice is independent of any historical aside in its takeaway.
// Use the same turn and grade evidence on generation and on a forced read.
import { Chess } from 'chess.js';
import { callbackFacts } from './callbacks.js';
import { buildHistory } from './verify.js';
import { completeHistory, evidence, offeredAt, witness } from './verify-comparisons.js';
import { COUNT_CAP, OW, numOf } from './numwords.js';

const count = new RegExp(String.raw`\b(${OW}) time (?:a |one )?piece was left hanging\b`, 'i');
const repeat = /\b(?:a )?repeat (?:of (\d+)(\.\.\.|\.)([KQRBN]?[a-h1-8]?x?[a-h][1-8][+#]?) |from )last game\b/i;

function checkTurns(facts, replay, rec, ply, ordinal) {
  if (!completeHistory(facts) || ordinal > COUNT_CAP) return;
  const witnesses = [];
  const habit = facts.habits.find(h => h.tag === 'hung_piece');
  for (const g of [...facts.games, facts.current]) {
    const live = g === facts.current;
    const moves = live ? replay.current : replay.game(g);
    const grades = new Map((live ? rec : g.rec).humanMoves?.map(h => [h.ply, h]));
    if (g.disputed || !moves?.length) return;
    for (const [i, move] of moves.entries()) {
      if (move.color !== g.humanColor) continue;
      const grade = grades.get(i + 1);
      if (!Array.isArray(grade?.tags) || grade.tagsUnknown) return;
      const event = habit?.instances.find(x => x.gameId === g.id && x.ply === i + 1);
      if (!event) continue;
      const square = event.squares.find((sq, j) => offeredAt(move, sq, event.pieces[j]));
      if (!square || event.san !== move.san) return;
      witnesses.push({ ...witness(g, move), square });
    }
  }
  if (witnesses.length === ordinal && witnesses.at(-1)?.game === facts.current.num &&
      witnesses.at(-1).ply === ply - 1) return witnesses;
}

function pawnRepeat(facts, replay, ply, match) {
  const [prior] = facts.games;
  if (!prior || prior.disputed || prior.num !== facts.current.num - 1 || facts.current.ambiguousPrior) return;
  const latest = replay.current[ply - 2];
  if (!latest || latest.piece === 'p') return;
  function pawnAttack(m, g) {
    if (m?.color !== g.humanColor || m.piece !== latest.piece) return;
    const take = new Chess(m.after).moves({ piece: 'p', verbose: true }).find(t => t.captured && t.to === m.to);
    if (take) return { ...witness(g, m), square: m.to, reply: take.san, attacker: take.from };
  }
  const live = pawnAttack(latest, facts.current);
  if (!live) return;
  for (const m of replay.game(prior) || []) {
    if (match[1] && (m.san !== match[3] || m.color !== (match[2] === '.' ? 'w' : 'b') ||
        Number(m.before.split(' ')[5]) !== Number(match[1]))) continue;
    const old = pawnAttack(m, prior);
    if (old) return [old, live];
  }
}

export function checkedLesson(entry, rec, others, lesson) {
  const { text, ply } = entry;
  const ordinal = count.exec(text);
  const match = ordinal || repeat.exec(text);
  if (!match || (!ordinal && !/\bpawns?\b/i.test(text))) return entry;
  const facts = callbackFacts(others, rec, { ply });
  const history = buildHistory({ ...rec, moves: rec.moves.filter(m => m.ply <= ply) });
  const replay = evidence(facts, history);
  const witnesses = replay.current.length === ply && (ordinal
    ? checkTurns(facts, replay, rec, ply, numOf(match[1])) : pawnRepeat(facts, replay, ply, match));
  const end = match.index + match[0].length;
  const check = { token: match[0], span: [match.index, end], ok: !!witnesses,
    kind: ordinal ? 'count' : 'earlier position', via: witnesses ? 'earlier game record' : null };
  if (witnesses) check.witnesses = witnesses;
  else {
    const rest = text.slice(end).replace(/^[.:, ]+/, '');
    entry.text = (text.slice(0, match.index) + rest).trim();
    if (lesson?.teach && entry.text.startsWith(lesson.concept + ': ')) {
      lesson.takeaway = entry.text.slice(lesson.concept.length + 2);
    } else if (lesson) lesson.teach = false;
  }
  entry.verification = { checks: [check], removed: witnesses ? [] : [match[0]], unchecked: [] };
  return entry;
}
