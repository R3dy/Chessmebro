import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { callbackFacts } from '../server/callbacks.js';
import { buildHistory, scrubText, verifyText } from '../server/verify.js';
import { checkReview } from '../server/verify-review.js';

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

function pair(ctx, yes, no) {
  for (const [s, ok] of [[yes, true], [no, false]]) {
    const v = verifyText(s, ctx);
    assert.equal(v.ok, ok, s + JSON.stringify(v.checked));
    assert.ok(v.checked.some(c => c.ok === ok && c.span && s.slice(...c.span) === c.token), s);
    const review = { keyMoments: [{ ply: ctx.history.at(-1).ply, comment: s }] };
    checkReview(review, ctx);
    assert.equal(review.keyMoments[0].comment, ok ? s : '', s);
  }
}

for (const voice of ['w', 'b']) {
  const white = voice === 'w' ? 'my' : 'your';
  const black = voice === 'b' ? 'my' : 'your';
  test('same type does not mean same captor, voice ' + voice, () => {
    const separate = game('Nxa3 Kd7 Nxh3', voice, '4k3/8/8/8/8/r6r/8/1N2K1N1 w - - 0 1');
    const single = game('Nxa3 Kd7 Nxb5', voice, '4k3/8/8/1r6/8/r7/8/1N2K1N1 w - - 0 1');
    const event = (who, to) => who + ' took ' + black + ' rooks on a3 and ' + to + '.';
    pair(separate, event('Two different knights', 'h3'), event('The same knight', 'h3'));
    pair(single, event('The same knight', 'b5'), event('Two different knights', 'b5'));
    pair(single, 'Both of ' + black + ' rooks collected by the knight.',
      'Both of ' + white + ' rooks collected by the knight.');
  });

  test('promoted pawn must have made the earlier capture, voice ' + voice, () => {
    const single = game('dxc3 Kd1 cxb2 Kd2 b1=Q', voice, '4k3/8/8/8/3p4/2N5/1R6/4K3 b - - 0 1');
    const separate = game('dxc3 Kd1 axb2 Ke2 b1=Q', voice, '4k3/8/8/8/3p4/p1N5/1R6/4K3 b - - 0 1');
    const trip = piece => 'After taking ' + white + ' ' + piece + ', it became a queen on b1.';
    pair(single, trip('knight on c3'), trip('bishop on c3'));
    pair(separate, trip('rook on b2'), trip('knight on c3'));
    const took = () => white + ' knight on c3 and ' + white + ' rook on b2.';
    pair(separate, 'Two different pawns captured ' + took(), 'One pawn captured ' + took());
  });

  test('obstruction, diagonals and files on the resulting board, voice ' + voice, () => {
    const pos = game('Nc3 Nc6 d4 g6 Qd2', voice);
    const line = white + ' queen on d2 guards d4 and eyes ';
    pair(pos, line + 'e3.', line + 'b4.');
    pair(pos, 'The d-file is closed.', 'The d-file is open.');
    const pressure = sq => white + ' d-pawn is breathing on ' + black + ' ' + sq + ' knight.';
    pair(game('d4 Nf6 e3 Ne4 Nf3 Nc5', voice), pressure('c5'), pressure('c6'));
    assert.equal(verifyText(pressure('c6'), pos).ok, false);
    const knight = black + ' knight on c6 ';
    pair(pos, knight + 'can move to b4.', knight + 'cannot move to b4.');
  });

  test('legal interposition versus forced king movement, voice ' + voice, () => {
    const rook = game('Rd1+', voice, 'k2r4/8/8/8/8/7B/8/6K1 b - - 0 1');
    pair(rook, (voice === 'w' ? 'I' : 'You') + ' can block the check with Bf1.', 'Only king moves are legal.');
    const bare = game('Rd1+', voice, 'k2r4/8/8/8/8/8/8/6K1 b - - 0 1');
    pair(bare, 'Only king moves are legal.', black + ' king has to move.');
  });
}

test('recorded first, near and last are different assertions', () => {
  const ctx = game('d4 d5 c4 e6', 'w'), turn = ctx.history.at(-1);
  ctx.engine = { positions: [{ fen: turn.fenBefore, top: ['c6', 'e6'] }] };
  pair(ctx, 'The engine wanted 2...c6.', 'The engine wanted 2...e6.');
  Object.assign(turn, { bestCpHuman: -20, playedCpHuman: -22 });
  const near = "2...e6 was within a whisker of the engine's top choice.";
  pair(ctx, near, "2...e6 was the engine's last choice.");
  for (const score of [-70, undefined]) {
    turn.playedCpHuman = score;
    assert.equal(verifyText(near, ctx).ok, false);
  }
  ctx.engine.positions[0].top.reverse();
  pair(ctx, 'The engine wanted 2...e6.', 'The engine wanted 2...c6.');
});

test('linked follow-up and group ranks use independent positions', () => {
  const ctx = game('e4 d5 e5', 'b'), [a,,b] = ctx.history;
  ctx.engine = { positions: [a,b].map(h => ({ fen: h.fenBefore, top: [h.san] })) };
  const rank = "the engine's top choice.";
  const text = "2.e5 was the engine's top choice, the follow-up to 1.e4.";
  pair(ctx, text, text.replace('top', 'last'));
  function review(text, refs) {
    const r = { strengths: [{ text, refs: refs.map(ply => ({ ply })) }] };
    checkReview(r, ctx);
    return r.strengths[0].text;
  }
  assert.equal(review(text, [1]), '');
  const praise = '2.e5 was the only strong option, and you found it.';
  assert.equal(review(praise, [3]), "2.e5 was the engine's top choice, and you found it.");
  assert.equal(review(praise.replace('you', 'I'), [3]), '');
  assert.equal(review('Both were ' + rank, [1,3]), '1.e4 and 2.e5 were ' + rank);
  ctx.engine.positions.shift();
  assert.equal(review('Both were ' + rank, [1,3]), '');
  assert.equal(review(text, [3]), text);
});

test('next-turn plan has no evidence from an earlier board', () => {
  const ctx = game('e4 e5 Nf3', 'w');
  const result = verifyText('Next up, Nc3, then castle.', ctx);
  assert.equal(result.ok, true);
  assert.ok(result.unchecked.some(u => u.text === 'Nc3'));
  assert.ok(!result.checked.some(c => c.origin));
});

test('a material surplus can be narrower than a surplus of a named type', () => {
  const ctx = game('Nc3', 'w', '4k1n1/8/8/8/8/8/8/1NB1K3 w - - 0 1');
  const text = 'That puts me ahead on material, so let the extra knight shine.';
  assert.equal(scrubText(text, ctx).text, text.replace('knight', 'piece'));
});

test('the escaping rook is also the continuing defender', () => {
  const ctx = game('Rd8', 'w', '2b1r1k1/2N5/8/8/8/8/8/6K1 b - - 0 1');
  const line = 'The rook dodged my c7 knight and still guards your bishop.';
  pair(ctx, line, line.replace('bishop', 'queen'));
  const result = verifyText(line, ctx);
  assert.ok(result.checked.some(c => c.token.startsWith('The rook') && c.token.endsWith('bishop')));
  assert.ok(!result.checked.some(c => c.token.startsWith('knight and')));
  pair(ctx, line, line.replace('The rook', 'My rook'));
});

test('one grouped receipt requires a separate first choice at every turn', () => {
  const ctx = game('Nf3 d5 g3', 'b'), [a,,b] = ctx.history;
  ctx.engine = { positions: [a,b].map(h => ({ fen: h.fenBefore, top: [h.san] })) };
  const line = '1.Nf3 and 2.g3 were both top choices.';
  const ranks = verifyText(line, ctx).checked.filter(c => c.token === 'top choices');
  assert.equal(ranks.length, 1);
  assert.match(ranks[0].via, /1.Nf3, 2.g3/);
  ctx.engine.positions[0].top = ['e4'];
  assert.equal(verifyText(line, ctx).ok, false);
});

