import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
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

for (const [score, voss, san] of [['e4', 'b', 'e4'], ['d4 d5', 'w', 'd5']]) {
  test('rank, uniqueness and exact turn ' + san, () => {
    const ctx = game(score, voss), h = ctx.history.at(-1);
    ctx.engine = { subject: san, positions: [{ fen: h.fenBefore, top: [san], only: true }] };
    const top = h.label + " was the engine's top choice";
    pair(ctx, top + '.', 'Only good move you had.');
    pair(ctx, top + '.', h.label + ' was the only move that kept your edge.');
    assert.equal(scrubText(top + ' and the only move that kept your advantage.', ctx).text, top + '.');
    const wrong = { strengths: [{ refs: [{ ply: h.ply + 1 }], text: top + '.' }] };
    checkReview(wrong, ctx);
    assert.equal(wrong.strengths[0].text, '');
    ctx.engine.positions[0].top.unshift('a3');
    const tied = verifyText(top + '.', ctx);
    assert.equal(tied.ok, false);
    assert.equal(tied.checked.filter(c => /top choice/.test(c.token)).length, 1);
    ctx.engine.positions[0].top.shift();
    ctx.engine.positions[0].fen = h.fenAfter;
    assert.equal(verifyText(top + '.', ctx).ok, false);
    assert.equal(verifyText('Only good move you had.', { ...ctx, engine: null }).ok, false);
    assert.ok(verifyText('Find the only good move.', ctx).ok);
  });
}

test('sole legal reply versus evaluation, forced queen versus interposition', () => {
  pair(game('Kh2', 'b', '7k/7p/8/8/8/8/6P1/r6K w - - 0 1'),
    'Kh2 was the only move.', 'Kh2 was the only winning move.');
  for (const [fen, san, ok] of [
    ['7k/6pp/8/8/8/1q6/6PP/4R2K w - - 0 1', 'Re8+', true],
    ['7k/6pp/8/8/8/1q6/6PP/4R2K w - - 0 1', 'Re3', false],
  ]) {
    const ctx = game(san, 'w', fen);
    assert.equal(verifyText('Your queen has to move.', ctx).ok, ok);
  }
});

test('defended throughout, interrupted attack, sparse history and file', () => {
  const ctx = game('e4 e5 Nf3 d6 h3 a6 d4 exd4', 'b');
  pair(ctx, 'My e-pawn has been guarded since 2...d6, and now it takes on d4.',
    'My e-pawn spent three moves being guarded, and now it takes on d4.');
  const rook = game('Re1 Kh7', 'w', '7k/8/4p3/8/8/8/8/R5NK w - - 0 1');
  pair(rook, "I've had a rook pointed at your pawn on e6 since 1.Re1.",
    "I've had a rook pointed at your pawn on e5 since 1.Re1.");
  const broken = game('Re1 Kh7 Ne2 Kh8 Ng1', 'w', '7k/8/4p3/8/8/8/8/R5NK w - - 0 1');
  assert.equal(verifyText("I've had a rook pointed at your pawn on e6 since 1.Re1.", broken).ok, false);
  delete ctx.history[4].fenAfter;
  assert.equal(verifyText('My e-pawn has been guarded since 2...d6.', ctx).ok, false);
});

test('adjacency, replacement pawn and promotion origin', () => {
  pair(game('e4 e5 d4', 'w'), 'My d4 and e4 pawns are on the same rank.', 'My d4 and e5 pawns are on the same rank.');
  pair(game('e4 d5 e5 d4', 'b'), 'Pawns side by side on a7 and b7.', 'Pawns side by side on d4 and e5.');
  pair(game('d4 c5 c3 cxd4 cxd4 e6 d5', 'w'), 'The pawn that took on d4 on move three just went to d5.',
    'The pawn I pushed on move one just went to d5.');
  pair(game('bxa1=Q+', 'b', '7k/8/8/8/8/8/1p6/R6K b - - 0 1'),
    'The pawn that started on b2 just promoted on a1.', 'The pawn that started on a2 just promoted on a1.');
});

test('queen donation needs the actual taker, and an unrelated later date stays independent', () => {
  const ctx = game('Qe3 dxe3 a3', 'b', '7k/8/8/8/3p4/8/P3Q3/7K w - - 0 1');
  pair(ctx, 'You gave me your queen with 1.Qe3, my d-pawn said thank you, and then 2.a3.',
    'You gave me your queen with 1.Qe3, my c-pawn said thank you, and then 2.a3.');
  ctx.voss = 'w';
  pair(ctx, 'I gave you my queen with 1.Qe3.', 'I gave you your queen with 1.Qe3.');
});

test('rook connection and chase refer to recorded events', () => {
  const ctx = game('Nd2 Bxa1', 'w', '7k/8/8/8/8/8/1b6/RN2R2K w - - 0 1');
  pair(ctx, 'That rook waited 0 moves for daylight, and your bishop ate it.',
    'That rook waited three moves for daylight, and your bishop ate it.');
});

