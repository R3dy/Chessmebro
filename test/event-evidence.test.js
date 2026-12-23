import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildHistory, scrubText, verifyText } from '../server/verify.js';
import { reverifyLine } from '../server/saved-lines.js';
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
function paired(ctx, yes, no, ply = ctx.history.at(-1).ply) {
  for (const [s, ok] of [[yes, true], [no, false]]) {
    const v = verifyText(s, ctx);
    assert.equal(v.ok, ok, s + JSON.stringify(v.checked));
    const written = { keyMoments: [{ ply, comment: s }] };
    checkReview(written, ctx);
    assert.equal(!!written.keyMoments[0].comment, ok, s);
  }
}

for (const voice of ['b', 'w']) {
  const white = voice === 'w' ? 'my' : 'your', black = voice === 'w' ? 'your' : 'my';
  test('last protection requires a defended start and the same survivor as ' + voice, () => {
    for (const [move, fen, square, owner, ok] of [
      ['Kc3', '8/3Pk3/1b2P2p/8/r5pP/3R2B1/3K2P1/8 w - - 0 44', 'e6', white, false],
      ['Kc3', '7k/8/8/8/8/8/3KP3/8 w - - 0 1', 'e2', white, true],
      ['Kc6', '8/3kp3/8/8/8/8/8/7K b - - 0 1', 'e7', black, true],
      ['Kc6', '8/3k4/8/4p3/8/8/8/7K b - - 0 1', 'e5', black, false],
    ]) {
      const c = game(move, voice, fen);
      for (const verb of ['lost its last friend', 'lost every babysitter it had', 'lost all its defenders']) {
        const line = 'Meanwhile ' + owner + ' ' + square + ' pawn just ' + verb + '.';
        const v = verifyText(line, c);
        assert.equal(v.ok, ok, line);
        assert.ok(v.checked.some(x => x.span && line.slice(...x.span) === x.token));
        const r = { summary: line, keyMoments: [{ ply: 1, comment: line }] };
        checkReview(r, c);
        assert.equal(!!r.keyMoments[0].comment, ok);
        assert.equal(!!r.summary, ok);
      }
      assert.equal(verifyText(owner + ' ' + square + ' pawn is undefended.', c).ok, true);
    }
  });

  test('a checking fork cannot prove an actual first reply stopped as ' + voice, () => {
    const ctx = game('d4 e6 Nc3 d5 e4 Nf6 e5 Be7 exf6 O-O fxe7 c5 exd8=Q Nc6 Qh4 Nxd4', voice);
    const last = ctx.history.at(-1);
    last.bestReply = 'Qdh5';
    last.threat = 'Qdh5';
    const falseStop = 'Nxd4 snuffed out ' + white + ' Qdh5 idea';
    paired(ctx, 'Nxd4 left ' + white + ' Qdh5 idea intact.', falseStop + '.');
    const kept = scrubText(falseStop + ' and now ' + black + " knight's poking at c2.", ctx);
    assert.equal(kept.text, 'Nxd4, and now ' + black + " knight's poking at c2.");
    assert.ok(kept.checks.some(c => c.ok && c.token.includes('poking')));
    assert.equal(scrubText(falseStop + ' and now ' + black + " knight's poking at c3.", ctx).text, '');
    const saved = game('d4 e6 Nc3 d5 e4 Nf6 e5 Be7 exf6 O-O fxe7 c5 exd8=Q Nc6 Qh4 Nxd4 Qdh5', voice);
    const review = { summary: falseStop + '.', keyMoments: [{ ply: 16, comment: '8...' + falseStop + '.' }] };
    checkReview(review, saved);
    assert.equal(review.keyMoments[0].comment, '');
    assert.equal(review.summary, '');
  });

  test('a landing belongs to the move following a linked mistake as ' + voice, () => {
    for (const [san, ok] of [['Qg7+', true], ['Qg6', false]]) {
      const c = game('Kh8 ' + san, voice, '6k1/8/8/8/8/8/8/K5Q1 b - - 1 1');
      const text = '2.' + san + ' landed ' + white + ' queen next to ' + black + ' king.';
      const review = { keyMoments: [{ ply: 1, comment: text }] };
      checkReview(review, c);
      assert.equal(!!review.keyMoments[0].comment, ok);
    }
  });

  test('occupation, protection and blocked lines have different witnesses as ' + voice, () => {
    const ctx = game('Qd2', voice, '6k1/8/8/8/5B2/2N5/8/3Q2K1 w - - 0 1');
    for (const [a,b] of [['bishop is on f4','queen is on f4'],['queen occupies d2','queen occupies f4'],
      ['queen on d2 guards f4','queen on d2 sits on f4'],['queen on d2 eyes e3','queen on d2 eyes b4']]) {
      paired(ctx, white + ' ' + a + '.', white + ' ' + b + '.');
    }
  });

  test('an attached or detached gain has one played subject as ' + voice, () => {
    const c = game('e4 d5 exd5 a6 d4', voice);
    c.engine = { positions: c.history.map(m => ({ fen: m.fenBefore, top: [m.san] })) };
    for (const [label, ply] of [['2.exd5',3], ['3.d4',5]]) {
      for (const lead of [' immediately ', ' was the best move, and it ', ' was the best move. It ', ' was the best move. That move immediately ']) {
        const s = label + lead + 'won a free pawn.';
        const result = scrubText(s, c);
        const r = { summary: s, keyMoments: [{ ply, comment: s }] };
        checkReview(r, c);
        for (const value of [result.text, r.summary, r.keyMoments[0].comment])
          assert.equal(value.includes('free pawn'), false, s); // Qxd5 or quiet
      }
    }
    const free = game('exd5', voice, '7k/8/8/3p4/4P3/8/8/7K w - - 0 1');
    paired(free, '1.exd5 immediately won a free pawn.', '1.exd5 immediately won a free queen.');
  });

  test('promotion follows the named pawn through a later move as ' + voice, () => {
    const c = game('a7 Kg7 c8=Q', voice, '7k/2P5/P7/8/8/8/8/K7 w - - 0 1');
    const actor = voice === 'w' ? 'I' : 'You';
    const line = actor + ' played 1.a7. It became a queen on c8.';
    const r = { summary: line };
    checkReview(r, c);
    assert.equal(r.summary, actor + ' played 1.a7.');
    assert.equal(scrubText(line,c).text, r.summary);
    const good = game('a7 Kg7 a8=Q', voice, '7k/2P5/P7/8/8/8/8/K7 w - - 0 1');
    assert.equal(scrubText(line.replace('c8','a8'), good).text, line.replace('c8','a8'));
  });
}

test('a mating rook can defend the queen without having changed hands', () => {
  const c = game('e4 e5 Nf3 Nc6 Bb5 a6 O-O axb5 d3 d6 Re1 Bg4 c3 Nf6 h3 Bh5 Qb3 Bxf3 g4 Qd7 Re3 h5 g5 Qxh3 Rxf3 Qxf3 Qb4 Nxb4 Be3 Qd1+ Kg2 Nxd3 Na3 Ne1+ Kf1 Qxa1 gxf6 Nd3+ Ke2 Qxb2+ Kxd3 Rxa3 Bd2 Rxa2 Ke3 Qxd2+ Kf3 Qxf2#', 'b');
  paired(c, '24...Qxf2# was mate.', '24...Qxf2# was not mate.', 44);
  paired(c, 'Qxf2 was checkmate.', 'Qxf2 was not checkmate.');
  paired(c, 'The rook on a2 was the piece I moved on move 21.', 'The rook on a2 was the piece you gave me on move 21.');
  assert.equal(scrubText('Qxf2 mate, and the rook on a2 guarding my queen is the piece you fed me on move 21.', c).text,
    'Qxf2 mate, and the rook on a2 guards my queen.');
  c.history[24].threat = 'Qh1#';
  c.history[28].threat = 'Nxd3';
  c.history[28].realThreat = false;
  c.history[32].threat = 'Qg4+';
  c.history[32].realThreat = false;
  for (const list of ['15.Be3, 17.Na3, and 13.Rxf3', '13.Rxf3, 17.Na3 and 15.Be3', '17.Na3, 13.Rxf3, and 15.Be3']) {
    const text = list + ' each parried a real threat.';
    const v = verifyText(text, c);
    assert.deepEqual(v.checked.filter(x => x.token.startsWith('each')).map(x => [x.ply, x.ok]).sort(),
      [[25, true], [29, false], [33, false]]);
    const r = { summary: text, strengths: [{ refs: [{ ply: 25 }], text }] };
    checkReview(r, c);
    assert.equal(r.summary, '');
    assert.equal(r.strengths[0].text, '');
  }
  c.engine = { positions: [{ fen: c.history[24].fenBefore, top: ['Rxf3'] }] };
  const prefix = "13.Rxf3 was the engine's top choice and stopped Qh1#";
  const defense = prefix.replace('stopped', 'it dealt with my threat of');
  assert.equal(scrubText(defense + '.', { ...c, review: true }).text, defense + '.');
  assert.equal(scrubText(defense.replace('Qh1#', 'Qh7#') + '.', { ...c, review: true }).text, '');
  const r = { summary: prefix + ', and 15.Be3 and 17.Na3 both parried a real threat.' };
  checkReview(r,c);
  assert.equal(r.summary, prefix + '.');
  const lost = { summary: '10.g4 and 12.g5 dropped two pawns.' };
  checkReview(lost,c);
  assert.equal(lost.summary, '');
});

test('ranks use the outer nomination across a dated aside', () => {
  const c = game('d4 d5 e4 e5', 'b');
  c.engine = { positions: c.history.map(m => ({ fen: m.fenBefore, top: [m.san] })) };
  paired(c, '2.e4, after 1.d4, was the best move.', '2.e4, after 1.d4, was the worst move.', 3);
  c.engine.positions[2].top = ['c4'];
  assert.equal(verifyText('2.e4, after 1.d4, was the best move.',c).ok, false);
});

test('king exits, capture on promotion and adjacent pawns', () => {
  const c = game('d4 e6 Nc3 d5 e4 Nf6 e5 Be7 exf6 O-O fxe7 c5 exd8=Q', 'w');
  paired(c, 'I took your queen on d8.', 'I took your rook on d8.');
  const reply = game('Q5g5+', 'w', 'r1b2rk1/pp3p2/4p2B/3p3Q/2p4Q/2N5/PPP2PPP/R3KBNR w KQ - 0 13');
  paired(reply, 'Your king has two legal moves.', 'Your king has three legal moves.');
  const solo = game('Bxg7', 'w', '6k1/6p1/7B/8/8/8/8/6K1 w - - 0 1');
  assert.equal(verifyText("That pawn was your king's last neighbour.", solo).ok, true);
  const many = game('Bxg7', 'w', '6k1/5pp1/7B/8/8/8/8/6K1 w - - 0 1');
  assert.equal(verifyText("That pawn was your king's last neighbour.", many).ok, false);
});

test('a rook behind the advancing pawn must cover all promotions', () => {
  const c = game('Rb3', 'b', 'r7/1R1Pk3/4pb1p/P7/P5pP/3p1PB1/6P1/6K1 w - - 0 36');
  c.history[0].threat = 'd2';
  paired(c, "Rb3 kills my d2 dream, but your d7 pawn's dangling now.", 'Rb3 made d2 illegal.');
  delete c.history[0].threat;
  assert.equal(verifyText('Rb3 kills my d2 dream.', c).ok, false);
});

test('future plans cannot take a legal illustration from before the move', () => {
  const c = game('e4', 'w');
  for (const s of ["Next I'd love to get started with Nf3.", 'My plan is simple: Nf3, Bd3, castle.']) {
    const v = verifyText(s,c);
    assert.equal(v.ok,true);
    assert.ok(v.unchecked.some(x => x.kind === 'future plan'));
    assert.ok(!v.checked.some(x => x.token === 'Nf3'));
  }
});

for (const voice of ['w', 'b']) {
  test('all coordinated defenses require separate evidence as ' + voice, () => {
    const ctx = game('e4 d5 e5 f6 e6', voice);
    ctx.history[2].threat = 'dxe4';
    ctx.history[4].threat = 'fxe5';
    for (const list of ['2.e5 and 3.e6', '3.e6, and 2.e5', '2.e5, 3.e6']) {
      const line = list + ' both parried a real threat.';
      ctx.history[2].realThreat = true;
      const v = verifyText(line, ctx);
      assert.equal(v.ok, true, JSON.stringify(v.checked));
      assert.deepEqual(v.checked.filter(c => c.token.startsWith('both')).map(c => c.ply).sort(), [3, 5]);
      ctx.history[2].realThreat = false;
      const r = { summary: line };
      checkReview(r, ctx);
      assert.equal(r.summary, '');
    }
  });

  test('legal king totals include each legal castle, steps do not as ' + voice, () => {
    for (const [score, fen, count, steps] of [
      ['e4 e5 Nf3 Nc6 Bc4 Bc5', undefined, 3, 2],
      ['e4 e5 Nf3 Nc6 Bc4 Bc5 Ke2 d6 Ke1 Nf6', undefined, 2, 2],
      ['e4 e5 Nc3 Nf6 Nf3 Bc5 h3', undefined, 3, 2],
      ['e4 e5 Nc3 Nf6 Nf3 Bc5 h3 Ke7 d3 Ke8 Be2', undefined, 2, 2],
      ['Kb7', '1k6/8/8/8/8/8/8/R3K2R b KQ - 0 1', 7, 5],
      ['Kb7', '1k3r2/8/8/8/8/8/8/R3K2R b KQ - 0 1', 4, 3],
      ['Kb2', 'r3k2r/8/8/8/8/8/8/1K6 w kq - 0 1', 7, 5],
    ]) {
      const c = game(score, voice, fen);
      const whose = new Chess(c.fens[1]).turn() === voice ? 'My' : 'Your';
      const line = (n, unit) => whose + ' king has ' + n + ' legal ' + unit + '.';
      paired(c, line(count, 'moves'), line(count === steps ? count + 1 : steps, 'moves'));
      paired(c, line(steps, 'steps'), line(steps + 1, 'steps'));
    }
  });

  test('a rejected nomination breaks the dependent gain as ' + voice, () => {
    const c = game('exd5 Kg7 d6', voice, '7k/8/8/3p4/4P3/8/8/7K w - - 0 1');
    c.engine = { positions: c.history.map(m => ({ fen: m.fenBefore, top: [m.san] })) };
    const first = '1.exd5 was the best move.';
    for (const middle of ['', ' 2.d6 was the worst move.', ' 2.Kg2 was the best move.']) {
      const text = first + middle + ' It won a free pawn.';
      const expected = middle ? first : text;
      const r = { summary: text, keyMoments: [{ ply: 1, comment: text }] };
      checkReview(r, c);
      assert.equal(r.summary, expected);
      assert.equal(r.keyMoments[0].comment, expected);
      assert.equal(scrubText(text, c).text, expected);
      if (middle) {
        const saved = scrubText(first + ' It won a free pawn.', c);
        saved.checks.splice(saved.checks.findIndex(x => x.shownIndex === 1), 0, { token: middle, ok: false, removedIndex: 0 });
        saved.removed.push({ sentence: middle.trim(), bad: [middle] });
        const corrected = reverifyLine({ text: saved.text, verification: saved }, c);
        assert.equal(corrected.text, first);
      }
    }
  });

  test('a cut preserves the named pawn only with fresh adjacency and defense checks as ' + voice, () => {
    const c = game('Ka7', voice, '8/1K1Pk3/4P3/8/8/8/8/8 w - - 0 48');
    const side = voice === 'b' ? 'My' : 'Your', pawn = voice === 'b' ? 'your' : 'my';
    const follow = side + ' king is standing right next to it, nothing of ' + (voice === 'b' ? 'yours' : 'mine') + ' guards it.';
    const line = square => pawn + ' ' + square + ' pawn just lost its last friend. ' + follow;
    const result = scrubText(line('e6'), c);
    assert.equal(result.text, follow.replace('next to it', 'next to ' + pawn + ' e6 pawn'));
    assert.equal(result.checks.filter(x => x.ok && x.span && result.text.slice(...x.span) === x.token).length, 2);
    assert.equal(scrubText(line('d7'), c).text, '');
    assert.equal(scrubText(line('d7').replace('d7', 'e6 pawn and ' + pawn + ' d7'), c).text, '');
  });
}