test('a list of recommendations has a separate pre-move board per pair', () => {
  const ctx = game('d4 d5 c4 e6', 'b'), [a,,b] = ctx.history;
  ctx.engine = { positions: [{ fen: a.fenBefore, top: ['e4'] }, { fen: b.fenBefore, top: ['Nf3'] }] };
  const line = 'The engine preferred active play and you chose pawn moves: 1.e4 instead of 1.d4 and 2.Nf3 rather than 2.c4.';
  function clean(text, plies = [1, 3]) {
    const review = { improvements: [{ refs: plies.map(ply => ({ ply })), why: text }] };
    checkReview(review, ctx);
    return review.improvements[0].why;
  }
  assert.equal(clean(line), line);
  for (const wrong of ['1.Nf3', '2.Nf3+', '2.e4']) assert.equal(clean(line.replace('2.Nf3', wrong)), '');
  assert.equal(clean(line.replace('you chose', 'I chose')), '');
  assert.equal(clean(line, [1]), '');
  ctx.engine.positions.shift();
  assert.equal(clean(line), '');
});

for (const voice of ['w', 'b']) {
  const me = voice === 'w' ? 'I' : 'You';
  const white = voice === 'w' ? 'my' : 'your';
  const black = voice === 'b' ? 'my' : 'your';
  test('meeting check includes a king flight or capture, blocking does not, ' + voice, () => {
    const ctx = game('Rd1+', voice, 'k2r4/8/8/8/8/7B/8/6K1 b - - 0 1');
    const meet = san => me + ' can meet the check with ' + san + '.';
    const block = san => me + ' can block the check with ' + san + '.';
    pair(ctx, meet('Kg2'), block('Kg2'));
    pair(ctx, meet('Kh2'), meet('Kf1'));
    pair(ctx, block('Bf1'), meet('Bf1+'));
    const capture = game('Rd1+', voice, '1k1r4/8/8/8/8/8/8/R5K1 b - - 0 1');
    pair(capture, meet('Rxd1'), block('Rxd1'));
  });

  test('a recap persists but a new act or retirement needs the right actor, ' + voice, () => {
    const start = '4k3/8/8/1r6/8/r7/8/1N2K1N1 w - - 0 1';
    const recap = 'Both of ' + black + ' rooks collected by the knight.';
    const last = recap.replace('collected', 'just collected');
    const retirement = white + ' knight retires with two rooks banked.';
    const later = game('Nxa3 Kd7 Nxb5 Ke6', voice, start);
    pair(later, recap, last);
    pair(later, recap, retirement);
    const captured = game('Nxa3 Kd7 Nxb5 Bxb5', voice, start.replace('/8/8/1r6', '/8/b7/1r6'));
    pair(captured, retirement, retirement.replace('two rooks', 'one rook'));
    const split = game('Nxa3 Kd7 Nxh3 Ke6', voice, start.replace('1r6','8').replace('r7','r6r'));
    pair(split, 'Different knights took ' + black + ' rooks on a3 and h3.', recap);
  });

  test('file case does not change occupancy, ' + voice, () => {
    const ctx = game('Nc3 Nc6 d4 g6 Qd2', voice);
    for (const f of ['D', 'd']) pair(ctx, f + '-file is closed.', f + '-file is open.');
    pair(game('d4 e5 dxe5', voice), 'D-file is half-open.', 'D-file is closed.');
  });

  test('a coordinated attack needs distinct sources and the right target, ' + voice, () => {
    const ctx = game('h6', voice, '4k3/6p1/8/5n1P/8/8/8/4K3 w - - 0 1');
    const both = black + ' knight and g7 pawn both ';
    pair(ctx, both + 'attack ' + white + ' pawn.', both + 'defend ' + white + ' pawn.');
    pair(ctx, both + 'attack h6.', both + 'attack ' + black + ' pawn.');
    pair(ctx, both + 'attack h6.', black + ' knight and f5 knight both attack h6.');
    const own = game('h6', voice, '4k3/6pp/8/5n2/8/8/8/4K3 b - - 0 1');
    pair(own, both + 'defend ' + black + ' pawn.', both + 'attack h6.');
    const two = game('h6', voice, '4k3/5n2/8/5n1P/8/8/8/4K3 w - - 0 1');
    pair(two, black + ' knight and f5 knight both attack h6.', black + ' f5 knight and f5 knight both attack h6.');
  });
}

test('rank subjects exclude dated context and links cannot replace conflicting antecedents', () => {
  const ctx = game('d4 d5 Nf3 e6 g3', 'b');
  ctx.engine = { positions: [2,4].map(i => ({ fen: ctx.history[i].fenBefore, top: [ctx.history[i].san] })) };
  function cleaned(text, plies = [3,5]) {
    const review = { strengths: [{ refs: plies.map(ply => ({ ply })), text }] };
    checkReview(review, ctx);
    return review.strengths[0].text;
  }
  for (const prefix of ['After 1.d4, ', 'After 1...d5, ', '']) {
    const line = prefix + '2.Nf3 and 3.g3 were both top choices.';
    assert.equal(cleaned(line), line);
    assert.equal(cleaned(line, [1,2,3,5]), line);
    assert.equal(cleaned(line, [1,5]), '');
  }
  const recap = "After 1...d5, 2.Nf3 developed a knight and 3.g3 prepared Bg2; both were the engine's top choice.";
  assert.equal(cleaned(recap), recap);
  assert.equal(cleaned(recap, [1,5]), '');
  const context = '1.d4 and 1...d5 were played.';
  const rank = ' were the engine’s top choice.';
  assert.equal(cleaned(context + ' Both' + rank), context);
  assert.equal(cleaned('Both' + rank), '2.Nf3 and 3.g3' + rank);
  ctx.engine.positions.pop();
  assert.equal(cleaned(recap), '');
  assert.equal(cleaned('After 1.d4, 2.Nf3 and 3.g3 were both top choices.'), '');
});

for (const voice of ['w', 'b']) {
  test('all needs every grade and Both inherits the subjects without their preface, ' + voice, () => {
    const ctx = game('e4 c5 Nf3 d6 d4 Nf6', voice);
    function written(text, plies) {
      const review = { strengths: [{ text, refs: plies.map(ply => ({ ply })) }] };
      checkReview(review, ctx);
      return review.strengths[0].text;
    }
    for (const plies of [[1,3,5], [2,4,6]]) {
      const moves = plies.map(p => ctx.history[p - 1]);
      const [first, second, third] = moves.map(h => h.label);
      const pair = second + ' and ' + third;
      const links = plies.slice(1);
      const actor = moves[0].color === voice ? 'my' : 'your';
      const grades = moves.map(h => ({ fen: h.fenBefore, top: [h.san] }));
      for (const join of [', then ', ' as well as ', ' followed by ', ', plus ']) {
        const line = first + join + pair + ' were all top choices.';
        for (const top of [[], [moves[0].color === 'w' ? 'e3' : 'e5'], [moves[0].san]]) {
          ctx.engine = { positions: [{ ...grades[0], top }, ...grades.slice(1)] };
          const ok = top[0] === moves[0].san;
          const v = verifyText(line, ctx);
          assert.equal(v.ok, ok, line);
          const rank = v.checked.find(c => c.token === 'top choices');
          assert.equal(rank.ok, ok);
          assert.equal(line.slice(...rank.span), rank.token);
          if (ok) assert.equal(rank.via, 'recorded first choices ' + [first, second, third].join(', '));
          assert.equal(written(line, plies), ok ? line : '');
          assert.equal(written(line, links), '');
        }
      }
      ctx.engine = { positions: grades.slice(1) };
      const rank = ' were the engine’s top choice.';
      for (const preface of ['After ' + actor + ' ' + first, 'Following ' + first, 'After 1.e4 and 1...c5']) {
        const subject = preface + ', ' + pair;
        const recap = subject + ' were played.';
        assert.equal(written(subject + rank, links), subject + rank);
        assert.equal(written(recap + ' Both' + rank, links), recap + ' ' + pair + rank);
      }
      for (const bad of [first + ' and ' + third, 'e4 and c5', pair + '+', (actor === 'my' ? 'your ' : 'my ') + pair]) {
        assert.ok(!written(bad + ' were played. Good effort. Both' + rank, links).includes(rank));
      }
    }
  });

  test('just collected requires the latest victim even if the same knight moved again, ' + voice, () => {
    for (const [fen, score, quiet, side] of [
      ['1n2k1n1/8/R7/8/1R6/8/8/4K3 b - - 0 1', 'Nxa6 Kd2 Nxb4', ' Ke3 Na6', 'w'],
      ['4k3/8/8/1r6/8/r7/8/1N2K1N1 w - - 0 1', 'Nxa3 Kd7 Nxb5', ' Ke6 Na3', 'b'],
    ]) {
      const who = side === voice ? 'my' : 'your';
      const now = 'Both of ' + who + ' rooks just taken by the knight.';
      pair(game(score, voice, fen), now, now.replace('rooks', 'bishops'));
      pair(game(score + quiet, voice, fen), now.replace('just ', ''), now);
    }
    const pawn = game('Nxa6 Kd2 Nxb4 Ke3 Nxc2+', voice, '1n2k1n1/8/R7/8/1R6/8/2P5/4K3 b - - 0 1');
    const recap = 'Both ' + (voice === 'w' ? 'my' : 'your') + ' rooks collected by the knight.';
    pair(pawn, recap, recap.replace('collected', 'just collected'));
  });
}

