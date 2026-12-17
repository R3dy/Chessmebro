import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { scrubText } from '../server/verify.js';
import { lineContext, reverifyLine } from '../server/saved-lines.js';
import { Chess } from 'chess.js';
import { tally, assignChecks, locateRanges } from '../public/js/receipt-checks.js';

const hooks = registerHooks({ resolve(specifier, context, next) {
  return next(specifier === '/vendor/chess.js/chess.js' ? 'chess.js' : specifier, context);
} });
const { receiptHtml } = await import('../public/js/receipts.js');
hooks.deregister();

function play(score, startFen) {
  const board = new Chess(startFen);
  const moves = score.split(' ').map((token, i) => {
    const number = board.moveNumber();
    const m = board.move(token);
    return { ply: i + 1, color: m.color, fenBefore: m.before, fenAfter: m.after, san: m.san, uci: m.lan, label: number + (m.color === 'w' ? '.' : '...') + m.san };
  });
  return { game: { startFen }, moves, humanMoves: {}, fen: board.fen() };
}

function render(state, sentence, checks, kind = 'reaction') {
  const verification = Array.isArray(checks) ? { checks: checks.map(c => ({ ...c, ok: true, shownIndex: 0 })) } : checks;
  const original = structuredClone(verification);
  const boards = [];
  const html = receiptHtml({ kind, ply: state.moves.length, sentences: [sentence], verification }, 0, state,
    spec => { boards.push(spec); return 'board'; });
  assert.deepEqual(verification, original);
  return { html, boards };
}

// Exercise the actual verifier shape. A scoped proposal has no redundant
// SAN check, whereas a phrase consequence overlaps a separate move check.
function verifiedReceipt(state, text, aiColor) {
  const rec = { ...state.game, moves: state.moves, aiColor, humanColor: aiColor === 'w' ? 'b' : 'w',
    humanMoves: Object.values(state.humanMoves), decisions: [] };
  const line = { text, ply: rec.moves.length, kind: 'reaction' };
  const ctx = lineContext(rec, line);
  const { text: spoken, ...verification } = scrubText(text, ctx);
  assert.equal(spoken, text);
  const saved = reverifyLine(JSON.parse(JSON.stringify(line)), lineContext(rec, line));
  assert.equal(saved.text, text);
  assert.deepEqual(saved.verification, verification);
  assert.equal(reverifyLine({ ...line, ...saved }, lineContext(rec, line)), null);
  const live = render(state, text, verification);
  assert.deepEqual(render(state, text, saved.verification), live);
  assert.equal(live.html.match(/class="rc-claim"/g).length, verification.checks.length);
  return { ...live, checks: verification.checks };
}

// Start at a nonstandard move number so the renderer has to use the FEN,
// including the increment after Black's move, rather than counting plies.
for (const [color, fen, score, dated, wrongSide] of [
  ['b', '7k/4q3/8/8/5R2/8/8/K4R2 w - - 0 29', 'R4f3 Qe4 Kb2', '29...Qe4', '29.Qe4'],
  ['w', 'k4r2/8/8/5r2/8/8/4Q3/7K b - - 0 28', 'R5f6 Qe5 Kb7', '29.Qe5', '29...Qe5'],
]) {
  test(dated + ' keeps its history and scoped reply separate across spacing, repetition and reload', () => {
    const state = play(score, fen);
    const [anchor, reply] = state.moves;
    const lead = 'After ' + anchor.label + ' my reply is ';
    for (const token of [dated, dated.replace('Q', ' Q'), reply.san]) {
      for (const tail of ['', ', and ' + dated + ' was played']) {
        const text = lead + token + tail + '.';
        const { boards, html, checks } = verifiedReceipt(state, text, color);
        const historyCount = Number(token !== reply.san) + Number(!!tail);
        assert.equal(checks.length, 2 + historyCount);
        assert.equal(html.split('<b>' + dated + '</b>').length - 1, historyCount);
        assert.deepEqual(boards, [{ fen: anchor.fenAfter, san: reply.san }]);
        assert.equal(new Chess(boards[0].fen).move(reply.san).after, reply.fenAfter);
        assert.ok(html.includes((color === 'w' ? 'White' : 'Black') + ' can play this reply'));
        assert.doesNotMatch(html, /reliable position|named, but not tested/);
      }
    }

    // Even a saved passing record cannot justify illustrating an inconsistent turn.
    const { checks } = verifiedReceipt(state, lead + dated + '.', color);
    for (const token of [wrongSide, dated.replace('29', '30')]) {
      const stale = { ...checks.at(-1), token, span: [lead.length, lead.length + token.length] };
      const { boards, html } = render(state, lead + token + '.', [checks[0], stale]);
      assert.deepEqual(boards, []);
      assert.match(html, /does not identify a reliable position/);
    }
  });
}