test('a prior attack followed by a retreat needs the plan before the chase', () => {
  const ctx = game('Ra6 h3 Ra7 Qd3 Kg7 Ne6+', 'w', '7k/3Q4/8/r7/5N2/6P1/7P/7K b - - 0 1');
  const s = 'Knight to e6, check, and I had it planned since before you chased my queen off d7.';
  assert.equal(verifyText(s, ctx).ok, false);
  ctx.history[0].threat = 'Ne6';
  pair(ctx, s, s.replace('d7', 'e7'));
});

test('a continuation is checked after the proposed capture, including the named victim', () => {
  const ctx = game('Kxe7', 'w', '4k3/4P3/4p3/8/8/8/8/4R2K b - - 0 1');
  pair(ctx, 'Kxe7 allows Rxe6+, but Kxe6 takes my rook.',
    'Kxe7 allows Rxe6+, but Kxe6 takes my knight.');
});

for (const [score, fen, threat, voss] of [
  ['g5', '7k/8/6p1/8/5N2/6P1/7P/K7 b - - 0 1', 'h4', 'w'],
  ['b4', '7k/p7/1p6/2n5/8/1P6/8/K7 w - - 0 1', 'a5', 'b'],
]) {
  test('a countercapture against a specific pawn idea ' + threat, () => {
    const ctx = game(score, voss, fen);
    ctx.history[0].threat = threat;
    const claim = 'You shut down my ' + threat + ' idea.';
    assert.ok(verifyText(claim, ctx).ok);
    assert.equal(verifyText('You made ' + threat + ' illegal.', ctx).ok, false);
    delete ctx.history[0].threat;
    assert.equal(verifyText(claim, ctx).ok, false);
  });
}

test('a fork after the named capture is evidence, a legal reply alone is not', () => {
  for (const [fen, works] of [
    ['4k3/8/3q1n2/4N3/3P4/8/5P2/4K3 w - - 0 1', false],
    ['4k3/3n4/3q1n2/4N3/3P4/8/5P2/4K3 w - - 0 1', true],
  ]) {
    const ctx = game('f4', 'b', fen);
    ctx.history[0].threat = 'Nxe5';
    assert.equal(verifyText('It dealt with my threat of Nxe5.', ctx).ok, works);
    assert.equal(verifyText('It made Nxe5 illegal.', ctx).ok, false);
  }
});

test('pressure on the queen and the newly opened diagonal must both exist', () => {
  for (const [rank, works] of [['6b1', true], ['8', false]]) {
    const ctx = game('Nc4', 'w', '6k1/' + rank + '/8/4n3/8/4B3/1P3P2/1N1Q2K1 b - - 0 1');
    ctx.history[0].threat = 'Nd2';
    assert.equal(verifyText('It dealt with my idea of Nd2.', ctx).ok, works);
    assert.equal(verifyText('It made Nd2 illegal.', ctx).ok, false);
  }
});

test('fronted and trailing dates keep the same pawn, attacker and capture', () => {
  const ctx = game('e4 e5 Nf3 d6 h3 a6 d4 exd4', 'w');
  pair(ctx, 'Since 2...d6, your e-pawn was guarded.', 'Since 1...e5, your e-pawn was guarded.');
  const line = game('Re1 Kh7', 'b', '7k/8/4p3/8/8/8/8/R5NK w - - 0 1');
  pair(line, 'Since 1.Re1, you have had a rook attacking my pawn on e6.',
    'Since 1.Re1, you have had a rook attacking your pawn on e6.');
  const pawns = game('d4 c5 c3 cxd4 cxd4 e6 d5', 'b');
  pair(pawns, 'You wanted to push this pawn to d5 since move three.',
    'You wanted to push this pawn to d5 since move one.');
  pair(pawns, 'Since move three, you wanted to push this pawn to d5.',
    'Since move one, you wanted to push this pawn to d5.');
  const gift = game('Qe3 dxe3 a3', 'b', '7k/8/8/8/3p4/8/P3Q3/7K w - - 0 1');
  pair(gift, 'With 1.Qe3, you gave me your queen, and then 2.a3.',
    'With 1.Qe3, you gave me my queen, and then 2.a3.');
});

test('retained discovery has its own evidence even without an engine grade', () => {
  const ctx = game('Bxa1', 'w', '5r1k/8/5b2/8/5N2/8/8/R6K b - - 0 1');
  const raw = 'It was the only move that kept you in this, and it uncovered your f8 rook on my f4 knight.';
  const clean = scrubText(raw, ctx);
  assert.equal(clean.text, 'It uncovered your f8 rook on my f4 knight.');
  assert.equal(clean.checks.length, 1);
  assert.equal(clean.text.slice(...clean.checks[0].span), clean.checks[0].token);
  assert.equal(scrubText(raw.replace('f8', 'e8'), ctx).text, '');
});