for (const voice of ['w', 'b']) {
  test('bare members count at every position and independent history is not ranked, ' + voice, () => {
    const ctx = game('e4 c5 Nf3 d6 d4 Nf6', voice);
    function written(text, plies) {
      const review = { strengths: [{ text, refs: plies.map(ply => ({ ply })) }], summary: text };
      checkReview(review, ctx);
      return [review.strengths[0].text, review.summary];
    }
    for (const plies of [[1,3,5], [2,4,6]]) {
      const turns = plies.map(ply => ctx.history[ply - 1]);
      const labels = turns.map(h => h.label);
      const grades = turns.map(h => ({ fen: h.fenBefore, top: [h.san] }));
      const alternatives = plies[0] === 1 ? ['d4', 'Nc3', 'Bc4'] : ['e5', 'Nc6', 'g6'];
      for (const i of [0,1,2]) {
        const pieces = labels.with(i, turns[i].san);
        const s = pieces[0] + ' together with ' + pieces[1] + ' and finally ' + pieces[2] + ' were all top choices.';
        for (const top of [[alternatives[i]], [], grades[i].top]) {
          ctx.engine = { positions: grades.with(i, { ...grades[i], top }) };
          const ok = top === grades[i].top;
          const v = verifyText(s, ctx);
          assert.equal(v.ok, ok, s);
          const rank = v.checked.find(c => c.token === 'top choices');
          assert.equal(rank.ok, ok);
          if (ok) {
            assert.equal(rank.via, 'recorded first choices ' + labels.join(', '));
            const move = v.checked.find(c => c.token === turns[i].san);
            assert.equal(move.ply, plies[i]);
            assert.equal(s.slice(...move.span), move.token);
          }
          assert.deepEqual(written(s, plies), ok ? [s,s] : ['','']);
        }
      }
      ctx.engine = { positions: grades.slice(1) };
      const pair = labels.slice(1).join(' and ');
      for (const gap of [' was played, but ', ' came earlier; ', ' was played, whereas ']) {
        const start = labels[0] + gap + pair;
        const s = start + ' were both top choices.';
        const v = verifyText(s, ctx);
        assert.equal(v.ok, true, s);
        assert.ok(v.checked.some(c => c.token === labels[0] && c.via === 'history'));
        assert.equal(v.checked.find(c => c.token === 'top choices').via, 'recorded first choices ' + labels.slice(1).join(', '));
        assert.deepEqual(written(s, plies.slice(1)), [s,s]);
        const past = start + ' were played.';
        const rank = ' were the engine’s top choice.';
        assert.equal(written(past + ' Both' + rank, plies.slice(1))[0], past + ' ' + pair + rank);
        assert.deepEqual(written(s.replace(labels[0], '1.Nc3'), plies.slice(1)), ['', '']);
      }
    }
  });
}

test('links resolve a repeated SAN before the grade is considered', () => {
  const ctx = game('Nf3 d5 Ng1 e6 Nf3 c5 g3', 'b');
  const s = 'Nf3 and 4.g3 were both top choices.';
  ctx.engine = { positions: ctx.history.map(h => ({ fen: h.fenBefore, top: h.ply === 1 ? ['e4'] : [h.san] })) };
  const v = verifyText(s, ctx);
  assert.equal(v.ok, false);
  assert.ok(!v.checked.some(c => c.ok && c.token === 'top choices'));
  const review = { strengths: [[1,7],[5,7],[1,5,7]].map(plies => ({ text: s, refs: plies.map(ply => ({ ply })) })) };
  checkReview(review, ctx);
  assert.deepEqual(review.strengths.map(x => x.text), ['',s,'']);
});

test('independent play needs no grade but an explicit denial does', () => {
  const ctx = game('e4 c5 Nf3 d6 d4', 'b');
  const grades = [0,2,4].map(i => ({ fen: ctx.history[i].fenBefore, top: [ctx.history[i].san] }));
  ctx.engine = { positions: grades };
  const pair = '2.Nf3 and 3.d4 were both top choices.';
  for (const top of [['d4'], ['e4'], []]) {
    grades[0].top = top;
    for (const prefix of ['1.e4 was played, but ', '1.e4 was not first, but ', 'Unlike 1.e4, ']) {
      const s = prefix + pair;
      const ok = prefix.includes('played') || top[0] === 'd4';
      const v = verifyText(s, ctx);
      assert.equal(v.ok, ok, s);
      assert.equal(v.checked.at(-1).via, 'recorded first choices 2.Nf3, 3.d4');
      const r = { strengths: [{ text: s, refs: [{ ply: 3 }, { ply: 5 }] }] };
      checkReview(r, ctx);
      assert.equal(r.strengths[0].text, ok ? s : '');
    }
  }
  assert.equal(verifyText('2.Nf3 and 3.d4 were played, unlike 1.e4.', ctx).ok, false);
});

test('a completed predicate with an intervening threat precedes a separate pair', () => {
  const ctx = game('e4 c5 Nf3 d6 d4 Nf6', 'w');
  ctx.engine = { positions: [3,5].map(i => ({ fen: ctx.history[i].fenBefore, top: [ctx.history[i].san] })) };
  const s = "1...c5 challenged the idea of d4, and 2...d6 and 3...Nf6 were both the engine's top choices.";
  const r = { strengths: [{ text: s, refs: [{ ply: 4 }, { ply: 6 }] }] };
  checkReview(r, ctx);
  assert.equal(r.strengths[0].text, s);
  assert.equal(verifyText(s, ctx).checked.at(-1).via, 'recorded first choices 2...d6, 3...Nf6');
  ctx.engine.positions.shift();
  checkReview(r, ctx);
  assert.equal(r.strengths[0].text, '');
});

