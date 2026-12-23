import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildHistory, scrubText, sentenceVerifier } from '../server/verify.js';
import { checkReview } from '../server/verify-review.js';
import { reverifyLine, reverifyRecord } from '../server/saved-lines.js';

function play(fen, sans, voss = 'w') {
  const board = new Chess(fen);
  const moves = sans.split(' ').map((san, index) => {
    const n = board.moveNumber(), color = board.turn(), m = board.move(san);
    return { label: n + (color === 'w' ? '.' : '...') + m.san, color, ply: index + 1,
      san: m.san, uci: m.lan, fenBefore: m.before, fenAfter: m.after };
  });
  const history = buildHistory({ moves });
  const last = history.at(-1);
  return { history, voss, fens: [last.fenBefore, last.fenAfter] };
}

function expect(ctx, sentence, keep) {
  const result = scrubText(sentence, ctx);
  assert.equal(result.text, keep ? sentence : '', JSON.stringify(result));
  if (keep) assert.ok(result.checks.some(c => c.ok));
  const ply = ctx.history.at(-1).ply;
  const review = { headline: sentence, summary: sentence, keyMoments: [{ ply, comment: sentence }],
    strengths: [{ refs: [{ ply }], text: sentence }] };
  checkReview(review, { ...ctx, review: true });
  for (const s of [review.headline, review.summary, review.keyMoments[0].comment, review.strengths[0].text]) {
    assert.equal(s, result.text);
  }
}

test('a vacated square must be new and safe for the king', () => {
  for (const [rank, safe] of [['8', true], ['5b2', false]]) {
    const ctx = play('k7/8/8/8/8/' + rank + '/6PP/6K1 w - - 0 1', 'g3');
    expect(ctx, 'My king gains an escape square on g2.', safe);
    expect(ctx, 'My king gets f1.', false);
  }
});

test('opening a route requires a change for the named piece', () => {
  const ctx = play('7k/8/8/8/8/2R5/8/1N5K w - - 0 1', 'Rc4');
  expect(ctx, 'It opens c3 for my knight.', true);
  expect(ctx, 'It opens d2 for my knight.', false);
});

test('a second guard needs its own unobstructed line', () => {
  for (const [rank, ok] of [['8', true], ['4B3', false]]) {
    const ctx = play('7k/8/8/8/8/2N1P3/' + rank + '/4R2K w - - 0 1', 'e4');
    expect(ctx, 'My knight and rook stand guard.', ok);
    expect(ctx, 'My rook standing guard.', ok);
  }
});

test('the same rook must be lost in an exchange', () => {
  const fen = 'r6k/8/8/8/n7/8/8/R6K w - - 0 1';
  expect(play(fen, 'Rxa4'), 'I traded a rook for a knight.', false);
  expect(play(fen, 'Rxa4 Rxa4'), 'I traded a rook for a knight.', true);
});

test('a checking piece may cost material elsewhere even without a direct recapture', () => {
  for (const [rank, free] of [['8', true], ['q7', false]]) {
    const ctx = play('4k3/2b5/8/' + rank + '/4N3/8/8/R6K w - - 0 1', 'Nd6+', 'b');
    expect(ctx, 'That knight is free.', free);
  }
});

test('undated recapture prices and sources use the same last move', () => {
  const start = '7k/8/2p5/3B4/4P3/8/8/6K1 w - - 0 1';
  for (const [fen, free] of [[start, true], [start.replace('7k', '3r3k'), false]]) {
    const ctx = play(fen, 'Kh1 cxd5', 'b');
    expect(ctx, 'I captured your bishop with a pawn, and your pawn can take back for free.', free);
    expect(ctx, 'I captured your bishop with a pawn, and your pawn cannot take back for free.', !free);
    expect(ctx, 'My pawn from c6 took your bishop on d5.', true);
    expect(ctx, 'My pawn from e6 took your bishop on d5.', false);
    expect(ctx, 'Your pawn can recapture on d5 now.', true);
    const later = play(fen, 'Kh1 cxd5 Kg2', 'b');
    expect(later, 'Your pawn can recapture on d5 now.', false);
    expect(later, 'Your pawn can no longer recapture on d5 now.', true);
    expect(later, 'If I play Kh7, your pawn can recapture on d5.', true);
    expect(later, 'If I play d4, your pawn can recapture on d5.', false);
    expect(later, 'If you play Kh7, your pawn can recapture on d5.', false);
  }
});

test('a defender behind a blocker and a first visit are not direct support or a return', () => {
  for (const [rank, ok] of [['8', true], ['3B4', false]]) {
    const ctx = play('7k/8/8/3P4/8/' + rank + '/8/R6K w - - 0 1', 'Rd1');
    expect(ctx, 'Rd1 supports my d5 pawn.', ok);
    expect(ctx, 'My rook is back on d1.', false);
  }
  expect(play(undefined, 'Nf3 d5 Ng1'), 'My knight is back on g1.', true);
});

test('a proposed check is tested from the pre-move board', () => {
  const ctx = play('7k/8/8/8/8/8/8/R5K1 w - - 0 1', 'Ra2');
  expect(ctx, 'Try a rook check such as 1.Ra8.', true);
  expect(ctx, 'Try a rook check such as 1.Ra7.', false);
});

test('alignment with the king only becomes a pin with an attacking slider', () => {
  for (const [rank, ok] of [['4r2k', true], ['3r3k', false]]) {
    const ctx = play(rank + '/8/8/8/8/8/4B3/3K4 w - - 0 1', 'Ke1');
    expect(ctx, '1.Ke1 walked into a pin.', ok);
  }
});

test('a strong recorded choice supports rank without promising a hold', () => {
  const ctx = play(undefined, 'd4 Nf6', 'w');
  const h = ctx.history.at(-1);
  Object.assign(h, { tags: [{ tag: 'only_move' }], bestCpHuman: -320, playedCpHuman: -320, onlyMoveGap: 0.2 });
  ctx.engine = { positions: [{ fen: h.fenBefore, top: ['Nf6'], played: 'Nf6', only: true }] };
  const draft = 'Nf6 was the only move.';
  assert.equal(scrubText(draft, ctx).text, "Nf6 was the engine's top choice.");
  assert.equal(scrubText('Nf6 was the only legal move.', ctx).text, '');
  assert.equal(scrubText('Nf6 was the only move that kept you level.', ctx).text, '');
  h.onlyMoveGap = 0;
  assert.equal(scrubText(draft, ctx).text, '');
});

test('predicting a check requires a recorded prediction for this move', () => {
  const ctx = play(undefined, 'e4 d5 Bb5+', 'b');
  const h = ctx.history.at(-1);
  const draft = 'The check I expected, but f7 is hanging to my knight.';
  h.worries = ['Bd3'];
  assert.equal(scrubText(draft, ctx).text, '');
  h.worries = ['Bb5'];
  assert.equal(scrubText(draft, ctx).text, 'Bb5+, the check I expected.');
});

test('a trade can be described from either seat, but not with the costs reversed', () => {
  const ctx = play('r6k/8/8/8/n7/8/8/R6K w - - 0 1', 'Rxa4 Rxa4');
  expect(ctx, 'You traded a knight for a rook.', true);
  expect(ctx, 'You traded a rook for a knight.', false);
});

test('keep a supported destination without inventing a prior visit', () => {
  const ctx = play(undefined, 'Nf3');
  assert.equal(scrubText('Knight back to f3, ready to go.', ctx).text, 'Knight to f3, ready to go.');
});

test('a late loss must follow the original rook through a continuous record', () => {
  const fen = 'r6k/8/8/8/n7/8/8/R6K w - - 0 1';
  const ctx = play(fen, 'Rxa4 Rb8 Rb4 Rxb4');
  expect(ctx, 'Trading a rook for a knight was expensive.', true);
  delete ctx.history[1].fenAfter;
  expect(ctx, 'Trading a rook for a knight was expensive.', true);
  ctx.history[1].uci = 'a8a7';
  expect(ctx, 'Trading a rook for a knight was expensive.', false);
  const different = play('rr5k/8/8/8/n7/8/8/RR5K w - - 0 1', 'Rxa4 Rxb1+');
  expect(different, 'Trading a rook for a knight was expensive.', false);
});

test('a coordinated list of defenders uses the named target even after a different move', () => {
  for (const [rank, ok] of [['8', true], ['4B3', false]]) {
    const ctx = play('7k/8/8/8/4P3/2NP4/' + rank + '/4R2K w - - 0 1', 'Kg1');
    expect(ctx, 'The e4 pawn has c3, d3 and my rook guarding it.', ok);
    expect(ctx, 'Your e4 pawn has c3, d3 and my rook guarding it.', false);
    expect(ctx, 'The e4 pawn has b3, d3 and my rook guarding it.', false);
  }
});

test('a shared diagonal binds each owner and both locations', () => {
  const ctx = play('7k/8/8/8/8/8/3R4/1K6 w - - 0 1', 'Rd3');
  const fact = 'My king on b1 and my d3 rook share a diagonal.';
  expect(ctx, fact, true);
  expect(ctx, fact.replace('b1', 'a1'), false);
  expect(ctx, fact.replace('my d3', 'your d3'), false);
  const repeated = 'My king and my d3 rook stand on the same diagonal again.';
  assert.equal(scrubText(repeated, ctx).text, fact);
  assert.equal(scrubText(repeated.replace('my d3', 'your d3'), ctx).text, '');
});

function graded(ctx) {
  const h = ctx.history.at(-1);
  Object.assign(h, { tags: [{ tag: 'only_move' }], bestCpHuman: -410, playedCpHuman: -410, onlyMoveGap: 0.24 });
  ctx.engine = { positions: [{ fen: h.fenBefore, top: [h.san], played: h.san, only: true }] };
  return ctx;
}