for (const [score, voss, move, alternative, label] of [
  ['e4', 'b', 'e4', 'd4', '1.'],
  ['e4 e6', 'w', 'e6', 'e5', '1...'],
]) {
  test('an option and a played move have independent rank and polarity ' + move, () => {
    const ctx = game(score, voss), turn = ctx.history.at(-1);
    const grade = { fen: turn.fenBefore, played: move, top: [alternative, move] };
    ctx.engine = { positions: [grade], subject: move, subjectOwner: 'your' };
    const rank = "the engine's top choice";
    const yes = alternative + ' was ' + rank + '.';
    const no = move + ' was ' + rank + '.';
    for (const [truth, wrong] of [
      [yes, no], [label + yes, '2' + label.slice(1) + yes],
      ['The engine’s top choice here was ' + alternative + '.', 'The engine’s top choice here was ' + move + '.'],
      ['You played ' + move + ', but ' + yes, 'You played ' + move + ', but ' + no],
      [yes.slice(0, -1) + ', but you played ' + move + '.', no.slice(0, -1) + ', but you played ' + move + '.'],
      ['Your ' + yes, 'My ' + yes],
      ['You missed ' + rank + '.', 'I missed ' + rank + '.'],
      ["You didn't play " + rank + '.', 'You played ' + rank + '.'],
      ['You did not actually play ' + rank + '.', 'You actually played ' + rank + '.'],
      ['That was not ' + rank + '.', 'That was ' + rank + '.'],
      [move + " wasn't " + rank + '.', alternative + " wasn't " + rank + '.'],
      [yes, 'You played ' + label + alternative + ', ' + rank + '.'],
      ['You played ' + move + ", which wasn't " + rank + '.', 'You played ' + move + ', which was ' + rank + '.'],
      [yes, 'The engine’s top choice was ' + label + 'Qa8.'],
      [yes, 'On ply ' + (turn.ply + 1) + ', ' + yes],
    ]) pair(ctx, truth, wrong);
    const evidence = verifyText(label + yes, ctx).checked;
    assert.equal(evidence.find(c => c.token === label + alternative).origin, turn.fenBefore);
    assert.equal(evidence.find(c => c.token.includes('top choice')).ply, turn.ply);
    assert.equal(verifyText("You didn't play " + rank + '.', { ...ctx, engine: null }).ok, false);
    grade.top.reverse();
    pair(ctx, 'You played ' + rank + '.', "You didn't play " + rank + '.');
    pair(ctx, no, yes);
  });
}

test('a retrospective rank cannot borrow a current grade or consume a later move', () => {
  const ctx = game('e4 e5 Nf3 Nc6 Bb5', 'b');
  const [first, , third] = ctx.history;
  ctx.engine = { positions: [{ fen: first.fenBefore, top: ['d4'] }, { fen: third.fenBefore, top: ['Nf3'] }] };
  const text = "1.d4 was the engine's top choice, but you played 1.e4 and then 2.Nf3.";
  const result = verifyText(text, ctx);
  assert.ok(result.ok, JSON.stringify(result));
  assert.ok(result.checked.some(c => c.token === '2.Nf3' && c.via === 'history'));
  assert.equal(result.checked.find(c => c.token.includes('choice')).ply, 1);
  for (const ply of [1, 3]) {
    const review = { keyMoments: [{ ply, comment: text }], summary: text };
    checkReview(review, ctx);
    assert.equal(review.summary, text);
    assert.equal(review.keyMoments[0].comment, ply === 1 ? text : '');
  }
  for (const s of [text.replace('1.d4', '1.e4'), text.replace('1.d4', '2.d4'), text.replace('choice', 'choice on ply 3')]) {
    assert.equal(verifyText(s, ctx).ok, false, s);
  }
});

for (const voss of ['w', 'b']) {
  test('a guarded pawn can stay put, move later, or lose its guard ' + voss, () => {
    const owner = voss === 'b' ? 'My' : 'Your';
    const claim = owner + ' e-pawn has been guarded since 2...d6';
    const score = 'e4 e5 Nf3 d6';
    for (const suffix of ['', ' h3 a6', ' h3 a6 d4', ' h3 a6 d4 exd4']) {
      const ctx = game(score + suffix, voss);
      pair(ctx, claim + '.', claim.replace('2...d6', '1...e5') + '.');
      pair(ctx, 'Since 2...d6, ' + owner + ' e-pawn was guarded.', 'Since 1...e5, ' + owner + ' e-pawn was guarded.');
      const withCapture = claim + ', and now it takes on d4.';
      assert.equal(verifyText(withCapture, ctx).ok, suffix.endsWith('exd4'));
      assert.equal(verifyText(withCapture.replace('d4', 'c4'), ctx).ok, false);
    }
    for (const suffix of [' h3 d5', ' h3 d5 a3 Nc6']) {
      assert.equal(verifyText(claim + '.', game(score + suffix, voss)).ok, false);
    }
  });
  test('first rook connection needs a victim only for an explicit capture ' + voss, () => {
    const fen = '7k/8/8/8/8/8/1b5P/RN2R2K w - - 0 1';
    const owner = voss === 'w' ? 'My' : 'Your', opponent = voss === 'w' ? 'your' : 'my';
    const line = owner + ' rook waited one move for a connection';
    for (const suffix of [' Nd2', ' Nd2 Kh8 h4', ' Nd2 Kh8 h4 Bxa1']) {
      const ctx = game('h3 Kh7' + suffix, voss, fen);
      pair(ctx, line + '.', line.replace('one move', '0 moves') + '.');
      assert.equal(verifyText(line + ', and ' + opponent + ' bishop ate it.', ctx).ok, suffix.endsWith('Bxa1'));
    }
    for (const suffix of ['', ' Nd2 Kh8 Nb1', ' Nd2 Kh8 Nb1 Kh7 Nd2']) {
      assert.equal(verifyText(line + '.', game('h3 Kh7' + suffix, voss, fen)).ok, false);
    }
  });
}