for (const voice of ['w','b']) {
  for (const color of ['w','b']) {
    test('every contrasted move uses its own grade, ' + color + ' with voice ' + voice, () => {
      const ctx = game('e4 c5 Nf3 d6 d4 Nf6 Nc3 g6 Be2 Bg7', voice);
      const moves = ctx.history.filter(h => h.color === color);
      const [a,b,c,d,e] = moves.map(h => h.label);
      const alternatives = color === 'w' ? ['d4', 'Nc3', 'Bc4', 'Be2', 'Bg5'] : ['e5', 'Nc6', 'e6', 'Nc6', 'a6'];
      const grades = moves.map((h, i) => ({ fen: h.fenBefore, top: [i < 2 ? alternatives[i] : h.san] }));
      const pair = d + ' and ' + e + ' were both top choices.';
      function check(text, ok) {
        const v = verifyText(text, ctx);
        assert.equal(v.ok, ok, text + JSON.stringify(v.checked));
        const strengths = [moves.slice(3), moves].map(list => ({ text, refs: list.map(({ ply }) => ({ ply })) }));
        const review = { strengths, summary: text };
        checkReview(review, ctx);
        for (const x of [review.summary, ...review.strengths.map(y => y.text)]) assert.equal(x, ok ? text : '', text);
        return v.checked.filter(x => x.kind === 'consequence');
      }
      ctx.engine = { positions: grades };
      for (const prefix of ['Unlike ', 'In contrast to ']) {
        for (const order of [[a,c],[c,a]]) check(prefix + order.join(' and ') + ', ' + pair, false);
        for (const order of [[a,b],[b,a],[moves[1].san,a],[a,moves[1].san]]) {
          const text = prefix + order.join(' and ') + ', ' + pair;
          const checks = check(text, true);
          for (const h of moves.slice(0,2)) {
            const x = checks.find(y => y.ply === h.ply);
            assert.equal(text.slice(...x.span), x.token);
            assert.match(x.via, /recorded first choice/);
          }
          assert.equal(checks.at(-1).via, 'recorded first choices ' + d + ', ' + e);
        }
      }
      const triple = 'Unlike ' + a + ', ' + b + ' and ' + c + ', ' + pair;
      check(triple, false);
      ctx.engine.positions = grades.with(2, { ...grades[2], top: [alternatives[2]] });
      check(triple, true);
      for (const index of [0,1,3,4]) {
        for (const top of [[], [index < 2 ? moves[index].san : alternatives[index]]]) {
          ctx.engine.positions = grades.with(index, { ...grades[index], top });
          check('Unlike ' + a + ' and ' + b + ', ' + pair, false);
          check('After ' + a + ' and ' + b + ', ' + pair, index < 2);
        }
      }
      for (const top of [[], [alternatives[0]], [moves[0].san]]) {
        ctx.engine.positions = grades.with(0, { ...grades[0], top });
        const first = top[0] === moves[0].san;
        for (const pred of [" wasn't first, but ", ' wasn’t the top choice, but ', ' was not first whereas ']) {
          check(a + pred + pair, !!top.length && !first);
        }
        for (const pred of [' was ranked first, and ', ' was the engine’s top choice, and ', ' was first, but ']) {
          check(a + pred + pair, first);
        }
        check(a + ' was played, but ' + pair, true);
      }
    });
  }
}

for (const voice of ['w', 'b']) {
  test('independent dated options before and after a ranked pair, voice ' + voice, () => {
    for (const [ctx, color, option] of [
      [game('e4 c5 Nf3 d6 d4 Nf6 Nc3 Nc6', voice), 'b', '1...e5'],
      [game('Na3 Nb4 Bb1 Bxb1 Rexb1', voice, '7k/8/2n5/8/4b3/8/B7/RN2R1K1 w - - 0 21'), 'w', '21.Nc3'],
    ]) {
      const moves = ctx.history.filter(h => h.color === color);
      const [a, b, c] = [moves[0], ...moves.slice(-2)];
      const pair = b.label + ' and ' + c.label + ' were both top choices';
      const alternative = option.split('.').at(-1);
      const strengths = [[a,b,c], moves, [b,c]].map(list => list.map(h => ({ ply: h.ply })));
      function check(text, ok, links = text.includes(pair) ? strengths : strengths.slice(0,2)) {
        const result = verifyText(text, ctx);
        assert.equal(result.ok, ok, text + JSON.stringify(result.checked));
        const r = { summary: text, strengths: links.map(refs => ({ text, refs })) };
        checkReview(r, ctx);
        for (const s of [r.summary, ...r.strengths.map(x => x.text)]) assert.equal(s, ok ? text : '', text);
        return result.checked;
      }
      for (const top of [[alternative], [a.san], []]) {
        ctx.engine = { positions: [a,b,c].map(h => ({ fen: h.fenBefore, top: h === a ? top : [h.san] })) };
        for (const wording of ['the engine’s top choice', 'the first choice', 'ranked first']) {
          const claim = option + ' was ' + wording;
          for (const text of [claim + '.', claim + ', and ' + pair + '.', pair + ', but ' + claim + '.']) {
            const checks = check(text, top[0] === alternative);
            assert.ok(checks.some(x => x.origin === a.fenBefore && text.slice(...x.span) === option && x.ply === a.ply));
            assert.ok(!checks.some(x => x.via === 'earlier game record'));
          }
        }
        for (const [subject, predicate] of [[a.label, ' was not first'], [option, ' was the engine’s top choice']]) {
          const intro = subject + predicate + ', but ' + b.label + ' and ' + c.label + ' were played.';
          const rank = " were the engine's top choice.";
          const review = { strengths: [{ refs: strengths[2], text: intro + ' Both' + rank }] };
          checkReview(review, ctx);
          assert.equal(review.strengths[0].text, (top[0] === alternative ? intro + ' ' : '') + b.label + ' and ' + c.label + rank);
        }
        check(option + ' was played, but ' + pair + '.', false);
        check(a.label + ' was played, but ' + pair + '.', true);
        check(a.label + ' was ranked first, then ' + pair + '.', top[0] === a.san);
        check(a.label + ' was first, but was ' + b.label + ' first?', top[0] === a.san);
        for (const text of [
          'Do you think ' + a.label + ' was the top choice?',
          'Do you think ' + option + ' was the top choice?',
          'Do you think ' + a.label + ' was first, and was ' + b.label + ' second?',
          a.label + ' was first, then we continued.',
          'If ' + a.label + ' was first, I would be surprised.',
          'I wonder whether ' + a.label + ' was the engine’s top choice.',
          a.label + ' was first, followed by ' + b.label + '.',
          a.label + ' was first, then ' + c.label + '.',
        ]) {
          const checks = check(text, true);
          assert.ok(!checks.some(x => /first choice|rank/.test(x.via)), text);
        }
        check(b.label + ' was first, then ' + a.label + '.', false);
        check(b.label + " was ranked first, while " + c.label + " was not.", false);
      }
    }
  });
}

for (const voice of ['w', 'b']) {
  test('an introduction does not turn the following rank into a premise, voice ' + voice, () => {
    for (const color of ['w', 'b']) {
      const ctx = game('Na3 c5 Nf3 Nc6 e4 g6', voice);
      const [a,b,c] = ctx.history.filter(h => h.color === color);
      const other = color === 'w' ? 'Nc3' : 'e5';
      const option = a.label.replace(a.san, other);
      const pair = b.label + ' and ' + c.label + ' were both top choices.';
      const positions = [a,b,c].map(h => ({ fen: h.fenBefore, top: [h.san] }));
      ctx.engine = { positions };
      function check(text, ok) {
        const v = verifyText(text, ctx);
        assert.equal(v.ok, ok, text + JSON.stringify(v.checked));
        const review = { summary: text, strengths: [{ text, refs: [a,b,c].map(h => ({ ply: h.ply })) }] };
        checkReview(review, ctx);
        assert.equal(review.summary, ok ? text : '', text);
        assert.equal(review.strengths[0].text, ok ? text : '', text);
        return v.checked;
      }
      for (const top of [[other, a.san], [a.san], []]) {
        positions[0].top = top;
        for (const intro of ['If anything, ', 'If you examine the score, ', 'Whether you agree or not, ']) {
          for (const [name, san] of [[a.label, a.san], [option, other]]) {
            const text = intro + name + ' was the engine’s top choice.';
            const checks = check(text, top[0] === san);
            const rank = checks.find(x => x.token === 'engine’s top choice');
            assert.equal(rank.ply, a.ply);
            assert.equal(text.slice(...rank.span), rank.token);
            assert.ok(!checks.some(x => x.via === 'engine verdict'));
          }
          check(intro + a.label + ' was ranked first.', top[0] === a.san);
          check(intro + pair, true);
          check(intro + pair.replace(b.label, a.label), top[0] === a.san);
        }
        const premise = 'If ' + a.label + ' was first, ';
        check(premise + 'then ' + pair, true);
        check(premise + c.label + ' was not first.', false);
        for (const s of [premise + 'why did you hesitate?', 'If ' + a.label + ' was the engine’s top choice, I would be surprised.']) {
          assert.ok(!check(s, true).some(x => /choice|first/.test(x.token)));
        }
      }
      for (const top of [[b.san], [], [color === 'w' ? 'e4' : 'd6', b.san]]) {
        positions[1].top = top;
        const lead = a.label + ' was first, then ' + b.label + ' was ';
        check(lead + 'second.', true);
        check(lead + 'second and ' + c.label + ' was third.', true);
        check(lead + 'second choice.', false);
        check(lead + 'the second choice.', false);
        check(lead + 'ranked first.', top[0] === b.san);
        check(b.label + ' was first, then ' + a.label + ' was second.', false);
      }
    }
  });
}

