import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildHistory, verifyText, scrubText } from '../server/verify.js';
import { checkReview } from '../server/verify-review.js';
import { consequenceChecks } from '../server/verify-consequences.js';
import { assignChecks } from '../public/js/receipt-checks.js';

function context(score, voss = 'b', fen) {
  const c = new Chess(fen);
  const moves = score.split(' ').map((san, i) => {
    const num = c.moveNumber(), m = c.move(san);
    return { ply: i + 1, color: m.color, label: num + (m.color === 'w' ? '.' : '...') + m.san,
      san: m.san, uci: m.lan, fenBefore: m.before, fenAfter: m.after };
  });
  const history = buildHistory({ moves });
  const h = history.at(-1);
  return { history, voss, fens: [h.fenBefore, h.fenAfter], past: { callbacks: { games: [], habits: [] } } };
}

function pair(ctx, yes, no) {
  for (const [sentence, ok] of [[yes, true], [no, false]]) {
    const result = verifyText(sentence, ctx);
    assert.equal(result.ok, ok, sentence + JSON.stringify(result.checked));
    assert.ok(result.checked.length, sentence);
    const item = { text: sentence + ' Keep playing.', refs: [{ ply: ctx.history.length }] };
    checkReview({ strengths: [item] }, ctx);
    assert.equal(item.text, ok ? sentence + ' Keep playing.' : 'Keep playing.');
  }
}

test('a promotion is historical even when its queen no longer survives', () => {
  const start = '8/1P5k/8/8/8/8/6K1/r2Q4 w - - 0 18';
  const first = context('b8=Q', 'w', start);
  pair(first, 'I now have two queens.', 'I now have one queen.');
  pair(first, "My b-pawn's crown has company.", "My c-pawn's crown has company.");
  const second = context('b8=Q Rxd1', 'w', start);
  pair(second, 'One queen left on the board, and she answers to me.', 'One queen left on the board, and she answers to you.');
  pair(second, '18...Rxd1 took one of my queens.', '18...Rxd1 took one of your queens.');
  pair(second, 'My b-pawn queened on b8 on move 18.', 'My b-pawn queened on b8 by move 17.');
  pair(second, 'I have one queen.', "My b-pawn's crown now has company.");
});

test('bind a pawn route and simultaneous placement to the promotion board', () => {
  const start = '5k2/5r2/8/8/8/8/1p5K/8 b - - 24 32';
  const ctx = context('b1=Q Kh3 Rf6', 'b', start);
  pair(ctx, 'My b-pawn queened on b1 while my rook was on f7.', 'My b-pawn queened on b1 while my rook was on f6.');
  pair(ctx, 'My pawn left b2 and was a queen on b1 by move 32.', 'My pawn left c2 and was a queen on b1 by move 32.');
});

test('use the actual arrival even when a pawn just left, and follow the same returning piece', () => {
  const ctx = context('Nf3 c5 g3 c4');
  pair(ctx, 'My c-pawn has been sitting on c5 since move one.', 'My c-pawn has been sitting on c5 since move two.');
  pair(context('Na3 d5 Nb1'), 'Your knight returned to b1.', 'My knight returned to b1.');
  assert.equal(verifyText('Your knight came back to b5.', context('Na3 d5 Nb5')).ok, false);
});

test('a dated escape must relieve a real attack, even when a trade is possible', () => {
  const ctx = context('e4 d5 exd5 Qxd5 Nc3 Qa5', 'w');
  pair(ctx, 'Your queen got away on move three.', 'Your queen escaped on move two.');
  const mixed = scrubText('Your queen escaped on move 3, but your queen fled on move 2. Good game.', ctx);
  assert.equal(mixed.text, 'Good game.');
  assert.deepEqual(assignChecks(['Good game.'], mixed).withheld[0].map(c => [c.ply, c.ok]), [[6, true], [4, false]]);
});

test('free central captures exclude recaptures, even in rhetorical questions', () => {
  const claim = 'You had a free shot at my centre?';
  for (const [score, ok] of [['e4 d5 a3', true], ['e4 d5 Nc3', false]]) {
    const ctx = context(score + ' a6', 'w');
    assert.equal(verifyText(claim, ctx).ok, ok);
  }
});

