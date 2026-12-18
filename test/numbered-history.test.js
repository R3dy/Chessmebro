import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildHistory, scrubText, verifyText } from '../server/verify.js';

function game(score, voss, fen) {
  const board = new Chess(fen);
  const moves = score.split(' ').map((san, i) => {
    const num = board.moveNumber(), m = board.move(san);
    return { ...m, ply: i + 1, label: num + (m.color === 'w' ? '.' : '...') + m.san,
      fenBefore: m.before, fenAfter: m.after, uci: m.lan };
  });
  const history = buildHistory({ moves });
  return { history, voss, fens: [moves.at(-1).before, board.fen()] };
}

for (const voss of ['w','b']) test('a failed date cannot consume a numbered history receipt as '+voss, () => {
  const ctx = game('e4 e6 d4 d5', voss);
  ctx.past = { games: [['d4']], labels: new Set(['1.d4']), sans: new Set(['d4']) };
  ctx.engine = { positions: [{ fen: ctx.history.at(-1).fenBefore, top: ['d5'] }] };
  const [white, black] = voss === 'b' ? ['you', 'I'] : ['I', 'you'];
  const valid = white + ' played 1.e4', invalid = black + ' played 1.e4 on move 1';
  const past = '; last game ' + white + ' played 1.d4.';
  for (const parts of [[valid, invalid], [invalid, valid]]) {
    const text = parts.join(', whereas ') + past;
    const v = verifyText(text, ctx);
    const hits = v.checked.filter(c => c.token === '1.e4');
    assert.equal(v.ok, false);
    assert.equal(hits.length, 3, JSON.stringify(hits));
    for (const part of parts) {
      const start = text.indexOf(part) + part.indexOf('1.e4');
      const here = hits.filter(c => c.span?.[0] === start);
      assert.equal(here.length, part === valid ? 1 : 2);
      assert.equal(here.filter(c => c.ok && c.via === 'history').length, 1);
      assert.equal(here.filter(c => !c.ok && c.kind === 'consequence').length, Number(part === invalid));
      for (const c of here) assert.deepEqual(c.span, [start, start + 4]);
    }
  }
  const s = valid + " while 2...d5 was the engine's top choice" + past;
  const good = verifyText(s, ctx);
  const matches = good.checked.filter(c => c.token === '1.e4');
  assert.equal(good.ok, true, JSON.stringify(good.checked));
  assert.equal(matches.length, 1);
  assert.equal(matches[0].kind, 'consequence');
  assert.equal(matches[0].via, 'history');
  assert.equal(s.slice(...matches[0].span), '1.e4');
});