for (const voice of ['w', 'b']) {
  test('dated nominations use their own grade through asides, voice ' + voice, () => {
    for (const color of ['w', 'b']) {
      const ctx = game('Nf3 Nc6 d3 g6 Nc3 Nf6', voice);
      const [early, target, later] = ctx.history.filter(h => h.color === color);
      const other = color === 'w' ? 'd4' : 'd5';
      const alternative = target.label.replace(target.san, other);
      const grade = { fen: target.fenBefore };
      const unrelated = [{ fen: early.fenBefore, top: [target.san] }, { fen: later.fenBefore, top: [later.san] }];
      function check(text, ok, ply) {
        const v = verifyText(text, ctx);
        assert.equal(v.ok, ok, text + JSON.stringify(v.checked));
        const review = { summary: text, strengths: [[target, later], [ply === later.ply ? later : target]].map(moves =>
          ({ text, refs: moves.map(h => ({ ply: h.ply })) })) };
        checkReview(review, ctx);
        for (const out of [review.summary, ...review.strengths.map(s => s.text)]) assert.equal(out, ok ? text : '', text);
        const ranks = v.checked.filter(c => /choice|first|top move|best move/.test(c.token));
        assert.deepEqual(ranks.map(r => r.ply), ply ? [ply] : [], text);
        for (const r of ranks) assert.equal(text.slice(...r.span), r.token);
      }
      for (const top of [[other], [target.san], [other, target.san], []]) {
        grade.top = top;
        for (const positions of [[grade], [...unrelated, grade]]) {
          ctx.engine = { positions };
          check(target.label + ' was my top choice.', true);
          for (const [san, name] of [[target.san, target.label], [other, alternative]]) {
            for (const phrase of ['top move', 'top choice', 'engine’s top move', 'best move']) {
              const best = phrase === 'best move' ? top.includes(san) : top[0] === san;
              check(name + ' was the ' + phrase + '.', best, target.ply);
              check('The ' + phrase + ' was not ' + name + '.', !!top.length && !best, target.ply);
            }
          }
        }
        const lead = 'If, as you suggest, ' + target.label + ' was ranked first, ';
        check(lead + 'I would be surprised.', true);
        check('I wonder whether, with another minute, ' + alternative + ' was the top choice.', true);
        check('If ' + target.label + ' was, in your view, ranked first, I would be surprised.', true);
        check('I wonder whether, given more time, ' + alternative + ' was the top move.', true);
        check('If ' + target.label + ', as you said, was ranked first, why hesitate?', true);
        check('I wonder whether ' + alternative + ', rather than ' + target.label + ', was the engine’s top choice.', true);
        check(lead + later.label + ' was the engine’s top choice.', true, later.ply);
        check(lead + later.label + ' was not the top move.', false, later.ply);
      }
    }
  });
}

for (const voice of ['w', 'b']) {
  test('rank the nominee and its exclusion separately on the named player’s turn, voice ' + voice, () => {
    for (const [score, option] of [['e4 e5 Bc4 Nc6 Nf3 Nf6 d3', 'c3'], ['e4 c5 d4 Nc6 Nf3 g6', 'cxd4']]) {
      const ctx = game(score, voice);
      const h = ctx.history.at(-1), earlier = ctx.history.at(-3);
      const alt = h.label.replace(h.san, option), actual = h.label;
      const [mover, opponent] = h.color === 'w' ? ['White', 'Black'] : ['Black', 'White'];
      const [me, you] = h.color === voice ? ['me', 'you'] : ['you', 'me'];
      const grade = { fen: h.fenBefore };
      ctx.engine = { positions: [{ fen: earlier.fenBefore, top: [h.san] }, grade] };
      function check(text, ok) {
        const v = verifyText(text, ctx);
        assert.equal(v.ok, ok, text + JSON.stringify(v.checked));
        const w = { summary: text, keyMoments: [{ ply: h.ply, comment: text }] };
        checkReview(w, ctx);
        assert.equal(w.summary, ok ? text : '', text);
        assert.equal(w.keyMoments[0].comment, w.summary);
        for (const c of v.checked.filter(c => c.span)) assert.equal(text.slice(...c.span), c.token);
        return v.checked;
      }
      for (const first of [option, h.san, null]) {
        grade.top = first ? [first] : [];
        for (const [a, b] of [[alt, actual], [actual, alt]]) {
          const wins = first === (a === alt ? option : h.san);
          for (const line of [a + ', unlike ' + b + ',', 'Unlike ' + b + ', ' + a,
            a + ', rather than ' + b + ',', 'Rather than ' + b + ', ' + a]) {
            const checks = check(line + ' was the top move.', wins);
            const rank = checks.find(c => c.token === 'top move');
            assert.equal(rank.ply, h.ply);
            assert.equal(rank.ok, wins);
            assert.equal(checks.find(c => c.origin)?.token, a);
            assert.equal(checks.find(c => c.origin)?.origin, h.fenBefore);
          }
          const inverse = check(a + ', unlike ' + b + ', was not the engine’s top choice.', !!first && !wins);
          assert.equal(inverse.find(c => c.token === 'unlike ' + b)?.ok, !!first && !wins);
        }
        for (const [owner, right] of [[mover, true], [opponent, false], [me, true], [you, false]]) {
          check(alt + ' was the best move for ' + owner + '.', right && first === option);
          check('The engine’s top choice for ' + owner + ' was ' + alt + '.', right && first === option);
          check('The top move for ' + owner + ' was not ' + alt + '.', right && first === h.san);
        }
      }
      grade.top = [option];
      check(alt + ', unlike ' + actual + ', which ' + mover + ' played, was the top move.', true);
      check(alt + ', unlike ' + actual + ', which ' + opponent + ' played, was the top move.', false);
      const lead = alt + ' was the top move for ' + mover + ', but ' + mover + ' played ';
      check(lead + actual + '.', true);
      const held = check(lead + alt + '.', false);
      assert.equal(held.find(c => c.token === 'top move').ok, true);
      assert.ok(held.some(c => !c.ok && c.token === alt));
    }
  });
}