test('first guard differs from another guard and the original threat must have teeth', () => {
  const ctx = context('e4 Nf6 Nc3');
  pair(ctx, 'Your pawn on e4 finally has a guard.', 'Your pawn on e4 now has another guard.');
  const claim = "My knight's attack on e4 was neutralized.";
  assert.equal(verifyText(claim, ctx).ok, true);
  const extra = context('e4 Nf6 Nc3 a6 d3');
  pair(extra, 'Your pawn on e4 now has another guard.', 'Your pawn on e4 finally has a guard.');
  assert.equal(verifyText(claim, extra).ok, false);
});

test('a new en passant capture is a defense, a remote move is not', () => {
  const fen = '6k1/8/8/8/4p3/8/3P4/6K1 b - - 0 25';
  for (const [san, ok] of [['e3', false], ['Kh8', false]]) {
    const ctx = context(san, 'w', fen);
    ctx.history[0].threat = 'd4';
    assert.equal(verifyText('You stopped my d4.', ctx).ok, ok);
  }
  const ctx = context('e4', 'w', fen.replace('8/4p3','4p3/8'));
  ctx.history[0].threat = 'd4';
  pair(ctx, 'You defused my d4.', 'You made d4 illegal.');
});

test('future drills leave historical count limits intact', () => {
  const ctx = context('e4 c5');
  assert.ok(verifyText('Practice this in your next twelve games.', ctx).ok);
  assert.ok(!verifyText('Practice this in your next twelve games, but you lost seven games.', ctx).ok);
});

test('a reliable improvement needs a matching turn and separated scores', () => {
  const ctx = context('a3 e5');
  const h = ctx.history.at(-1);
  ctx.engine = { positions: [{ fen: h.fenBefore, top: ['d5'] }] };
  Object.assign(h, { bestCpHuman: 170, playedCpHuman: -50 });
  const check = () => consequenceChecks('1...d5 was far stronger.', ctx)[0].ok;
  assert.equal(check(), true);
  h.playedCpHuman = 140;
  assert.equal(check(), false);
  Object.assign(h, { bestCpHuman: 9500, playedCpHuman: 1200 });
  assert.equal(check(), false);
});

test('a landing beside the opponent and a blocked corner both depend on the actual squares', () => {
  const fen = '6k1/8/8/5q2/8/8/8/K2Q4 w - - 0 16';
  const yes = context('Qe2', 'w', fen.replace('5q2/8/8', '8/8/5q2'));
  const no = context('Qe2', 'w', fen);
  const claim = 'My queen lands beside yours.';
  assert.ok(verifyText(claim, yes).ok);
  assert.ok(!verifyText(claim, no).ok);
  const corner = 'Your bishop on c1 is trapped.';
  assert.ok(verifyText(corner, context('e4')).ok);
  assert.ok(!verifyText(corner, context('d4')).ok);
});

test('prevention has its own board comparison and never needs a departure', () => {
  const ctx = context('a3 e5 d3');
  pair(ctx, 'You kept my pawn off e4.', 'My pawn just stepped off e4.');
});

test('a first-time aside is not a date for a distant move', () => {
  const ctx = context('Nf3 d5 Ng5');
  assert.ok(verifyText('Ng5, and for the first time in ages I feel nervous.', ctx).ok);
  assert.ok(!verifyText('Ng5 for the first time.', ctx).ok);
});

test('use the named worry and the continuation independently', () => {
  const ctx = context('e4 e5 Nf3');
  ctx.history.at(-1).worries = ['Nc3'];
  const res = verifyText('I was braced for Nc3, but you took the sting out of my Nc6 idea.', ctx);
  assert.deepEqual(res.checked.filter(c => c.kind === 'consequence').map(c => c.ok), [true, false]);
  assert.ok(!verifyText('I was worried about d3.', ctx).ok);
});

test('a recorded interposition must actually thwart the checking capture on this branch', () => {
  const ctx = context('Rc4', 'b', '6kq/8/8/8/5R2/8/1P6/1K6 w - - 0 14');
  const h = ctx.history[0];
  h.threat = 'Qf6';
  const stopped = () => consequenceChecks('My Qf6 idea died.', ctx)[0].ok;
  assert.equal(stopped(), false);
  ctx.lines = [['Rc3', 'Qxc3', 'bxa3']];
  assert.equal(stopped(), false);
  ctx.lines = [['Rc3', 'Qxc3', 'bxc3']];
  assert.equal(stopped(), true);
  h.threat = 'Qg7';
  assert.equal(stopped(), false);
});