test('one receipt per matching occupancy occurrence, preserving failures', () => {
  const c = game('e4', 'w');
  for (const [square, count] of [['e8', 1], ['f8', 2]]) {
    const s = 'Your king is still on ' + square + '.';
    const v = verifyText(s, c);
    assert.equal(v.ok, square === 'e8');
    assert.equal(v.checked.filter(x => x.token === s.slice(0, -1)).length, count);
  }
});

for (const voice of ['b', 'w']) {
  test('plural defenses use the entire subject, never the nearby link as ' + voice, () => {
    const c = game('e4 d5 e5 f6 e6', voice);
    c.history[2].threat = 'dxe4';
    c.history[4].threat = 'fxe5';
    for (const phrase of ['2.e5 and even 3.e6 each', '3.e6, along with 2.e5, in fact, both',
      '2.e5, and particularly 3.e6 all', '3.e6 and 2.e5 both, in fact,']) {
      const line = phrase + ' parried a real threat.';
      c.history[2].realThreat = true;
      const checked = verifyText(line, c);
      assert.equal(checked.ok, true);
      assert.deepEqual(checked.checked.filter(x => x.token.includes('parried')).map(x => x.ply).sort(), [3, 5]);
      c.history[2].realThreat = false;
      assert.equal(scrubText(line, c).text, '');
      const review = { summary: line, strengths: [3, 5].map(ply => ({ refs: [{ ply }], text: line })) };
      checkReview(review, c);
      assert.deepEqual([review.summary, ...review.strengths.map(s => s.text)], ['', '', '']);
    }
    for (const subject of ['Both', '3.e6 both', '3.e6 and 3.e6 both', '8.e5 and even 3.e6 each']) {
      const s = subject + ' parried a real threat.';
      const review = { keyMoments: [{ ply: 5, comment: s }] };
      checkReview(review, c);
      assert.equal(review.keyMoments[0].comment, '');
      assert.equal(scrubText(s, c).text, '');
    }
  });

  test('a redirect cannot bind a nearby pawn, and defense survives sentence splits as ' + voice, () => {
    const c = game('Ka7', voice, '8/1K1Pk3/4P3/8/8/8/8/8 w - - 0 48');
    const owner = voice === 'b' ? 'your' : 'my', king = voice === 'b' ? 'My' : 'Your';
    const guard = 'nothing of ' + (voice === 'b' ? 'yours' : 'mine') + ' guards it.';
    const near = king + ' king is standing right next to ';
    for (const square of ['e6', 'd7']) {
      const name = owner + ' ' + square + ' pawn', other = square === 'e6' ? 'd7' : 'e6';
      const lead = name + ' just lost its last friend';
      for (const redirect of ['the pawn on ' + other, 'the ' + other + ' pawn', other, owner + ' pawn on ' + other]) {
        const s = lead + ', but look at ' + redirect + ' instead. ' + near + 'it, ' + guard;
        assert.equal(scrubText(s, c).text, '');
        const review = { summary: s, keyMoments: [{ ply: 1, comment: s }] };
        checkReview(review, c);
        assert.deepEqual([review.summary, review.keyMoments[0].comment], ['', '']);
      }
      for (const join of [', but ', ', yet ', '; however, ', ' and ', '. ']) {
        const s = lead + '. ' + near + 'it' + join + guard;
        const expected = square === 'e6' ? near + name + join + guard : join === '. ' ? near + name + '.' : '';
        const r = scrubText(s, c);
        assert.equal(r.text, expected);
        assert.equal(r.checks.find(x => x.token === guard.slice(0, -1)).ok, square === 'e6');
        const review = { keyMoments: [{ ply: 1, comment: s }] };
        checkReview(review, c);
        assert.equal(review.keyMoments[0].comment, expected);
      }
    }
  });
}

for (const voice of ['w', 'b']) {
  test('defense claims keep local subjects, polarity and one witness per turn as ' + voice, () => {
    const c = game('e4 d5 e5 f6 e6', voice);
    c.history[0].realThreat = false;
    c.history[2].threat = 'dxe4';
    c.history[4].threat = 'fxe5';
    const yes = '2.e5 and even 3.e6 both actually parried a real threat';
    const no = '1.e4 and 2.e5 both stopped real threats';
    const defenses = v => v.checks.filter(x => x.token.includes('threat'));
    for (const lead of ['1.e4 opened the game, and ', '1.e4 came first, then ', '1.e4 launched the attack; ', 'After 1.e4, ']) {
      const s = lead + yes + '.';
      const r = scrubText(s, c);
      assert.equal(r.text, s);
      assert.deepEqual(defenses(r).map(x => x.ply), [3, 5]);
      const field = { summary: s, keyMoments: [{ ply: 1, comment: s }] };
      checkReview(field, c);
      assert.deepEqual([field.summary, field.keyMoments[0].comment], [s, s]);
    }
    for (const separator of [', and ', '; ', ', but ', ' — ']) {
      const s = yes + separator + no + '.';
      const r = scrubText(s, c);
      assert.equal(r.text, '');
      assert.deepEqual(defenses(r).map(x => [x.ply, x.ok]), [[3, true], [5, true], [1, false], [3, true]]);
      assert.ok(defenses(r).every(x => s.slice(...x.span) === x.token));
      const field = { summary: s, headline: no + separator + yes + '.' };
      checkReview(field, c);
      assert.deepEqual(field, { summary: yes + '.', headline: '' });
    }
    const repeated = scrubText('2.e5, 3.e6 and 2.e5 all parried a real threat.', c);
    assert.deepEqual(defenses(repeated).map(x => x.ply), [3, 5]);
    for (const intro of ['It is false that ', 'It is not true that ']) {
      paired(c, intro + no + '.', intro + yes + '.');
      const s = intro + no + '.';
      assert.equal(defenses(scrubText(s, c))[0].token, intro + no);
      assert.equal(scrubText(intro + '7.Nc3 and 2.e5 both stopped real threats.', c).text, '');
    }
    c.history[0].realThreat = undefined;
    assert.equal(scrubText('It is false that ' + no + '.', c).text, '');
  });

  test('passers and file redirects block recovery and a guard intro cannot change the pawn as ' + voice, () => {
    const c = game('Ka7', voice, '8/1K1Pk3/4P3/8/8/8/8/8 w - - 0 48');
    const owner = voice === 'b' ? 'your' : 'my', king = voice === 'b' ? 'My' : 'Your';
    const guard = 'nothing of ' + (voice === 'b' ? 'yours' : 'mine') + ' guards it.';
    const near = king + ' king is standing right next to ';
    for (const redirect of ['the passer on the d-file instead', 'the passer', 'the d-file']) {
      const s = owner + ' e6 pawn just lost its last friend, but look at ' + redirect + '. ' + near + 'it, but ' + guard;
      assert.equal(scrubText(s, c).text, '');
    }
    for (const intro of ['Right now, ', 'Well, ', 'At this point, ']) {
      for (const square of ['d7','e6']) {
        const first = near + owner + ' ' + square + ' pawn.';
        const s = first + ' ' + intro + guard;
        const r = scrubText(s,c);
        const expected = square === 'e6' ? s : first;
        assert.equal(r.text, expected);
        const fact = r.checks.find(x => x.token === guard.slice(0,-1));
        assert.equal(fact.ok, square === 'e6');
        assert.equal((intro + guard).slice(...fact.span), fact.token);
        const field = { keyMoments: [{ ply: 1, comment: s }] };
        checkReview(field, c);
        assert.equal(field.keyMoments[0].comment, expected);
      }
    }
  });
}

for (const voice of ['b', 'w']) {
  test('dates and modifiers stay inside the list of defenses as ' + voice, () => {
    const c = game('e4 d5 e5 f6 e6', voice);
    c.history[0].realThreat = false;
    c.history[2].threat = 'dxe4';
    c.history[4].threat = 'fxe5';
    for (const modifier of ['on ply 1', 'on move 1', 'in particular', 'itself', 'in the opening', 'on its own', 'included']) {
      for (const order of [[1, 3, 5], [5, 1, 3], [3, 5, 1]]) {
        const moves = order.map(p => p === 1 ? '1.e4 ' + modifier : c.history[p - 1].label);
        const s = moves[0] + ', ' + moves[1] + ', and ' + moves[2] + ' all parried a real threat.';
        const r = scrubText(s, c);
        assert.equal(r.text, '', s);
        assert.deepEqual(r.checks.filter(x => x.token.includes('parried')).map(x => [x.ply, x.ok]),
          order.map(p => [p, p !== 1]));
        const field = { summary: s, keyMoments: [1, 5].map(ply => ({ ply, comment: s })) };
        checkReview(field, c);
        assert.deepEqual([field.summary, ...field.keyMoments.map(x => x.comment)], ['', '', ''], s);
      }
    }
    const s = '1.e4 on ply 1, 2.e5 and 3.e6 all parried a real threat.';
    c.history[2].realThreat = false;
    const review = { summary: s, headline: '1.e4 opened the game, and 2.e5 and 3.e6 both parried a real threat.' };
    checkReview(review, c);
    assert.deepEqual(review, { summary: '', headline: '1.e4 opened the game.' });
    c.history[2].realThreat = true;
    c.history[0].realThreat = undefined;
    assert.equal(scrubText(s, c).text, '');
  });

  test('an outer denial refutes the complete defense proposition as ' + voice, () => {
    const c = game('e4 d5 e5 f6 e6', voice);
    c.history[0].realThreat = c.history[1].realThreat = false;
    c.history[2].threat = 'dxe4';
    c.history[4].threat = 'fxe5';
    const deny = 'It is false that ', end = ' parried a real threat';
    const yes = '2.e5 and 3.e6 both' + end, no = '1.e4 and 1...d5 both' + end;
    for (const [subject, witness] of [['1.e4', 0], ['3.e6', 5], ['1.e4 and 1...d5', 0],
      ['2.e5 and 3.e6', 3], ['1.e4 and 3.e6', 5], ['3.e6 and 1.e4', 5]]) {
      const never = subject + ' never' + end + '.';
      if (witness) paired(c, deny + never, never);
      else paired(c, never, deny + never);
      const line = (witness ? deny : '') + never;
      const checks = scrubText(line, c).checks.filter(x => x.token.includes('threat'));
      assert.equal(checks.length, 1);
      assert.equal(checks[0].ply, witness || 1);
      assert.equal(line.slice(...checks[0].span), checks[0].token);
    }
    for (const denied of [deny + yes + ' and ' + no, deny + no + ' and ' + yes]) {
      paired(c, denied + '.', deny + yes + ' and ' + yes + '.');
      const check = scrubText(denied + '.', c).checks.find(x => x.token.includes('threat'));
      assert.deepEqual([check.ply, check.token], [1, denied]);
    }
    paired(c, deny + no + ', but it is false that ' + no + '.', deny + yes + ', but it is false that ' + no + '.');
    for (const intro of ['', deny]) {
      const unknown = intro + '2...f6 never' + end + '.';
      assert.equal(scrubText(unknown, c).text, '');
      const field = { headline: unknown };
      checkReview(field, c);
      assert.equal(field.headline, '');
    }
    paired(c, deny + '2...f6 and 3.e6 never' + end + '.', '2...f6 and 1.e4 never' + end + '.');
  });
}

for (const voice of ['b', 'w']) {
  test('a time introduction can move inside or outside a denied defense as ' + voice, () => {
    const c = game('e4 d5 e5 f6 e6', voice);
    c.history[0].realThreat = c.history[1].realThreat = false;
    c.history[2].threat = 'dxe4';
    c.history[4].threat = 'fxe5';
    const end = ' parried a real threat.';
    for (const time of ['after 1.e4', 'following 1.e4']) {
      for (const lead of [time + ', it is false that ', 'It is false that ' + time + ', ', 'It is false that ' + time + ' ']) {
        const s = lead + '2.e5 never' + end;
        paired(c, s, lead + '1...d5 never' + end, 1);
        paired(c, lead + '1...d5 and 3.e6 both' + end, lead + '2.e5 and 3.e6 both' + end, 5);
        const proof = scrubText(s, c).checks.filter(x => x.token.includes('threat'));
        assert.deepEqual(proof.map(x => [x.ply, x.span, x.token]), [
          [3, [s.toLowerCase().indexOf('it is false'), s.length - 1], s.slice(s.toLowerCase().indexOf('it is false'), -1)],
        ]);
        c.history[2].threat = undefined;
        assert.equal(scrubText(s, c).text, '');
        const review = { summary: s, keyMoments: [{ ply: 5, comment: s }] };
        checkReview(review, c);
        assert.deepEqual([review.summary, review.keyMoments[0].comment], ['', '']);
        c.history[2].threat = 'dxe4';
      }
    }
    paired(c, 'Neither 1.e4 nor 1...d5 ever' + end, 'Neither 2.e5 nor 3.e6 ever' + end);
  });

  test('finite actions keep their objects while participles stay in the defense list as ' + voice, () => {
    const c = game('e4 d5 e5 f6 e6', voice);
    c.history[0].realThreat = c.history[1].realThreat = false;
    c.history[2].threat = 'dxe4';
    c.history[4].threat = 'fxe5';
    const end = ' both parried a real threat.';
    for (const action of ['advances the king pawn', 'advanced the king pawn', 'takes space', 'took space',
      'occupies the center', 'occupied the center', 'set the tone', 'attacks d5', 'put a pawn on e4', 'claims space']) {
      const first = '1.e4 ' + action;
      const yes = first + ', and 2.e5 and 3.e6' + end;
      const no = first + ', and 1...d5 and 2.e5' + end;
      const result = scrubText(yes, c);
      assert.equal(result.text, yes);
      assert.deepEqual(result.checks.filter(x => x.token.includes('parried')).map(x => x.ply), [3, 5]);
      const field = { headline: yes, summary: no, keyMoments: [{ ply: 1, comment: yes }, { ply: 5, comment: no }] };
      checkReview(field, c);
      assert.deepEqual([field.headline, field.summary, ...field.keyMoments.map(m => m.comment)], [yes, first + '.', yes, first + '.']);
    }
    for (const modifier of ['played earlier', 'in particular', 'played on ply 1', '(ply 1)', 'played in the opening', 'as played']) {
      const s = '1.e4 ' + modifier + ', 2.e5 and 3.e6 all parried a real threat.';
      const field = { summary: s };
      checkReview(field, c);
      assert.equal(field.summary, '');
      assert.deepEqual(scrubText(s, c).checks.filter(x => x.token.includes('parried')).map(x => x.ply), [1, 3, 5]);
    }
    paired(c, '2.e5 (ply 3), 3.e6' + end, '2.e5 (ply 1), 3.e6' + end);
    paired(c, '2.e5 played on ply 3 and 3.e6' + end, '2.e5 played on ply 1 and 3.e6' + end);
  });
}