for (const voice of ['w', 'b']) {
  test('a comparison keeps its rank owner and gain on the nominated move, voice ' + voice, () => {
    for (const [score, ply, nominee, excluded, free] of [
      ['e4 e5 Bc4 Nc6 Nf3 Nf6 d3', 7, 'c3', 'd3', false],
      ['e4 e5 Bc4 Nc6 Nf3 Nf6 d3 d5 exd5 Nxd5', 7, 'c3', 'd3', false],
      ['e4 c5 Nf3 Nc6 d4 g6', 6, 'cxd4', 'g6', false],
      ['e4 c5 Nf3 Nc6 d4 cxd4 Nxd4', 6, 'cxd4', 'g6', false],
      ['d4 c5 Qd3 Nc6 Qa3 cxd4 h3', 6, 'cxd4', 'g6', true],
      ['d4 c5 Qd3 Nc6 Qa3 g6', 6, 'cxd4', 'g6', true],
      ['e4 d5 exd5', 3, 'exd5', 'e5', false],
      ['e4 d5 Nf3 Qd6 h3 Qg6 exd5', 7, 'exd5', 'e5', true],
    ]) {
      const ctx = game(score, voice), turn = ctx.history[ply - 1];
      const [side, wrong] = turn.color === 'w' ? ['White', 'Black'] : ['Black', 'White'];
      const [me, you] = turn.color === voice ? ['me', 'you'] : ['you', 'me'];
      const a = turn.label.replace(turn.san, nominee), b = turn.label.replace(turn.san, excluded);
      const grade = { fen: turn.fenBefore };
      ctx.engine = { positions: [{ fen: ctx.history[ply - 3].fenBefore, top: [nominee] }, grade] };
      function check(text, ok) {
        const result = verifyText(text, ctx);
        const review = { summary: text, keyMoments: [{ ply, comment: text }] };
        checkReview(review, ctx);
        assert.equal(result.ok, ok, score + ' ' + text + JSON.stringify(result.checked));
        assert.equal(review.summary, ok ? text : '', text);
        assert.equal(review.keyMoments[0].comment, review.summary, text);
        for (const c of result.checked.filter(c => c.span)) assert.equal(text.slice(...c.span), c.token);
        return result.checked;
      }
      const comparison = a + ', unlike ' + b + ', was ';
      for (const first of [excluded, null, nominee]) {
        grade.top = first ? [first] : [];
        for (const player of [side, wrong]) {
          const right = player === side && first === nominee;
          check(comparison + player + '’s best move.', right);
          check(player + "'s top move was " + a + ', unlike ' + b + '.', right);
          check('Unlike ' + b + ', for ' + player + ', ' + a + ' was the top move.', right);
        }
      }
      const lead = comparison + 'the engine’s top choice';
      const won = free && turn.san === nominee;
      const checks = check(lead + ' and won a free pawn.', won);
      assert.ok(checks.some(c => c.token === 'engine’s top choice' && c.ok && c.ply === ply));
      assert.ok(checks.some(c => c.kind === 'free material' && c.ok === won));
      assert.equal(checks.find(c => c.origin)?.origin, turn.fenBefore);
      check(lead + ' and would win a free pawn for ' + me + '.', free);
      check(lead + ' and would win a free pawn for ' + you + '.', false);
      check('Unlike ' + b + ', ' + a + ' was the best move, winning a free queen.', false);
      check(side + '’s best move was ' + a + ', unlike ' + b + ', and won a free pawn.', won);
      if (nominee.includes('x')) check(side + ' played ' + a + ' instead of ' + b + ', winning a free pawn.', won);
    }
  });
}

for (const voice of ['w', 'b']) {
  test('a free gain has its own deadline, square and beneficiary, voice ' + voice, () => {
    for (const [score, ply, san, other, square, free] of [
      ['Nf3 Nf6 g3 d5 Bg2 e6 O-O c5 d4 cxd4 c4 dxc3 Nxc3', 13, 'Nxc3', 'a3', 'c3', true],
      ['d4 c5 Qd3 Nc6 Qa3 cxd4 h3', 6, 'cxd4', 'g6', 'd4', true],
      ['e4 d5 Nf3 Qd6 h3 Qg6 exd5 h6', 7, 'exd5', 'e5', 'd5', true],
      ['d4 c5 Qd3 Nc6 Qa3 g6 h3 Bg7', 6, 'cxd4', 'g6', 'd4', true],
      ['e4 c5 Nf3 Nc6 d4 cxd4 Nxd4', 6, 'cxd4', 'g6', 'd4', false],
    ]) {
      const ctx = game(score, voice), h = ctx.history[ply - 1];
      const a = h.label.replace(h.san, san), b = h.label.replace(h.san, other);
      ctx.engine = { positions: [{ fen: h.fenBefore, top: [san] }] };
      const lead = a + ', unlike ' + b + ', was the best move';
      const [right, wrong] = h.color === voice ? ['me', 'you'] : ['you', 'me'];
      const won = free && h.san === san;
      function check(tail, ok) {
        const text = lead + tail + '.';
        const v = verifyText(text, ctx);
        const review = { summary: text, strengths: [{ refs: [{ ply }], text }], keyMoments: [{ ply, comment: text }] };
        checkReview(review, ctx);
        assert.equal(v.ok, ok, text + JSON.stringify(v.checked));
        for (const result of [review.summary, review.strengths[0].text, review.keyMoments[0].comment])
          assert.equal(result, ok ? text : '', text);
        assert.ok(v.checked.some(c => c.token === 'best move' && c.ok && c.ply === ply), text);
        const gain = v.checked.filter(c => c.kind === 'free material');
        assert.equal(gain.length, 1, text);
        assert.equal(gain[0].ok, ok, text);
        assert.equal(text.slice(...gain[0].span), 'free pawn');
        assert.equal(v.checked.find(c => c.origin).origin, h.fenBefore);
      }
      check(' and immediately won a free pawn', won);
      check(' and won a free pawn by move two', false);
      check(' and won a free pawn by move ' + (h.num - 1), false);
      check(' and won a free pawn by move ' + h.num, won);
      check(' and won a free pawn by move ' + (h.num + 1), won);
      check(', winning a free pawn on move ' + (h.num + 1), false);
      check(' and would have won a free pawn for ' + right + ' on ' + square + ' at ply ' + ply, free);
      check(' and would win a free pawn on ' + square + ' for ' + wrong, false);
      check(' and would win a free pawn at ply ' + (ply - 1), false);
      check(' and would win a free pawn by ply ' + (ply + 1), free);
      check(' and would immediately win a free pawn on e6', false);
      check(' and would not win a free pawn', !free);
      if (ply === 13) {
        check(' and won a free pawn by move six', false);
        check(' and won a free pawn on move seven', true);
        check(' and won a free pawn on ply thirteen', true);
      }
      if (ply === 6 && won) {
        check(' and on ply five won a free pawn', false);
        check(' and won a free pawn on d4, but White played 4.h3 on move 4', true);
      }
    }
  });
}

for (const voice of ['w', 'b']) {
  test('a ranked option and a separate gain can name different moves, voice ' + voice, () => {
    for (const [score, ply, square] of [
      ['d4 c5 Qd3 Nc6 Qa3 cxd4 h3', 6, 'd4'],
      ['e4 d5 Nf3 Qd6 h3 Qg6 exd5 h6', 7, 'd5'],
    ]) {
      const ctx = game(score, voice);
      const capture = ctx.history[ply - 1], quiet = ctx.history[ply - 3];
      const actor = capture.color === voice ? 'I' : 'you';
      const wrong = capture.color === 'w' ? 'Black' : 'White';
      ctx.engine = { positions: [capture, quiet].map(h => ({ fen: h.fenBefore, top: [h.san] })) };
      function check(subject, clause, ok) {
        const text = subject.label + ' was the best move, and ' + clause + '.';
        const v = verifyText(text, ctx);
        assert.equal(v.ok, ok, text + JSON.stringify(v.checked));
        assert.ok(v.checked.some(c => c.token === 'best move' && c.ply === subject.ply && c.ok));
        const gains = v.checked.filter(c => c.kind === 'free material');
        assert.equal(gains.length, 1, text);
        assert.equal(gains[0].ok, ok, text);
        assert.equal(text.slice(...gains[0].span), gains[0].token);
        const w = { summary: text, strengths: [{ refs: [{ ply }, { ply: quiet.ply }], text }],
          keyMoments: [{ ply: subject.ply, comment: text }] };
        checkReview(w, ctx);
        for (const field of [w.summary, w.strengths[0].text, w.keyMoments[0].comment])
          assert.equal(field, ok ? text : '', text);
      }
      for (const subject of [capture, quiet]) {
        for (const target of [capture, quiet]) {
          const yes = target === capture;
          check(subject, actor + ' won a free pawn with ' + target.label, yes);
          check(subject, actor + ' did not win a free pawn with ' + target.label, !yes);
          check(subject, actor + ' won a free pawn by move ' + target.num, yes);
          check(subject, 'on move ' + target.num + ' ' + actor + ' won a free pawn', yes);
          check(subject, actor + ' won a free pawn at ply ' + target.ply, yes);
        }
      }
      check(quiet, actor + ' won a free pawn one move later', true);
      check(quiet, actor + ' won a free pawn with ' + capture.label + ' on move ' + quiet.num, false);
      check(capture, 'won a free pawn on ' + square + ', by move two for ' + (voice === capture.color ? 'me' : 'you'), false);
      check(capture, 'did not win a free pawn for ' + wrong, true);
      check(capture, 'did not win a free pawn on ' + square, false);
      check(capture, 'would not win a free pawn with check', true);
      check(capture, 'did not win two free pawns', true);
      check(capture, 'did not win a free queen', true);
      check(capture, 'did not win a free pawn by move two', true);
      check(capture, 'did not win a free pawn without check', false);
      check(quiet, actor + ' did not win a free pawn on move 19', false);
      capture.fenBefore = null;
      check(quiet, actor + ' did not win a free pawn at ply ' + ply, false);
    }
  });
}