test('two promotions can leave one queen, including after an underpromotion', () => {
  const fen = '8/1P4Pk/8/8/8/8/6K1/1r6 w - - 0 18';
  const ctx = context('b8=Q Rxb8 g8=Q', 'w', fen);
  pair(ctx, 'I queened twice, but I have one queen.', 'I queened twice, but I have two queens.');
  pair(ctx, 'My b-pawn queened on b8, then my g-pawn queened on g8.',
    'My g-pawn queened on g8, then my b-pawn queened on b8.');
  const under = context('b8=N Rxb8 g8=Q', 'b', fen);
  pair(under, 'You promoted twice, but you queened once.', 'You promoted twice, but you queened twice.');
});

test('a drill duration cannot exempt a neighboring claim about past games', () => {
  for (const side of ['w', 'b']) {
    const ctx = context('e4 c5', side);
    for (const [sentence, ok] of [
      ['Practice in your next twelve games.', true], ['For the next ten games, pause before capturing.', true],
      ['You won the next twelve games.', false], ['Practice now, because you lost for twelve games.', false],
      ['Practice for ten games, but you lost seven games.', false],
    ]) {
      assert.equal(verifyText(sentence, ctx).ok, ok, sentence);
      const item = { text: sentence, refs: [{ ply: 2 }] };
      checkReview({ strengths: [item] }, ctx);
      assert.equal(!!item.text, ok, sentence);
    }
    pair(ctx, 'Your king is adjacent to your queen.', 'Your king is adjacent to your rook.');
    pair(ctx, 'My queen sits next to my king.', 'My queen lands next to my king.');
  }
});

