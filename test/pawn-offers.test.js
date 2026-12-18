import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { compact } from '../public/js/store.js';
import { lineContext } from '../server/saved-lines.js';
import { scrubText } from '../server/verify.js';

function score(num, humanColor, line, startFen) {
  const board = new Chess(startFen);
  const rec = { num, id: 'g' + num, createdAt: new Date(num * 1000).toISOString(), startFen: board.fen(),
    humanColor, aiColor: humanColor === 'w' ? 'b' : 'w', status: 'over', termination: 'resignation', result: '0-1',
    moves: [], humanMoves: [], decisions: [], transcript: [], evals: [], gameTags: [] };
  for (const san of line.split(' ')) {
    const m = board.move(san), ply = rec.moves.length + 1;
    const label = Math.ceil(ply / 2) + (m.color === 'w' ? '.' : '...') + san;
    const row = { ply, san, label, color: m.color, uci: m.lan, fenBefore: m.before, fenAfter: m.after };
    rec.moves.push(row);
    if (m.color === humanColor) rec.humanMoves.push({ ...row, tags: [], cpLoss: 0 });
  }
  return rec;
}

function prior() {
  const g = score(1, 'w', 'e4 d5 a3 h6 a4 dxe4');
  for (const h of g.humanMoves.slice(1)) {
    h.cpLoss = 110;
    h.tags.push({ tag: 'dropped_pawn', detail: h.label + ' dropped the pawn on e4 to dxe4' });
  }
  return g;
}

const claim = "the second pawn you've handed me across two games.";
function check(g, ply, others, text, ok) {
  const ctx = lineContext(g, { kind: 'reaction', ply }, { others });
  const v = scrubText(text, ctx);
  const token = text.includes('sixth pawn') ? 'sixth pawn' : text.match(/the \w+ pawn/)[0], start = text.indexOf(token);
  assert.equal(v.text === text, ok, text);
  assert.deepEqual(v.checks.filter(c => c.kind === 'count').map(c => [c.token, c.span, c.ok]),
    [[token, [start, start + token.length], ok]], text);
}

for (const format of [g => g, compact]) for (const side of ['w', 'b']) {
  test(`pawn gifts follow distinct origins and each game's human seat, ${format.name || 'full'} ${side}`, () => {
    const g = side === 'w' ? score(2, side, 'e4 d5 a3 dxe4') : score(2, side, 'd4 e5 h3 a6 dxe5');
    const h = g.humanMoves.at(-1);
    h.bestCpHuman = 0;
    h.playedCpHuman = -100;
    const p = prior(), games = [format(p)];
    for (const tags of [[], [{ tag: 'endgame_error' }]]) {
      h.tags = tags;
      check(g, h.ply, games, claim, true);
    }
    for (const wrong of ['third', 'fourth', 'fifth', 'sixth']) check(g, h.ply, games, claim.replace('second', wrong), false);
    for (const wrong of ["I've handed you", "you've handed you", "I've captured"]) {
      check(g, h.ply, games, claim.replace("you've handed me", wrong), false);
    }
    check(g, h.ply, games, claim.replace('two games', 'three games'), false);
    check(g, h.ply, [], claim, false);
    check(g, h.ply + 1, games, claim.replace("you've handed me", "I've captured"), true);
    p.humanMoves[1].tags[0].detail = '2.a3 dropped the pawn on d4 to exd4';
    check(g, h.ply, [format(p)], claim, false);
  });
}

test('the named king must be able to take now, even if a rook can take another pawn', () => {
  const fen = '8/2bPk3/K3P3/8/8/6r1/6P1/8 w - - 0 1';
  const text = "My king is standing right next to it, and that's " + claim;
  for (const line of ['Ka7', 'Ka7 Bd8 Ka8 Rb3', 'd8=N', 'd8=N Bxd8 Ka7 Kxe6']) {
    const g = score(2, 'w', line, fen);
    check(g, 1, [prior()], text, line.startsWith('Ka7'));
  }
});