test('rank does not establish the capturer, outcome or legal replies', () => {
  for (const [fen, capture, voice, yes, no] of [
    ['6k1/8/8/8/3n4/8/1B6/3Q2K1 w - - 0 1', 'Bxd4', 'b', 'f7', 'g8'],
    ['3q2k1/1b6/8/3N4/8/8/8/6K1 b - - 0 1', 'Bxd5', 'w', 'f2', 'g1'],
  ]) {
    const ctx = graded(play(fen, capture, voice));
    const raw = capture + ' was the only move, and ';
    const rank = capture + " was the engine's top choice";
    for (const [claim, ok] of [
      ['your bishop took my knight', true], ['your pawn took my knight', false],
      ['my king can move to ' + yes, true], ['my king cannot move to ' + no, true],
      ['my king can move to ' + no, false],
    ]) {
      const v = scrubText(raw + claim + '.', ctx);
      assert.equal(v.text, ok ? rank + ', and ' + claim + '.' : '');
      if (ok) {
        assert.ok(v.checks.some(c => c.token === claim && c.ok));
        assert.equal(scrubText(v.text, ctx).text, v.text);
      }
    }
    assert.equal(scrubText(raw + 'it guarantees a win.', ctx).text, rank + '.');
    assert.equal(scrubText(rank + ', so the game is level.', ctx).text, rank + '.');
    assert.equal(scrubText(rank + ', and it guarantees a win.', ctx).text, rank + '.');
    assert.equal(scrubText(rank + '. Your knight took my pawn.', ctx).text, rank + '.');
    assert.equal(scrubText(rank + ', and your bishop took my knight on b3.', ctx).text, '');
    assert.equal(scrubText(rank + ', and my king can move to ' + no + ' now.', ctx).text, '');
    assert.equal(scrubText(raw + 'it saved the draw.', ctx).text, rank + '.');
    assert.equal(scrubText(rank + ', so it secured a draw.', ctx).text, rank + '.');
    const guard = 'your bishop now guards e' + (voice === 'b' ? '5' : '4');
    const defended = scrubText(raw + guard + '.', ctx);
    assert.equal(defended.checks.filter(c => c.ok && c.token === guard).length, 1);
    const incomplete = structuredClone(ctx);
    delete incomplete.history.at(-1).fenAfter;
    assert.ok(!scrubText(raw + 'your pawn took my knight.', incomplete).text.includes('took'));
  }
});

test('a prediction must be affirmative and about this check', () => {
  const ctx = play(undefined, 'e4 d5 Bb5+', 'b');
  ctx.history.at(-1).worries = ['Bb5'];
  for (const lead of ['Hardly', 'That was the reverse of', 'That was not', '1.e4 was']) {
    assert.equal(scrubText(lead + ' the check I predicted.', ctx).text, '');
  }
  assert.equal(scrubText('That was the check I predicted.', ctx).text, 'Bb5+, the check I predicted.');
});

test('a parry must agree with both the named move and the item link', () => {
  const ctx = play(undefined, 'e4 e5 Qh5 Nc6 Bc4 g6', 'w');
  Object.assign(ctx.history.at(-1), { threat: 'Qxf7#', tags: [{ tag: 'parried_threat' }] });
  const line = '3...g6 was resourceful, stopping my Qxf7 idea.';
  for (const comma of ['', ',']) {
    const draft = 'You played 3...g6' + comma + ' stopping my Qxf7 threat.';
    for (const review of [false, true]) {
      const verify = s => scrubText(s, { ...ctx, review }).text;
      assert.equal(verify(draft), '3...g6 parried my threat of Qxf7#.');
      assert.equal(verify(draft.replace('You', 'I')), '');
      assert.equal(verify(draft.replace('Qxf7', 'Qxe5')), '');
      assert.equal(verify(draft.replace('3...g6', '1...e5')), '');
    }
  }
  for (const ply of [2, 6]) {
    const r = { headline: line, summary: line.replace('3...g6', '1...e5'),
      keyMoments: [{ ply, comment: line }], strengths: [{ refs: [{ ply }], text: line }] };
    checkReview(r, { ...ctx, review: true });
    const fact = '3...g6 parried my threat of Qxf7#.';
    assert.equal(r.headline, fact);
    assert.equal(r.summary, '');
    assert.equal(r.keyMoments[0].comment, ply === 6 ? fact : '');
    assert.equal(r.strengths[0].text, ply === 6 ? fact : '');
    const saved = { strengths: [{ refs: [{ ply }], text: fact }] };
    checkReview(saved, { ...ctx, review: true });
    assert.equal(saved.strengths[0].text, ply === 6 ? fact : '');
  }
});

test('planned routes use the legal proposal while present facts stay on the displayed board', () => {
  for (const voice of ['w', 'b']) {
    const [actor, side] = voice === 'w' ? ['I', 'my'] : ['you', 'your'];
    const ctx = play('6k1/8/8/8/8/8/PP6/1K6 b - - 0 1', 'Kh7', voice);
    expect(ctx, `If ${actor} play a3, ${side} king gets a2.`, true);
    expect(ctx, `If ${actor} play a3, ${side} king gets b2.`, false);
    expect(ctx, `If ${actor} play a3, ${side} king now gets a2.`, false);
    expect(ctx, `If ${actor} play a5, ${side} king gets a2.`, false);
    const opening = play(undefined, 'd4 d5', voice);
    expect(opening, `If ${actor} play e4, ${side} f1 bishop can develop next.`, true);
    expect(opening, `If ${actor} play c4, ${side} f1 bishop can develop next.`, false);
  }
});

test('a prospective recapture names either its board or its reply ply', () => {
  for (const voice of ['b', 'w']) {
    const ctx = play(undefined, 'e4 d5 exd5', voice);
    const action = voice === 'b' ? 'You took my pawn with a pawn, but my queen' : 'I took your pawn with a pawn, but your queen';
    for (const start of ['', 'After 1...d5, ']) {
      const prefix = start + action + ' can recapture ';
      expect(ctx, prefix + 'after ply 3.', true);
      expect(ctx, prefix + 'on ply 4.', true);
      expect(ctx, prefix + 'on ply 3.', false);
      expect(ctx, prefix + 'after ply 4.', false);
      expect(ctx, prefix + 'after ply 3 by White.', true);
      expect(ctx, prefix + 'after ply 3 by Black.', false);
      expect(ctx, prefix + 'after ply 3 as Black from d8 on d5.', true);
      expect(ctx, prefix + 'after ply 3 as White.', false);
      expect(ctx, prefix + 'after ply 3 as either side.', false);
      expect(ctx, prefix + 'on ply 4 as Black from e8.', false);
      expect(ctx, prefix + 'on ply 4 as Black on e5.', false);
      expect(ctx, prefix + 'on ply 4 by Black.', true);
      expect(ctx, prefix + 'on ply 4 by White.', false);
    }
    const played = play(undefined, 'e4 d5 exd5 Qxd5', voice);
    const subject = voice === 'b' ? 'My' : 'Your';
    expect(played, subject + ' queen recaptured on d5 at ply 4.', true);
    expect(played, subject + ' queen recaptured on d5 at ply 3.', false);
    expect(played, subject + ' queen recaptured on d5 after ply 3 by White.', true);
    expect(played, subject + ' queen recaptured on d5 after ply 3 as White.', false);
    expect(played, subject + ' queen recaptured on d5 after ply 4.', false);
  }
});

test('review move enumeration belongs to one review and one exact position', t => {
  const moves = Chess.prototype.moves;
  const calls = [];
  t.mock.method(Chess.prototype, 'moves', function (options) {
    if (options?.verbose) calls.push(this.fen());
    return moves.call(this, options);
  });
  const base = '4k3/8/8/3pP3/8/8/8/4K2R w K d6 0 2';
  const ctx = { review: true, voss: 'w', fens: [base] };
  const verify = sentenceVerifier(ctx);
  for (const fen of [base, base.replace('d6', '-'), base.replace(' K ', ' - ')]) {
    const here = { ...ctx, fens: [fen] };
    assert.equal(verify('I can play exd6.', here).ok, fen.includes('d6'));
    assert.equal(verify('I can play O-O.', here).ok, fen.includes(' K '));
  }
  assert.equal(calls.filter(f => f === base).length, 1);
  sentenceVerifier(ctx)('A new review.');
  assert.equal(calls.filter(f => f === base).length, 2);
});

test('live commentary may supply the position only when the sentence arrives', () => {
  const verify = sentenceVerifier();
  assert.ok(verify('I played e4.', play(undefined, 'e4')).ok);
});

test('a predicted capture and its continuation have separate evidence', () => {
  const ctx = play('4k3/8/8/8/4r3/8/4Q3/6K1 w - - 0 1', 'Qxe4+', 'b');
  ctx.history.at(-1).worries = ['Qxe4'];
  const fact = 'Qxe4+, the check I predicted';
  for (const start of [fact, 'Exactly the check I predicted']) {
    for (const tail of ['your queen took my rook on e4', 'your knight took my rook', 'my queen took your rook', 'your queen took my rook on e5']) {
      const line = start + ', but ' + tail + '.';
      const v = scrubText(line, ctx);
      assert.equal(v.text, fact + (tail.endsWith('e4') ? ', but ' + tail : '') + '.');
      assert.equal(v.checks.filter(c => c.ok && c.token === tail).length, Number(tail.endsWith('e4')));
    }
  }
  for (const join of [', yet ', '; however, ', ', although ', ' but ']) {
    const right = fact + join + 'your queen took my rook.';
    const wrong = fact + join + 'your knight took my rook.';
    assert.equal(scrubText(right, ctx).text, right);
    assert.equal(scrubText(wrong, ctx).text, fact + '.');
    const review = { summary: wrong, strengths: [{ refs: [{ ply: 1 }], text: right }] };
    checkReview(review, { ...ctx, review: true });
    assert.equal(review.summary, fact + '.');
    assert.equal(review.strengths[0].text, right);
  }
  assert.equal(scrubText('That was the check I never predicted.', ctx).text, '');
});