for (const mirror of [false, true]) {
  const side = mirror ? 'w' : 'b', opponent = mirror ? 'b' : 'w';
  const flip = s => mirror ? s.replace(/([a-h])([1-8])/g, (_, file, rank) => file + (9 - rank)) : s;
  function position(score, fen = new Chess().fen()) {
    if (!mirror) return context(score, side, fen);
    const [board, , ...rest] = fen.split(' ');
    const ranks = board.split('/').reverse().join('/').replace(/[a-z]/gi, c =>
      c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase());
    return context(flip(score), side, [ranks, 'b', ...rest].join(' '));
  }

  test('counterattack must survive a mating alternative for ' + side, () => {
    for (const [layout, mate] of [
      ['r5k1/1p6/2n1p3/8/3N4', null],
      ['rr4k1/1p6/2n1p3/8/3N4', 'Rb1#'],
      ['r5k1/1p6/2n1p3/2b5/3N3q', 'Qxf2#'],
    ]) {
      const ctx = position('Bb5', layout + '/2PB4/P4PPP/6KR w - - 0 12');
      ctx.history[0].threat = flip('e5');
      const board = new Chess(ctx.history[0].fenAfter);
      for (const san of ['e5', 'Nxc6']) board.move(flip(san));
      if (mate === 'Qxf2#') assert.ok(board.moves().includes(flip(mate)));
      board.move(flip('bxc6'));
      board.move(flip('Bxc6'));
      if (mate === 'Rb1#') assert.ok(board.moves().includes(flip(mate)));
      const sentence = flip('You dealt with my threat of e5.');
      assert.equal(verifyText(sentence, ctx).ok, !mate);
      const item = { text: sentence, refs: [{ ply: 1 }] };
      checkReview({ strengths: [item] }, ctx);
      assert.equal(!!item.text, !mate);
    }
  });

  test('legal capture sequences and completed events for ' + side, () => {
    const score = 'e4 e5 Nf3 Nc6 Bb5 a6';
    const ctx = position(score);
    pair(ctx, 'You can take one of my knights.', 'You took one of my knights.');
    pair(ctx, 'If you take one of my knights, I can recapture.', 'If you take one of my knights, you can recapture.');
    pair(position(score + ' Bxc6'), 'You took one of my knights.', 'I took one of my knights.');
    pair(position('e4 d5 exd5 Qxd5'), flip('I recaptured on d5.'), flip('You recaptured on d5.'));
    pair(ctx, 'I have one queen left.', 'I have two queens left.');
  });

  test('promotion actor, independent departures and first moves for ' + opponent, () => {
    const ctx = position('b8=Q Rxd1 Kh3', '8/1P5k/8/8/8/8/6K1/r2Q4 w - - 0 18');
    ctx.voss = opponent;
    pair(ctx, flip('I queened on b8 on move 18.'), flip('You queened on b8 on move 18.'));
    pair(ctx, flip('My pawn left b7 and queened on b8.'), flip('My pawn just left b7, and my b-pawn queened on b8.'));
    pair(position('Nf3 d5 Ng5'), flip('Ng5, and for the first time in ages I feel nervous.'),
      flip('Ng5, moving that knight for the first time.'));
    pair(position('Nf3'), flip('Nf3, moving that knight for the first time.'), flip('Nf3, moving that bishop for the first time.'));
  });

  test('prevention and unowned center for ' + side, () => {
    const ctx = position('a3', '6k1/8/n7/8/8/8/P7/6K1 w - - 0 10');
    pair(ctx, flip('Called it, a3 to keep my knight off b4.'), flip('Called it, a3 to keep my knight off c5.'));
    pair(ctx, flip('Your pawn just stepped off a2.'), flip('My knight just stepped off b4.'));
    for (const [speaker, who] of [[side, 'I'], [opponent, 'You']]) {
      const sentence = who + ' had a free shot at the center.';
      for (const [move, ok] of [['a3', true], ['Nc3', false]]) {
        const game = { ...position('e4 d5 ' + move + ' a6'), voss: speaker };
        assert.equal(verifyText(sentence, game).ok, ok, sentence);
        const item = { text: sentence, refs: [{ ply: 4 }] };
        checkReview({ strengths: [item] }, game);
        assert.equal(!!item.text, ok);
      }
    }
  });

  test('numbered ' + side + ' replies must match the turn despite engine and later history matches', () => {
    const ctx = position('e4 a6 d4 Nf6');
    const move = flip('Nf6'), when = mirror ? '2.' : '1...', wrong = mirror ? '2...' : '1.';
    const lead = 'After ' + ctx.history[0].label + ' my reply is ';
    ctx.lines = [[move]];
    for (const gap of ['', ' ', '  ']) {
      const good = lead + when + gap + move + '.';
      pair(ctx, good, lead + wrong + gap + move + '.');
      pair(ctx, lead + move + '.', lead + ctx.history[3].label + '.');
      const check = verifyText(good, ctx).checked.find(c => c.kind === 'consequence' && c.token === when + gap + move);
      assert.deepEqual(check?.span, [lead.length, good.length - 1]);
    }
    pair(ctx, lead + move + ', but later I played ' + ctx.history[3].label + '.',
      lead + ctx.history[3].label + ', but later I played ' + ctx.history[3].label + '.');
  });
}