for (const voice of ['w', 'b']) {
  for (const [score, turns] of [
    ['e4 e5 Nf3 Nc6 Bb5 a6 O-O axb5 d3 d6 Re1 Bg4 c3 Nf6 h3 Bh5 Qb3 Bxf3 g4 Qd7 Re3 h5 g5 Qxh3 Rxf3 Qxf3 Qb4 Nxb4 Be3 Qd1+ Kg2 Nxd3 Na3 Ne1+ Kf1 Qxa1 gxf6 Nd3+ Ke2 Qxb2+ Kxd3 Rxa3 Bd2 Rxa2 Ke3 Qxd2+ Kf3',
      [[29, 'Nxd3', false], [33, 'Qg4+', false], [43, 'Rxc3#', true], [45, 'Qxd2#', true]]],
    ['d4 c6 c4 e6 Nc3 d6 Nf3 Nf6 Bg5 Nbd7 e3 h6 Bd3 Be7 Bh4 O-O Qe2 e5 Nd2 exd4 exd4 Qb6 Nf3 Qd8 O-O a6 a4 a5 c5 g5 Bg3 Re8 Qc2',
      [[13, 'hxg5', true, 'hxg5'], [17, 'a6', false], [15, 'hxg5', true], [31, 'gxh4', true]]],
  ]) {
    test('defense lists distinguish a date from a complete play after ' + score.slice(0, 2) + ' as ' + voice, () => {
      const ctx = game(score, voice);
      const [miss, other, first, last] = turns.map(([ply, threat, realThreat, bestReply]) =>
        Object.assign(ctx.history[ply - 1], { threat, realThreat, bestReply }));
      const opening = ctx.history[0].label, end = ' parried a real threat.';
      const proof = s => scrubText(s, ctx).checks.filter(c => c.token.includes('parried'));
      function fields(s, expected, context = ctx) {
        const review = { summary: s, headline: s, keyMoments: [{ ply: first.ply, comment: s }],
          strengths: [{ refs: [{ ply: miss.ply }], text: s }] };
        checkReview(review, context);
        assert.deepEqual([review.summary, review.headline, review.keyMoments[0].comment, review.strengths[0].text],
          Array(4).fill(expected), s);
      }
      function checkOpening(prefix, next, failedPrefix = prefix) {
        const yes = prefix + next + first.label + ' and ' + last.label + ' both' + end;
        const no = failedPrefix + next + miss.label + ' and ' + other.label + ' both' + end;
        assert.deepEqual(proof(yes).map(c => [c.ply, c.ok]), [[first.ply, true], [last.ply, true]], yes);
        assert.deepEqual(proof(no).map(c => [c.ply, c.ok]), [[miss.ply, false], [other.ply, false]], no);
        fields(yes, yes);
        fields(no, failedPrefix + '.');
      }
      // The conjunction belongs to the defense pair even when the opening
      // and its measured relation cannot stand alone after a written cut.
      for (const [a, b, action] of [[first, last, 'occurred'], [miss, other, 'happened']]) {
        for (const comma of ['', ',']) {
          for (const moves of [2, (a.ply - 1) / 2]) {
            const gap = 'exactly ' + moves + ' moves before';
            const s = opening + ' ' + action + comma + ' ' + gap + ' ' + a.label + ' and ' + b.label + ' both' + end;
            const v = scrubText(s, ctx);
            assert.equal(v.text, moves !== 2 && a === first ? s : '', s);
            fields(s, v.text);
            assert.deepEqual(proof(s).map(c => [c.ply, c.ok]), [[a.ply, a === first], [b.ply, b === last]], s);
            assert.deepEqual(v.checks.filter(c => c.token === gap).map(c => [c.ply, c.ok]), [[a.ply, moves !== 2]], s);
          }
        }
      }
      const pair = first.label + ' and ' + last.label + ' both' + end;
      const gap = (first.ply - 1) / 2, reply = ctx.history[1].label;
      for (const [from, measure, valid] of [
        ['White’s ' + opening, 'at most 2 moves', false],
        ["White's " + opening, 'at most ' + gap + ' moves', true],
        [opening, 'no more than ' + (gap + 1) + ' moves', true],
        [opening, 'more than ' + gap + ' moves', false],
        [opening, 'at least ' + (gap - 1) + ' moves', true],
        [opening, 'no fewer than ' + (gap + 1) + ' moves', false],
        [opening, 'exactly   two full moves', false],
        [opening, 'precisely ' + (gap === 21 ? 'twenty-one' : 'seven') + ' whole moves', true],
        [opening, 'exactly two more moves', false],
        [opening, 'less than ' + (gap + 1) + ' moves', true],
        ['Black’s ' + opening, 'exactly ' + gap + ' moves', false],
        ["White's " + reply, 'exactly ' + (2 * gap - 1) + ' plies', false],
        ["Black's " + reply, 'exactly ' + (2 * gap - 1) + ' plies', true],
        ['My ' + reply, 'at least  2 plies', voice === 'b'],
        [last.label, 'at most 100 moves', false],
      ]) {
        const s = from + ' occurred ' + measure + ' before ' + pair;
        assert.equal(scrubText(s, ctx).text, valid ? s : '', s);
        assert.deepEqual(proof(s).map(c => [c.ply, c.ok]), [[first.ply, true], [last.ply, true]], s);
        fields(s, valid ? s : '');
      }
      for (const [actor, white] of [["White's ", true], ['Black’s ', false], ['My ', voice === 'w'], ['Your ', voice === 'b']]) {
        for (const estimate of ['about ', 'maybe ', 'roughly ', 'exactly ', '']) {
          const when = estimate ? estimate + gap + ' moves ' : '';
          for (const ref of [opening, first.label, last.label]) {
            const s = (opening + ' occurred ' + when + 'before ' + pair).replace(ref, actor + ref);
            const v = scrubText(s, ctx);
            assert.equal(v.text, white ? s : '', s);
            assert.deepEqual(proof(s).map(c => [c.ply, c.ok]), [[first.ply, true], [last.ply, true]], s);
            fields(s, white ? s : '');
          }
        }
        fields(actor + first.label + ' and ' + last.label + ' both' + end, white ? actor + pair : '');
        const intro = actor + opening + ' opened the game';
        fields(intro + ', roughly ' + gap + ' moves before ' + pair, white ? intro + ', roughly ' + gap + ' moves before ' + pair : '');
      }
      for (const actor of ['Black played ', 'White played ']) {
        const s = opening + ' occurred about ' + gap + ' moves before ' + actor + pair;
        assert.deepEqual(proof(s).map(c => [c.ply, c.ok]), [[first.ply, true], [last.ply, true]], s);
        fields(s, actor.startsWith('White') ? s : '');
      }
      for (const action of ['moved the pawn up to rank four', 'moved the pawn up to rank 4',
        'advanced exactly two squares', 'advanced only two squares', 'advanced just two squares']) {
        for (const comma of ['', ',']) {
          const intro = opening + ' ' + action;
          for (const [bound, valid] of [['exactly ' + gap, true], ['exactly 2', false],
            ['up to ' + gap, true], ['at least ' + (gap + 1), false]]) {
            const measure = bound + ' moves before';
            const s = intro + comma + ' ' + measure + ' ' + pair;
            const v = scrubText(s, ctx);
            assert.equal(v.text, valid ? s : '', s);
            assert.deepEqual(v.checks.filter(c => c.token === measure).map(c => [c.ok, s.slice(...c.span)]),
              [[valid, measure]], s);
            fields(s, valid ? s : comma ? intro + '.' : '');
          }
        }
      }
      // The first named defense is not necessarily the earliest one.
      const between = ctx.history[first.ply], later = ctx.history[last.ply + 1];
      for (const [a, b] of [[first, last], [last, first]]) {
        const defenses = a.label + ' and ' + b.label + ' both' + end;
        for (const [intro, when, ordered] of [
          [opening, '', true], ['White’s ' + opening, 'about ' + gap + ' moves ', true],
          [later.label, '', false], ['White’s ' + later.label, 'about two moves ', false],
          [between.label, '', false], [b.label, '', false],
          [between.label, 'exactly ' + Math.abs(a.ply - between.ply) + ' plies ', false],
        ]) {
          const s = intro + ' occurred ' + when + 'before ' + defenses;
          const v = scrubText(s, ctx);
          assert.equal(v.text, ordered ? s : '', s);
          fields(s, v.text);
          assert.deepEqual(proof(s).map(c => [c.ply, c.ok]), [[a.ply, true], [b.ply, true]], s);
          const token = when.startsWith('exactly') ? when + 'before' : 'before';
          assert.deepEqual(v.checks.filter(c => c.token.endsWith('before')).map(c => [s.slice(...c.span), c.ok]),
            [[token, ordered]], s);
        }
      }
      for (const drop of [1, first.ply, last.ply]) {
        const sparse = { ...ctx, history: ctx.history.filter(m => m.ply !== drop) };
        for (const when of ['', 'about two moves ']) {
          const s = opening + ' occurred ' + when + 'before ' + pair;
          assert.equal(scrubText(s, sparse).text, '', s);
          fields(s, '', sparse);
        }
      }
      fields(opening + ' opened the game, ' + later.label + ' occurred before ' + pair,
        opening + ' opened the game.');
      const near = ctx.history.slice(first.ply - 3, first.ply - 1);
      for (const event of [...near, later]) {
        const earlier = event.ply < first.ply;
        for (const qualifier of ['not too long', 'not very long', 'not much', 'not far', 'not all that long',
          'after ' + opening + ' but shortly', 'after ' + reply + ' and about two moves']) {
          const s = event.label + ' was played ' + qualifier + ' before ' + pair;
          const v = scrubText(s, ctx);
          assert.equal(v.text, earlier ? s : '', s);
          fields(s, v.text);
          assert.deepEqual(v.checks.filter(c => c.token.endsWith('before')).map(c => [s.slice(...c.span), c.ok]),
            [['before', earlier]], s);
          assert.deepEqual(proof(s).map(c => [c.ply, c.ok]), [[first.ply, true], [last.ply, true]], s);
        }
        const s = event.label + ' was not played shortly before ' + pair;
        fields(s, earlier ? '' : s);
        fields(s, '', { ...ctx, history: ctx.history.filter(m => m !== event) });
      }
      for (const action of ['was played', 'was not played', 'wasn’t played', "wasn't played",
        'had not been played', 'hadn’t been played', "hadn't been played", 'did not happen', 'never occurred']) {
        for (const event of [opening, later.label]) {
          const s = event + ' ' + action + ' before ' + pair;
          const valid = (event === opening) === (action === 'was played');
          const v = scrubText(s, ctx);
          assert.equal(v.text, valid ? s : '', s);
          fields(s, v.text);
          const relation = v.checks.find(c => c.token.endsWith('before'));
          assert.equal(relation.ok, valid, s);
          assert.equal(s.slice(...relation.span), action === 'was played' ? 'before' : action + ' before');
          assert.deepEqual(proof(s).map(c => c.ply), [first.ply, last.ply]);
        }
      }
      for (const anchor of [opening, reply]) {
        for (const [subject, from, lower, upper] of [[miss.label, anchor, true, true],
          [later.label, anchor, true, false], [anchor, later.label, false, true]]) {
          for (const join of [' but ', ', but ', ' and ']) {
            const s = subject + ' was played after ' + from + join + 'before ' + pair;
            const v = scrubText(s, ctx);
            assert.equal(v.text, lower && upper ? s : '', s);
            fields(s, v.text);
            assert.deepEqual(v.checks.filter(c => c.token === 'after ' + from || c.token === 'before')
              .map(c => [s.slice(...c.span), c.ok]), [['after ' + from, lower], ['before', upper]], s);
            assert.deepEqual(proof(s).map(c => c.ply), [first.ply, last.ply]);
          }
        }
      }
      for (const drop of [1, miss.ply, first.ply, last.ply, later.ply]) {
        const sparse = { ...ctx, history: ctx.history.filter(m => m.ply !== drop) };
        for (const s of [later.label + ' wasn’t played before ' + pair,
          miss.label + ' was played after ' + opening + ' but before ' + pair]) {
          if (!s.includes(ctx.history[drop - 1].label)) continue;
          assert.equal(scrubText(s, sparse).text, '', s);
          fields(s, '', sparse);
        }
      }
      for (const action of ['advanced two squares', 'pushed ahead two']) {
        const fact = opening + ' ' + action;
        fields(fact + ', not more than 2 moves before ' + pair, fact + '.');
      }
      const timed = opening + ' occurred at least 2 moves before ' + pair;
      for (const drop of [1, first.ply, last.ply]) {
        assert.equal(scrubText(timed, { ...ctx, history: ctx.history.filter(m => m.ply !== drop) }).text, '');
      }
      for (const owner of ['', 'White’s ', 'Black’s ']) {
        const prefix = owner + opening + ' opened the game';
        fields(prefix + ', at most 2 moves before ' + pair, owner === 'Black’s ' ? '' : prefix + '.');
      }
      fields(opening + ' occurred exactly 2 moves before both ' + pair.replace(' both', ''), '');
      checkOpening(opening + ' pushed ahead two', ' and ' + gap + ' moves before ');
      fields(opening + ' advanced two exactly two moves before ' + pair, '');
      fields(opening + ' moved the pawn to rank four 2 moves before ' + pair, '');
      fields(opening + ' opened the game, exactly two moves before ' + pair, opening + ' opened the game.');
      checkOpening(opening + ' opened the game', ', exactly ' + (first.ply - 1) / 2 + ' moves before ');
      for (const action of ['moved a pawn', 'moved the pawn', 'opened a diagonal', 'opened the diagonal']) {
        for (const measure of ['moves', 'moments', 'two moves', 'two moments', 'many moves', 'half a dozen moves']) {
          for (const comma of ['', ',']) {
            checkOpening(opening + ' ' + action, comma + ' and ' + measure + ' later' + comma + ' ');
          }
        }
      }
      const [turn, spelled] = miss.ply === 29 ? [21, 'twenty-one'] : [7, 'seven'];
      for (const action of ['moved the pawn to rank four', 'moved the pawn to rank 4',
        'moved the pawn to the fourth rank', 'claimed space on rank four', 'advanced two', 'pushed ahead two']) {
        for (const next of [', maybe ' + turn + ' moves later ', ', perhaps ' + spelled + ' moves later, ',
          ' and half a dozen moves later ', ', and maybe ' + turn + ' moves later ', ', possibly ' + spelled + ' moves before ']) {
          checkOpening(opening + ' ' + action, next);
        }
      }
      const durations = ['six', 'half a dozen', 'a half dozen', 'about half a dozen',
        'eight and a half', 'between six and eight', 'eight to nine and a half', 'seven to eight', 'eight or so', 'somewhere around eight', 'a good eight'];
      const [early, earlier] = miss.ply === 29
        ? ['16.Kg2 moved the king', '9.Qb3 moved the queen']
        : ['2.c4 advanced two squares', '1.d4 advanced two squares'];
      for (const duration of durations) {
        for (const comma of ['', ',']) {
          const next = ' and ' + duration + ' moves later' + comma + ' ';
          checkOpening(early, next, earlier);
        }
      }
      const bounds = ['eight or more', 'at least eight', 'eight or fewer', 'eight or less', 'at most eight',
        '8 or more', '8 or fewer', 'a dozen or more', 'roughly eight or more', 'eight or possibly more',
        'eight or even fewer', 'eight or more quiet', 'eight, maybe nine', 'eight, maybe even nine',
        'eight, maybe a dozen', 'eight or even a few more', 'eight or considerably more'];
      const estimates = [...bounds, ...durations, 'eight', 'about eight', 'around eight', 'about 8', 'about a dozen', 'about eight and a half', 'nearly half a dozen',
        'a little over 8', 'fewer than ten', 'a mere two', 'almost twenty-one'];
      for (const duration of [...estimates.map(n => n + ' moves'), 'a few moves', 'a number of moves', 'a handful of moves',
        'half a dozen moves', 'a handful of pawn moves', 'moments', 'only moments', 'several short moves', 'a good while', 'some time', 'a couple of turns']) {
        const when = ' ' + duration + ' earlier';
        for (const middle of [first, other]) {
          const pair = middle.label + ' and ' + last.label;
          const list = miss.label + ' made' + when + ', ' + pair + ' all' + end;
          const pairProof = [[middle.ply, middle === first], [last.ply, true]];
          assert.deepEqual(proof(list).map(c => [c.ply, c.ok]), [[miss.ply, false], ...pairProof], list);
          fields(list, '');
          for (const action of ['advanced two squares', 'claimed central territory']) {
            const prefix = opening + ' ' + action + when;
            const independent = prefix + ', and ' + pair + ' both' + end;
            assert.deepEqual(proof(independent).map(c => [c.ply, c.ok]), pairProof, independent);
            fields(independent, middle === first ? independent : prefix + '.');
          }
        }
      }
      for (const duration of ['', ' some time', ' many moves', ' a number of moves']) {
        for (const action of ['claimed central territory', 'claimed central space', 'opened proceedings',
          'moved two steps', 'started things off', 'established a foothold in the middle']) {
          const prefix = opening + ' ' + action + duration + ' earlier';
          const yes = prefix + ', and ' + first.label + ' and ' + last.label + ' both' + end;
          const no = prefix + ', but ' + miss.label + ' and ' + other.label + ' both' + end;
          assert.deepEqual(proof(yes).map(c => c.ply), [first.ply, last.ply], yes);
          assert.deepEqual(proof(no).map(c => c.ply), [miss.ply, other.ply], no);
          fields(yes, yes);
          fields(no, prefix + '.');
        }
      }
      for (const modifier of ['moments earlier', 'a moment earlier', 'moves earlier', 'seconds before', 'analyzed earlier',
        'highlighted earlier in the game', 'highlighted in red', 'considered a mistake', 'rated a mistake',
        'once considered a mistake', 'marked a mistake', 'made earlier', 'made several moves earlier',
        'made some time earlier', 'made a while earlier', 'made quite a while ago', 'made a little earlier',
        'made a few opening moves earlier', 'made a few game turns earlier', 'made a couple of moves back',
        'made three or four moves earlier', 'made an unusually large number of moves earlier', 'made a bit earlier', 'discussed briefly earlier', 'examined closely earlier', 'examined very closely earlier',
        'left on the board', 'set aside earlier', 'highlighted just moments earlier',
        'played a few moves earlier', 'played the turn before', 'played a full seven moves earlier',
        'played several turns earlier', 'listed a minute ago', 'played that turn', 'described above', 'discussed a few turns earlier']) {
        const s = miss.label + ' ' + modifier + ', ' + first.label + ' and ' + last.label + ' all' + end;
        assert.deepEqual(proof(s).map(c => [c.ply, c.ok]), [[miss.ply, false], [first.ply, true], [last.ply, true]]);
        fields(s, '');
        fields(s.replace(first.label, other.label), '');
      }
      const origin = opening.at(-2) + '2';
      for (const action of ['advanced from ' + origin, 'started on ' + origin, 'advanced to ' + opening.slice(-2),
        'advanced from ' + origin + ' to ' + opening.slice(-2), 'advanced by two squares', 'advances by 2 squares',
        'advanced a pawn two moves earlier', 'advanced two squares much earlier',
        'advanced two squares just before that', 'moved a pawn just before that',
        'advanced two squares earlier', 'advanced by two squares earlier', 'earlier advanced two squares',
        'claimed central space earlier', 'opened a line earlier in the game', 'moved a pawn earlier in the game',
        'opened with a pawn', 'advances a pawn', 'advanced a pawn', 'starts it all', 'started it all',
        'advanced two squares', 'advances 2 squares', 'claimed central space', 'claims valuable central space',
        'opened lines for the bishop', 'opens lines', 'moved a pawn', 'moved the pawn two squares',
        'moves the pawn two squares', 'freed the bishop', 'mobilized a pawn', 'vacated a square']) {
        const prefix = opening + ' ' + action;
        for (const join of [', and ', ', but ']) {
          const s = prefix + join + first.label + ' and ' + last.label + ' both' + end;
          assert.deepEqual(proof(s).map(c => [c.ply, c.ok]), [[first.ply, true], [last.ply, true]]);
          fields(s, s);
          fields(s.replace(first.label, miss.label), prefix + '.');
        }
      }
      const neither = (a, b) => 'neither ' + a.label + ' nor ' + b.label + ' ever' + end;
      const deny = 'it is false that ';
      for (const date of ['after ' + opening + ' was played', 'following ' + opening + ' in the opening', 'after ' + opening + ' on ply 1',
        ...['were played', 'were both played', 'had both been played'].map(phrase =>
          'after ' + opening + ' and ' + ctx.history[1].label + ' ' + phrase)]) {
        for (const lead of [deny + date + ', ', date + ', ' + deny]) {
          const s = lead + neither(first, last);
          paired(ctx, s, lead + neither(miss, other), miss.ply);
          paired(ctx, lead + first.label + ' never' + end, lead + miss.label + ' never' + end);
          assert.deepEqual(proof(s).map(c => [c.ply, c.span, c.token]),
            [[first.ply, [s.indexOf(deny), s.length - 1], s.slice(s.indexOf(deny), -1)]]);
        }
        paired(ctx, date + ', ' + neither(miss, other), date + ', ' + neither(first, last));
      }
      const lead = deny + 'after ' + opening + ' was played, ';
      delete first.threat;
      fields(opening + ' advanced two squares earlier, and ' + first.label + ' and ' + last.label + ' both' + end,
        opening + ' advanced two squares earlier.');
      fields(miss.label + ' considered a mistake, ' + first.label + ' and ' + last.label + ' all' + end, '');
      fields(opening + ' advanced by two squares, and ' + first.label + ' and ' + last.label + ' both' + end,
        opening + ' advanced by two squares.');
      fields(opening + ' freed the bishop, and ' + first.label + ' and ' + last.label + ' both' + end,
        opening + ' freed the bishop.');
      fields(miss.label + ' played a few moves earlier, ' + first.label + ' and ' + last.label + ' all' + end, '');
      fields(opening + ' advanced two squares, and ' + first.label + ' and ' + last.label + ' both' + end,
        opening + ' advanced two squares.');
      assert.deepEqual(proof(lead + neither(first, last)).map(c => c.ply), [last.ply]);
      fields(lead + first.label + ' never' + end, '');
      delete last.threat;
      fields(lead + neither(first, last), '');
      assert.equal(scrubText(lead + neither(first, last), ctx).text, '');
    });
  }
}