test('a shortened review keeps only recorded leaders and a proved linked defense', () => {
  const ctx = graded(play(undefined, 'e4 e5 Qh5 Nc6 Bc4 g6', 'w'));
  ctx.review = true;
  const h = ctx.history.at(-1);
  Object.assign(h, { threat: 'Qxf7#', tags: [...h.tags, { tag: 'parried_threat' }] });
  for (const ply of [2, 4]) {
    const m = ctx.history[ply - 1];
    ctx.engine.positions.push({ fen: m.fenBefore, played: m.san, top: ply === 2 ? ['c5', m.san] : [m.san] });
  }
  const review = { summary: 'You fought back with 1...e5, 2...Nc6 and the only move 3...g6.',
    strengths: [{ refs: [{ ply: 4 }, { ply: 6 }],
      text: 'You answered my threats, including the only move 3...g6. This is a pattern in our games.' }] };
  const missing = structuredClone(review);
  checkReview(review, ctx);
  assert.equal(review.summary, "2...Nc6 and 3...g6 were the engine's first choices.");
  assert.equal(review.strengths[0].text, '3...g6 parried my threat of Qxf7#.');
  const saved = structuredClone(review);
  checkReview(saved, ctx);
  assert.deepEqual(saved, review);
  const orphan = { strengths: [{ refs: [{ ply: 4 }, { ply: 6 }], text: 'This is a pattern in our games.' }] };
  const wrong = structuredClone(orphan);
  wrong.strengths[0].refs[0].label = '1...e5';
  checkReview(orphan, ctx);
  checkReview(wrong, ctx);
  assert.equal(orphan.strengths[0].text, review.summary);
  assert.equal(wrong.strengths[0].text, '');
  delete h.threat;
  ctx.engine.positions.pop();
  checkReview(missing, ctx);
  assert.equal(missing.summary, "3...g6 was the engine's top choice.");
  assert.equal(missing.strengths[0].text, missing.summary);
});

test('standalone historical captures keep one witness and guards require a clear line', () => {
  const ctx = play(undefined, 'e4 d5 exd5 Qxd5 Nc3', 'w');
  const claim = 'Your queen took my pawn on d5.';
  const review = { summary: claim, keyMoments: [
    { ply: 4, comment: 'Your queen guards d4.' },
    { ply: 4, comment: 'Your queen guards e3.' },
  ] };
  checkReview(review, { ...ctx, review: true });
  assert.equal(review.summary, claim);
  assert.deepEqual(review.keyMoments.map(m => m.comment), ['Your queen guards d4.', '']);
  const result = scrubText(claim, { ...ctx, review: true });
  assert.equal(result.text, claim);
  assert.equal(result.checks.filter(c => c.ok && c.token.includes('took')).length, 1);
  assert.equal(scrubText(claim.replace('pawn', 'rook'), { ...ctx, review: true }).text, '');
});

test('praise before a rank never proves the outcome or a move consequence', () => {
  for (const [fen, san, voice, guarded, legal] of [
    ['6k1/8/8/8/3n4/8/1B6/3Q2K1 w - - 0 1', 'Bxd4', 'b', 'e5', 'f7'],
    ['3q2k1/1b6/8/3N4/8/8/8/6K1 b - - 0 1', 'Bxd5', 'w', 'e4', 'f2'],
  ]) {
    const ctx = graded(play(fen, san, voice));
    const turn = ctx.history.at(-1);
    for (const [intro, subject, join] of [
      ['Nice, ', san, ', and '], ['Fine, ', 'that', ' so '],
      ['Well played, ', turn.label, '; '], ['Good, ', turn.label, ', but '],
      ['', 'This', ' — '],
    ]) {
      const start = intro + subject + ' was ';
      const rank = start + "the engine's top choice";
      for (const source of [rank, start + 'the only move']) {
        const line = source + join;
        assert.equal(scrubText(line + 'it secured the win.', ctx).text, rank + '.');
        assert.equal(scrubText(line + 'the position is equal.', ctx).text, rank + '.');
        const fact = 'your bishop guards ' + guarded;
        assert.equal(scrubText(line + fact + ', so it was a draw.', ctx).text, rank + join + fact + '.');
        const ok = scrubText(line + fact + '.', ctx);
        assert.equal(ok.text, rank + join + fact + '.', JSON.stringify(ok));
        assert.ok(ok.checks.some(c => c.ok && c.token === fact));
        assert.equal(scrubText(line + 'your bishop guards a3.', ctx).text, '');
        const entry = 'my king can move to ' + legal + '.';
        assert.equal(scrubText(line + entry, ctx).text, rank + join + entry);
        assert.equal(scrubText(line + 'my king cannot move to ' + legal + '.', ctx).text, '');
        assert.equal(scrubText(line + 'it led to a draw.', ctx).text, rank + '.');
      }
    }
    const rated = san + " was the engine's top choice";
    const effort = rated + ', and you kept fighting.';
    assert.equal(scrubText(effort, ctx).text, effort);
    assert.equal(scrubText(rated + ', and it kept you level.', ctx).text, rated + '.');
    const dated = 'Nice, ' + turn.label + " was the engine’s top choice";
    const claim = dated + ', and it forced a draw.';
    const review = { summary: claim, keyMoments: [turn.ply, turn.ply + 1].map(ply => ({ ply, comment: claim })) };
    checkReview(review, { ...ctx, review: true });
    assert.equal(review.summary, dated + '.');
    assert.deepEqual(review.keyMoments.map(m => m.comment), [dated + '.', '']);
  }
});

test('ranked position assessments need the played score in the right perspective', () => {
  for (const [fen, san, voice] of [
    ['6k1/8/8/8/3n4/8/1B6/3Q2K1 w - - 0 1', 'Bxd4', 'b'],
    ['3q2k1/1b6/8/3N4/8/8/8/6K1 b - - 0 1', 'Bxd5', 'w'],
  ]) {
    const ctx = graded(play(fen, san, voice)), h = ctx.history[0];
    const rank = h.label + " was the engine's top choice";
    for (const cp of [-410, -20, 220]) {
      h.bestCpHuman = h.playedCpHuman = cp;
      for (const state of ['level', 'even', 'balanced', 'close', 'your advantage', 'you ahead', 'me ahead']) {
        const clause = 'it kept ' + (state.includes(' ') ? '' : 'the game ') + state;
        const supported = state === 'me ahead' ? cp < -50 : state.includes(' ') ? cp > 50 : Math.abs(cp) <= 50;
        const v = scrubText(rank + ', and ' + clause + '.', ctx);
        assert.equal(v.text, rank + (supported ? ', and ' + clause : '') + '.');
        assert.equal(v.checks.some(c => c.token === clause && c.ok), supported);
      }
      const raw = h.label + ' was the only move, and it kept the position balanced.';
      assert.equal(scrubText(raw, ctx).text, rank + (Math.abs(cp) <= 50 ? ', and it kept the position balanced.' : '.'));
      const effort = rank + ', and you kept fighting.';
      assert.equal(scrubText(effort, ctx).text, effort);
    }
    h.playedCpHuman = undefined;
    assert.equal(scrubText(rank + ', and it kept you ahead.', ctx).text, rank + '.');
  }
});

test('a gain after a rank needs the nominated capture and price, even without “free”', () => {
  for (const voice of ['w', 'b']) {
    for (const [score, paid, played] of [
      ['d4 c5 Qd3 Nc6 Qa3 cxd4', false, true],
      ['e4 c5 Nf3 Nc6 d4 cxd4', true, true],
      ['d4 c5 Qd3 Nc6 Qa3 g6', false, false],
    ]) {
      const ctx = graded(play(new Chess().fen(), score, voice));
      ctx.engine.positions[0].top = ['cxd4'];
      const rank = "3...cxd4 was the engine's top choice";
      const player = voice === 'b' ? 'me' : 'you';
      for (const [clause, supported] of [
        ['it won a pawn', played && !paid], ['it won a rook', false],
        ['it won a pawn on d4', played && !paid], ['it won a pawn on e4', false],
        ['it won a pawn for ' + player, played && !paid],
        ['it won a pawn for ' + (player === 'me' ? 'you' : 'me'), false],
        ['it would win a pawn', !paid], ['it would win a free pawn', !paid],
        ['it won the game by taking a rook', false], ['it won the game and a pawn', false],
      ]) {
        const text = rank + ', and ' + clause + '.';
        const result = scrubText(text, ctx);
        assert.equal(result.text, supported ? text : rank + '.', JSON.stringify(result));
        assert.equal(result.checks.some(c => c.ok && c.kind === 'free material'), supported);
        const review = { summary: text, keyMoments: [6, 4].map(ply => ({ ply, comment: text })) };
        checkReview(review, { ...ctx, review: true });
        assert.equal(review.summary, result.text);
        assert.deepEqual(review.keyMoments.map(m => m.comment), [result.text, '']);
      }
      for (const end of [' and the game', ', so it guaranteed a draw', ' and it won the game']) {
        const text = rank + ', and it won a pawn' + end + '.';
        assert.equal(scrubText(text, ctx).text, rank + (played && !paid ? ', and it won a pawn.' : '.'));
      }
    }
  }
});