for (const [score, played, option] of [['e4 e6', 'e6', 'e5'], ['e4 e5 Nf3', 'Nf3', 'd4']]) {
  for (const voss of ['w', 'b']) {
    test('rank, contrast and actual versus possible play ' + played + ' as ' + voss, () => {
      const ctx = game(score, voss), h = ctx.history.at(-1);
      const actor = h.color === voss ? 'I' : 'you', wrong = actor === 'I' ? 'you' : 'I';
      const rank = "the engine's top choice";
      const grade = { fen: h.fenBefore, top: [option, played] };
      ctx.engine = { positions: [grade] };
      const missed = actor + ' missed ' + rank;
      const did = actor + ' played ' + rank;
      for (const separator of [', ', ': ']) {
        pair(ctx, missed + separator + option + '.', missed + separator + played + '.');
        pair(ctx, actor + " didn't play " + rank + separator + option + '.', did + separator + option + '.');
      }
      for (const modal of ['could have played', 'should have played']) {
        const prefix = actor + ' ' + modal + ' ';
        pair(ctx, prefix + option + ', ' + rank + '.', prefix + played + ', ' + rank + '.');
        pair(ctx, prefix + option + ', which was actually ' + rank + '.',
          wrong + ' ' + modal + ' ' + option + ', which was ' + rank + '.');
      }
      pair(ctx, option + ', which ' + actor + ' missed, was ' + rank + '.',
        option + ', which ' + actor + ' played, was ' + rank + '.');
      const statement = rank + ' was ' + option;
      pair(ctx, statement + ', which ' + actor + ' missed.', statement + ', which ' + actor + ' played.');
      pair(ctx, statement + ', which ' + actor + ' could have played.', statement + ', which ' + wrong + ' missed.');
      pair(ctx, statement + ', but ' + actor + ' played ' + played + '.', statement + ', and ' + actor + ' played it.');
      pair(ctx, actor + ' played ' + played + ' instead of ' + option + ', ' + rank + '.',
        actor + ' played ' + option + ', ' + rank + '.');
      pair(ctx, option + ', not ' + played + ', was ' + rank + '.', played + ', not ' + option + ', was ' + rank + '.');
      pair(ctx, rank + ', ' + option + ', was available.', rank + ', ' + played + ', was available.');
      grade.top.reverse();
      pair(ctx, did + ', ' + played + '.', did + ', ' + option + '.');
      pair(ctx, rank + ' was ' + played + ', not ' + option + '.', statement + ', not ' + played + '.');
      grade.top = [];
      assert.equal(verifyText(did + ', ' + played + '.', ctx).ok, false);
    });
  }
}

test('a current rank uses only the resulting position, including a negative contrast', () => {
  const ctx = game('e4 e5', 'w'), h = ctx.history.at(-1);
  const prior = { fen: h.fenBefore, top: ['e5'] }, current = { fen: h.fenAfter, top: ['Nf3', 'a3'] };
  ctx.engine = { positions: [prior, current] };
  const yes = "I can play Nf3 and a3 is not the engine’s top choice here.";
  const no = yes.replace('is not', 'is');
  pair(ctx, yes, no);
  assert.equal(verifyText(yes, ctx).checked.find(c => c.token === 'a3').origin, h.fenAfter);
  current.top.reverse();
  pair(ctx, no, yes);
  ctx.engine.positions.pop();
  for (const line of [yes, no]) assert.equal(verifyText(line, ctx).ok, false);
});

test('repeated SAN ranks on the cited turn, independently of a later action', () => {
  const ctx = game('Nf3 Nf6 Ng1 Ng8 Nf3', 'b');
  ctx.engine = { positions: [0, 4].map(i => ({ fen: ctx.history[i].fenBefore, top: [i ? 'd4' : 'Nf3'] })) };
  const s = "You played the engine's top choice, 1.Nf3, and then you played 3.Nf3.";
  assert.ok(verifyText(s, ctx).ok);
  for (const wrong of ['3.Nf3', '1...Nf3', '2.Nf3']) assert.equal(verifyText(s.replace('1.Nf3', wrong), ctx).ok, false);
  const w = { keyMoments: [1, 5].map(ply => ({ ply, comment: s })) };
  checkReview(w, ctx);
  assert.deepEqual(w.keyMoments.map(x => x.comment), [s, '']);
});