for (const voice of ['b', 'w']) {
  test('a named live capture must win the selected target with the stated piece as ' + voice, () => {
    for (const [fen, move, by, king, rook, empty] of [
      ['8/2bPk3/K3P2p/8/6pP/6r1/6P1/8 w - - 2 48', 'Ka7', 'b', 'e6', 'g2', 'd4'],
      ['8/6p1/6R1/6Pp/8/k3p2P/2BpK3/8 b - - 2 48', 'Ka2', 'w', 'e3', 'g7', 'd5'],
    ]) {
      const ctx = game(move, voice, fen);
      const [mine, theirs] = voice === by ? ['My', 'your'] : ['Your', 'my'];
      const claim = (piece, square) =>
        mine + ' ' + piece + ' can take not ' + theirs + ' ' + king + ' pawn but the pawn on ' + square + ' for free.';
      const actor = voice === by ? 'I' : 'You';
      const withPiece = piece => actor + ' can take ' + theirs + ' ' + king + ' pawn for free with ' +
        mine.toLowerCase() + ' ' + piece + '.';
      for (const join of [', and ', ', while ', ', but ']) {
        for (const reversed of [false, true]) for (const target of [rook, empty, king]) {
          const clauses = [
            mine + ' rook can take not ' + theirs + ' ' + (target === rook ? king : rook) +
              ' pawn but ' + theirs + ' ' + target + ' pawn for free',
            mine + ' king can take the pawn on ' + king + ' for free',
          ];
          const s = (reversed ? clauses.reverse() : clauses).join(join) + '.';
          const v = scrubText(s, ctx);
          assert.equal(v.text, target === rook ? s : '', s);
          const checks = v.checks.filter(c => c.kind === 'free material');
          assert.equal(checks.length, 2, s);
          for (const c of checks) assert.equal(s.slice(...c.span), c.token);
          const [r, k] = reversed ? checks.reverse() : checks;
          assert.equal(r.ok, target === rook, s);
          if (r.ok) assert.ok(r.via.includes('Rx' + rook), r.via);
          assert.ok(k.ok && k.via.includes('Kx' + king), s);
          const review = { summary: s, keyMoments: [{ ply: 1, comment: s }] };
          checkReview(review, ctx);
          assert.deepEqual([review.summary, review.keyMoments[0].comment], [v.text, v.text], s);
        }
      }
      for (const join of [', while ', ', whereas ']) {
        const second = join + mine.toLowerCase() + ' king can take the pawn on ' + king + ' for free.';
        for (const target of [rook, empty, king]) {
          const first = mine + ' rook can take not ' + theirs + ' h4 pawn but ' + theirs + ' ' + target + ' pawn';
          const s = first + second;
          const v = scrubText(s, ctx);
          const [legal, gain] = v.checks.filter(c => ['legal capture', 'free material'].includes(c.kind));
          assert.equal(legal.kind, 'legal capture', s);
          assert.equal(legal.ok, target === rook, s);
          assert.equal(s.slice(...legal.span), theirs + ' ' + target + ' pawn');
          assert.ok(gain.ok && gain.via.startsWith('Kx' + king), s);
          assert.equal(v.text, target === rook ? s : '', s);
          const review = { summary: s, keyMoments: [{ ply: 1, comment: s }] };
          checkReview(review, ctx);
          assert.deepEqual([review.summary, review.keyMoments[0].comment], [v.text, v.text], s);
          if (target !== rook) continue;
          assert.ok(legal.via.startsWith('Rx' + rook));
          assert.equal(scrubText(first.replace('rook', 'bishop') + second, ctx).text, '');
          if (by === 'b') {
            // Kh2 protects g2. Rxg2 is legal, but Kxg2 takes the rook.
            const protectedPawn = game('Kh2', voice, '8/2bPk3/4P2p/8/6pP/6r1/6P1/7K w - - 2 48');
            paired(protectedPawn, s, first + ' for free' + second);
          }
        }
      }
      const yes = claim('rook', rook);
      for (const [s, ok] of [[yes, true], [claim('rook', empty), false], [claim('bishop', rook), false],
        [withPiece('king'), true], [withPiece('rook'), false], [claim('king', rook), false], [mine + ' king can take the pawn on ' + king + ' for free.', true],
        [mine + ' rook can take ' + theirs + ' ' + king + ' pawn for free.', false]]) {
        const v = scrubText(s, ctx);
        assert.equal(v.text, ok ? s : '', s);
        const checks = v.checks.filter(c => c.kind === 'free material');
        assert.equal(checks.length, 1);
        assert.equal(checks[0].ok, ok);
        assert.equal(s.slice(...checks[0].span), checks[0].token);
        const review = { summary: s, headline: s, keyMoments: [{ ply: 1, comment: s }], strengths: [{ refs: [{ ply: 1 }], text: s }] };
        checkReview(review, ctx);
        assert.deepEqual([review.summary, review.headline, review.keyMoments[0].comment, review.strengths[0].text],
          Array(4).fill(ok ? s : ''), s);
      }
      assert.equal(scrubText(yes, ctx).checks.find(c => c.kind === 'free material').via, 'Rx' + rook + ' wins material on ' + rook);
      // The rook can still capture on the selected square, but the king takes back.
      if (by === 'b') {
        const protectedPawn = game('Kh2', voice, '8/2bPk3/4P2p/8/6pP/6r1/6P1/7K w - - 2 48');
        assert.equal(scrubText(yes, protectedPawn).text, '');
      }
    }
  });
}

for (const voice of ['b', 'w']) {
  test('a free capture retains the origin, target, position and polarity as ' + voice, () => {
    for (const [fen, move, promotion, by, king, rook, k, r] of [
      ['8/2bPk3/K3P2p/8/6pP/6r1/6P1/8 w - - 2 48', 'Ka7', 'd8=N', 'b', 'e7', 'g3', 'e6', 'g2'],
      ['8/6p1/6R1/6Pp/8/k3p2P/2BpK3/8 b - - 2 48', 'Ka2', 'd1=N', 'w', 'e2', 'g6', 'e3', 'g7'],
    ]) {
      const live = game(move, voice, fen);
      const [mine, theirs, play] = voice === by ? ['my', 'your', 'you play'] : ['your', 'my', 'I play'];
      const take = (actor, sq, verb = 'can') => actor + ' ' + verb + ' take ' + theirs + ' ' + sq + ' pawn for free.';
      const a = mine + ' rook on ' + rook, b = mine + ' king on ' + king;
      for (const actor of [a, 'the rook', 'the rook from ' + rook, mine + ' ' + rook + ' rook']) {
        paired(live, take(actor, r), take(actor, k));
        paired(live, 'It is false that ' + take(actor, k), 'It is false that ' + take(actor, r));
        paired(live, take(actor, k, 'cannot'), take(actor, r, 'cannot'));
        paired(live, take(actor, k, 'can’t'), take(actor, r, 'can’t'));
      }
      const [side, other] = by === 'b' ? ['Black', 'White'] : ['White', 'Black'];
      for (const mark of ["'", '’']) {
        for (const description of ['rook', 'rook on ' + rook, 'g-file rook', 'rook on the g-file']) {
          const own = side + mark + 's ' + description;
          const wrong = other + mark + 's ' + description;
          paired(live, take(own, r), take(wrong, r));
          paired(live, take(own, k, 'cannot'), take(wrong, k, 'cannot'));
          const withRook = who => side + ' can take the ' + r + ' pawn with ' + who + ' for free.';
          paired(live, withRook(own), withRook(wrong));
        }
      }
      for (const description of ['g-file rook', 'rook on the g-file', 'rook on the g file', 'rook sitting on the g-file']) {
        const actor = mine + ' ' + description;
        const wrong = actor.replace(/\bg\b/, 'h');
        paired(live, take(actor, r), take(wrong, r));
        paired(live, take(actor, r), take(actor, k));
        paired(live, take(actor, r), take(actor, 'd4'));
        if (by === 'b') {
          const two = game('Ka7', voice, '8/2bPk3/K3P2p/8/6pP/6rr/6P1/8 w - - 2 48');
          paired(two, take(actor, r), take(wrong, r));
          const protectedPawn = game('Kh2', voice, '8/2bPk3/4P2p/8/6pP/6r1/6P1/7K w - - 2 48');
          paired(protectedPawn, take(actor, r, 'cannot'), take(actor, r));
        }
      }
      paired(live, take(a, r), take(mine + ' h-file rook on ' + rook, r));
      paired(live, take(a, r), take(mine + ' ' + rook + ' rook on the h-file', r));
      for (const where of ['sitting right there on', 'waiting there on', 'still sitting on', 'there on']) {
        const located = mine + ' rook ' + where + ' ' + rook;
        const wrong = 'h' + rook[1];
        paired(live, take(located, r), take(located.replace(rook, wrong), r));
        paired(live, take(located, r), take(located.replace('rook', wrong + ' rook'), r));
        paired(live, take(located, r), take(located, k));
        if (by === 'b') {
          const protectedPawn = game('Kh2', voice, '8/2bPk3/4P2p/8/6pP/6r1/6P1/7K w - - 2 48');
          paired(protectedPawn, take(located, r, 'cannot'), take(located, r));
        }
      }
      paired(live, take(b, k), take(b, r));
      paired(live, take(a, r), take(mine + ' rook on ' + king, r));
      paired(live, take(a, r), take(theirs + ' rook on ' + rook, r));
      paired(live, take(a, r), take(a, r).replace('for free', 'for free with check'));
      const before = { voss: voice, history: [], fens: [fen] };
      const follow = (san, actor, sq) => 'If ' + play + ' ' + san + ', ' + take(actor, sq);
      for (const [san, actor, sq, ok] of [[move, a, r, true], [move, b, k, true],
        [promotion, a, r, true], [promotion, b, k, false]]) {
        const s = follow(san, actor, sq), v = scrubText(s, before);
        assert.equal(v.text, ok ? s : '', s);
        assert.equal(v.checks.find(c => c.kind === 'free material').ok, ok);
        assert.equal(v.checks.find(c => c.token === san).origin, fen);
      }
      for (const verb of ['can', 'cannot']) {
        assert.equal(scrubText(take(a, r, verb), { voss: voice, history: [], fens: [] }).text, '');
      }
      const siblings = follow(move, b, k).slice(0, -1) + ' and ' + follow(promotion, b, k);
      const gains = scrubText(siblings, before).checks.filter(c => c.kind === 'free material');
      assert.deepEqual(gains.map(c => c.ok), [true, false]);
      const both = (one, two) => one.slice(0, -' for free.'.length) + ' and ' + two;
      for (const [one, two, results] of [[take(a, r), take(b, k), [true, true]],
        [take(a, k), take(b, k), [false, true]], [take(b, k), take(a, k), [true, false]]]) {
        const s = both(one, two);
        assert.deepEqual(scrubText(s, live).checks.filter(c => c.kind === 'free material').map(c => c.ok), results);
        const review = { summary: s };
        checkReview(review, live);
        assert.equal(review.summary, results.every(Boolean) ? s : '');
      }
      const shared = both(follow(move, a, r), take(b, k));
      assert.deepEqual(scrubText(shared, before).checks.filter(c => c.kind === 'free material').map(c => c.ok), [true, true]);
      const contrast = a + ' can take not ' + theirs + ' ' + k + ' pawn but the pawn on ' + r + ' for free.';
      paired(live, contrast, 'It is false that ' + contrast);
      const later = game(move + (by === 'b' ? ' Bd8' : ' Bd1'), voice, fen);
      const dated = 'After ' + live.history[0].label + ', ';
      paired(later, dated + take(a, r), take(a, r));
      paired(later, dated + take(b, k), dated + take(a, k));
    }
  });
}