test('an unpunctuated result adds no proof to a guard or a quiet move', () => {
  const ctx = graded(play(new Chess().fen(), 'Nf3', 'b'));
  const rank = "Nf3 was the engine's top choice";
  for (const lead of [rank, 'Nf3 was the only move']) {
    for (const result of ['it forced equality', 'it won a knight', 'it won the game despite the rook']) {
      const fact = ', and your knight guards d4';
      assert.equal(scrubText(lead + fact + ' and ' + result + '.', ctx).text, rank + fact + '.');
      assert.equal(scrubText(lead + ', and ' + result + '.', ctx).text, rank + '.', lead + ' ' + result);
    }
  }
});

test('a dated nomination after only move stays distinct from a joined outcome', () => {
  const ctx = graded(play(undefined, 'd4 Nf6', 'w'));
  const h = ctx.history.at(-1);
  h.playedCpHuman = h.bestCpHuman = 35;
  h.onlyMoveGap = 0.5;
  const draft = 'You found the only move 1...Nf6.';
  assert.equal(scrubText(draft, ctx).text, draft);
  assert.equal(scrubText(draft.replace('Nf6', 'Nc6'), ctx).text, '');
});

test('effort does not prove a position, result, threat or trade', () => {
  for (const [fen, san, voice, human, opponent] of [
    ['6k1/8/8/8/3n4/8/1B6/3Q2K1 w - - 0 1', 'Bxd4', 'b', 'White', 'Black'],
    ['3q2k1/1b6/8/3N4/8/8/8/6K1 b - - 0 1', 'Bxd5', 'w', 'Black', 'White'],
  ]) {
    const ctx = graded(play(fen, san, voice)), h = ctx.history[0];
    const rank = h.label + " was the engine's top choice";
    for (const cp of [-300, -299, -150, 0, 149, 150]) {
      h.bestCpHuman = h.playedCpHuman = cp;
      for (const [actor, modifier, ok] of [
        ['you', 'in a lost position', cp <= -300],
        ['you', 'in a winning position', cp >= 150],
        ['you', 'in an even position', cp === 0],
        ['you', 'in a position where I was winning', cp <= -150],
        ['you', 'in a position where you were winning', cp >= 150],
        ['you', 'in a position where ' + human + ' was winning', cp >= 150],
        ['you', 'in a position where ' + opponent + ' was winning', cp <= -150],
        ['I', 'in a losing position', cp >= 150],
        ['we', 'in a winning position', false],
      ]) {
        const prefix = rank + ', and ' + actor + ' kept defending';
        const sentence = prefix + ' ' + modifier + '.';
        const v = scrubText(sentence, ctx);
        assert.equal(v.text, ok ? sentence : prefix + '.', JSON.stringify(v));
        if (ok) assert.deepEqual(v.checks.find(c => c.token === modifier && c.ok)?.span,
          [prefix.length + 1, sentence.length - 1]);
      }
    }
    const base = rank + ', and you kept fighting';
    for (const adjunct of ['in a game you won', 'through a rook trade', 'against forced mate',
      'in a position where I was not winning', 'in a winning position after taking my queen']) {
      assert.equal(scrubText(base + ' ' + adjunct + '.', ctx).text, base + '.');
    }
    for (const effort of ['under pressure', 'in a position many players would have abandoned']) {
      const line = base + ' ' + effort + '.';
      assert.equal(scrubText(line, ctx).text, line);
    }
    const line = base + ' in a winning position.';
    const raw = san + ' was the only move, and you kept fighting in a lost position.';
    assert.equal(scrubText(raw, ctx).text, san + " was the engine's top choice, and you kept fighting.");
    ctx.engine.evalVoss = 500;
    assert.equal(scrubText(line.replace('in a winning position', 'in a position where you are winning'), ctx).text,
      base + ' in a position where you are winning.');
    assert.equal(scrubText(line.replace(h.label, '2.' + san), ctx).text, '');
    const review = { summary: line, keyMoments: [h.ply, h.ply + 1].map(ply => ({ ply, comment: line })) };
    checkReview(review, { ...ctx, review: true });
    assert.deepEqual(review.keyMoments.map(m => m.comment), [line, '']);
  }
});

test('repeated parries need two separate stopped ideas by the named player before the cutoff', () => {
  for (const [turn, line, voice, rank] of [
    ['w', 'Rb1 Kd7 Rg1', 'b', '1'], ['b', 'Rb8 Kd2 Rg8', 'w', '8'],
  ]) {
    const ctx = graded(play('r3k2r/8/8/8/8/8/8/R3K2R ' + turn + ' - - 0 1', line, voice));
    const [first, , last] = ctx.history;
    const tag = { tag: 'parried_threat' };
    first.tags = [tag, tag];
    first.threat = 'Rxa' + rank + '+';
    last.tags.push(tag);
    last.threat = 'Rxh' + rank + '+';
    const lead = last.label + " was the engine's top choice";
    const event = 'you kept parrying threats';
    const text = lead + ', and ' + event + '.';
    const v = scrubText(text, ctx);
    assert.equal(v.text, text, JSON.stringify(v));
    const proof = v.checks.find(c => c.token === event);
    assert.deepEqual(proof.span, [text.indexOf(event), text.length - 1]);
    assert.ok(proof.via.includes(first.label) && proof.via.includes(last.label));
    assert.equal(scrubText(text.replace('you', 'I'), ctx).text, lead + '.');
    assert.equal(scrubText(text.slice(0, -1) + ' with your bishop.', ctx).text, text);
    assert.equal(scrubText(text.slice(0, -1) + ' in a winning position.', ctx).text, text);
    const losing = text.slice(0, -1) + ' in a lost position.';
    assert.equal(scrubText(losing, ctx).text, losing);

    const early = first.label + " was the engine's top choice";
    first.bestCpHuman = first.playedCpHuman = -300;
    ctx.engine.positions.push({ fen: first.fenBefore, top: [first.san], played: first.san });
    const review = { summary: early + ', and ' + event + '.', keyMoments: [first, last].map(h => ({ ply: h.ply, comment: text })) };
    checkReview(review, { ...ctx, review: true });
    assert.equal(review.summary, early + '.');
    assert.deepEqual(review.keyMoments.map(m => m.comment), ['', text]);

    // The capture on h remains legal after the first move, regardless
    // of its two tags. Only the second move actually stops it.
    first.threat = last.threat;
    assert.equal(scrubText(text, ctx).text, lead + '.');
    first.threat = 'Rxa' + rank + '+';
    first.tags = [];
    assert.equal(scrubText(text, ctx).text, lead + '.');
    first.tags = [tag];
    first.fenAfter = last.fenAfter;
    assert.equal(scrubText(text, ctx).text, lead + '.');
  }
});

test('opening rank survives unsupported repeated defenses by either side', () => {
  for (const voice of ['w', 'b']) {
    const ctx = graded(play(new Chess().fen(), 'd4', voice));
    const rank = "1.d4 was the engine's top choice.";
    for (const actor of ['I', 'you', 'White', 'Black']) {
      const event = actor + ' kept parrying threats';
      for (const extra of ['', ' on the queenside', ' in a lost position']) {
        const claim = event + extra + '.';
        assert.equal(scrubText(rank.slice(0, -1) + ', and ' + claim, ctx).text, rank);
        assert.equal(scrubText(claim, ctx).text, '');
      }
    }
  }
});

test('a checking capture that becomes a noncapture can still give the same check or mate', () => {
  for (const [fen, suffix] of [
    ['8/k7/8/8/3n4/1P6/2P5/K7 w - - 0 1', '+'],
    ['8/k7/8/8/3n4/1P6/NPP5/KR6 w - - 0 1', '#'],
  ]) {
    const ctx = play(fen, 'c4 Ka8 b4', 'b');
    for (const [turn, target] of [[ctx.history[0], 'c2'], [ctx.history[2], 'b3']]) {
      turn.tags = [{ tag: 'parried_threat' }];
      turn.threat = 'Nx' + target + suffix;
      const before = new Chess(turn.fenBefore.replace(' w ', ' b '));
      assert.equal(before.move(turn.threat).san, turn.threat);
      assert.equal(new Chess(turn.fenAfter).move('N' + target).san, 'N' + target + suffix);
    }
    const text = 'You kept parrying threats.';
    const v = scrubText(text, ctx);
    assert.equal(v.text, '');
    assert.ok(v.checks.some(c => !c.ok && c.token === text.slice(0, -1)));
    const review = { summary: text, headline: text, keyMoments: [{ ply: 3, comment: text }] };
    checkReview(review, { ...ctx, review: true });
    assert.deepEqual([review.summary, review.headline, review.keyMoments[0].comment], ['', '', '']);
  }
});

test('sidestepping check must also answer the capture', () => {
  for (const [escape, answered] of [['Kc2', false], ['Kb2', true]]) {
    const ctx = play('r3k2r/8/8/8/8/8/8/R1K4R w - - 0 1', 'Rh2 Kd7 ' + escape, 'b');
    const [first, , last] = ctx.history;
    first.tags = last.tags = [{ tag: 'parried_threat' }];
    first.threat = 'Rxh1+';
    last.threat = 'Rxa1+';
    const board = new Chess(last.fenAfter);
    assert.equal(board.move('Rxa1').san, 'Rxa1');
    assert.equal(board.moves().includes('Kxa1'), answered);
    expect(ctx, 'You kept parrying threats.', answered);
  }
});