test('a hypothetical gain needs legality, while a past gain or denial requires actual play', () => {
  for (const [score, free] of [['d4 c5 Qd3 Nc6 Qa3 g6', true], ['e4 c5 Nf3 Nc6 d4 g6', false]]) {
    const ctx = game(score, 'b');
    ctx.engine = { positions: [{ fen: ctx.history[3].fenBefore, top: ['Nc6'] }] };
    for (const [verb, ok] of [['would win', free], ['would not win', !free], ['did not win', false], ['won', false]]) {
      const text = '2...Nc6 was the best move, and Black ' + verb + ' a free pawn with 3...cxd4.';
      const v = verifyText(text, ctx);
      assert.equal(v.ok, ok, text + JSON.stringify(v.checked));
      if (verb.startsWith('would')) assert.ok(v.checked.some(c => c.token === '3...cxd4' && c.origin === ctx.history[5].fenBefore));
      const w = { summary: text };
      checkReview(w, ctx);
      assert.equal(w.summary, ok ? text : '');
    }
  }
});

function checkRankAndGain(ctx, turn, san, tail, expected) {
  const text = turn.label.replace(turn.san, san) + ' was the best move, and ' + tail + '.';
  ctx.engine = { positions: [{ fen: turn.fenBefore, top: [san] }] };
  const v = verifyText(text, ctx);
  assert.equal(v.ok, expected, text + JSON.stringify(v.checked));
  assert.ok(v.checked.some(c => c.token === 'best move' && c.ply === turn.ply && c.ok));
  const gains = v.checked.filter(c => c.kind === 'free material');
  assert.equal(gains.length, 1, text);
  assert.equal(gains[0].ok, expected, text);
  assert.equal(text.slice(...gains[0].span), gains[0].token);
  const ply = turn.ply;
  const review = { summary: text, strengths: [{ refs: [{ ply }], text }], keyMoments: [{ ply, comment: text }] };
  checkReview(review, ctx);
  for (const field of [review.summary, review.strengths[0].text, review.keyMoments[0].comment])
    assert.equal(field, expected ? text : '', text);
  return gains[0];
}

for (const voice of ['w', 'b']) {
  test('dating an available capture keeps the proposed move unless another is named, voice ' + voice, () => {
    const sicilian = 'e4 c5 Nf3 Nc6 d4 g6 d5 Bg7 dxc6 d6 Be2 Nf6 c7 O-O';
    for (const [score, ply, option, free] of [
      [sicilian, 10, 'bxc6', true], [sicilian, 14, 'Qxc7', true], [sicilian, 6, 'cxd4', false],
      ['Nf3 Nf6 g3 d5 Bg2 e6 O-O c5 d4 cxd4 c4', 11, 'Nxd4', true],
    ]) {
      const ctx = game(score, voice), turn = ctx.history[ply - 1];
      const who = turn.color === voice ? 'I' : 'you', wrong = who === 'I' ? 'you' : 'I';
      const check = (tail, ok) => checkRankAndGain(ctx, turn, option, tail, ok);
      for (const date of ['on move ' + turn.num, 'at ply ' + ply]) {
        check(who + ' could have won a free pawn ' + date, free);
        check(who + ' could not have won a free pawn ' + date, !free);
        check(date + ' ' + who + ' could have won a free pawn', free);
        check(who + ' won a free pawn ' + date, false);
        check(who + ' did not win a free pawn ' + date, true);
        check(who + ' could have won a free pawn ' + date + ' with ' + turn.label, false);
        check(wrong + ' could not have won a free pawn ' + date, false);
      }
      check(who + ' could not have won a free pawn at ply ' + (ply - 2), false);
      check(who + ' could have won a free pawn on move ' + (turn.num - 1), false);
    }
  });

  test('a deadline counts distinct qualifying captures before negation, voice ' + voice, () => {
    for (const [score, ply, two] of [
      ['e4 d5 Nf3 Qd6 h3 Qg6 exd5 b5 Bxb5+', 5, true],
      ['e4 d5 Nf3 Qd6 h3 Qg6 exd5 b5 Be2', 5, false],
      ['h3 e5 d4 Nf6 Qd3 h6 Qg3 exd4 b4 Bxb4+', 6, true],
      ['a3 e5 d4 Nf6 Qd3 h6 Qg3 exd4 b4 Bxb4+', 6, false], // axb4
    ]) {
      const ctx = game(score, voice), turn = ctx.history[ply - 1];
      const who = turn.color === voice ? 'I' : 'you', other = who === 'I' ? 'you' : 'me';
      const check = (tail, ok) => checkRankAndGain(ctx, turn, turn.san, who + ' ' + tail, ok);
      check('won two free pawns by move five', two);
      check('did not win two free pawns by move 5', !two);
      check('won two free pawns by ply ' + (ply + 4), two);
      check('won two free pawns by move 4', false);
      check('did not win two free pawns by move 4', true);
      check('did not win two free pawns on move 5', true);
      check('won two free pawns by move 5 with check', false);
      check('won two free pawns for ' + other + ' by move 5', false);
      check('won a free pawn with check by move 5', two);
      assert.equal(check('did not win two free pawns by move 99', false).token, 'two free pawns');
      const event = ctx.history[ply + 1];
      ctx.history.push(event);
      check('won two free pawns by move 5', false);
      ctx.history.pop();
      ctx.history.splice(ply + 1, 1);
      check('did not win two free pawns by move 5', false);
    }
  });
}