for (const voice of ['b', 'w']) {
  test('free captures share the position, not a requirement to give check, as ' + voice, () => {
    const fen = '8/2bPk3/K3P2p/8/6pP/6r1/6P1/8 w - - 2 48';
    const before = game('Bc7', voice, '8/3Pk3/Kb2P2p/8/6pP/6r1/6P1/8 b - - 1 47');
    const late = game('Ka7 Bd8 Ka8 Rb3 g3 Kxe6 h5', voice, fen);
    const [my, your, play] = voice === 'b' ? ['my', 'your', 'you play'] : ['your', 'my', 'I play'];
    const king = my + ' king can take ' + your + ' e6 pawn';
    const rook = my + ' rook can take ' + your + ' g2 pawn';
    const later = rook.replace('g2', 'g3');
    const free = ' for free.';
    for (const [ctx, intro] of [[late, 'After 48.Ka7'], [late, 'Following 48.Ka7'], [before, 'If ' + play + ' Ka7']]) {
      const contrast = ', whereas ' + king + free;
      paired(ctx, intro + ', ' + rook + contrast, intro + ', ' + later + contrast);
      paired(ctx, intro + ', ' + later.replace('can', 'cannot') + contrast,
        intro + ', ' + rook.replace('can', 'cannot') + contrast);
      for (const price of ['', ' for free']) {
        const prefix = intro + ', ' + king + price + ' and ';
        paired(ctx, prefix + rook + free, prefix + later + free, ctx.history.length);
        paired(ctx, prefix + later.replace('can', 'cannot') + free, prefix + rook.replace('can', 'cannot') + free, ctx.history.length);
      }
    }
    const now = ', while now ' + later + free;
    paired(late, 'After 48.Ka7, ' + king + now, 'After 48.Ka7, ' + king.replace('e6', 'g2') + now);
    const first = 'After 48.Ka7, ' + king + ' for free and ';
    for (const [lead, tail] of [['after 50.g3, ', ''], ['', ' after 50.g3'], ['now ', ''], ['', ' now']]) {
      paired(late, first + lead + later + ' for free' + tail + '.', first + lead + rook + ' for free' + tail + '.');
    }
    const live = game('Ka7', voice, fen);
    const checking = { voss: voice, history: [], fens: ['7k/8/8/8/8/6r1/K5P1/8 b - - 0 1'] };
    for (const modifier of ['without check', 'without giving check', 'but not with check']) {
      const no = rook + ' for free, ' + modifier + '.', yes = rook + ' for free with check.';
      paired(live, no, yes);
      for (const [ctx, ok] of [[checking, false], [before, false], [live, true]]) {
        assert.equal(scrubText(no, ctx).text, ok ? no : '');
      }
      assert.equal(scrubText(yes, checking).text, yes);
    }
    paired(live, rook + ' for free with ease.', rook + ' for free with ' + my + ' king.');
    paired(live, rook + ' with ease for free.', rook + ' with check for free.');
  });
}

for (const voice of ['b', 'w']) {
  test('a local position and a named instrument constrain each capture as ' + voice, () => {
    const fen = '8/2bPk3/K3P2p/8/6pP/6r1/6P1/8 w - - 2 48';
    const [i, my, your, play] = voice === 'b' ? ['I', 'my', 'your', 'you play'] : ['You', 'your', 'my', 'I play'];
    const opening = 'After 48.Ka7, ' + my + ' king can take ' + your + ' e6 pawn for free';
    const take = my + ' rook can take ' + your + ' g2 pawn for free';
    const live = game('Ka7', voice, fen);
    for (const score of ['Ka7 Bd8 Ka8 Rb3 g3', 'Ka7 Bd8 Ka8 Rb3 g3 Kxe6 h5']) {
      const ctx = game(score, voice, fen);
      for (const position of ['in the current position', 'on the current board', 'on this turn',
        'now', 'at present', 'on this board', 'as things stand', 'at the moment']) {
        for (const clause of [position + ' ' + take, take + ' ' + position]) {
          const s = opening + ', but ' + clause + '.';
          paired(ctx, s.replace('g2', 'g3'), s);
        }
      }
      paired(ctx, opening + ' and ' + take + '.', opening + ' and ' + take.replace('g2', 'g3') + '.');
      const second = opening + ', but after 50.g3, ' + take + '.';
      paired(ctx, second.replace('g2', 'g3'), second);
    }
    for (const prefix of ['that', 'this', 'only ' + my, 'just ' + my, 'the']) {
      const verb = i + ' can take ' + your + ' g2 pawn';
      for (const claim of [verb + ' for free with ' + prefix + ' rook.', verb + ' with ' + prefix + ' rook on g3 for free.']) {
        const bad = claim.replace('rook', 'king').replace('on g3', 'on e7');
        paired(live, claim, bad);
        paired(live, bad.replace('can', 'cannot'), claim.replace('can', 'cannot'));
        const before = { voss: voice, fens: [fen], history: [] };
        const intro = 'If ' + play + ' Ka7, ';
        assert.equal(scrubText(intro + claim, before).text, intro + claim);
        assert.equal(scrubText(intro + bad, before).text, '');
        for (const v of ['can', 'cannot']) {
          const missing = claim.replace('can', v);
          assert.equal(scrubText(missing, { ...before, fens: [] }).text, '');
          if (missing.includes('on g3')) assert.equal(scrubText(missing.replace('on g3', 'on h3'), live).text, '');
        }
      }
    }
  });
}

for (const voice of ['b', 'w']) {
  test('capture price, rank and owner follow the local subject as ' + voice, () => {
    for (const [by, fen, start, defended, save, rank, wrong, dest, otherPawn] of [
      ['b', '8/2bPk3/K3P1r1/8/6pP/6r1/6P1/8 w - - 2 48', 'Ka7',
        '8/2bPk3/4P2p/8/6pP/6r1/6P1/7K w - - 2 48', 'Kh2', 'third', 'sixth', 'g2', 'e6'],
      ['w', '8/6p1/6R1/6Pp/8/k3p1R1/2BpK3/8 b - - 2 48', 'Ka2',
        '7k/6p1/6R1/6Pp/8/4p2P/2BpK3/8 b - - 2 48', 'Kh7', 'sixth', 'third', 'g7', 'e3'],
    ]) {
      const live = game(start, voice, fen);
      const [mine, yours] = voice === by ? ['My', 'your'] : ['Your', 'my'];
      const actor = mine + ' ' + rank + '-rank rook';
      const take = ' can take ' + yours + ' ' + dest + ' pawn';
      const paid = take + ' for free.';
      paired(live, actor + paid, actor.replace(rank, wrong) + paid);
      paired(live, actor + ', not ' + mine + ' king,' + paid, mine + ' king, not ' + actor + ',' + paid);
      paired(live, actor + ' bearing down on ' + dest + paid,
        actor.replace(rank, wrong) + ' bearing down on ' + dest + paid);
      paired(live, actor + paid, actor.replace(mine, yours) + paid);
      paired(live, actor + paid, actor + paid.replace(dest, otherPawn));
      const first = actor + ' cannot take ' + yours + ' ' + otherPawn + ' pawn but ';
      paired(live, first + 'it' + paid, first + mine + ' king' + paid);
      paired(game(save, voice, defended), actor + take + '.', actor + paid);
      const square = by === 'b' ? 'g3' : 'g6';
      const rook = mine + ' rook at ' + square, king = mine + ' king at ' + (by === 'b' ? 'e7' : 'e2');
      for (const price of ['.', ' for free.']) {
        const end = take + price;
        for (const comma of ['', ',']) {
          const contrast = comma + ' rather than ';
          paired(live, rook + contrast + king + comma + end, king + contrast + rook + comma + end);
        }
        for (const subject of [mine + ' rook down on ' + square, rook + ', for example,', rook + ', aiming at ' + dest + ',']) {
          paired(live, subject + end, subject.replace(square, square.replace('g', 'h')) + end);
        }
        paired(live, first + 'it' + end, first + mine + ' king' + end);
      }
      const protectedBoard = game(save, voice, defended);
      paired(protectedBoard, rook + ', for example,' + take + '.', rook + ', for example,' + paid);
    }
  });
}

test('a named pin uses the dated verdict once and keeps a separate pinner check', () => {
  const fen = 'r4rk1/4p3/8/8/8/2B1R3/8/1K6 w - - 0 1';
  for (const voice of ['w', 'b']) {
    const owner = voice === 'w' ? 'your' : 'my';
    for (const subject of [owner + ' pawn on e7', owner + ' e7 pawn']) {
      for (const [line, date, pinned] of [['Kc2 Ra5', '1...Ra5', false], ['Kc2 Ra5 Bb4 Ra6', '2...Ra6', true]]) {
        const ctx = game(line, voice, fen);
        const fact = 'after ' + date + ', ' + subject + ' is pinned and hanging.';
        const denial = "It's false that " + fact;
        paired(ctx, pinned ? fact : denial, pinned ? denial : fact);
        const checks = verifyText(pinned ? fact : denial, ctx).checked;
        assert.equal(checks.filter(c => /pawn/.test(c.token)).length, 1);
        if (pinned) {
          assert.ok(checks.some(c => c.token === 'hanging' && c.ok));
          assert.equal(verifyText(subject + ' is pinned by the queen.', ctx).ok, false);
        }
      }
    }
  }
});

test('a dated passive pin binds the source and target before negation', () => {
  const fen = 'r4rk1/4p3/8/8/8/2B1R3/8/1K6 w - - 0 1';
  for (const voice of ['w', 'b']) {
    const ctx = game('Kc2 Ra5 Bb4 Ra6', voice, fen);
    const [white, black] = voice === 'w' ? ['my', 'your'] : ['your', 'my'];
    const bishop = white + ' bishop on b4', rook = white + ' rook on e3';
    for (const subject of ['e7', black + ' e7 pawn', 'the pawn on e7']) {
      const date = 'After 2...Ra6, ';
      const fact = subject + ' is pinned by ';
      paired(ctx, date + fact + bishop + '.', date + fact + rook + '.');
      for (const lead of ["It isn't true that after 2...Ra6, ", date + 'it’s false that ']) {
        const yes = lead + fact + rook + '.';
        paired(ctx, yes, lead + fact + bishop + '.');
        const pins = verifyText(yes, ctx).checked.filter(c => /pinned/.test(c.token));
        assert.equal(pins.length, 1);
        assert.deepEqual(pins[0].span, [lead.startsWith(date) ? date.length : 0, yes.length - 1]);
      }
      paired(ctx, date + subject + ' wasn’t pinned by ' + rook + '.',
        date + subject + " wasn't pinned by " + bishop + '.');
    }
    const pin = 'After 2...Ra6, e7 is pinned ';
    const to = 'to ' + black + ' rook on f8';
    for (const other of [black + ' bishop on b4', white + ' bishop on c3', white + ' rook on b4']) {
      paired(ctx, pin + to + ' by ' + bishop + '.', pin + to + ' by ' + other + '.');
    }
    paired(ctx, pin + 'by ' + bishop + ' ' + to + '.', pin + 'by ' + bishop + ' to the king.');
    paired(ctx, pin + 'by ' + bishop + ' and e7 is hanging.', pin + 'by ' + rook + ' and e7 is hanging.');
  }
});

test('modifiers belong to the date inside a denial, including a colored pin relation', () => {
  const fen = 'r4rk1/4p3/8/8/8/2B1R3/8/1K6 w - - 0 1';
  for (const voice of ['w', 'b']) {
    const ctx = game('Kc2 Ra5 Bb4 Ra6', voice, fen);
    for (const lead of ["It isn't true that right after 2...Ra6, ", 'It’s false that immediately after 2...Ra6, ',
      "It's false that even at ply 4, ", "Right after 2...Ra6, it isn’t true that "]) {
      const claim = lead + 'the black pawn on e7 is ';
      const yes = claim + 'pinned by the white rook on e3.';
      paired(ctx, yes, claim + 'pinned by the white bishop on b4.');
      paired(ctx, claim + 'no longer pinned.', claim + 'still pinned.');
      const pins = verifyText(yes, ctx).checked.filter(c => /pinned/.test(c.token));
      assert.equal(pins.length, 1);
      assert.deepEqual(pins[0].span, [lead.toLowerCase().indexOf('it'), yes.length - 1]);
    }
    const after = "It's false that right after 2...Ra6, Black's pawn on e7 isn't pinned by ";
    paired(ctx, after + 'the white bishop on b4.', after + 'the black bishop on b4.');
    const two = 'After 1...Ra5, e7 is not pinned, but it’s false that even after 2...Ra6, e7 is pinned by ';
    paired(ctx, two + 'the white rook on e3.', two + 'the white bishop on b4.');
  }
});

test('a coordinated hanging predicate has its own subject, sign and board evidence', () => {
  // Before castling the king can take back on e7. After Bxb4 the
  // relative pin to f8 also leaves the pawn available for free.
  const fen = '4k2r/4p3/8/r7/1p2R3/8/3B4/6K1 w k - 0 21';
  for (const voice of ['w', 'b']) {
    const ctx = game('Re3 O-O Bxb4 Ra6', voice, fen);
    const [white, black] = voice === 'w' ? ['my', 'your'] : ['your', 'my'];
    for (const [date, source, wins] of [['21.Re3', 'rook on e3', false], ['22...Ra6', 'bishop on b4', true]]) {
      const lead = 'After ' + date + ', ' + black + ' e7 pawn is pinned by ' + white + ' ' + source;
      for (const [positive, negative] of [
        [' and hanging', ', but not hanging'], [' and is hanging', ' but isn’t hanging'],
        [' and also hanging', ' and is not hanging'], [', and e7 is hanging', ", and e7 isn't hanging"],
        [' and the pawn on e7 is hanging', ' and the black pawn on e7 is not hanging'],
        [' and the pawn is hanging', ' but ' + black + ' pawn is not hanging'],
      ]) {
        const yes = lead + (wins ? positive : negative) + '.', no = lead + (wins ? negative : positive) + '.';
        paired(ctx, yes, no);
        paired(ctx, "It's false that " + no, "It's false that " + yes);
        for (const s of [yes, no]) {
          const checks = verifyText(s, ctx).checked.filter(c => /pinned|hanging/.test(c.token));
          assert.deepEqual(checks.map(c => c.ok), [true, s === yes]);
          for (const c of checks) assert.equal(s.slice(...c.span), c.token);
        }
      }
    }
    const line = 'After 22...Ra6, e7 is pinned by the white bishop on b4';
    paired(ctx, line + ' but the rook on a6 is not hanging.', line + ' and the rook on a6 is hanging.');
    paired(ctx, line + ' and the pawn is hanging.', line + ' and the queen is not hanging.');
    paired(ctx, line + ' and not by the rook on e3.', line + ' and not by the bishop on b4.');
  }
});