test('a separate defense keeps its own proof and the adjacent rank date', () => {
  const ctx = graded(play('r3k2r/8/8/8/8/8/8/R3K2R w - - 0 1', 'Rb1 Kd7 Rg1', 'b'));
  const [first, , last] = ctx.history;
  first.tags = last.tags = [{ tag: 'parried_threat' }];
  first.threat = 'Rxa1+';
  last.threat = 'Rxh1+';
  ctx.review = true;
  ctx.past = { callbacks: { games: [], habits: [] } };
  ctx.engine.positions.push({ fen: first.fenBefore, top: [first.san], played: first.san });
  const early = first.label + " was the engine's top choice.";
  const rank = last.label + " was the engine's top choice.";
  const event = 'You kept parrying threats';
  for (const ending of [' under pressure', ' in a lost position', ' in a position many players might have abandoned',
    ' in a winning position', ' last game', '']) {
    const text = rank + ' ' + event + ending + '.';
    const expected = ending === ' last game' ? rank : rank + ' ' + event + (ending.includes('winning') ? '' : ending) + '.';
    const review = { summary: text, headline: text, keyMoments: [{ ply: last.ply, comment: text }],
      strengths: [{ refs: [{ ply: last.ply }], text }] };
    checkReview(review, ctx);
    for (const s of [review.summary, review.headline, review.keyMoments[0].comment, review.strengths[0].text]) {
      assert.equal(s, expected);
    }
    const v = scrubText(text, ctx);
    assert.equal(v.text, expected);
    if (expected !== rank) {
      const c = v.checks.find(c => c.ok && c.token === event);
      assert.equal(c.ply, last.ply);
      assert.deepEqual(c.span, [0, event.length]);
      assert.equal(c.shownIndex, 1);
    }
  }
  const line = event + ' in a lost position.';
  assert.equal(scrubText(early + ' ' + line, ctx).text, early);
  assert.equal(scrubText(rank + ' I kept parrying threats.', ctx).text, rank);
  const review = { summary: early + ' ' + event + '.', keyMoments: [{ ply: 1, comment: line }],
    strengths: [{ refs: [{ ply: 1 }, { ply: 2 }], text: line }, { refs: [{ ply: 3 }], text: line }] };
  checkReview(review, ctx);
  assert.deepEqual([review.summary, review.keyMoments[0].comment, ...review.strengths.map(s => s.text)], [early, '', '', line]);
});

test('adjacent defense receipts use the verified rank ply in either seat', () => {
  for (const [color, line, voice, row] of [
    ['w', 'Rb1 Kd7 Rg1', 'b', '1'], ['b', 'Rb8 Kd2 Rg8', 'w', '8'],
  ]) {
    const ctx = graded(play('r3k2r/8/8/8/8/8/8/R3K2R ' + color + ' - - 0 1', line, voice));
    ctx.review = true;
    const [first, , last] = ctx.history;
    first.tags = last.tags = [{ tag: 'parried_threat' }];
    first.threat = 'Rxa' + row + '+';
    last.threat = 'Rxh' + row + '+';
    first.bestCpHuman = first.playedCpHuman = 0;
    ctx.engine.positions.push({ fen: first.fenBefore, top: [first.san], played: first.san });
    const claim = 'You kept parrying threats in a lost position.';
    for (const description of ["engine's first choice", "engine's top choice", "computer's top choice", 'first choice', 'best move']) {
      for (const move of [first, last]) {
        const lead = move.label + ' was the ' + description + '.';
        const text = lead + ' ' + claim;
        const visible = move === last ? text : lead;
        const joined = lead.slice(0, -1) + ', and you kept parrying threats in a lost position.';
        assert.equal(scrubText(joined, ctx).text, move === last ? joined : lead);
        const v = scrubText(text, ctx);
        assert.equal(v.text, visible);
        assert.deepEqual(v.checks.filter(c => c.ok && c.shownIndex === 1).map(c => c.ply), move === last ? [3, 3] : []);
        const review = { headline: text, summary: text, keyMoments: [{ ply: move.ply, comment: text }] };
        checkReview(review, ctx);
        assert.deepEqual([review.headline, review.summary, review.keyMoments[0].comment], [visible, visible, visible]);
      }
    }
    assert.equal(scrubText(claim, ctx).text, claim);
    const conflict = '99.' + first.san + " was the engine's first choice. " + claim;
    assert.ok(!scrubText(conflict, ctx).text.includes('parrying'));
  }
});

test('a saved moment cannot display a defense on another turn or board', () => {
  const ctx = graded(play('r3k2r/8/8/8/8/8/8/R3K2R b - - 0 12', 'Rb8 Kd2 Rg8', 'w'));
  ctx.review = true;
  const [first, , last] = ctx.history;
  first.tags = last.tags = [{ tag: 'parried_threat' }];
  first.threat = 'Rxa8+';
  last.threat = 'Rxh8+';
  const comment = 'You kept parrying threats in a lost position.';
  const correct = { ply: last.ply, label: last.label, fenBefore: last.fenBefore };
  const refs = [correct, { ...correct, label: first.label }, { ...correct, fenBefore: first.fenBefore },
    { ply: first.ply, label: first.label }, { ply: last.ply }];
  const review = { keyMoments: refs.map(ref => ({ ...ref, comment })),
    strengths: refs.map(ref => ({ refs: [ref], text: comment })) };
  for (let i = 0; i < 2; i++) {
    checkReview(review, ctx);
    const expected = [comment, '', '', '', comment];
    assert.deepEqual(review.keyMoments.map(m => m.comment), expected);
    assert.deepEqual(review.strengths.map(s => s.text), expected);
    for (const item of review.keyMoments.filter(m => m.comment)) assert.equal(item.label, last.label);
  }
});

test('hidden non-rank cuts preserve the visible rank date but cannot bridge a disputed rank', () => {
  const ctx = graded(play('r3k2r/8/8/8/8/8/8/R3K2R w - - 0 1', 'Rb1 Kd7 Rg1', 'b'));
  ctx.review = true;
  const [first, , last] = ctx.history;
  first.tags = last.tags = [{ tag: 'parried_threat' }];
  first.threat = 'Rxa1+';
  last.threat = 'Rxh1+';
  first.bestCpHuman = first.playedCpHuman = 0;
  ctx.engine.positions.push({ fen: first.fenBefore, top: [first.san], played: first.san });
  const claim = 'You kept parrying threats in a lost position.';
  const wrong = 'I played 1...Kf7.';
  const disputed = "1.Rc1 was the engine's first choice.";
  for (const move of [first, last]) {
    const lead = move.label + " was the engine's first choice.";
    for (const hidden of [[], [wrong], [wrong, 'You played 2.Rf1.'], [disputed, wrong]]) {
      const text = [lead, ...hidden, claim].join(' ');
      const expected = move === last && !hidden.includes(disputed) ? lead + ' ' + claim : lead;
      const v = scrubText(text, ctx);
      assert.equal(v.text, expected, text);
      assert.deepEqual(v.checks.filter(c => c.ok && c.shownIndex === 1).map(c => c.ply),
        expected === lead ? [] : [3, 3]);
      const review = { headline: text, summary: text, keyMoments: [{ ply: move.ply, comment: text }],
        strengths: [{ refs: [{ ply: move.ply }], text }] };
      checkReview(review, ctx);
      for (const field of [review.headline, review.summary, review.keyMoments[0].comment, review.strengths[0].text]) {
        assert.equal(field, expected, text);
      }
      // Simulate a saved line that checked the continuation on the last
      // board. Only its receipts still record the cuts between shown rows.
      const prefix = scrubText([lead, ...hidden].join(' '), ctx);
      const tail = scrubText(claim, ctx);
      const verification = { ...prefix, checks: [...prefix.checks, ...tail.checks.map(c => ({ ...c, shownIndex: 1 }))] };
      const old = { text: lead + ' ' + claim, verification };
      const replay = reverifyLine(old, ctx) ?? old;
      assert.equal(replay.text, expected, text);
      const rec = { aiColor: ctx.voss, humanColor: 'w', moves: ctx.history, decisions: [],
        humanMoves: [first, last].map(m => ({ ...m, bestSan: m.san, aiThreatBefore: { san: m.threat } })),
        review: { spoken: old.text }, transcript: [{ kind: 'review', speaker: 'ai', ply: 3, ...old }] };
      reverifyRecord(rec);
      assert.equal(rec.transcript[0].text, expected);
      assert.equal(rec.review.spoken, expected);
      assert.equal(reverifyRecord(rec), 0);
      assert.ok(!replay.verification.checks.some(c => c.ok && c.shownIndex === 1 && expected === lead));
    }
    const changed = lead + ' I played 1...Kd7. Well played.';
    assert.equal(scrubText(changed + ' ' + claim, ctx).text, changed);
    const review = { summary: changed + ' ' + claim };
    checkReview(review, ctx);
    assert.equal(review.summary, changed);
  }
});