test('a real later repeat does not validate an earlier proposal with the wrong date', () => {
  const state = play('e4 e5 Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 a3');
  const text = 'After 2.Nf3 my reply is 4...Nf6.';
  const rec = { moves: state.moves, aiColor: 'b', humanColor: 'w', humanMoves: [], decisions: [] };
  const ctx = lineContext(rec, { ply: state.moves.length, kind: 'reaction' });
  const result = scrubText(text, ctx);
  assert.equal(result.text, '');
  assert.ok(result.checks.some(c => c.token === '4...Nf6' && c.via === 'history' && c.ok));
  assert.ok(result.checks.some(c => c.kind === 'consequence' && c.ply === 3 && !c.ok));

  // Simulate a stale pass from an older verifier to retain the renderer guard.
  const { checks } = verifiedReceipt(state, text.replace('2.Nf3', '4.Nf3'), 'b');
  const stale = checks.map(c => c.kind === 'consequence' ? { ...c, ply: 3 } :
    c.token === '4.Nf3' ? { ...c, token: '2.Nf3' } : c);
  const { boards, html } = render(state, text, stale);
  assert.match(html, /<b>4\.\.\.Nf6<\/b>/);
  assert.match(html, /does not identify a reliable position/);
  assert.deepEqual(boards, []);
});

for (const [color, score, ply, token, later] of [
  ['b', 'e4 d5 e5 d4 e6 Nf6 a3', 3, 'Nf6', '3...Nf6'],
  ['w', 'd4 e5 d5 e4 d6 e3 Nf3 a6', 4, 'Nf3', '4.Nf3'],
]) {
  test(color + ' scoped proposal, overlapping phrase and later history survive recheck in both orders', () => {
    const state = play(score);
    const { label, fenAfter } = state.moves[ply - 1];
    const proposal = 'After ' + label + ' my reply is ' + token;
    const phrase = label + ' shut down my ' + token + ' idea';
    const history = token + ' was played later';
    for (const clause of [proposal, phrase]) {
      for (const text of [clause + '.', clause + ', and ' + history + '.', history + ', but ' + clause + '.']) {
        const { html, boards, checks } = verifiedReceipt(state, text, color);
        const reply = checks.find(c => c.kind === 'consequence');
        assert.equal(reply.ply, ply);
        assert.equal(!!reply.span, clause === proposal);
        assert.equal(checks.length, 2 + Number(clause === phrase) + Number(text.includes(history)));
        assert.deepEqual(boards, [{ fen: fenAfter, san: token }]);
        assert.equal(html.split('position after ' + label).length - 1, clause === proposal ? 1 : 2);
        assert.equal(html.split('<b>' + later + '</b>').length - 1, Number(text.includes(history)));
        assert.doesNotMatch(html, /Passed the check|material count/);
      }
    }
  });
}

test('ambiguous or missing reply evidence never borrows a board from a later mention', () => {
  const state = play('e4 d5 e5 d4 e6 Nf6 a3');
  const text = '2.e5 shut down my Nf6 idea, but Nf6 was played later.';
  const { checks } = verifiedReceipt(state, text, 'b');
  const reply = checks.pop();
  for (const extra of [[reply, { ...reply, ply: 5 }], ...[undefined, 100, 4].map(ply => [{ ...reply, ply }])]) {
    const { boards, html } = render(state, text, [...checks, ...extra]);
    assert.deepEqual(boards, []);
    assert.match(html, /does not identify a reliable position/);
    assert.equal(html.match(/3\.\.\.Nf6/g).length, 1);
    assert.doesNotMatch(html, /Passed the check|material count/);
  }
});