test('a dated hanging receipt establishes the whole victim before either sign', () => {
  const fen = '4k2r/4p1b1/8/r7/1p2R3/8/3B4/6K1 w k - 0 21';
  for (const voice of ['w', 'b']) {
    const ctx = game('Re3 O-O Bxb4 Ra6', voice, fen);
    const [white, black] = voice === 'w' ? ['my', 'your'] : ['your', 'my'];
    const lead = 'After 22...Ra6, ';
    for (const noun of [black + ' pawn on e7', 'the black pawn on e7', 'Black’s e7 pawn']) {
      const fact = noun + ' is hanging';
      paired(ctx, lead + fact + '.', lead + noun + " isn't hanging.");
      const checks = verifyText(lead + fact + '.', ctx).checked.filter(c => /hanging/.test(c.token));
      assert.equal(checks.length, 1);
      assert.equal(checks[0].token, fact);
      assert.deepEqual(checks[0].span, [lead.length, lead.length + fact.length]);
    }
    for (const noun of [white + ' pawn on e7', black + ' bishop on e7', 'the white pawn on e7', black + ' f7 pawn on e7',
      'your knight on e7', 'the black pawn on d7']) {
      for (const sign of [' is hanging.', ' isn’t hanging.']) {
        paired(ctx, lead + 'e7 is hanging.', lead + noun + sign);
      }
    }
    paired(ctx, 'After 21.Re3, the black pawn on e7 is not hanging.',
      'After 21.Re3, the black pawn on e7 is hanging.');
  }
});

test('a changed hanging subject needs its own unique victim on the cited board', () => {
  for (const voice of ['w', 'b']) {
    const [white, black] = voice === 'w' ? ['my', 'your'] : ['your', 'my'];
    for (const [rank, unique] of [['4p1b1', true], ['1b2p1b1', false]]) {
      const ctx = game('Re3 O-O Bxb4 Ra6', voice, '4k2r/' + rank + '/8/r7/1p2R3/8/3B4/6K1 w k - 0 21');
      for (const [date, source, wins] of [['21.Re3', 'rook on e3', false], ['22...Ra6', 'bishop on b4', true]]) {
        const pin = 'After ' + date + ', ' + black + ' e7 pawn is pinned by ' + white + ' ' + source;
        const bishop = pin + ', but ' + black + ' bishop';
        const denial = bishop + " isn't hanging.";
        const named = bishop + " on g7 isn't hanging.";
        paired(ctx, named, bishop + ' is hanging.');
        paired(ctx, unique ? denial : named, unique ? bishop + ' on e7 isn’t hanging.' : denial);
        const dateLead = 'After ' + date + ', ' + black + ' bishop';
        paired(ctx, dateLead + (unique ? " isn't hanging." : " on g7 isn't hanging."),
          dateLead + (unique ? ' is hanging.' : " isn't hanging."));
        const checks = verifyText(unique ? denial : named, ctx).checked.filter(c => c.span);
        assert.equal(checks.length, 2);
        assert.match(checks[1].via, /g7/);
        assert.equal((unique ? denial : named).slice(...checks[1].span), checks[1].token);
        paired(ctx, pin + (wins ? ' and is now hanging.' : " but it isn't hanging."),
          pin + (wins ? ' and is hanging on f7.' : ' and is now hanging.'));
        const absent = { ...ctx, history: ctx.history.filter(h => !h.label.startsWith(date)) };
        for (const end of [" isn't hanging.", ' is hanging.']) {
          assert.equal(verifyText(bishop + end, absent).ok, false);
        }
      }
    }
  }
});

test('a matching named taker subsumes only the same successful hanging occurrence', () => {
  const ctx = game('Re3 O-O Bxb4 Ra6', 'w', '4k2r/4p1b1/8/r7/1p2R3/8/3B4/6K1 w k - 0 21');
  const victim = 'Your e7 pawn is hanging';
  const full = victim + ' to my b4 bishop';
  const good = verifyText(full + '.', ctx);
  assert.deepEqual(good.checked.filter(c => /hanging/.test(c.token)).map(c => c.token), [full]);
  assert.ok(good.ok);
  const wrong = verifyText(victim + ' to my d2 bishop.', ctx);
  assert.equal(wrong.ok, false);
  assert.ok(wrong.checked.some(c => c.ok && c.token === victim));
});

test('a forced exposure needs a legal recapture and an unprotected victim on the resulting board', () => {
  const fen = 'r1bqkbnr/ppppppp1/2n4p/6N1/7P/8/PPPPPPP1/RNBQKB1R b KQkq - 1 3';
  for (const voice of ['w', 'b']) {
    const side = voice === 'w' ? 'my' : 'your';
    const line = `Now ${side} h4 pawn can’t take back without leaving ${side} rook on h1 exposed.`;
    function capture(before) {
      const ctx = game('hxg5', voice, before);
      ctx.history[0].ply = 6; // the fixture starts on Black's third move
      return ctx;
    }
    const ctx = capture(fen);
    const denied = "It's false that " + line.toLowerCase();
    const blocked = capture(fen.replace('ppppppp1', 'pppppppp'));
    const defended = capture(fen.replace('KB1R', 'KBRR'));
    const choice = capture(fen.replace('7P', '5P1P').replace('PPPPPPP1', 'PPPPP1P1'));
    for (const lead of ["It's false", "It isn't true", "It isn’t true", "It is not true", "It is false"]) {
      const text = lead + ' that ' + line.toLowerCase().replace('’', "'");
      for (const [c, ok] of [[ctx, false], [choice, false], [blocked, true], [defended, true]]) {
        const v = verifyText(text, c);
        assert.equal(v.ok, ok, text);
        assert.deepEqual(v.checked[0].span, [0, text.length - 1]);
        if (ok) assert.match(v.checked[0].via, /hxg5 keeps h1 safe/);
      }
    }
    const generic = denied.replace('h4 ', '');
    assert.match(verifyText(generic, choice).checked[0].via, /fxg5 keeps h1 safe/);
    assert.equal(verifyText(line.replace('h4 ', ''), choice).ok, false);
    assert.equal(scrubText('Nice try. ' + denied + ' ' + line, ctx).text, 'Nice try. ' + line);
    const [last] = ctx.history;
    for (const suspect of [
      { history: [] }, { history: [last, last] }, { history: [{ ...last, ply: 2 }] },
      { history: [{ ...last, uci: 'a1a2' }] }, { history: [{ ...last, color: 'w' }] },
      { fens: [last.fenAfter, last.fenAfter] }, { fens: [last.fenBefore] },
    ]) {
      for (const text of [line, denied]) assert.equal(verifyText(text, { ...ctx, ...suspect }).ok, false);
    }
    for (const text of [denied.replace('h4', 'a2'), denied.replace('rook', 'bishop'),
      denied.replace(side + ' rook', (side === 'my' ? 'your' : 'my') + ' rook')]) {
      assert.equal(verifyText(text, ctx).ok, false);
    }
    const result = verifyText(line, ctx);
    assert.equal(result.ok, true);
    assert.equal(result.checked[0].via, 'hxg5 allows Rxh1');
    assert.deepEqual(result.checked[0].span, [0, line.length - 1]);
    for (const [c, text] of [
      [ctx, line.replace('h4', 'a2')],
      [ctx, line.replace('rook', 'bishop')],
      [ctx, line.replace('h1', 'a1')],
      [ctx, 'Black’s rook on h8 can take the rook on h1 for free.'],
      [blocked, line],
      [defended, line],
      [{ ...ctx, history: [] }, line],
    ]) assert.equal(verifyText(text, c).ok, false, text);
  }
});

test('truth and temporal modifiers scope over the whole recapture warning', () => {
  for (const voice of ['w', 'b']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const side = voice === 'w' ? 'my' : 'your';
    const warning = `${side} h4 pawn can't take back without leaving ${side} rook on h1 exposed`;
    for (const [lead, denied] of [
      ["It's false that after 3...hxg5 in our game,", true],
      ['It’s false that after 3...hxg5, however,', true],
      ['It is false that right after 3...hxg5 in the game, now', true],
      ['It isn’t true that after 3...hxg5 in this position,', true],
      ["It's false that right now in this position", true],
      ["It's false that here and now", true], ["It's false that as of now", true],
      ["It's false that just now", true], ["It's false that at this moment", true],
      ['Right now', false], ["It isn't true that right now", true],
      ['It isn’t true that at the moment', true], ['It is not true that after 3...hxg5, right now', true],
      ["It's false that, right after 3...hxg5,", true], ["It's not the case that", true],
      ["It's false that it's true that", true], ["It's false that it's false that", false],
      ["It isn't false that currently", false], ["Right now, it's incorrect that", true],
    ]) {
      for (const sq of ['h1', 'a1']) {
        const claim = lead + ' ' + warning.replace('h1', sq);
        const expected = (sq === 'h1') !== denied;
        const v = verifyText(claim + '.', ctx);
        assert.equal(v.ok, expected, claim);
        const check = v.checked.find(c => c.kind === 'legal capture');
        assert.deepEqual(check.span, [0, claim.length], claim);
        assert.equal(check.token, claim);
        if (expected) assert.equal(check.via, sq === 'h1' ? 'hxg5 allows Rxh1' : 'hxg5 keeps a1 safe');
      }
    }
    const independent = 'right now ' + warning;
    const text = "It's false that I was worried, but " + independent;
    const proof = verifyText(text + '.', ctx).checked.find(c => c.kind === 'legal capture');
    assert.ok(proof.ok);
    assert.equal(proof.token, independent);
    for (const lead of ["It's false that right now", "It isn't true that it's false that now"]) {
      for (const stale of [{ history: [] }, { fens: ctx.fens.slice().reverse() }]) {
        assert.equal(verifyText(lead + ' ' + warning + '.', { ...ctx, ...stale }).ok, false);
      }
    }
  }
});

test('a named taker and victim must match on the same cited position', () => {
  for (const voice of ['w', 'b']) {
    const ctx = game('Re3 O-O Bxb4 Ra6', voice, '4k2r/4p1b1/8/r7/1p2R3/8/3B4/6K1 w k - 0 21');
    const white = voice === 'w' ? 'my' : 'your', black = voice === 'w' ? 'your' : 'my';
    for (const [date, bishop, rook] of [
      ['21.Re3', false, false], ['21...O-O', false, true], ['22.Bxb4', true, true], ['22...Ra6', true, true],
    ]) {
      for (const [actor, ok] of [
        [white + ' b4 bishop', bishop], [white + ' bishop on b4', bishop],
        [white + ' rook on e3', rook], [white + ' e3 rook', rook],
        [black + ' b4 bishop', false], [white + ' d2 bishop', false], [white + ' b4 rook', false],
      ]) {
        const text = `After ${date}, ${black} pawn on e7 is hanging to ${actor}.`;
        const verdict = verifyText(text, ctx);
        assert.equal(verdict.ok, ok, text);
        const claim = verdict.checked.find(c => c.token.endsWith(actor));
        assert.equal(claim?.ok, ok, text);
        assert.equal(text.slice(...claim.span), claim.token);
        const review = { summary: text, headline: text, keyMoments: [{ ply: 4, comment: text }],
          strengths: [{ refs: [{ ply: 4 }], text }] };
        checkReview(review, ctx);
        for (const value of [review.summary, review.headline, review.keyMoments[0].comment, review.strengths[0].text]) {
          assert.equal(value, ok ? text : '', text);
        }
      }
    }
  }
});

test('a location modifier stays in the named capture proof and cannot hide an absent source', () => {
  for (const voice of ['w', 'b']) {
    const ctx = game('Re3 O-O Bxb4 Ra6', voice, '4k2r/4p1b1/8/r7/1p2R3/8/3B4/6K1 w k - 0 21');
    const white = voice === 'w' ? 'my' : 'your', black = voice === 'w' ? 'your' : 'my';
    for (const modifier of ['over on', 'sitting on', 'still sitting right on']) {
      for (const [date, actor, wins] of [
        ['21...O-O', 'bishop ' + modifier + ' d2', false],
        ['21...O-O', 'rook ' + modifier + ' e3', true],
        ['22...Ra6', 'bishop ' + modifier + ' b4', true],
        ['22...Ra6', 'bishop ' + modifier + ' d2', null],
        ['22...Ra6', 'b4 bishop ' + modifier + ' d2', null],
      ]) {
        for (const denied of [false, true]) {
          const claim = `${black} pawn on e7 ${denied ? "isn't" : 'is'} hanging to ${white} ${actor}`;
          const text = `After ${date}, ${claim}.`;
          const ok = wins != null && wins !== denied;
          const v = verifyText(text, ctx);
          assert.equal(v.ok, ok, text);
          const receipt = v.checked.find(c => c.token === claim);
          assert.equal(receipt?.ok, ok, text);
          assert.equal(text.slice(...receipt.span), claim);
          const r = { summary: text, keyMoments: [{ ply: 4, comment: text }] };
          checkReview(r, ctx);
          assert.equal(r.summary, ok ? text : '', text);
          assert.equal(r.keyMoments[0].comment, r.summary);
        }
      }
    }
  }
});

test('a profitable pawn capture cannot cover a losing queen capture of the same rook', () => {
  const ctx = game('Kh8', 'w', '6k1/5p2/4r3/3P4/8/4Q3/8/7K b - - 0 1');
  const claim = 'After 1...Kh8, your e6 rook is hanging to my ';
  paired(ctx, claim + 'd5 pawn.', claim + 'e3 queen.');
});

test('each explicit date must identify the recapture trigger on the linked or live turn', () => {
  for (const voice of ['w', 'b']) {
    const score = 'Nf3 Nc6 h4 h6 Ng5 hxg5';
    const ctx = game(score, voice);
    const later = game(score + ' d4', voice);
    const side = voice === 'w' ? 'my' : 'your';
    for (const [date, matches] of [
      ['at ply 5', false], ['at ply 6', true], ['on ply 7', false],
      ['at move 2', false], ['on move 3', true], ['at move 4', false],
      ['after 3...hxg5, at ply 5', false], ['after 3...hxg5, at ply 6', true],
      ['at ply', false], ['at ply 6.5', false], ['at ply 6 or later', false],
      ['at ply 6 - 7', false], ['at ply six to seven', false], ['at ply 6 and 7', false],
      ['at ply 6-7', false], ['at ply 6–7', false], ['at ply 6x', false],
      ['at ply 5 and at move three', false], ['at move three and at ply 5', false],
      ['at ply six and at move 3', true], ['at move three and at ply 6', true],
      ["at Black’s third move", true], ["at White's third move", false],
      ['on move 3 by White', false], ['on move 3 by Black', true],
      ['at ply 5 and now', false], ['at ply 6 and now', true], ['at ply 6, and now', true],
      ['after 3...hxg5 in this game', true], ['at ply 5, in our game', false],
      ['at ply six', true], ['at ply five', false], ['on ply unknown', false],
      ["at Black’s move three", true], ["at White's move 3", false],
      ['after 3.hxg5', false], ['after 3.Ng5', false],
    ]) {
      for (const [intro, sq] of [['', 'h1'], ["It's false that ", 'a1']]) {
        const text = `${intro}${date}, right now ${side} h4 pawn can’t take back without leaving ${side} rook on ${sq} exposed.`;
        const verdict = verifyText(text, ctx);
        assert.equal(verdict.ok, matches, text);
        const proof = verdict.checked.find(c => c.kind === 'legal capture');
        assert.deepEqual(proof.span, [0, text.length - 1], text);
        assert.equal(proof.ok, matches, text);
        const written = { keyMoments: [5, 6, 7].map(ply => ({ ply, comment: text })) };
        checkReview(written, { ...later, past: {} });
        assert.deepEqual(written.keyMoments.map(m => m.comment), ['', matches ? text : '', ''], text);
      }
    }
    const last = ctx.history.at(-1);
    for (const change of [{ num: 4 }, { label: '3.hxg5' }, { color: 'w' }, { ply: 5 }]) {
      for (const [intro, sq] of [['', 'h1'], ['It is false that ', 'a1']]) {
        const text = `${intro}at ply 6, ${side} h4 pawn cannot take back without leaving ${side} rook on ${sq} exposed.`;
        const history = [...ctx.history.slice(0, -1), { ...last, ...change }];
        assert.equal(verifyText(text, { ...ctx, history }).ok, false);
      }
    }
  }
});