test('the illustrated option precedes a contrasting piece move and respects a live review link', () => {
  const ctx = game('e4 e5 Nf3 Nc6', 'b'), turn = ctx.history[2];
  ctx.engine = { positions: [{ fen: turn.fenBefore, top: ['d4'] }] };
  const text = "2.d4, not Nf3, was the engine's top choice.";
  const live = "You can play Nc3 and d4 is the engine's top choice here.";
  for (const [sentence, options] of [[text, {}], [live, { review: true, reviewTurn: ctx.history[1], reviewLinks: [{ ply: 2 }] }]]) {
    const v = verifyText(sentence, { ...ctx, ...options });
    assert.ok(v.ok, JSON.stringify(v.checked));
    assert.equal(v.checked[0].origin, turn.fenBefore);
    assert.equal(v.checked[0].token, sentence === text ? '2.d4' : 'd4');
  }
  assert.equal(verifyText(live, { ...ctx, review: true, reviewLinks: [{ ply: 4 }] }).ok, false);
});

for (const [line, played, other] of [
  ['e4 e6', 'e6', 'e5'],
  ['e4 e5 Nf3 Nc6 Nh4', 'Nh4', 'd4'],
  ['e4 b5 Nf3 b4 e5 Nf6 d4 Nd5 Be2 Nb6 h3 Nc4', 'Nc4', 'b3'],
]) {
  for (const seat of ['w', 'b']) {
    test('the ranked option, excluded option and played action remain distinct for ' + played + ' as ' + seat, () => {
      const ctx = game(line, seat), h = ctx.history.at(-1);
      const actor = h.color === seat ? 'I' : 'you', wrong = actor === 'I' ? 'you' : 'I';
      const rank = "the engine's top choice";
      const grade = { fen: h.fenBefore };
      ctx.engine = { positions: [grade] };
      for (const [first, second] of [[other, played], [played, other]]) {
        grade.top = [first, second];
        for (const link of [' instead of ', ' rather than ', ', not ']) {
          for (const format of [
            (a, b) => a + ' was ' + rank + link + b + '.',
            (a, b) => 'The engine’s top choice was ' + a + link + b + '.',
            (a, b) => a + link + b + ', was ' + rank + '.',
          ]) {
            const text = format(first, second);
            pair(ctx, text, format(second, first));
            const check = verifyText(text, ctx).checked[0];
            assert.equal(check.token, first);
            assert.equal(check.origin, h.fenBefore);
            assert.deepEqual(check.span, [text.indexOf(first), text.indexOf(first) + first.length]);
            const review = { keyMoments: [{ ply: h.ply - 1, comment: text }] };
            checkReview(review, ctx);
            assert.equal(review.keyMoments[0].comment, '');
          }
        }
        for (const join of ['whereas', 'while', 'but', 'although', 'even though', 'though', 'when', 'yet']) {
          const prefix = actor + ' played ' + played + ', ' + join + ' ';
          pair(ctx, prefix + first + ' was ' + rank + '.', prefix + second + ' was ' + rank + '.');
          pair(ctx, prefix + second + ' was not ' + rank + '.', prefix + first + ' was not ' + rank + '.');
        }
        for (const prep of [' by playing ', ' with ', ' when ' + actor + ' played ']) {
          const verb = played === first ? ' did not miss ' : ' missed ';
          const assertion = verb + rank + prep;
          pair(ctx, actor + assertion + played + '.', actor + assertion + other + '.');
          assert.equal(verifyText(wrong + assertion + played + '.', ctx).ok, false);
        }
      }
      grade.top = [other];
      const comparison = played + ' instead of ' + other + ', ' + rank + '.';
      pair(ctx, actor + ' played ' + comparison, actor + ' did not play ' + comparison);
      pair(ctx, actor + ' played ' + played + ', missing ' + rank + ', ' + other + '.',
        actor + ' played ' + played + ', missing ' + rank + ', ' + played + '.');
      grade.top = [];
      for (const s of [other + ' was ' + rank + ' rather than ' + played, actor + ' missed ' + rank + ' by playing ' + played]) {
        assert.equal(verifyText(s + '.', ctx).ok, false);
      }
    });
  }
}