for (const side of ['w', 'b']) {
  const white = side === 'w' ? 'I' : 'you', black = side === 'b' ? 'I' : 'you';
  const mine = side === 'w' ? 'my' : 'your', theirs = side === 'b' ? 'my' : 'your';
  test('departure stays on its own clause, speaker ' + side, () => {
    const ctx = context('e4 c5 d4 Nc6 d5', side);
    for (const sentence of [
      white + ' played 1.e4, and now ' + mine + ' pawn just left d4.',
      white + ' played e4, but ' + mine + ' pawn just left d4.',
      mine + ' pawn just left d4, after ' + white + ' played 1.e4.',
    ]) {
      pair(ctx, sentence, sentence.replace('d4', 'e2'));
      assert.equal(verifyText(sentence, ctx).checked.find(c => c.token.includes('left')).ply, 5);
    }
    pair(ctx, 'After 1.e4 ' + mine + ' pawn left e2.', 'After e4 ' + mine + ' pawn left d4.');
    const later = context('e4 c5 d4 Nc6 d5 e5 d6', side);
    const start = white + ' played 1.e4, and now ' + mine + ' pawn just left ';
    for (const order of [['e2', 'd4'], ['d4', 'e2']]) {
      const comment = order.map(sq => start + sq + '.').join(' ');
      const review = { keyMoments: [{ ply: 5, comment }], strengths: [{ refs: [{ ply: 5 }], text: comment }] };
      checkReview(review, later);
      assert.equal(review.keyMoments[0].comment, start + 'd4.');
      assert.equal(review.strengths[0].text, start + 'd4.');
    }
    for (const h of ctx.history) delete h.fenAfter;
    pair(ctx, start + 'd4.', start + 'e2.');
  });

  test('two successive recaptures on the same square, speaker ' + side, () => {
    const ctx = context('Qxb6 Qxb6 axb6', side, '3q2k1/8/1r6/P7/8/1Q6/8/7K w - - 0 13');
    for (const lead of ['After 13...Qxb6 ', 'After Qxb6 ', '14.axb6, ', 'axb6, ', '']) {
      const sentence = lead + white + ' recaptured on b6.';
      pair(ctx, sentence, lead + black + ' recaptured on b6.');
      const c = verifyText(sentence, ctx).checked.find(c => c.token.includes('recaptured'));
      assert.equal(c.ply, 3);
      assert.equal(sentence.slice(...c.span), c.token);
    }
    pair(ctx, '13...Qxb6, ' + black + ' recaptured on b6.', '13...Qxb6, ' + white + ' recaptured on b6.');
    const recapture = white + ' recaptured ' + theirs + ' queen on b6 with ' + mine + ' pawn after 13...Qxb6.';
    pair(ctx, recapture, recapture.replace('queen', 'rook'));
    pair(ctx, recapture, recapture.replace('pawn', 'queen'));
    for (const h of ctx.history) {
      delete h.fenBefore;
      delete h.fenAfter;
      delete h.captured;
    }
    pair(ctx, recapture, recapture.replace('b6 with', 'b5 with'));
  });

  test('capture and recapture bind independently for ' + side, () => {
    const game = context('e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6', side);
    const back = black + ' recaptured on c6';
    const take = 'took one of ' + theirs + ' knights';
    for (const sentence of [
      '4.Bxc6 ' + take + ', and ' + back + '.',
      white + ' ' + take + ' with Bxc6, and ' + back + '.',
      white + ' ' + take + ', and ' + back + '.',
      back + ' after ' + white + ' ' + take + '.',
      back + ' after 4.Bxc6 ' + take + '.',
    ]) {
      pair(game, sentence, sentence.replace('knights', 'bishops'));
      pair(game, sentence, sentence.replace(back, white + ' recaptured on c6'));
    }
    const later = context('e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6 O-O', side);
    const subject = '4.Bxc6 did take one of ' + theirs + ' knights';
    pair(later, subject + '.', subject.replace('knights', 'bishops') + '.');
    const receipts = verifyText(subject + ', and ' + back + '.', later).checked;
    assert.ok(receipts.some(c => c.ok && c.ply === 7 && c.token.includes('take one')));
    assert.ok(receipts.some(c => c.ok && c.ply === 8 && c.token.includes('recaptured')));
    const prior = context('e4 d5 exd5 Qxd5 d4 Nf6', side);
    const event = black + ' recaptured on d5';
    for (const sentence of ['After exd5 ' + event + '.', 'After 2.exd5 ' + event + '.', event + ' after 2.exd5.',
      '2...Qxd5, ' + event + '.', event + ' with Qxd5.', 'On move two ' + event + '.']) {
      pair(prior, sentence, sentence.replace(event, white + ' recaptured on d5'));
    }
  });

  test('conditional recapture details and promotion auxiliaries for ' + side, () => {
    const game = context('e4 e5 Nf3 Nc6 Bb5 a6', side);
    const take = white + ' take one of ' + theirs + ' knights';
    const lead = 'If ' + take + ', ' + black + ' can recapture ';
    for (const [yes, no] of [['with ' + theirs + ' pawn', 'with ' + theirs + ' queen'],
      ['on c6', 'on g5'], ['with bxc6', 'with Qxc6'], ['with dxc6', 'with bxc6+'],
      ['with a pawn on c6', 'with a pawn on b6'], ['on c6 with a pawn', 'on c6 with a king']]) {
      pair(game, lead + yes + '.', lead + no + '.');
    }
    pair(game, black + ' can take back on c6 if ' + take + '.', black + ' can take back on g5 if ' + take + '.');
    const promo = context('b8=Q Rxd1 Kh3', side, '8/1P5k/8/8/8/8/6K1/r2Q4 w - - 0 18');
    for (const aux of [' have', "'ve", '’ve', ' have already', ' already']) {
      const tail = aux + ' queened on b8 on move 18.';
      pair(promo, white + tail, black + tail);
    }
  });
}

