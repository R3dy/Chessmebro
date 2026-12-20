// A transition needs evidence at both endpoints. A final evaluation or
// the legality of a nearby move cannot supply either missing snapshot.
import { actorColor } from './verify-history.js';
import { numOf } from './numwords.js';

export function evaluationEvents(text, { engine, refs, voss, add }) {
  if (!/\b(?:eval(?:uation)?|winning position)\b/i.test(text)) return;
  const score = (ply, who) => {
    const cp = engine?.evals?.find(x => x.ply === ply)?.cpVoss;
    if (Number.isFinite(cp) && voss) return actorColor(who, voss) === voss ? cp : -cp;
  };
  function check(m, turn, ok, detail) {
    add(m[0], turn, { span: [m.index, m.index + m[0].length], ok: !!ok,
      ...(ok ? { via: detail } : { why: 'unsupported evaluation at the cited turn: ' + detail }) });
  }
  for (const m of text.matchAll(/\b(?:eval(?:uation)?|score) (?:flipped|swung|went) from (me|you|white|black) (?:being )?(better|winning) to (me|you|white|black) (?:being )?(?:completely |clearly )?(better|winning)\b/gi)) {
    const turn = refs.findLast(r => r.end <= m.index)?.move;
    const before = score(turn?.ply - 1, m[1]), after = score(turn?.ply, m[3]);
    const threshold = word => /^winning$/i.test(word) ? 150 : 40;
    check(m, turn, turn && before >= threshold(m[2]) && after >= threshold(m[4]),
      m[1] + ' before ' + before + ' cp, ' + m[3] + ' after ' + after + ' cp');
  }
  for (const m of text.matchAll(/\b(I|you|white|black) (?:was|were) (close to |about )?(\w+) pawns? (up|down) in eval(?:uation)?\b/gi)) {
    const turns = refs.filter(r => r.end <= m.index && r.t.numbered);
    for (const { move } of turns) {
      const cp = score(move?.ply, m[1]);
      const target = numOf(m[3]) * (/up/i.test(m[4]) ? 100 : -100);
      check(m, move, move && Math.abs(cp - target) <= (m[2] ? 50 : 0), m[1] + ' at ' + cp + ' cp');
    }
  }
  for (const m of text.matchAll(/\b(I|you|white|black) had a winning position after\b/gi)) {
    const turn = refs.find(r => r.start >= m.index + m[0].length)?.move;
    const cp = score(turn?.ply, m[1]);
    check(m, turn, turn && cp >= 150, m[1] + ' at ' + cp + ' cp');
  }
}