for (const [line, other] of [
  ['e4 e6', 'e5'],
  ['e4 e5 Nf3 Nc6 Nh4', 'd4'],
  ['e4 b5 Nf3 b4 e5 Nf6 d4 Nd5 Be2 Nb6 h3 Nc4', 'b3'],
]) {
  for (const seat of ['w', 'b']) {
    test('dates and relative actions stay with their own move against ' + other + ' as ' + seat, () => {
      const ctx = game(line, seat), h = ctx.history.at(-1);
      const actor = h.color === seat ? 'I' : 'you', wrong = actor === 'I' ? 'you' : 'I';
      const rank = "the engine's top choice";
      const grade = { fen: h.fenBefore };
      ctx.engine = { positions: [grade] };
      for (const [first, second] of [[other, h.san], [h.san, other]]) {
        grade.top = [first, second];
        const played = h.san === first;
        const implicit = actor + (played ? ' did not miss ' : ' missed ') + rank;
        const explicit = first + ' was ' + rank;
        const when = ' when ' + actor + ' played ' + h.san;
        for (const claim of [implicit, explicit]) {
          pair(ctx, claim + when + ' on move ' + h.num + '.', claim + when + ' on move ' + (h.num + 1) + '.');
          pair(ctx, claim + when + ' at ply ' + h.ply + '.', claim + when + ' at ply ' + (h.ply + 1) + '.');
          const prefix = 'When ' + actor + ' played ' + h.san + ' at ply ';
          pair(ctx, prefix + h.ply + ', ' + claim + '.', prefix + (h.ply + 1) + ', ' + claim + '.');
          const good = claim + when + '.';
          pair(ctx, good, claim + ' when ' + wrong + ' played ' + h.san + '.');
          const review = { keyMoments: [{ ply: h.ply - 1, comment: claim + when + ' at ply ' + h.ply + '.' }] };
          checkReview(review, ctx);
          assert.equal(review.keyMoments[0].comment, '');
        }
        for (const join of [' instead of ', ' rather than ']) {
          const verbs = played ? ['played', 'did not play', 'did not miss', 'missed']
            : ['did not play', 'played', 'missed', 'did not miss'];
          const relative = verb => ', which ' + actor + ' ' + verb;
          for (const [yes, no] of [verbs.slice(0, 2), verbs.slice(2)]) {
            for (const subject of [explicit, 'The engine’s top choice was ' + first]) {
              const contrast = subject + join + second;
              const text = contrast + relative(no) + '.';
              pair(ctx, text, contrast + relative(yes) + '.');
              const evidence = verifyText(text, ctx).checked.find(c => c.origin);
              assert.equal(evidence?.token, first);
              assert.equal(evidence.origin, h.fenBefore);
            }
            const suffix = ', was ' + rank + join + second + '.';
            pair(ctx, first + relative(yes) + suffix, first + relative(no) + suffix);
          }
          const comparison = explicit + join + second;
          pair(ctx, comparison + relative(verbs[1]) + ' at ply ' + h.ply + '.',
            comparison + relative(verbs[1]) + ' at ply ' + (h.ply + 1) + '.');
          assert.equal(verifyText(comparison + ', which ' + wrong + ' ' + verbs[1] + '.', ctx).ok, false);
          assert.equal(verifyText(comparison + ', and ' + actor + ' played it.', ctx).ok, false);
          grade.top = [];
          assert.equal(verifyText(comparison + relative(verbs[1]) + '.', ctx).ok, false);
          assert.equal(verifyText(implicit + when + '.', ctx).ok, false);
          grade.top = [first, second];
        }
      }
    });
  }
}

test('a later date does not belong to the earlier played action', () => {
  const ctx = game('e4 e6 d4 d5', 'w');
  const h = ctx.history[1];
  ctx.engine = { positions: [{ fen: h.fenBefore, top: ['e5'] }] };
  for (const date of [1, 2]) {
    const text = "e5 was the engine’s top choice when you played e6 on move " + date + ', and I played 2.d4.';
    const v = verifyText(text, ctx);
    assert.equal(v.ok, date === 1, JSON.stringify(v.checked));
    if (v.ok) assert.equal(v.checked.find(c => c.token.includes('choice')).ply, 2);
  }
});

test('both sides of a comparison can carry a dated relative', () => {
  const ctx = game('e4 e6', 'w');
  ctx.engine = { positions: [{ fen: ctx.history[1].fenBefore, top: ['e5'] }] };
  const rank = "the engine's top choice";
  const top = 'The engine’s top choice was e5, which you missed, rather than e6, which you ';
  pair(ctx, top + 'played.', top + 'did not play.');
  pair(ctx, 'e5, not e6, which you played, was ' + rank + '.',
    'e5, not e6, which you missed, was ' + rank + '.');
  const when = 'e5 was ' + rank + ' when you played ';
  pair(ctx, when + '1...e6 on move 1.', when + '2...e6 on move 1.');
  pair(ctx, when + 'e6.', 'e5 was ' + rank + ' when you did not play e6.');
});

test('a separate play denial names its own option on either side of a contrast', () => {
  for (const seat of ['b', 'w']) {
    const ctx = game('e4 e6', seat), actor = seat === 'b' ? 'I' : 'you';
    ctx.engine = { positions: [{ fen: ctx.history.at(-1).fenBefore, top: ['e5'] }] };
    const rank = "the engine's top choice";
    const proposition = 'e5 was ' + rank;
    for (const order of [a => a + ' whereas ' + proposition + '.', a => proposition + ', whereas ' + a + '.']) {
      pair(ctx, order(actor + ' did not play e5'), order(actor + ' did not play e6'));
      pair(ctx, order(actor + ' missed e5'), order(actor + ' missed e6'));
    }
    pair(ctx, proposition + ' rather than ' + (seat === 'b' ? 'my' : 'your') + ' e6.',
      proposition + ' rather than ' + (seat === 'b' ? 'your' : 'my') + ' e6.');
    const by = actor + ' missed ' + rank + ' by playing e6 instead of ';
    pair(ctx, by + 'e5.', by + 'e6.');
  }
});