test('a reply ply qualifies the proposal and cannot replace its anchor', () => {
  const game = context('e4 e5 Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 a3');
  for (const [lead, good, bad, san, ply] of [
    ['After 2.Nf3 my reply is ', '2...Nf6', '4...Nf6', 'Nf6', 4],
    ['After 1...e5 your reply is ', '2.Nf3', '4.Nf3', 'Nf3', 3],
  ]) {
    for (const move of [good, san]) {
      pair(game, lead + move + ' on ply ' + ply + '.', lead + move + ' on ply ' + (ply + 4) + '.');
    }
    pair(game, lead + good + ', but later ' + bad + ' was played.', lead + bad + ' at ply ' + (ply + 4) + '.');
  }
});

for (const side of ['w', 'b']) {
  const white = side === 'w' ? 'I' : 'you', black = side === 'b' ? 'I' : 'you';
  const w = side === 'w' ? 'my' : 'your', b = side === 'b' ? 'my' : 'your';
  // b6 really was played on ply one. The two later "on b6" phrases
  // both name capture destinations, even with that earlier SAN match.
  const exchange = () => context('b6 Qxb6 Qxb6 axb6', side, '3q3k/1p6/8/P7/8/1Q6/8/7K b - - 0 12');

  test('after names the preceding actor and with names the actual mover for ' + side, () => {
    const ctx = exchange();
    const claim = white + ' recaptured ' + b + ' queen on b6 with ' + w + ' pawn.';
    for (const source of [b + ' 13...Qxb6', b + ' Qxb6', black + ' played 13...Qxb6', b + ' earlier 13...Qxb6']) {
      const lead = 'After ' + source + ', ';
      pair(ctx, lead + claim, lead + black + ' recaptured on b6.');
      assert.equal(verifyText(lead + claim, ctx).checked.find(c => c.token.includes('recaptured')).ply, 4);
    }
    const after = 'After ' + b + ' 13...Qxb6, ';
    pair(ctx, after + white + ' recaptured it with ' + w + ' pawn.', after + white + ' recaptured it with ' + w + ' rook.');
    pair(ctx, after + w + ' pawn recaptured it.', after + w + ' rook recaptured it.');
    pair(ctx, after + white + ' recaptured.', after + black + ' recaptured.');
    pair(ctx, 'After ' + b + ' 13...Qxb6, ' + claim, 'After ' + w + ' 13...Qxb6, ' + claim);
    pair(ctx, 'After ' + black + ' played Qxb6, ' + claim, 'After ' + white + ' played 13...Qxb6, ' + claim);
    pair(ctx, 'With 13...Qxb6 ' + black + ' recaptured on b6.', 'With 13...Qxb6 ' + white + ' recaptured on b6.');
    pair(ctx, white + ' recaptured on b6 with 14.axb6 after ' + b + ' 13...Qxb6.',
      white + ' recaptured on b6 with 14.axb6 after ' + w + ' 13.Qxb6.');
    pair(ctx, 'After ' + b + ' b6, ' + b + ' pawn left b7.', 'After ' + b + ' b6, ' + b + ' pawn left a7.');
    pair(ctx, white + ' recaptured on b6 on move fourteen.', white + ' recaptured on b6 on move thirteen.');
  });

  test('two ordered capture receipts with repeated destinations for ' + side, () => {
    const ctx = exchange();
    const first = 'With 13...Qxb6 ' + black + ' recaptured ' + w + ' queen on b6';
    const second = white + ' recaptured ' + b + ' queen on b6';
    for (const join of [', and ', ', and then ', ', but then ', ', and now ', ', then ']) {
      const text = first + join + second + '.';
      pair(ctx, text, first + join + second.replace('b6', 'c6') + '.');
      const checks = verifyText(text, ctx).checked.filter(c => c.token.includes('recaptured'));
      assert.deepEqual(checks.map(c => c.ply), [3, 4]);
      for (const c of checks) assert.equal(text.slice(...c.span), c.token);
    }
    const lead = first + ', and ';
    pair(ctx, lead + second + ' with 14.axb6.', lead + black + ' recaptured on b6 with 14.axb6.');
    pair(ctx, lead + second + ' with 14.axb6.', lead + second + ' with 13...Qxb6.');
    pair(ctx, lead + w + ' pawn recaptured it on b6.', lead + w + ' rook recaptured it on b6.');
    pair(ctx, lead + second + '.', lead + second.replace('queen', 'bishop') + '.');
    pair(ctx, black + ' recaptured on b6, then ' + white + ' recaptured on b6.',
      white + ' recaptured on b6, then ' + black + ' recaptured on b6.');
    for (const h of ctx.history) {
      delete h.fenAfter;
      delete h.fenBefore;
      delete h.captured;
    }
    pair(ctx, lead + second + ' with 14.axb6.', lead + second.replace('b6', 'c6') + ' with 14.axb6.');
    pair(ctx, 'After ' + b + ' Qxb6, ' + second + '.', 'After ' + b + ' Qxb6, ' + black + ' recaptured on b6.');
  });

  test('owned antecedents bind the reply date and the recapturing piece for ' + side, () => {
    for (const [score, source, sq, piece] of [
      ['e4 d5 exd5 Qxd5', '2.exd5', 'd5', 'queen'],
      ['e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6', '4.Bxc6', 'c6', 'pawn'],
    ]) {
      const ctx = context(score, side);
      const lead = 'After ' + w + ' ' + source + ', ';
      const claim = black + ' recaptured on ' + sq + ' with ' + b + ' ' + piece + '.';
      pair(ctx, lead + claim, lead + claim.replace(piece, 'bishop'));
      pair(ctx, lead + claim, 'After ' + b + ' ' + source + ', ' + claim);
    }
    const game = context('e4 e5 Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 a3', side);
    const lead = 'After ' + w + ' 2.Nf3, ' + b + ' reply is ';
    pair(game, lead + '2...Nf6 on ply 4.', lead + '4...Nf6 on ply 8.');
    pair(game, lead + 'Nf6 on ply 4.', lead + 'Nf6 on ply 8.');
    pair(game, lead + '2...Nf6.', 'After ' + b + ' 2.Nf3, ' + b + ' reply is 2...Nf6.');
  });
}