test('defense dates survive neutral speech and corroboration but not a new subject', () => {
  for (const [color, line, voss, row] of [
    ['w', 'Rb1 Kd7 Rg1', 'b', '1'], ['b', 'Rb8 Kd2 Rg8', 'w', '8'],
  ]) {
    const ctx = graded(play('r3k2r/8/8/8/8/8/8/R3K2R ' + color + ' - - 0 1', line, voss));
    ctx.review = true;
    const [first, reply, last] = ctx.history;
    first.tags = last.tags = [{ tag: 'parried_threat' }];
    first.threat = 'Rxa' + row + '+';
    last.threat = 'Rxh' + row + '+';
    first.bestCpHuman = first.playedCpHuman = 0;
    ctx.engine.positions.push({ fen: first.fenBefore, top: [first.san], played: first.san });
    const rank = h => h.label + " was the engine's first choice.";
    const claim = 'You kept parrying threats in a lost position.';
    const lead = rank(last);
    const early = rank(first);
    const dispute = first.label.replace('Rb', 'Rc') + " was the engine's first choice.";
    const cut = 'You played ' + first.label.replace('Rb', 'Rc') + '.';
    function fields(text, links) {
      const review = { headline: text, summary: text, keyMoments: [{ ply: links[0].ply, comment: text }],
        strengths: [{ refs: links, text }] };
      checkReview(review, ctx);
      return [review.headline, review.summary, review.keyMoments[0].comment, review.strengths[0].text];
    }
    for (const aside of ['Nice work.', 'You kept fighting.', 'You played ' + last.label + '.', 'Good. I agree.']) {
      const raw = [lead, aside, claim].join(' ');
      const v = scrubText(raw, ctx);
      assert.equal(v.text, raw);
      assert.deepEqual(v.checks.filter(c => c.ok && c.kind === 'consequence' && claim.includes(c.token)).map(c => c.ply), [3, 3]);
      assert.deepEqual(fields(raw, [last]), Array(4).fill(raw));
      assert.deepEqual(fields(aside + ' ' + claim, [last]).slice(2), Array(2).fill(aside + ' ' + claim));
      assert.ok(!fields(raw, [first])[2].includes('parrying'));
      assert.equal(fields(raw, [last, first])[3], raw);
      assert.ok(!fields(raw, [last, reply])[3].includes('parrying'));
      assert.ok(!fields(raw, [last, { ...first, label: reply.label }])[3].includes('parrying'));
      const inverse = raw.replace('lost', 'winning');
      assert.equal(scrubText(inverse, ctx).text, raw.replace(' in a lost position', ''));
    }
    const played = 'You played ' + first.label + '. Nice work. ';
    assert.equal(scrubText(played + claim, ctx).text, played.trim());
    for (const prefix of [[early, 'Good.'], [lead, 'I played ' + reply.label + '.', 'Good.'],
      [lead, 'You played ' + first.label + '.'], [lead, 'I kept fighting.'], [lead, 'That was on ply 1.'],
      [lead, dispute, 'Nice work.', cut], [lead, cut, dispute, 'Good.']]) {
      const raw = [...prefix, claim].join(' ');
      assert.ok(!scrubText(raw, ctx).text.includes('parrying'), raw);
      assert.ok(fields(raw, [last]).every(s => !s.includes('parrying')), raw);
    }
    const restored = [early, dispute, 'Good.', lead, 'Nice work.', cut, claim].join(' ');
    assert.ok(scrubText(restored, ctx).text.endsWith(claim));
  }
});

test('defense dates distinguish player ordinals, board numbers and local plies', () => {
  for (const [color, line, voss, row, start] of [
    ['w', 'Rb1 Kd7 Rg1', 'b', '1', 1], ['b', 'Rb8 Kd2 Rg8', 'w', '8', 7],
  ]) {
    const ctx = graded(play('r3k2r/8/8/8/8/8/8/R3K2R ' + color + ' - - 0 ' + start, line, voss));
    ctx.review = true;
    const [first, reply, last] = ctx.history;
    first.tags = last.tags = [{ tag: 'parried_threat' }];
    first.threat = 'Rxa' + row + '+';
    last.threat = 'Rxh' + row + '+';
    const lead = last.label + " was the engine's first choice.";
    const tail = 'You kept parrying threats in a lost position.';
    const who = color === 'w' ? 'White' : 'Black';
    const them = color === 'w' ? 'Black' : 'White';
    for (const [same, dates] of [
      [true, ['your second move', 'your 2nd move', who + '’s second move',
        'move ' + (start + 1), 'move ' + (start + 1) + ' by you', 'the third ply']],
      [false, ['your first move', 'your 1st move', 'my second move', them + "'s second move",
        'the first ply', 'move ' + start, 'move ' + (start + 1) + ' by me',
        'your second move and your first move', 'the opening', 'the very beginning of the game']],
    ]) {
      for (const date of dates) {
        const aside = 'Well played. Back to ' + date + '.';
        const text = [lead, aside, tail].join(' ');
        const v = scrubText(text, ctx);
        assert.ok(v.text.startsWith(lead), date);
        assert.equal(v.text.includes(tail), same, text);
        assert.deepEqual(v.checks.filter(c => c.ok && c.kind === 'consequence' && tail.includes(c.token))
          .map(c => c.ply), same ? [3, 3] : [], date);
        const review = { summary: text, keyMoments: [{ ply: 3, comment: aside + ' ' + tail }],
          strengths: [[first, last], [reply, last]].map(refs => ({ refs, text })) };
        checkReview(review, ctx);
        for (const s of [review.summary, review.keyMoments[0].comment, review.strengths[0].text]) {
          assert.equal(s.includes(tail), same, s);
        }
        assert.ok(!review.strengths[1].text.includes(tail));
      }
    }
    assert.ok(!scrubText(lead + ' Before your second move. ' + tail, ctx).text.includes(tail));
    assert.ok(!scrubText('After your first move. ' + tail, ctx).text.includes(tail));
    assert.ok(scrubText('After your first move. ' + lead + ' ' + tail, ctx).text.endsWith(tail));
  }
});

test('before a move stops at its starting board even when the played score flips', () => {
  for (const [color, line, voss, row, start] of [
    ['w', 'Rb1 Kd7 Rg1 Kc6 Rf1', 'b', '1', 1], ['b', 'Rb8 Kd2 Rg8 Kc3 Rf8', 'w', '8', 7],
  ]) {
    const ctx = graded(play('r3k2r/8/8/8/8/8/8/R3K2R ' + color + ' - - 0 ' + start, line, voss));
    ctx.review = true;
    const [first, , second, , last] = ctx.history;
    first.tags = second.tags = [{ tag: 'parried_threat' }];
    first.threat = 'Rxa' + row + '+';
    second.threat = 'Rxh' + row + '+';
    last.bestCpHuman = 400;
    const bare = 'You kept parrying threats.';
    const tail = 'You kept parrying threats in a lost position.';
    const who = color === 'w' ? 'White' : 'Black';
    for (const date of ['your third move', 'your 3rd move', 'move ' + (start + 2) + ' by you',
      'ply five', last.label]) {
      for (const prefix of ['Before', 'Before you made', 'Before you played', 'Before playing',
        'Prior to', 'Prior to playing', 'At the start of', 'After', 'After playing', 'After you made',
        'After ' + who + ' played', 'Back to the end of', 'At the end of']) {
        const before = /Before|Prior|start/.test(prefix);
        const text = prefix + ' ' + date + '. ' + tail;
        const out = scrubText(text, ctx);
        assert.ok(out.text.endsWith(before ? bare : tail), text + ' => ' + out.text);
        assert.deepEqual(out.checks.filter(c => c.ok && tail.includes(c.token)).map(c => c.ply),
          before ? [4] : [5, 5], text);
        const review = { keyMoments: [{ ply: 5, comment: text }], strengths: [{ refs: [first, last], text }] };
        checkReview(review, ctx);
        for (const s of [review.keyMoments[0].comment, review.strengths[0].text]) {
          assert.ok(s.endsWith(before ? bare : tail), text + ' => ' + s);
        }
      }
    }
    const rank = last.label + " was the engine's first choice. ";
    for (const phrase of ['Before you made your second move', 'Before I made your third move',
      'Back to the endgame', 'Before or after your third move', 'Back to the end of your first move']) {
      assert.ok(!scrubText(rank + phrase + '. ' + tail, ctx).text.includes('parrying'), phrase);
    }
    for (const request of ['Consider the board one ply before.', 'Look at the position immediately before.',
      'Go back to the board a half-move before.', 'Look at the board one ply earlier.', 'As before, consider the position 1 ply before.']) {
      const text = 'You played ' + last.label + '. ' + request + ' ' + tail;
      const out = scrubText(text, ctx);
      assert.ok(out.text.endsWith(bare), out.text);
      assert.deepEqual(out.checks.filter(c => c.ok && tail.includes(c.token)).map(c => c.ply), [4]);
      const review = { summary: text, keyMoments: [{ ply: 5, comment: request + ' ' + tail }] };
      checkReview(review, ctx);
      assert.equal(review.summary, out.text);
      assert.ok(review.keyMoments[0].comment.endsWith(bare));
      for (const lead of ['', 'After ' + second.label + '. ']) {
        assert.doesNotMatch(scrubText(lead + request + ' ' + tail, ctx).text, /parrying/);
      }
    }
    for (const offset of ['two plies before', 'one move before', 'a ply after', 'before or after']) {
      assert.doesNotMatch(scrubText(rank + 'Consider the board ' + offset + '. ' + tail, ctx).text, /parrying/);
    }
    assert.ok(scrubText(rank + 'Look at the position immediately after. ' + tail, ctx).text.endsWith(tail));
    const end = 'Back to the end of your third move. ';
    assert.equal(scrubText(rank + end + tail, ctx).text, rank + end + tail);
  }
});