test('a current material denial and an earlier game count retain separate evidence', () => {
  const ctx = game('e4 d5 Nf3 Qd6 h3 Qg6 exd5 b5 Bxb5+', 'b');
  ctx.engine = { positions: [{ fen: ctx.history[8].fenBefore, top: ['Bxb5+'] }] };
  const moves = game('d4 d5', 'b').history;
  const prior = { id: 'first', num: 1, status: 'over', humanColor: 'w', moves, humanMoves: [moves[0]] };
  ctx.past = { callbacks: callbackFacts([prior], { id: 'second', num: 2, humanColor: 'w', moves: ctx.history }) };
  const exact = verifyText('5.Bxb5+ was the best move, and White won exactly two free pawns by move 5, and last game you dropped six free pawns.', ctx);
  assert.deepEqual(exact.checked.filter(c => c.token.includes('free pawns')).map(c => [c.kind, c.ok]),
    [['free material', true], ['count', false]]);
  const current = '5.Bxb5+ was the best move and did not win two free pawns';
  for (const voice of ['w', 'b']) {
    for (const text of ['Last game you dropped six free pawns, but ' + current + '.',
      current + ', but last game you dropped six free pawns.']) {
      const v = verifyText(text, { ...ctx, voss: voice });
      assert.deepEqual(v.bad, ['six free pawns']);
      assert.equal(v.checked.length, 4);
      assert.equal(v.checked.find(c => c.token === '5.Bxb5+').via, 'history');
      assert.equal(v.checked.find(c => c.token === 'best move').ply, 9);
      assert.equal(v.checked.find(c => c.token === 'two free pawns').kind, 'free material');
    }
  }
  const unknown = verifyText('5.Bxb5+ was the best move, and White did not win two free pawns by move 99.', ctx);
  assert.deepEqual(unknown.checked.filter(c => c.token.includes('free pawns')).map(c => [c.token, c.ok]),
    [['two free pawns', false]]);
  for (const clause of ['but you dropped six free pawns last game', 'and last game you dropped six free pawns']) {
    const text = current + ', ' + clause + '.';
    const v = verifyText(text, ctx);
    assert.equal(v.ok, false);
    assert.deepEqual(v.checked.filter(c => c.kind === 'free material').map(c => [c.token, c.ok]), [['two free pawns', true]]);
    assert.ok(v.checked.some(c => c.kind === 'count' && !c.ok && c.span[0] > current.length));
  }
});

for (const voice of ['w', 'b']) {
  test('exact free captures include the last eligible turn before negation, voice ' + voice, () => {
    for (const [score, ply] of [
      ['e4 d5 Nf3 Qd6 h3 Qg6 exd5 b5 Bxb5+ Nd7 Bc6 Rb8 d6 h5 dxc7', 5],
      ['h3 e5 d4 Nf6 Qd3 h6 Qg3 exd4 b4 Bxb4+ Nd2 Bc3 Rb1 d3 h4 dxc2', 6],
    ]) {
      const ctx = game(score, voice), turn = ctx.history[ply - 1];
      const who = turn.color === voice ? 'I' : 'you', other = who === 'I' ? 'you' : 'me';
      const check = (claim, expected, denied = false) => checkRankAndGain(ctx, turn, turn.san,
        who + (denied ? ' did not win ' : ' won ') + claim, expected);
      for (const denied of [false, true]) {
        for (const [amount, total] of [['two', 2], ['3', 3], ['four', 4]]) {
          for (const [limit, actual] of [[ply + 9, 2], [ply + 10, 3]]) {
            const proof = check('exactly ' + amount + ' free pawns by ply ' + limit, (actual === total) !== denied, denied);
            assert.equal(proof.token, amount + ' free pawns');
            assert.match(proof.via || proof.why, new RegExp('^' + actual + ' qualifying captures'));
          }
        }
        check('precisely 2 free pawns without check by move eight', !denied, denied);
        check('exactly one free pawn with check by move 8', !denied, denied);
        check('exactly three free pawns for ' + other + ' by move 8', denied, denied);
        check('exactly three free pawns by move 99', false, denied);
      }
      check('two free pawns by move 8', true);
      check('at least two free pawns by move 8', true);
      check('more than three free pawns by move 8', false);
      check('at most two free pawns by move 8', false);
      check('fewer than four free pawns by move 8', true);
      check('no more than three free pawns by move 8', true);
      check('only two free pawns by move 8', false);
      check('two free pawns or fewer by move 7', true);
      check('two free pawns or fewer by move 8', false);
      check('two or fewer free pawns by move 8', false);
      check('two or more free pawns by move 8', true);
      check('roughly two free pawns by move 8', false);
      check('exactly one free pawn by move 5', false);
      const saved = ctx.history;
      for (const corrupt of [
        h => h.pop(), h => h.splice(ply + 1, 1), h => h.push(h.at(-1)),
        h => delete h.at(-1).fenBefore, h => delete h.at(-1).fenAfter,
        h => h.at(-1).fenBefore = h.at(-3).fenBefore, h => h.at(-1).uci = 'a1a8',
      ]) {
        ctx.history = structuredClone(saved);
        corrupt(ctx.history);
        for (const denied of [false, true]) check('precisely two free pawns by move 8', false, denied);
      }
    }
  });
}

test('a recapturable pawn does not contribute to an exact total', () => {
  for (const [first, count] of [['a3', 'one free pawn'], ['h3', 'two free pawns']]) {
    const ctx = game(first + ' e5 d4 Nf6 Qd3 h6 Qg3 exd4 b4 Bxb4+', 'w');
    checkRankAndGain(ctx, ctx.history[5], 'h6', 'Black won exactly ' + count + ' by move 5', true);
    checkRankAndGain(ctx, ctx.history[5], 'h6', 'Black did not win precisely ' + count + ' by move 5', false);
  }
});

for (const voice of ['w', 'b']) {
  test('an erased victim must agree with the previous move, voice ' + voice, () => {
    for (const [score, ply] of [
      ['e4 d5 Nf3 Qd6 h3 Qg6 exd5 b5 Bxb5+', 5],
      ['h3 e5 d4 Nf6 Qd3 h6 Qg3 exd4 b4 Bxb4+', 6],
    ]) {
      const ctx = game(score, voice), turn = ctx.history[ply - 1];
      const actor = turn.color === voice ? 'I' : 'you';
      function check(tail, ok) {
        return checkRankAndGain(ctx, turn, turn.san, actor + ' ' + tail, ok);
      }
      const last = ctx.history.at(-1), previous = ctx.history.at(-2);
      const stale = new Chess(last.fenBefore);
      stale.put({ type: 'b', color: previous.color }, last.uci.slice(2));
      const wrong = stale.fen(), replayed = stale.move(last.san);
      assert.equal(replayed.captured, 'b');
      assert.equal(replayed.lan, last.uci);
      assert.equal(replayed.after, last.fenAfter);
      // Reuse the same history objects to check invalidation of cached moves.
      check('won exactly two free pawns by move five', true);
      check('did not win exactly two free pawns by move five', false);
      const saved = structuredClone(ctx.history);
      for (const corrupt of [
        () => { last.fenBefore = wrong; },
        () => { last.fenBefore = wrong; delete previous.fenAfter; },
        () => { last.fenBefore = previous.fenAfter = wrong; },
        () => { previous.fenAfter = wrong; },
        () => { previous.uci = 'a1a8'; },
        () => { ctx.history.splice(-2, 1); },
        () => { ctx.history.splice(-2, 0, previous); },
      ]) {
        corrupt();
        check('won precisely two free pawns by move five', false);
        check('did not win exactly two free pawns by move five', false);
        check('won exactly one free pawn by move five', false);
        ctx.history = [...saved.slice(0, -2), previous, last];
        Object.assign(previous, saved.at(-2));
        Object.assign(last, saved.at(-1));
      }
      check('won exactly two free pawns by move five', true);
      check('did not win exactly one free pawn by move five', true);
      last.fenBefore = wrong;
      check('won two free pawns by move five', false);
      check('did not win a free pawn on move 5', false);
      check('won exactly one free pawn by move four', true);
    }
  });
}

test('a gain interval can include castling, en passant and promotion', () => {
  const ctx = game('O-O a5 bxa6 Kd7 a7 Kc6 a8=Q+', 'w', '4k3/p7/8/1P6/8/8/8/4K2R w K - 0 1');
  const check = (claim, expected) => checkRankAndGain(ctx, ctx.history[0], 'O-O', 'White ' + claim, expected);
  check('won exactly one free pawn by move four', true);
  check('did not win exactly one free pawn by move four', false);
  for (const zero of ['0', 'zero', 'no']) {
    check('won ' + zero + ' free pawns by move one', true);
    check('won ' + zero + ' free pawns by move four', false);
    if (zero === 'no') continue;
    assert.equal(check('won exactly ' + zero + ' free pawns by move one', true).token, zero + ' free pawns');
    check('won exactly ' + zero + ' free pawns by move four', false);
    check('did not win exactly ' + zero + ' free pawns by move four', true);
  }
});