for (const side of ['w', 'b']) {
  const [white, black, w, b] = side === 'w' ? ['I', 'you', 'my', 'your'] : ['you', 'I', 'your', 'my'];

  test('departures on the cited move or in response to it for ' + side, () => {
    const ctx = context('e4 c5 d4 Nc6 d5', side);
    const action = w + ' pawn just left d4 for d5';
    const source = b + ' 2...Nc6';
    const played = black + ' played 2...Nc6';
    for (const text of [
      'After ' + source + ', ' + action,
      white + ' played 1.e4, and after Nc6 ' + action,
      action + ' after ' + played,
      played + ', then ' + action,
      'Before ' + action + ', ' + played,
      played + ' before ' + action,
      'After ' + source + ', ' + action + ' with 3.d5',
    ]) {
      pair(ctx, text + '.', text.replace('d4', 'd2') + '.');
      const c = verifyText(text + '.', ctx).checked.find(x => x.token.includes('left'));
      assert.equal(c.ply, 5);
      assert.equal(text.slice(...c.span), c.token);
    }
    const direct = 'After ' + source + ', ' + action;
    pair(ctx, direct + '.', direct.replace('d5', 'd6') + '.');
    pair(ctx, direct + '.', direct.replace(source, w + ' 2...Nc6') + '.');
    pair(ctx, direct + ' on ply 5.', direct + ' on ply 3.');
    pair(ctx, 'After ' + source + ', on move three ' + action + '.',
      'After ' + source + ', on move two ' + w + ' pawn left d2.');
    pair(ctx, direct + ' with 3.d5.', direct + ' with 2.d4.');
    pair(ctx, 'After 1.e4 ' + w + ' pawn left e2.', 'After 1.e4 ' + w + ' pawn left d4.');
    const prior = w + ' pawn left d2 for d4 before ' + source + '.';
    pair(ctx, prior, prior.replace('before', 'after'));
    for (const h of ctx.history) { delete h.fenBefore; delete h.fenAfter; }
    pair(ctx, direct + '.', direct.replace('d4', 'd2') + '.');
  });

  test('recapture adjacent to a quiet move for ' + side, () => {
    const ctx = context('Qxb6 Qxb6 axb6 d4', side, '3q2k1/8/1r6/P2p4/8/1Q6/8/7K w - - 0 13');
    const recapture = w + ' pawn recaptured';
    const quiet = black + ' played 14...d4';
    for (const text of [
      'After ' + recapture + ', ' + quiet,
      quiet + ' after ' + recapture,
      'Before ' + quiet + ', ' + recapture,
      recapture + ' before ' + quiet,
      recapture + ', then ' + quiet,
      recapture + ' on b6, and then ' + quiet,
      'After ' + b + ' 13...Qxb6 ' + recapture + ', then ' + quiet,
      'After ' + recapture + ', ' + quiet + ', but earlier ' + black + ' played 13...Qxb6',
      'After ' + recapture + ' on ply 3, ' + quiet + ' on ply 4',
      'On move fourteen ' + recapture + ', then ' + quiet,
    ]) {
      pair(ctx, text + '.', text.replace('pawn', 'rook') + '.');
      const c = verifyText(text + '.', ctx).checked.find(x => x.token.includes('recaptured'));
      assert.equal(c.ply, 3);
      assert.equal(text.slice(...c.span), c.token);
    }
    const claim = 'After ' + recapture + ' ' + b + ' queen on b6, ' + quiet + '.';
    for (const wrong of [claim.replace('queen', 'rook'), claim.replace('b6', 'c6'),
      claim.replace(recapture, black + ' recaptured'), claim.replace(quiet, white + ' played 14...d4'),
      claim.replace('14...d4', '13...Qxb6'), claim.replace('on b6', 'on b6 with 13...Qxb6'),
      claim.replace('on b6', 'on b6 on ply 2')]) pair(ctx, claim, wrong);
    const first = 'With 13...Qxb6 ' + black + ' recaptured on b6, and ';
    const chain = first + white + ' recaptured on b6, then ' + quiet + '.';
    pair(ctx, chain, chain.replace('then ' + quiet, 'then ' + black + ' played 13...Qxb6'));
    assert.deepEqual(verifyText(chain, ctx).checked.filter(c => c.token.includes('recaptured')).map(c => c.ply), [2, 3]);
    for (const h of ctx.history) { delete h.fenBefore; delete h.fenAfter; delete h.captured; }
    pair(ctx, claim, claim.replace('pawn', 'rook'));
    pair(ctx, chain, chain.replace(white + ' recaptured on b6', white + ' recaptured on c6'));
  });
}