test('restating an event preserves its requested board until a new time or rank', () => {
  for (const [color, line, voss, row, start] of [
    ['w', 'Rb1 Kd7 Rg1 Kc6 Rf1', 'b', '1', 1], ['b', 'Rb8 Kd2 Rg8 Kc3 Rf8', 'w', '8', 7],
  ]) {
    const ctx = graded(play('r3k2r/8/8/8/8/8/8/R3K2R ' + color + ' - - 0 ' + start, line, voss));
    ctx.review = true;
    const [first, reply, second, , last] = ctx.history;
    first.tags = second.tags = [{ tag: 'parried_threat' }];
    first.threat = 'Rxa' + row + '+';
    second.threat = 'Rxh' + row + '+';
    const bare = 'You kept parrying threats.';
    const tail = 'You kept parrying threats in a lost position.';
    const rank = last.label + " was the engine's first choice.";
    for (const [event, words, digits] of [[second, 'second', '2nd'], [last, 'third', '3rd']]) {
      const name = event.label, date = 'your ' + words + ' move', digit = 'your ' + digits + ' move';
      for (const reference of [date, date + ', ' + name, date + '. Specifically, ' + name,
        name + ' (' + date + ')', name + '. That is, ' + date, date + '. By ' + date + ' I mean ' + name,
        digit + '. Well played. I mean ' + date, date + '. To be precise, ' + digit,
        date + '. After ' + name + '. Before ' + name]) {
        const text = 'Before ' + reference + '. ' + tail;
        const v = scrubText(text, ctx);
        const supported = event === last;
        assert.equal(v.text.endsWith(bare), supported, text + ' => ' + v.text);
        assert.deepEqual(v.checks.filter(c => c.ok && tail.includes(c.token)).map(c => c.ply),
          supported ? [4] : [], text);
        const review = { summary: text, keyMoments: [{ ply: event.ply, comment: text }],
          strengths: [[first, event], [reply, event]].map(refs => ({ refs, text })) };
        checkReview(review, ctx);
        for (const s of [review.summary, review.keyMoments[0].comment, review.strengths[0].text]) {
          assert.equal(s.endsWith(bare), supported, s);
          assert.ok(!s.includes(tail));
        }
        assert.ok(!review.strengths[1].text.includes('parrying'));
      }
    }
    for (const change of ['After ' + last.label, 'After your third move, ' + last.label, rank]) {
      const v = scrubText('Before your third move. ' + change.replace(/\.$/, '') + '. ' + tail, ctx);
      assert.ok(v.text.endsWith(tail), change);
      assert.deepEqual(v.checks.filter(c => c.ok && tail.includes(c.token)).map(c => c.ply), [5, 5]);
    }
    for (const conflict of ['my third move', 'your first move', 'before and after your third move',
      'after your third move, before ' + last.label, 'before I played ' + last.label, 'before my third move, ' + last.label]) {
      assert.ok(!scrubText(rank + ' Specifically, ' + conflict + '. ' + tail, ctx).text.includes('parrying'), conflict);
    }
  }
});

test('a discarded aside changes the defense cutoff only with a time instruction', () => {
  for (const [color, line, voss, row] of [
    ['w', 'Rb1 Kd7 Rg1', 'b', '1'], ['b', 'Rb8 Kd2 Rg8', 'w', '8'],
  ]) {
    const ctx = graded(play('r3k2r/8/8/8/8/8/8/R3K2R ' + color + ' - - 0 7', line, voss));
    ctx.review = true;
    const [first, , last] = ctx.history;
    first.tags = last.tags = [{ tag: 'parried_threat' }];
    first.threat = 'Rxa' + row + '+';
    last.threat = 'Rxh' + row + '+';
    const rank = last.label + " was the engine's first choice.";
    const claim = 'You kept parrying threats in a lost position.';
    const falseMove = 'I played 9.Nf6.';
    const wrong = 'my bishop took your queen on c5';
    for (const [keep, cuts] of [
      [true, [falseMove, 'After all, ' + falseMove, 'After all, ' + wrong + '.',
        'As before, ' + wrong + '.', 'I played 9.Nf6, after all.',
        wrong + ' before.', wrong + ' as I saw this position before.', wrong + ' and pushed your king back to d2.', wrong + ', then went back to b6.',
        wrong + ' and had to go back to b6.', wrong + ', forcing your king to go back to d2.',
        wrong + ' and your king had to go back to d2.',
        'Well played. After all, ' + falseMove + ' Well played.',
        'After all, ' + falseMove + ' As before, ' + wrong + '.']],
      [false, ['Before your first move, ' + wrong + '.', 'After all, before your first move, ' + wrong + '.',
        'As before, after your first move, ' + wrong + '.', 'Before ' + last.label + ', ' + wrong + ', after all.',
        'After all, back to your first move, ' + wrong + '.', 'Back to the opening, ' + wrong + '.',
        'Think back to d2, ' + wrong + '.', "Let's jump back to d2, " + wrong + '.',
        'Take us back to d2, ' + wrong + '.', 'After all, go back to d2, ' + wrong + '.', 'After all, back to the endgame, ' + wrong + '.',
        'After all, before your second move, ' + falseMove]],
    ]) {
      for (const cut of cuts) {
        const text = [rank, cut, claim].join(' ');
        const out = scrubText(text, ctx);
        assert.equal(out.text.endsWith(claim), keep, text + ' => ' + out.text);
        assert.doesNotMatch(out.text, /Nf6|queen/);
        assert.ok(out.removed.length);
        assert.deepEqual(out.checks.filter(c => c.ok && claim.includes(c.token)).map(c => c.ply),
          keep ? [3, 3] : [], text);
        const review = { summary: text, keyMoments: [{ ply: last.ply, comment: text }],
          strengths: [{ refs: [first, last], text }] };
        checkReview(review, ctx);
        for (const s of [review.summary, review.keyMoments[0].comment, review.strengths[0].text]) {
          assert.equal(s, out.text, text);
        }
      }
    }
    const before = 'Before your second move. After all, ' + falseMove;
    assert.ok(!scrubText(before + ' ' + claim, ctx).text.includes(claim));
    for (const reset of [rank, 'After ' + last.label + '.']) {
      assert.ok(scrubText([before, reset, claim].join(' '), ctx).text.endsWith(claim));
    }
  }
});

test('only an affirmative instruction switches the board used to check defenses', () => {
  for (const [color, line, voss, row] of [
    ['w', 'Rb1 Kd7 Rg1 Kc6 Rf1', 'b', '1'], ['b', 'Rb8 Kd2 Rg8 Kc3 Rf8', 'w', '8'],
  ]) {
    const ctx = graded(play('r3k2r/8/8/8/8/8/8/R3K2R ' + color + ' - - 0 7', line, voss));
    ctx.review = true;
    const [first, , second, , last] = ctx.history;
    first.tags = second.tags = [{ tag: 'parried_threat' }];
    second.playedCpHuman = -410;
    first.threat = 'Rxa' + row + '+';
    second.threat = 'Rxh' + row + '+';
    const tail = 'You kept parrying threats in a lost position.';
    const bare = 'You kept parrying threats.';
    for (const [from, to] of [['Before', 'after'], ['After', 'before']]) {
      for (const request of ['Consider', 'Do not consider', "Don't look at", 'Ignore', 'Not', 'If we consider']) {
        const change = request === 'Consider';
        const before = change ? to === 'before' : from === 'Before';
        for (const turn of [second, last]) {
          const text = from + ' ' + turn.label + '. ' + request + ' the board immediately ' + to + '. ' + tail;
          const v = scrubText(text, ctx);
          const expected = before ? (turn === last ? [4] : []) : [turn.ply, turn.ply];
          assert.deepEqual(v.checks.filter(c => c.ok && tail.includes(c.token)).map(c => c.ply), expected, text);
          assert.equal(v.text.endsWith(bare), expected.length === 1);
          assert.equal(v.text.endsWith(tail), expected.length === 2);
          const review = { summary: text, keyMoments: [{ ply: turn.ply, comment: text }] };
          checkReview(review, ctx);
          assert.equal(review.summary, v.text);
          assert.equal(review.keyMoments[0].comment, v.text);
        }
      }
    }
    for (const prefix of ['Ignore the board after.', 'If you consider the board after.', 'Not the board before.']) {
      assert.doesNotMatch(scrubText(prefix + ' ' + tail, ctx).text, /parrying/);
    }
    const date = 'After ' + last.label + '.';
    const cut = 'Before my first move, my bishop took your queen on c5.';
    for (const [intro, reset, expected] of [
      [date, date, tail], [date, 'Before ' + last.label + '.', bare],
      [date, 'Well played.', ''], [date, 'Look at the position immediately after.', ''],
      [date, 'Not the position after.', ''], [date, 'After my third move.', ''],
      ["7.Rc1 was the engine's first choice.", date, ''],
    ]) {
      const text = [intro, cut, reset, tail].join(' ');
      const v = scrubText(text, ctx);
      assert.doesNotMatch(v.text, /queen/);
      assert.equal(v.text.includes('parrying'), !!expected, text);
      if (expected) assert.ok(v.text.endsWith(expected), text);
      const review = { summary: text, strengths: [{ text, refs: [last] }] };
      checkReview(review, ctx);
      assert.equal(review.summary.includes('parrying'), !!expected, text);
      assert.equal(review.strengths[0].text.includes('parrying'), !!expected, text);
      const conflict = { keyMoments: [{ ply: first.ply, comment: text }] };
      checkReview(conflict, ctx);
      assert.doesNotMatch(conflict.keyMoments[0].comment, /parrying/);
    }
  }
});