for (const [line, alternative] of [
  ['e4 e6', 'e5'],
  ['e4 e5 Nf3 Nc6 Nh4', 'd4'],
  ['e4 b5 Nf3 b4 e5 Nf6 d4 Nd5 Be2 Nb6 h3 Nc4', 'b3'],
]) {
  test('moving the date keeps the ranked option, its span and its board for ' + alternative, () => {
    const ctx = game(line, 'w'), h = ctx.history.at(-1);
    const grade = { fen: h.fenBefore };
    ctx.engine = { positions: [grade] };
    const rank = "the engine’s top choice";
    for (const [first, second] of [[alternative, h.san], [h.san, alternative]]) {
      grade.top = [first, second];
      for (const date of ['on move ' + h.num, 'at ply ' + h.ply]) {
        for (const link of ['instead of', 'rather than']) {
          for (const format of [
            (a, b) => date + ', ' + a + ' was ' + rank + ' ' + link + ' ' + b,
            (a, b) => a + ' was ' + rank + ' ' + date + ' ' + link + ' ' + b,
            (a, b) => a + ' was ' + rank + ' ' + link + ' ' + b + ' ' + date,
            (a, b) => rank + ' ' + date + ' was ' + a + ' ' + link + ' ' + b,
            (a, b) => rank + ' was ' + a + ', ' + date + ', ' + link + ' ' + b,
            (a, b) => a + ' (' + date + ') ' + link + ' ' + b + ' was ' + rank,
          ]) {
            const text = format(first, second) + '.';
            pair(ctx, text, format(second, first) + '.');
            const proof = verifyText(text, ctx).checked.find(c => c.origin);
            assert.equal(proof?.token, first, text);
            assert.equal(proof.origin, h.fenBefore);
            assert.equal(proof.ply, h.ply);
            assert.deepEqual(proof.span, [text.indexOf(first), text.indexOf(first) + first.length]);
          }
        }
        pair(ctx, rank + ' ' + date + ' was ' + first + '.', rank + ' ' + date + ' was ' + second + '.');
        pair(ctx, second + ' was not ' + rank + ' ' + date + '.', first + ' was not ' + rank + ' ' + date + '.');
      }
      const lead = first + ' was ' + rank + ' on move ';
      const tail = ' instead of ' + second + '.';
      const good = lead + h.num + tail;
      pair(ctx, good, lead + (h.num + 1) + tail);
      pair(ctx, good, 'At ply ' + (h.ply + 1) + ', ' + good);
      const review = { keyMoments: [{ ply: h.ply - 1, comment: good }] };
      checkReview(review, ctx);
      assert.equal(review.keyMoments[0].comment, '');
      grade.top = [];
      assert.equal(verifyText(good, ctx).ok, false);
    }
  });
}

test('a dated comparison in a later review uses only the earlier board and grade', () => {
  const ctx = game('e4 e6 d4 d5', 'w');
  const before = ctx.history[1].fenBefore;
  ctx.engine = { positions: [{ fen: before, top: ['e5'] }] };
  for (const claim of ["The engine's top choice on move 1 was e5, not e6", "e5 was the engine's top choice at ply 2 rather than e6"]) {
    const text = claim + ', and I played 2.d4.';
    const verdict = verifyText(text, ctx);
    assert.equal(verdict.ok, true, text);
    assert.equal(verdict.checked.find(c => c.origin)?.origin, before);
    const review = { summary: text, keyMoments: [2, 4].map(ply => ({ ply, comment: text })) };
    checkReview(review, ctx);
    assert.equal(review.summary, text);
    assert.deepEqual(review.keyMoments.map(m => m.comment), [text, '']);
  }
  const played = "e5 was the engine's top choice when you played e6 on move 1, which ";
  assert.ok(verifyText(played + 'you played.', ctx).ok);
  assert.ok(!verifyText(played + 'I played.', ctx).ok);
});