for (const side of ['w', 'b']) {
  test('a historical aside does not date an independent departure for ' + side, () => {
    const [white, black, pawn] = side === 'w' ? ['I', 'you', 'my pawn'] : ['you', 'I', 'your pawn'];
    const ctx = context('e4 c5 d4 Nc6 d5', side);
    const later = context('e4 c5 d4 Nc6 d5 e5 d6', side);
    const current = pawn + ' just left d4 for d5', prior = pawn + ' just left d2 for d4';
    const earlier = 'Earlier ' + black + ' played 1...c5';
    for (const lead of [earlier, white + ' played 1.e4']) {
      for (const join of [' and ', ', and ', ', and now ', ', but ', ', so ']) {
        const good = lead + join + current + '.', bad = lead + join + prior + '.';
        pair(ctx, good, bad);
        const c = verifyText(good, ctx).checked.find(x => x.token.includes('left'));
        assert.equal(c.ply, 5);
        assert.equal(good.slice(...c.span), c.token);
        const review = { keyMoments: [{ ply: 5, comment: bad + ' ' + good }] };
        checkReview(review, later);
        assert.equal(review.keyMoments[0].comment, good);
      }
      pair(ctx, current + ', and ' + lead + '.', prior + ', and ' + lead + '.');
    }
    pair(ctx, earlier + ', and ' + prior + ' on ply 3.', earlier + ', and ' + prior + ' on ply 5.');
    pair(ctx, earlier + ', and then ' + prior + '.', earlier + ', and then ' + current + '.');
    pair(ctx, earlier + ', and ' + current + '.', earlier + ', and ' + pawn + ' just left d4 for d6.');
    for (const h of ctx.history) { delete h.fenBefore; delete h.fenAfter; delete h.captured; }
    pair(ctx, earlier + ', and ' + current + '.', earlier + ', and ' + prior + '.');
  });
}