test('an exclusion applies to its own action, not a separate board request', () => {
  for (const [color, line, voss, row] of [
    ['w', 'Rb1 Kd7 Rg1 Rhg8 Rf1', 'b', '1'], ['b', 'Rb8 Kd2 Rg8 Rhg1 Rf8', 'w', '8'],
  ]) {
    const ctx = graded(play('r3k2r/8/8/8/8/8/8/R3K2R ' + color + ' - - 0 7', line, voss));
    ctx.review = true;
    const [first, , second, , last] = ctx.history;
    first.tags = second.tags = [{ tag: 'parried_threat' }];
    first.threat = 'Rxa' + row + '+';
    second.threat = 'Rxh' + row + '+';
    last.tags.push({ tag: 'parried_threat' });
    last.threat = 'Rxg' + row + '+';
    const claim = 'You kept parrying threats in a lost position.';
    for (const [from, to] of [['Before', 'after'], ['After', 'before']]) {
      const board = 'the board immediately ' + to;
      const switches = [
        [false, 'Do not, however, look at '],
        // A complete adverbial leaves the following predicate intact.
        // Compare a shared object with a second, independent imperative.
        ...['at once', 'for once', 'for just once', 'by now', 'from here',
          'at this point', 'for only a moment', 'for now at any rate'].flatMap(time => [
          [false, 'Do not ' + time + ' look at '],
          [false, 'Don’t — take note — ' + time + ', review '],
          [false, 'Never ' + time + ' review my notes and '],
          [true, 'Do not ' + time + ' jump to conclusions; look at '],
          [true, 'Do not ' + time + ' jump to conclusions, then look at '],
          [true, 'Don’t (remember this) ' + time + ' rely on memory; instead, consider '],
          [true, 'Do not ' + time + ' reply; review '],
          [true, 'Never ' + time + ' review my notes and look at '],
        ]),
        // A modifier of the duration belongs inside the same adjunct.
        // Only a completed action can release the next request.
        ...['for even a moment', 'for just one second', 'for so much as a minute',
          'for only a few seconds', 'for less than half a minute',
          'for just two minutes under any circumstances'].flatMap(duration => [
          [false, 'Do not — I insist — ' + duration + ', look at '],
          [false, 'Never, I repeat, ' + duration + ', review my notes and '],
          [true, 'Do not — I insist — ' + duration + ' rely on my notes; look at '],
          [true, 'Don’t ' + duration + ' reply; instead, review '],
          [true, 'Never ' + duration + ' rely on memory, look at '],
        ]),
        [false, 'Do not for just one second, under any circumstances, review '],
        [false, 'Do not for even a fraction of a second, look at '],
        [true, 'Do not for at least two seconds reply; consider '],
        [true, 'Do not even for a moment reply to me; look at '],
        // A fronted adjunct can share the clause with the prohibited
        // action. Only the new verb gives the next board its own scope.
        ...['for a moment', 'under any circumstances', 'for now', 'in your haste'].flatMap(modifier => [
          [true, 'Do not ' + modifier + ' rely on a hunch; look at '],
          [true, 'Do not ' + modifier + ' guess; instead, look at '],
          [true, 'Don’t — I insist — ' + modifier + ' improvise, then review '],
          [true, 'Never, ' + modifier + ', speculate; consider '],
          [true, 'Do not ' + modifier + ' question my notes and review '],
          [false, 'Do not ' + modifier + ' question my notes and '],
          [false, 'Do not ' + modifier + ', look at '],
          [false, 'Do not, I repeat, ' + modifier + ', look at '],
        ]),
        [false, 'Do not for a single instant, look at '],
        [true, 'Do not for a single instant improvise; look at '],
        [true, 'Do not for a few seconds hesitate, then review '],
        [true, 'Never even for one second assume I am right; focus on '],
        [true, 'Do not at this point in the game hesitate; review '],
        [false, 'Do not at this point in the game, look at '],
        // A word ending in -ly can itself be a complete predicate.
        ...['reply', 'answer', 'rely on a hint', 'trust a hint', 'comply'].flatMap(action => [
          [true, 'Do not ' + action + '; instead, look at '],
          [true, 'Don’t — take note — ' + action + ', then review '],
        ]),
        [false, 'Do not — I insist — immediately, look at '],
        [false, 'Do not, for a moment, I insist, look at '],
        [false, 'Never — read this — (think again) for a moment, look at '],
        [true, 'Do not — pause and think — (read this) improvise; then look at '],
        [false, 'Do not look at '],
        // A verb inside paired punctuation cannot finish the outer
        // instruction. Vary its object and the action that resumes it.
        ...['Do not — please read this carefully — ', 'Do not, please take note, ',
          'Don’t (stop and think) ', "Don't – please check, then read on – ",
          'Never — please remember this — '].flatMap(prefix => [
          [false, prefix + 'look at '],
          [false, prefix + 'review my notes and '],
          [true, prefix + 'guess — instead, look at '],
          [true, prefix + 'review my notes and look at '],
        ]),
        [false, 'Don’t, please, look at '],
        [false, 'Never — I repeat — look at '],
        [false, 'Do not, however, review my notes and '],
        [true, 'Do not, however, guess — instead, look at '],
        [true, 'Do not guess. Look at '],
        [true, 'Do not guess, look at '],
        [true, 'Don’t, please, speculate; look at '],
        [true, 'Never — I repeat — rush, but look at '],
        [true, 'Do not, however, review my notes and look at '],
        [true, 'Believe it or not, look at '],
        // Extra modifiers can separate the prohibition from its verb.
        // Inserting a real command changes which action it governs.
        ...['Do not, I insist, under any conditions, ', 'Never — take note — for a second, ',
          'Don’t (listen carefully) even for an instant, ', 'Do not, for now, ever, ',
          'Do not — I insist — at this point, on any account, '].flatMap(prefix => [
          [false, prefix + 'look at '],
          [false, prefix + 'question my notes and '],
          [true, prefix + 'question my notes and review '],
          [true, prefix + 'ever try to extrapolate; instead, look at '],
        ]),
        // Removing an aside must preserve the outer clause regardless
        // of its modifier, verb or the separator before the new request.
        ...['Do not ', 'Do not — please check this — ', 'Don’t, take note, ',
          'Do not (think about this) '].flatMap(prefix => [
          [true, prefix + 'even try to predict; instead, look at '],
          [true, prefix + 'try to predict; then look at '],
          [true, prefix + 'ever hesitate — instead, look at '],
          [true, prefix + 'jump to conclusions, but review '],
          [true, prefix + 'second-guess my notes and look at '],
          [false, prefix + 'second-guess my notes and '],
          [false, prefix + 'look at '],
        ]),
      ];
      for (const [change, request] of [
        ...switches.flatMap(([change, prefix]) => [
          [change, prefix + board],
          [change, prefix + 'the position ' + to + ' ' + last.label],
        ]),
        [true, 'Instead of speculating, consider ' + board],
        [true, "Don't rush, look at " + board],
        [true, 'Ignore my advice and focus on the position ' + to + ' ' + last.label],
        [true, 'Do not rush. Review ' + board],
        [true, 'Look at ' + board + ', not my notes'],
        [true, 'Ignore the board ' + from + ' and review ' + board],
        [true, 'Review ' + board + ', ignore the board ' + from],
        [true, 'Review the position ' + to + ' ' + last.label + ' and ignore my advice'],
        [false, 'Do not review ' + board],
        [false, 'Do not, for any reason, review ' + board],
        [false, 'Never, ever, look at ' + board],
        [false, 'Do not – even briefly – review ' + board + ' ' + last.label],
        [false, 'Please do not — I repeat — consider ' + board],
        [false, 'Don’t, please, show me ' + board],
        [false, 'Do not, however, focus on the position ' + to + ' ' + last.label],
        [false, 'Do not review the position ' + to + ' ' + last.label],
        [true, 'Do not speculate, however, review ' + board],
        [true, 'Do not speculate, review the position ' + to + ' ' + last.label],
        [true, 'Never rush — instead, look at ' + board],
        [false, 'Ignore my notes and ' + board],
        [false, 'If you review ' + board],
        [false, 'Listen and ignore ' + board],
      ]) {
        const text = from + ' ' + last.label + '. ' + request + '. ' + claim;
        const v = scrubText(text, ctx);
        const before = change ? to === 'before' : from === 'Before';
        assert.deepEqual(v.checks.filter(c => c.ok && claim.includes(c.token)).map(c => c.ply),
          before ? [4] : [5, 5], text + ' => ' + v.text);
        assert.ok(v.text.endsWith(before ? 'You kept parrying threats.' : claim));
        const proof = v.checks.find(c => c.ok && c.token === 'You kept parrying threats');
        assert.ok(proof.via.includes(second.label) && proof.via.includes(before ? first.label : last.label), text);
        assert.ok(!proof.via.includes(before ? last.label : first.label), text);
        const review = { summary: text, keyMoments: [{ ply: 5, comment: text }],
          strengths: [{ text, refs: [last] }] };
        checkReview(review, ctx);
        for (const s of [review.summary, review.keyMoments[0].comment, review.strengths[0].text]) {
          assert.equal(s, v.text, text);
        }
      }
    }
    // Both boards support the same words. The two latest witnesses differ.
    for (const [direction, ply, witness] of [['before', 4, first], ['after', 5, last]]) {
      const text = 'After ' + last.label + '. Ignore the noise and review the board immediately ' +
        direction + '. You kept parrying threats.';
      const v = scrubText(text, ctx);
      assert.equal(v.text, text);
      const proof = v.checks.find(c => c.token === 'You kept parrying threats');
      assert.equal(proof.ply, ply);
      assert.ok(proof.via.includes(second.label) && proof.via.includes(witness.label), proof.via);
    }
    // A parenthetical cannot change which moves prove the same words.
    for (const aside of ['', ', as a reminder,', ' — even briefly —', ' — take a moment and think —']) {
      const text = 'Before ' + last.label + '. Do not' + aside +
        ' look at the board immediately after. You kept parrying threats.';
      const proof = scrubText(text, ctx).checks.find(c => c.ok && c.token === 'You kept parrying threats');
      assert.equal(proof?.ply, 4, text);
      assert.ok(proof.via.includes(first.label) && !proof.via.includes(last.label));
    }
    const start = 'After ' + second.label + '. ';
    for (const direction of ['Disregard that and review the board one ply before.',
      'Do not for a particularly fleeting instant, look at the position immediately before.',
      'Do not for a fleeting instant, look at the position immediately before.',
      'Do not — listen — if possible, look at the position immediately before.',
      'Look at the position immediately before and consider the board immediately after.']) {
      const v = scrubText(start + direction + ' ' + claim, ctx);
      assert.ok(v.text.startsWith(start));
      assert.doesNotMatch(v.text, /parrying/);
    }
  }
});