test('a completed capture here and a recapture now have separate anchors', () => {
  for (const voice of ['w', 'b']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const side = voice === 'w' ? 'my' : 'your';
    const action = voice === 'w' ? 'you took my knight' : 'I took your knight';
    const warning = `${side} h4 pawn can't take back without leaving ${side} rook on h1 exposed`;
    for (const tail of [' here', ' here,', '']) {
      const opening = 'After 3.Ng5, ' + action + tail + ' and ';
      for (const denial of ['', 'it’s false that ']) {
        const now = 'now ' + denial + warning;
        const yes = denial ? now.replace('h1', 'a1') : now;
        const no = denial ? now : now.replace('h1', 'a1');
        paired(ctx, opening + yes + '.', opening + no + '.');
        const { checked } = verifyText(opening + yes + '.', ctx);
        assert.ok(checked.some(c => c.ok && c.token === '3.Ng5'));
        if (voice === 'b') assert.deepEqual(checked.find(c => c.token === action)?.span, [13, 31]);
        const proof = checked.find(c => c.kind === 'legal capture');
        assert.deepEqual(proof.span, [opening.length, opening.length + yes.length]);
        assert.equal(proof.via, denial ? 'hxg5 keeps a1 safe' : 'hxg5 allows Rxh1');
      }
    }
    for (const start of ['It’s false that here and now ', 'It’s false that after 3...hxg5, here and now ']) {
      const text = start + warning;
      paired(ctx, text.replace('h1', 'a1') + '.', text + '.');
      assert.deepEqual(verifyText(text + '.', ctx).checked.at(-1).span, [0, text.length]);
    }
  }
});

test('an action can end with its own date before a present consequence', () => {
  for (const voice of ['w', 'b']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const side = voice === 'w' ? 'my' : 'your';
    const action = voice === 'w' ? 'you took my knight' : 'I took your knight';
    const warning = `${side} h4 pawn cannot take back without leaving ${side} rook on h1 exposed.`;
    for (const join of [' and now ', ', and now ', ' but now ', ' and just now ', ' and as of now ', ', so now ', ', now ']) {
      for (const [date, wrong] of [['on move three', 'on move four'], ['at ply 6', 'at ply 5']]) {
        const lead = `After 3.Ng5, ${action} ${date}${join}`;
        for (const end of [warning, 'it is false that ' + warning.replace('h1', 'a1')]) {
          paired(ctx, lead + end, lead.replace(date, wrong) + end);
          const proof = verifyText(lead + end, ctx).checked.find(c => c.kind === 'legal capture');
          assert.equal(proof.token, join.split(/and |but |, (?:so )?/).at(-1) + end.slice(0, -1));
        }
      }
    }
    for (const time of ['just now', 'as of now', 'here and now']) {
      paired(ctx, 'At ply 6 and ' + time + ' ' + warning, 'At ply 5 and ' + time + ' ' + warning);
    }
  }
});

test('both speakers must name the victim of the recorded reply', () => {
  for (const voice of ['w', 'b']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const side = voice === 'w' ? 'my' : 'your';
    const action = voice === 'w' ? 'you took my knight' : 'I took your knight';
    const intro = 'After 3.Ng5, ' + action;
    const warning = ` here and now ${side} h4 pawn can't take back without leaving ${side} rook on h1 exposed.`;
    for (const wrong of ['bishop', 'queen', 'rook', 'pawn']) {
      const falseIntro = intro.replace('knight', wrong);
      for (const ending of ['.', warning]) paired(ctx, intro + ending, falseIntro + ending);
      const { checked } = verifyText(falseIntro + warning, ctx);
      assert.equal(checked.filter(c => c.span?.[0] === 13 && !c.ok).length, 1);
      assert.ok(checked.some(c => c.ok && c.via === 'hxg5 allows Rxh1'));
    }
    const verdict = verifyText(intro + warning, ctx);
    assert.deepEqual(verdict.checked.filter(c => c.token === action).map(c => c.span), [[13, 31]]);
    paired(ctx, intro + warning, intro.replace(side, voice === 'w' ? 'your' : 'my') + warning);
    paired(ctx, intro + warning, intro.replace('3.Ng5', '1.Nf3') + warning);
  }
});

test('a denial needs a recorded reply that contradicts the capture', () => {
  for (const voice of ['w', 'b']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const action = voice === 'w' ? 'you took my ' : 'I took your ';
    for (const lead of ['It is false that ', "It isn't true that ", 'It’s not true that ']) {
      const prefix = lead + 'after 3.Ng5, ' + action;
      const yes = prefix + 'bishop.';
      paired(ctx, yes, prefix + 'knight.');
      const proof = verifyText(yes, ctx).checked.filter(c => c.token.includes('took'));
      assert.deepEqual(proof.map(c => c.span), [[0, yes.length - 1]]);
      for (const index of [4, 5]) {
        for (const patch of [{ uci: 'a2a3' }, { color: '?' }, { fenBefore: ctx.fens[1] }]) {
          const history = ctx.history.with(index, { ...ctx.history[index], ...patch });
          assert.equal(verifyText(yes, { ...ctx, history }).ok, false);
        }
        assert.equal(verifyText(yes, { ...ctx, history: ctx.history.filter((_, i) => i !== index) }).ok, false);
      }
    }
    paired(ctx, 'It is true that after 3.Ng5, ' + action + 'knight.', 'It is true that after 3.Ng5, ' + action + 'bishop.');
  }
});

test('the victim, instrument and dates describe one reply before a new warning', () => {
  for (const voice of ['b', 'w']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const side = voice === 'w' ? 'my' : 'your';
    const take = voice === 'w' ? 'you took my' : 'I took your';
    const action = 'After 3.Ng5, ' + take + ' ';
    const warn = ` and now ${side} h4 pawn can't take back without leaving ${side} rook on h1 exposed.`;
    for (const [yes, no] of [
      ['knight on g5', 'knight on f3'], ['g5 knight', 'g5 bishop'], ['g5 knight', 'f3 knight'],
      ['knight with the h-pawn', 'knight with the g-pawn'], ['knight with a pawn', 'knight with a bishop'],
      ['knight with the pawn from h6', 'knight with the pawn from h4'],
      ['knight on move three with a pawn', 'knight on move three with a rook'],
      ['knight on move three on g5', 'knight on move three on f3'],
    ]) {
      for (const suffix of ['.', ' on move three' + warn]) {
        paired(ctx, action + yes + suffix, action + no + suffix);
      }
      paired(ctx, 'It is false that ' + action + no + '.', 'It is false that ' + action + yes + '.');
    }
    for (const [yes, no] of [['At ply 6', 'At ply 5'], ['On move three', 'On move two'],
      ['On Black’s third move', 'On White’s third move']]) {
      for (const date of [' at ply 6', ' on move three', ' here']) {
        const suffix = ', ' + take + ' knight' + date + warn;
        paired(ctx, yes + suffix, no + suffix);
      }
    }
    for (const join of [' while now ', ' so now ', ' and now ']) {
      const text = action + 'knight at ply 6 and on move 3' + warn.replace(' and now ', join);
      paired(ctx, text, text.replace('move 3', 'move 2'));
      assert.ok(verifyText(text, ctx).checked.find(c => c.kind === 'legal capture').token.startsWith('now '));
    }
    paired(ctx, action + 'knight' + warn, action + 'knight for free' + warn);
  }
});

test('successive captures on one square keep their own legal replies', () => {
  for (const voice of ['w', 'b']) {
    const ctx = game('e4 e5 Nf3 Nc6 Nxe5 Nxe5', voice);
    const white = voice === 'w' ? 'I took your' : 'you took my';
    const black = voice === 'b' ? 'I took your' : 'you took my';
    const first = 'after 2...Nc6, ' + white + ' pawn on e5';
    const next = 'after 3.Nxe5, ' + black + ' knight on e5';
    for (const [yes, no] of [[first, first.replace('pawn', 'knight')], [next, next.replace('knight', 'pawn')]]) {
      paired(ctx, yes + '.', no + '.');
      paired(ctx, 'It is false that ' + no + '.', 'It is false that ' + yes + '.');
    }
  }
});

test('the recapture can introduce its own date after a dated action', () => {
  for (const voice of ['b', 'w']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const side = voice === 'w' ? 'my' : 'your';
    const take = voice === 'w' ? 'you took my' : 'I took your';
    for (const [first, second] of [['at ply 6', 'at move three'], ['on move three', 'at ply 6']]) {
      const warning = `${second}, ${side} h4 pawn can't take back without leaving ${side} rook on h1 exposed`;
      const yes = `After 3.Ng5, ${take} knight ${first} and ${warning}.`;
      for (const no of [yes.replace('ply 6', 'ply 5'), yes.replace('three', 'two')]) paired(ctx, yes, no);
      const { checked } = verifyText(yes, ctx);
      assert.equal(checked.find(c => c.kind === 'capture date').token, first);
      assert.equal(checked.find(c => c.kind === 'legal capture').token, warning);
    }
  }
});

test('dated captures check both locations and the instrument before applying a denial', () => {
  for (const voice of ['b', 'w']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const [take, actor, victim] = voice === 'b' ? ['I took your', 'my', 'your'] : ['you took my', 'your', 'my'];
    const lead = 'After 3.Ng5, ' + take + ' knight ';
    const deny = 'It is false that ';
    const warning = ' and now ' + victim + " h4 pawn can't take back without leaving " + victim + ' rook on h1 exposed.';
    for (const [detail, wrong] of [
      ['on move three on g5 with the pawn', 'on move three on g5 with the queen'],
      ['at ply 6 on g5 with the h-pawn', 'at ply 6 on g5 with the g-pawn'],
      ['on move 3 with a pawn from h6 on g5', 'on move 3 with a pawn from h6 on f3'],
      ['there on g5', 'there on f3'], ['using a pawn', 'using a bishop'],
      ['using a pawn at ply 6 on g5', 'using a bishop at ply 6 on g5'],
      ['on g5 on move three with ' + actor + ' pawn', 'on g5 on move three with ' + victim + ' pawn'],
      ['with the h-pawn there on h6', 'with the h-pawn there on h5'],
      ['on g5 with the pawn from h6 at ply 6', 'on g5 with the pawn from h5 at ply 6'],
    ]) {
      paired(ctx, lead + detail + warning, lead + wrong + warning);
      paired(ctx, deny + lead + wrong + '.', deny + lead + detail + '.');
      const signed = deny + lead + wrong;
      const checks = verifyText(signed + warning, ctx).checked;
      assert.deepEqual(checks.filter(c => c.token.includes('took')).map(c => c.span), [[0, signed.length]]);
      assert.ok(checks.some(c => c.ok && c.via === 'hxg5 allows Rxh1'));
    }
    const duplicate = lead + 'on g5 on move three on g5 with a pawn from h6';
    paired(ctx, duplicate + '.', duplicate.replace('on g5 with', 'on f3 with') + '.');
    for (const conflict of ['on g5 on f3', 'using a pawn with a queen', 'at ply 5 on g5 using a pawn']) {
      for (const sign of ['', deny]) assert.equal(verifyText(sign + lead + conflict + '.', ctx).ok, false);
    }
    for (const history of [ctx.history.slice(0, 5), ctx.history.with(5, { ...ctx.history[5], uci: 'd8g5' })]) {
      for (const sign of ['', deny]) {
        assert.equal(verifyText(sign + lead + 'on move three on g5 using a pawn.', { ...ctx, history }).ok, false);
      }
    }
  }
});

test('a new subject after a capture has its own square on the resulting board', () => {
  for (const voice of ['b', 'w']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const [take, black, white] = voice === 'b' ? ['I took your knight', 'my', 'your'] : ['you took my knight', 'your', 'my'];
    const lead = 'After 3.Ng5, ' + take;
    const warning = ' and now ' + white + " h4 pawn can't take back without leaving " + white + ' rook on h1 exposed.';
    for (const [clause, square, bad] of [
      [', and on d8 sits ' + black + ' queen', 'd8', 'd7'],
      [', and on d8 now sits ' + black + ' queen', 'd8', 'e8'],
      [', and ' + black + ' queen is still on d8', 'd8', 'd7'],
      [', and on h1 ' + white + ' rook is still there', 'h1', 'h2'],
      [', leaving ' + white + ' rook on h1', 'h1', 'h2'],
      [', with ' + black + ' queen still on d8', 'd8', 'g5'],
      [', and on g5 now sits ' + black + ' pawn', 'g5', 'h6'],
    ]) {
      const sentence = lead + clause + '.';
      paired(ctx, sentence, 'It is false that ' + sentence);
      paired(ctx, lead + ' on g5' + clause + warning, lead + ' on g5' + clause.replace(square, bad) + warning);
      const proof = verifyText(sentence, ctx).checked;
      assert.deepEqual(proof.filter(c => c.captureSpan).map(c => c.token), [take]);
      const [position] = proof.filter(c => c.capturePosition);
      assert.equal(position.ply, 6);
      assert.equal(position.token, sentence.slice(...position.span));
      assert.ok(position.span[0] > lead.length);
    }
    paired(ctx, lead + ', and on d8 sits ' + black + ' queen.', lead + ', and on d8 sits ' + white + ' queen.');
    paired(ctx, lead + ' on g5, on move three, with a pawn.', lead + ' on g5, on move three, with a bishop.');
    paired(ctx, lead + ' on g5 and with a pawn.', lead + ' on g5 and with a queen.');
  }
});

test('a capture excludes the named alternative without losing the actual instrument', () => {
  for (const voice of ['b', 'w']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const take = voice === 'w' ? 'you took my knight' : 'I took your knight';
    const lead = 'After 3.Ng5, ' + take + ' on g5 with the ';
    const deny = 'It is false that ';
    for (const join of [' rather than ', ' instead of ', ', not ']) {
      for (const repeat of ['', 'with ']) {
        const sep = join + repeat + 'the ';
        const yes = lead + 'pawn' + sep + 'queen.';
        const no = lead + 'queen' + sep + 'pawn.';
        paired(ctx, yes, no);
        paired(ctx, deny + no, deny + yes);
        for (const s of [yes, deny + no]) {
          const proof = verifyText(s, ctx).checked.filter(c => c.captureSpan);
          assert.deepEqual(proof.map(c => c.span), [[s === yes ? 13 : 0, s.length - 1]]);
          assert.equal(verifyText(s, { ...ctx, history: ctx.history.slice(0, 5) }).ok, false);
        }
      }
    }
    paired(ctx, lead + 'pawn rather than the pawn from h5.', lead + 'pawn rather than the pawn from h6.');
    for (const tail of ['pawn and with a rook.', 'h-pawn from h6 and from h5.']) {
      for (const sign of ['', deny]) assert.equal(verifyText(sign + lead + tail, ctx).ok, false);
    }
  }
});