for (const [side, start, move, token] of [
  ['White', '7k/p7/6Q1/8/8/5R2/8/K7 w - - 0 1', 'Rg3', 'Qh6'],
  ['Black', 'k7/8/5r2/8/8/6q1/P7/7K b - - 0 1', 'Rg6', 'Qh3'],
]) {
  test(side + ' threat and earlier alternative use different boards', () => {
    const state = play(move, start);
    state.humanMoves[1] = { ply: 1, humanThreat: { san: token + '#' } };
    for (const suffix of ['+', '']) {
      const alternative = token + suffix + ' was an alternative';
      const threat = token + ' mate looms';
      for (const text of [alternative + ', but now ' + threat + '.', threat + ', but ' + alternative + '.']) {
        const pair = verifiedReceipt(state, text, side === 'White' ? 'b' : 'w');
        assert.equal(pair.checks.length, 2);
        assert.equal(pair.html.match(/assuming a pass/g).length, 1);
        assert.match(pair.html, /legal move in the starting position/);
        assert.match(pair.html, /does not verify mate/);
        assert.equal(new Chess(pair.boards[0].fen).move(token).san, token + '#');
      }
    }
    const check = { token, via: 'legal' };
    const earlier = render(state, token + '+ was an alternative.', [{ ...check, token: token + '+' }]);
    assert.equal(earlier.boards[0].fen, start);
    assert.equal(new Chess(start).move(token).san, token + '+');
    const now = render(state, token + ' mate looms.', [check]);
    assert.equal(now.boards[0].fen, state.fen.replace(/ [wb] /, ' ' + start.split(' ')[1] + ' '));
    assert.equal(new Chess(now.boards[0].fen).move(token).san, token + '#');
    assert.match(now.html, new RegExp('assuming a pass so ' + side));
    assert.match(now.html, /does not verify mate/);
    assert.doesNotMatch(now.html, /starting position/);
    assert.equal(render(state, token + ' mate looms.', [{ ...check, origin: start }]).boards[0].fen, start);
  });
}

for (const [ply, token, side, label, later] of [
  [1, 'Nf6', 'Black', '1.e4', '2...Nf6'],
  [2, 'Nf3', 'White', '1...e5', '2.Nf3'],
]) {
  test(side + ' reply belongs to its turn even when the same move is later played twice', () => {
    const score = 'e4 e5 Nf3 Nf6 Ng1 Ng8 Nf3 Nf6';
    const state = play(score);
    const reply = 'my reply is ' + token;
    const move = { token, via: 'history' };
    const effect = { token: reply, kind: 'consequence', via: 'legal reply on this turn', ply };
    const ref = render(state, label + ', ' + reply + '.', [move, effect], 'review');
    assert.deepEqual(ref.boards, [{ fen: play(score.split(' ').slice(0, ply).join(' ')).fen, san: token }]);
    assert.match(ref.html, new RegExp(side + ' can play'));
    assert.equal(ref.html.split('position after ' + label).length, 3);
    assert.ok(!ref.html.includes(later));
    assert.match(ref.html, /1 move name, 1 consequence/);
    const repeated = render(state, token + ' was played, but ' + reply + '.', [move, move, effect], 'review');
    assert.deepEqual(repeated.boards, ref.boards);
    assert.ok(repeated.html.includes(later));
    assert.equal(repeated.html.match(/via played this game/g).length, 1);
    const actual = render(state, later + ' was played.', [{ token: later, via: 'history' }], 'review');
    assert.ok(actual.html.includes('<b>' + later + '</b>'));
    assert.deepEqual(actual.boards, []);
  });
}

test('bubble and global tallies repair each interrupted capture without merging other verdicts', () => {
  const sentence = 'I took your first rook on e1 after 34.Kg2 with 34...Rxe1.';
  const checks = [0, 1].flatMap(shownIndex => {
    const time = { shownIndex, ok: true, token: '34.Kg2', span: [35, 41], kind: 'consequence', ply: 67 };
    const capture = { ...time, ply: 68, via: '34...Rxe1 is capture 1 of that type' };
    return [{ token: time.token, ok: true, via: 'history', shownIndex }, time,
      { ...capture, token: 'your first rook on e1', span: [0, 28] }, { ...capture, token: 'with 34...Rxe1', span: [42, 56] }];
  });
  const verification = { checks };
  const { shown } = assignChecks([sentence, sentence], verification);
  for (const row of shown) {
    assert.equal(row.length, 3);
    assert.deepEqual(locateRanges(sentence, row[2]), [[0, 28], [42, 56]]);
  }
  assert.equal(tally([{ verification }]).checked, 6);
  assert.equal(tally(new Map([[1, { verification }]])).checked, 6);
});