for (const score of ['e4 e6 d4 d5', 'e4 e5 Nf3 Nc6 Nh4 d6 Nf3', 'e4 b5 Nf3 b4 d4 Nf6 Nc3 Nd5 Be2 Nb6 h3 d6 a3 Bd7 h4 Nc4']) {
  for (const voss of ['b', 'w']) test('a dated play beside an independent ranking, ' + score + ' as ' + voss, () => {
    const ctx = game(score, voss), prior = ctx.history.at(-3), h = ctx.history.at(-1);
    const who = h.color === voss ? 'I' : 'you', wrong = who === 'I' ? 'you' : 'I';
    const top = "the engine's top choice";
    ctx.engine = { positions: [{ fen: h.fenBefore, top: [h.san] }] };
    const played = who + ' played ' + prior.san + ' on move ' + prior.num;
    const rank = h.san + ' was ' + top + ' at ply ' + h.ply;
    for (const [connector, play, claim] of [
      ['whereas', played, rank],
      ['while', who + ' played ' + prior.label, h.label + ' was ' + top],
      ['although', who + ' played ' + prior.san + ' at ply ' + prior.ply, who + ' found ' + top + ' on move ' + h.num],
      ['and', 'on move ' + prior.num + ' ' + who + ' played ' + prior.san, rank],
    ]) {
      for (const clauses of [[play, claim], [claim, play]]) {
        const s = clauses.join(', ' + connector + ' ') + '.';
        const v = verifyText(s, ctx);
        assert.ok(v.ok, s + JSON.stringify(v.checked));
        assert.ok(v.checked.some(c => c.ply === prior.ply && c.via === 'history'), s);
        assert.ok(v.checked.some(c => c.ply === h.ply && c.token === top.slice(4)), s);
        for (const c of v.checked) assert.equal(s.slice(...c.span), c.token);
        if (claim === rank) assert.equal(v.checked.find(c => c.origin)?.origin, h.fenBefore);
      }
    }
    const s = played + ', whereas ' + rank + '.';
    pair(ctx, s, s.replace(who, wrong));
    pair(ctx, s, s.replace(prior.san, h.san));
    pair(ctx, s.replace('played ' + prior.san, 'did not play ' + h.san), s.replace('played', 'did not play'));
    pair(ctx, s, s.replace(prior.san, prior.label).replace('move ' + prior.num, 'move ' + h.num));
    const review = { keyMoments: [{ ply: prior.ply, comment: s }] };
    checkReview(review, ctx);
    assert.equal(review.keyMoments[0].comment, '');
    ctx.engine.positions[0].top = [new Chess(h.fenBefore).moves().find(m => m !== h.san)];
    pair(ctx, s.replace('was', 'was not'), s);
    ctx.engine.positions = [{ fen: prior.fenBefore, top: [prior.san] }];
    assert.equal(verifyText(s, ctx).ok, false);
  });
}

for (const voss of ['w', 'b']) {
  test('dated alternatives beside a rank distinguish quiet, checking and mating moves as ' + voss, () => {
    const who = voss === 'w' ? 'you' : 'I';
    for (const [score, suffix, replies] of [
      ['e4 e5 d4 d6 c3 Nc6', '', 35],
      ['f3 e5 d4 d6 c3 Nc6', '+', 2],
      ['f3 e5 g4 d6 d3 Nc6', '#', 0],
    ]) {
      const ctx = game(score, voss), h = ctx.history.at(-1);
      const board = new Chess(ctx.history[3].fenBefore);
      assert.equal(board.move('Qh4').san, 'Qh4' + suffix);
      assert.equal(board.moves().length, replies);
      ctx.engine = { positions: [{ fen: h.fenBefore, top: [h.san] }] };
      for (const [verb, rank] of [['could have played', 'Nc6 was'], ['missed', who + ' found']]) {
        const fact = rank + " the engine's top choice on move 3";
        for (const mark of ['', '+', '#']) {
          const play = who + ' ' + verb + ' Qh4' + mark + ' on move 2';
          for (const clauses of [[play, fact], [fact, play]]) {
            const text = clauses.join(', whereas ') + '.';
            const v = verifyText(text, ctx);
            const ok = !mark || mark === suffix;
            assert.equal(v.ok, ok, text + JSON.stringify(v.checked));
            assert.ok(v.checked.some(c => c.ply === 4 && c.ok === ok && text.slice(...c.span) === 'Qh4' + mark));
            assert.ok(v.checked.some(c => c.ply === 6 && c.ok && c.token === "engine's top choice"));
            if (rank === 'Nc6 was') assert.equal(v.checked.find(c => c.origin)?.origin, h.fenBefore);
          }
        }
      }
      const denial = who + ' did not play Qh4' + suffix + " on move 2, whereas Nc6 was the engine's top choice on move 3.";
      pair(ctx, denial, denial.replace('did not play', 'played'));
    }
  });

  test('the same queen move stops checking after castling as ' + voss, () => {
    const ctx = game('c4 d6 g3 Nf6 Bg2 e5 Nf3 Be7 d3 O-O Nc3', voss), h = ctx.history.at(-1);
    ctx.engine = { positions: [{ fen: h.fenBefore, top: [h.san] }] };
    const who = voss === 'w' ? 'I' : 'you';
    const claim = "Nc3 was the engine's top choice on move 6, while " + who + ' missed Qa4+ at ply 9.';
    pair(ctx, claim, claim.replace('+', '#'));
    pair(ctx, claim.replace('+', '').replace('9', '11'), claim.replace('9', '11'));
    pair(ctx, claim.replace('Qa4+', '5.Qa4+'), claim.replace('Qa4+', '5.Qa4#'));
  });
}