test('following placements have their own dated, displayed or immediate board', () => {
  for (const voice of ['b', 'w']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5 d4', voice);
    const [take, owner] = voice === 'b' ? ['I took your knight', 'your'] : ['you took my knight', 'my'];
    const lead = 'After 3.Ng5, ' + take + ', ';
    const pawn = owner + ' pawn is on ';
    for (const time of ['but after 4.d4, ', 'and after 4.d4 ', 'but at ply 7, ', 'but now ']) {
      const text = lead + time + pawn + 'd4.';
      paired(ctx, text, lead + time + pawn + 'd2.');
      const receipts = verifyText(text, ctx).checked.filter(c => c.capturePosition || c.captureSpan);
      assert.deepEqual(receipts.map(c => [c.ply, text.slice(...c.span)]), [[6, take], [7, pawn + 'd4']]);
    }
    paired(ctx, lead + 'and ' + pawn + 'd2.', lead + 'and ' + pawn + 'd4.');
    paired(ctx, lead + 'and ' + pawn + 'd4 after 4.d4.', lead + 'and ' + pawn + 'd2 after 4.d4.');
    const current = lead + 'but now ' + pawn + 'd2.';
    const review = { summary: current, keyMoments: [6, 7].map(ply => ({ ply, comment: current })) };
    checkReview(review, ctx);
    assert.deepEqual([review.summary, ...review.keyMoments.map(x => x.comment)], ['', current, '']);
    for (const date of ['after 4.e4', 'at ply 8', 'after 4.d4 at ply 6']) {
      for (const sign of ['is', 'is not']) {
        const s = lead + 'but ' + date + ', ' + owner + ' pawn ' + sign + ' on d2.';
        assert.equal(verifyText(s, ctx).ok, false, s);
      }
    }
  }
});

test('a fronted location needs the whole signed predicate, even after a valid capture', () => {
  for (const voice of ['b', 'w']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const [take, us, them] = voice === 'b' ? ['I took your knight', 'my', 'your'] : ['you took my knight', 'your', 'my'];
    const lead = 'After 3.Ng5, ' + take + ', and ';
    for (const suffix of ['is no longer there', 'does not sit', 'is missing', "doesn't stand", 'isn’t there']) {
      const clause = 'on d8 ' + us + ' queen ' + suffix;
      const s = lead + clause + '.';
      paired(ctx, s.replace('d8', 'e8'), s);
      paired(ctx, s.replace(us + ' queen', them + ' queen'), s);
      const check = verifyText(s, ctx).checked.find(c => c.capturePosition);
      assert.deepEqual([s.slice(...check.span), check.ok], [clause, false]);
    }
    for (const suffix of ['is no longer on', 'does not sit on', 'is not on', 'doesn’t stand on']) {
      const s = lead + us + ' queen ' + suffix + ' d8.';
      paired(ctx, s.replace('d8', 'e8'), s);
    }
    const s = lead + 'on d8 sits ' + us + ' queen instead of ';
    paired(ctx, s + them + ' queen.', s + us + ' queen.');
  }
});

test('an excluded instrument before but cannot stand in for the affirmative capture', () => {
  for (const voice of ['b', 'w']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const [take, us, them] = voice === 'b' ? ['I took your knight', 'my', 'your'] : ['you took my knight', 'your', 'my'];
    const lead = 'After 3.Ng5, ' + take + ' on g5 not with the queen';
    for (const join of [' but with ', ', but using ', ' but ']) {
      const yes = lead + join + us + ' pawn from h6.';
      for (const tool of ['the bishop', 'the pawn from g6', them + ' pawn', 'the queen']) {
        const no = lead + join + tool + '.';
        paired(ctx, yes, no);
        paired(ctx, 'It is false that ' + no, 'It is false that ' + yes);
        for (const s of [yes, no, 'It is false that ' + no]) {
          const proof = verifyText(s, ctx).checked.filter(c => c.captureSpan);
          assert.deepEqual(proof.map(c => c.span), [[s.startsWith('After') ? 13 : 0, s.length - 1]]);
        }
      }
      const ending = ', and on d8 sits ' + us + ' queen.';
      paired(ctx, yes.slice(0, -1) + ending, yes.slice(0, -1) + ending.replace('d8', 'd7'));
    }
    for (const sign of ['', 'It is false that ']) {
      const s = sign + lead + ' but with the pawn.';
      assert.equal(verifyText(s, { ...ctx, history: ctx.history.slice(0, 5) }).ok, false);
    }
  }
});

test('safety after a capture keeps the named occupant under either sign', () => {
  for (const voice of ['b', 'w']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const [take, us, them] = voice === 'b' ? ['I took your knight', 'my', 'your'] : ['you took my knight', 'your', 'my'];
    const prefix = 'After 3.Ng5, ' + take + ', and ';
    for (const phrase of [
      (p, sq, sign) => 'on ' + sq + ' ' + p + ' ' + sign,
      (p, sq, sign) => p + ' on ' + sq + ' ' + sign,
      (p, sq, sign) => p + ' ' + sign + ' on ' + sq,
    ]) {
      for (const [piece, sq, attacked] of [
        [us + ' pawn', 'g5', true], [us + ' queen', 'd8', false], [us + ' king', 'e8', false],
        [us + ' pawn', 'd8'], [them + ' pawn', 'd8'], [us + ' queen', 'e8'], [them + ' pawn', 'g5'], [us + ' pawn', 'h6'],
      ]) {
        for (const sign of ['is safe', 'is not safe', 'isn’t safe']) {
          const token = phrase(piece, sq, sign);
          const s = prefix + token + '.';
          const expected = attacked === (sign !== 'is safe');
          const v = verifyText(s, ctx);
          assert.equal(v.ok, expected, s);
          const receipt = v.checked.find(c => c.capturePosition);
          assert.deepEqual([s.slice(...receipt.span), receipt.ply, receipt.ok], [token, 6, expected]);
          const written = { keyMoments: [{ ply: 6, comment: s }] };
          checkReview(written, ctx);
          assert.equal(written.keyMoments[0].comment, expected ? s : '');
        }
      }
    }
  }
});

test('a subject with its own verb after an exclusion gets an independent reply check', () => {
  for (const voice of ['b', 'w']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    const [take, us, them] = voice === 'b' ? ['I took your knight', 'my', 'your'] : ['you took my knight', 'your', 'my'];
    const capture = take + ' with a pawn, not a queen';
    for (const join of [', but ', ', and ']) {
      const start = 'After 3.Ng5, ' + capture + join;
      for (const [yes, no] of [
        [them + ' pawn can take back', them + ' pawn cannot take back'],
        [them + ' h-pawn can take back', them + ' g-pawn can take back'],
        [them + ' pawn on h4 can take back', them + ' pawn on g2 can take back'],
        [them + ' pawn can recapture', us + ' pawn can recapture'],
        [them + " g-pawn can't recapture", them + " h-pawn can't recapture"],
        [us + ' queen has not moved', us + ' queen has moved'],
        [us + ' queen hasn’t moved', us + ' queen moved'],
        [them + ' rook has not moved', them + ' rook has moved'],
      ]) {
        paired(ctx, start + yes + '.', start + no + '.');
        for (const tail of [yes, no]) {
          const s = start + tail + '.';
          const checks = verifyText(s, ctx).checked.filter(c => c.captureSpan || c.captureFollowup);
          assert.deepEqual(checks.map(c => [s.slice(...c.span), c.ok, c.ply]), [[capture, true, 6], [tail, tail === yes, 6]]);
        }
      }
      const s = start + us + ' queen has not moved.';
      assert.equal(verifyText(s, { ...ctx, history: ctx.history.slice(1) }).ok, false);
    }
    const later = game('Nf3 Nc6 h4 h6 Ng5 hxg5 d4 d5', voice);
    const s = 'After 3.Ng5, ' + capture + ', but ' + them + ' pawn can take back.';
    const proof = verifyText(s, later).checked.find(c => c.captureFollowup);
    assert.deepEqual([proof.ok, proof.ply, proof.via], [true, 6, 'hxg5']);
  }
});

test('a follow-up resolves its own time across the whole predicate', () => {
  for (const voice of ['b', 'w']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5 d4', voice);
    const [take, owner] = voice === 'b' ? ['I took your knight', 'your'] : ['you took my knight', 'my'];
    const prefix = 'After 3.Ng5, ' + take + ' with a pawn, not a queen, but ';
    for (const time of ['now', 'after 4.d4', 'at ply 7']) {
      for (const [lead, tail] of [[time + ', ', ''], ['', ' ' + time]]) {
        const s = prefix + lead + owner + ' d-pawn has moved' + tail + '.';
        paired(ctx, s, s.replace('has moved', 'has not moved'));
        const proof = verifyText(s, ctx).checked.find(c => c.captureFollowup);
        assert.deepEqual([proof.ply, s.slice(...proof.span)], [7, owner + ' d-pawn has moved' + tail]);
      }
    }
    const text = prefix + owner + ' pawn is now on d4.';
    paired(ctx, text, text.replace('d4', 'd2'));
    const review = { keyMoments: [{ ply: 6, comment: text }, { ply: 6, comment: text.replace('d4', 'd2') }] };
    checkReview(review, ctx);
    assert.deepEqual(review.keyMoments.map(m => m.comment), ['', text.replace('d4', 'd2')]);
    paired(ctx, prefix + owner + ' d-pawn has now moved.', prefix + owner + ' d-pawn has not moved now.');
    for (const suffix of ['at ply 8', 'after 4.e4', 'at ply 7 at ply 6', 'at ply 6-7', 'now at ply 6']) {
      for (const sign of ['', 'not ']) {
        const s = prefix + owner + ' d-pawn has ' + sign + 'moved ' + suffix + '.';
        assert.equal(verifyText(s, ctx).ok, false, s);
      }
    }
  }
});

test('recapture details share one reply and stop at another predicate', () => {
  for (const voice of ['b', 'w']) {
    const [take, us, them] = voice === 'b' ? ['I took your knight', 'my', 'your'] : ['you took my knight', 'your', 'my'];
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5', voice);
    for (const contrast of ['', ', not a queen']) {
      const lead = 'After 3.Ng5, ' + take + ' with a pawn' + contrast + ', but ';
      for (const [good, bad] of [
        ['on g5', 'on f3'], ['from h4', 'from h3'], ['without check', 'with check'],
        ['on g5 from h4', 'on f3 from h4'], ['from h4 on g5', 'from h4 on f3'],
        ['from h4 at ply 6 without check', 'from h4 at ply 6 with check'],
      ]) {
        for (const sign of ['can', 'cannot']) {
          const base = them + ' pawn ' + sign + ' take back ';
          const [yes, no] = sign === 'can' ? [good, bad] : [bad, good];
          paired(ctx, lead + base + yes + '.', lead + base + no + '.');
          const proof = verifyText(lead + base + yes + '.', ctx).checked.filter(c => c.captureFollowup);
          assert.deepEqual(proof.map(c => c.token), [base + yes]);
        }
      }
      const start = lead + them + ' pawn can recapture and ' + us + ' queen has ';
      paired(ctx, start + 'not moved.', start + 'moved.');
      for (const sign of ['can', 'cannot']) {
        for (const tail of ['after 4.d4', 'at ply 7', 'from h4 from h3']) {
          const s = lead + them + ' pawn ' + sign + ' recapture ' + tail + '.';
          assert.equal(verifyText(s, ctx).ok, false, s);
        }
      }
    }
  }
});

test('a priced recapture accounts for opened lines as well as taking back', () => {
  for (const voice of ['b', 'w']) {
    const moves = 'Nf3 Nc6 h4 h6 Ng5 hxg5';
    const ctx = game(moves, voice);
    const safe = game(moves, voice, 'rnbqkbn1/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQq - 0 1');
    const [take, them] = voice === 'b' ? ['I took your knight', 'your'] : ['you took my knight', 'my'];
    const action = 'After 3.Ng5, ' + take;
    for (const price of [' for free', ' and for free', ' for nothing']) {
      const claim = action + ' on move three' + price + '.';
      paired(ctx, 'It is false that ' + claim, claim);
      for (const contrast of ['', ', not a queen']) {
        const lead = action + ' with a pawn' + contrast + ', but ' + them + ' pawn ';
        const yes = lead + 'can recapture' + price + '.';
        const no = lead + 'cannot recapture' + price + '.';
        paired(ctx, no, yes);
        paired(safe, yes, no);
        const proof = verifyText(no, ctx).checked.filter(c => c.pricedCapture || c.kind === 'free material');
        assert.deepEqual(proof.map(c => [c.token, c.via]), [[them + ' pawn cannot recapture' + price, 'hxg5 allows Rxh1']]);
      }
    }
  }
});

test('a legal take-back can still lose an unequal exchange on the opened file', () => {
  const line = 'Nf3 Nc6 h4 h6 Ng5 hxg5';
  for (const voice of ['b', 'w']) {
    const [black, white, pawn] = voice === 'b'
      ? ['I took your knight', 'you took my pawn', 'your pawn']
      : ['you took my knight', 'I took your pawn', 'my pawn'];
    const start = 'After 3.Ng5, ' + black + ' with a pawn, but ' + pawn;
    for (const [rank, free] of [['RNB1KRNQ', false], ['RNBQKRNR', true]]) {
      const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/' + rank + ' w Qkq - 0 1';
      const ctx = game(line, voice, fen);
      for (const verb of ['recapture', 'take back on g5']) {
        const s = start + ' can ' + verb + ' for free.';
        const denied = s.replace('can ', 'cannot ');
        paired(ctx, free ? s : denied, free ? denied : s);
        const proof = verifyText(free ? s : denied, ctx).checked.find(c => c.pricedCapture);
        assert.equal(proof.via, free ? 'hxg5' : 'hxg5 allows Rxh1 Rxh1');
        assert.equal(verifyText(start + ' can ' + verb + '.', ctx).ok, true);
      }
      const recorded = game(line + ' hxg5', voice, fen);
      const action = 'After 3...hxg5, ' + white + ' for free.';
      const denial = 'It is false that ' + action;
      paired(recorded, free ? action : denial, free ? denial : action);
    }
    // Only the f-pawn can take without uncovering the rook attack.
    const two = game(line, voice, 'rnbqkbnr/pppppppp/8/8/5P2/8/PPPPP1PP/RNB1KRNQ w Qkq - 0 1');
    const take = start + ' can recapture';
    paired(two, take + ' for free.', take + ' from h4 for free.');
    paired(two, take + ' from f4 for free.', take + ' from f5 for free.');
    // Five competing recaptures exceed the bounded exchange proof.
    const deep = game(line, voice, 'rnbqkbnr/pppppppp/8/3b4/8/8/PPPPPPbP/1K2RRNQ w - - 0 1');
    assert.equal(verifyText(take + ' from h4.', deep).ok, true);
    for (const modal of ['can', 'cannot']) {
      assert.equal(verifyText(start + ' ' + modal + ' recapture from h4 for free.', deep).ok, false);
    }
  }
});

test('a side attached to a follow-up date must match the played turn', () => {
  for (const voice of ['b', 'w']) {
    const ctx = game('Nf3 Nc6 h4 h6 Ng5 hxg5 d4', voice);
    const [take, them, white, black] = voice === 'b' ? ['I took your knight', 'your', 'you', 'me']
      : ['you took my knight', 'my', 'me', 'you'];
    const prefix = 'After 3.Ng5, ' + take + ' with a pawn, but ';
    for (const [right, wrong] of [['White', 'Black'], [white, black]]) {
      const date = 'at ply 7 by ' + right;
      const action = them + ' d-pawn has moved';
      for (const words of [action + ' ' + date, date + ', ' + action]) {
        const text = prefix + words + '.';
        paired(ctx, text, text.replace('by ' + right, 'by ' + wrong));
        const check = verifyText(text, ctx).checked.find(c => c.captureFollowup);
        assert.equal(check.ply, 7);
        if (words.endsWith(date)) assert.equal(text.slice(...check.span), words);
        for (const side of [right, wrong]) {
          const denied = text.replace('by ' + right, 'by ' + side).replace('has moved', 'has not moved');
          assert.equal(verifyText(denied, ctx).ok, false, denied);
        }
      }
    }
  }
});
