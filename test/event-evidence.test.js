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
  c.engine = { positions: [{ fen: c.history[24].fenBefore, top: ['Rxf3'] }] };
  const prefix = "13.Rxf3 was the engine's top choice and stopped Qh1#";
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
