import { locateRanges } from '../public/js/receipt-checks.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildHistory, scrubText } from '../server/verify.js';
import { checkReview } from '../server/verify-review.js';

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

test('the actor and order of a pair must agree even when both moves occurred', () => {
  const ctx = { ...play(undefined, 'd4 d5 Nc3 Nf6 Bg5', 'b'), review: true };
  for (const [line, ok] of [
    ['You played 2.Nc3 before I played 2...Nf6.', true],
    ['You played 2.Nc3 after I played 2...Nf6.', false],
    ['I played 2...Nf6 before you played 2.Nc3.', false],
    ['I played 2...Nf6 after you played 2.Nc3.', true],
    ['Your knight came from b1 on 2.Nc3.', true],
    ['Your knight came from g1 on 2.Nc3.', false],
  ]) {
    assert.equal(!!scrubText(line, ctx).text, ok, line);
    const r = { summary: line, keyMoments: [{ ply: 3, comment: line }] };
    checkReview(r, ctx);
    assert.equal(!!r.summary, ok, line);
    assert.equal(!!r.keyMoments[0].comment, ok, line);
  }
});

test('grade every move inside a range and remove a backwards transition', () => {
  const ctx = { ...play(undefined, 'd4 d5 Nc3 Nf6 Bg5', 'b'), review: true };
  for (const h of ctx.history) if (h.color === 'w') h.bestCpHuman = h.playedCpHuman = 35;
  const line = 'Good fight, but your play from 1.d4 through 3.Bg5 was flawless.';
  assert.equal(scrubText(line, ctx).text, line);
  ctx.history[2].playedCpHuman = -450;
  assert.equal(scrubText(line + ' Then 2.Nc3 followed.', ctx).text, 'Good fight. 2.Nc3 followed.');
});

test('a pinned guard cannot recapture and a rook can defend across empty squares', () => {
  for (const [rank, count] of [['1r2k3', 'one'], ['1r4k1', 'two']]) {
    const ctx = play(rank + '/4n3/2p5/8/8/8/8/2R1R1K1 b - - 0 1', 'Rc8', 'b');
    for (const n of ['one', 'two']) {
      const line = 'c6 has ' + n + ' guards.';
      assert.equal(!!scrubText(line, ctx).text, n === count, line);
    }
  }
  for (const [move, guarded] of [['Ra2',true], ['Ra3',false]]) {
    const ctx = play('7k/8/8/8/8/8/8/R6K w - - 0 1', move);
    assert.equal(!!scrubText("Nobody's guarding d2.", ctx).text, !guarded);
  }
});

test('an immediate attack and a clear file need their own witnesses', () => {
  for (const [rank, safe] of [['3n4', false], ['7n', true]]) {
    const ctx = play('7k/' + rank + '/8/8/8/8/8/1B5K w - - 0 1', 'Bd3');
    const line = 'Bishop to d3, out of range of your knight.';
    assert.equal(scrubText(line, ctx).text, safe ? line : 'Bishop to d3.');
  }
  for (const [king, aligned] of [['2k5',true], ['4k3',false]]) {
    const ctx = play(king + '/8/8/8/R1p5/8/8/7K w - - 0 1', 'Rxc4');
    const line = 'Rook takes c4, and the c-file runs to your king.';
    assert.equal(scrubText(line, ctx).text, aligned ? line : 'Rook takes c4.');
  }
});

test('promotion on the recorded square need not be the only possibility', () => {
  for (const [rank, unique] of [['2R4K', false], ['1BR4K', true]]) {
    const ctx = play('7k/8/8/8/8/8/2p5/' + rank + ' w - - 0 1', 'Rd1 cxd1=Q', 'b');
    const line = '1.Rd1 left your rook on the only square that allowed the pawn to capture and promote.';
    assert.equal(scrubText(line, ctx).text, unique ? line : line.replace('the only', 'a'));
  }
});

test('material after a hypothetical recapture is measured after paying its cost', () => {
  for (const [rank, up] of [['R1R4K',true], ['2R4K',false]]) {
    const ctx = play('2r4k/2B5/8/8/8/8/8/' + rank + ' w - - 0 1', 'Kg2');
    const line = 'If you take my c7 bishop, I am a rook up.';
    assert.equal(!!scrubText(line, ctx).text, up);
    assert.equal(scrubText(line.replace('my', 'your'), ctx).text, '');
  }
});

test('like pieces may fall on distinct squares but the score must be continuous', () => {
  const ctx = play('6k1/8/r1N5/8/8/2n4R/8/6K1 b - - 0 1', 'Rxc6 Rxc3');
  const line = 'Knight for a knight.';
  assert.equal(scrubText(line, ctx).text, line);
  ctx.history[0].fenAfter = undefined;
  assert.equal(scrubText(line, ctx).text, '');
});

test('a first-choice list needs the grade and the matching links for every retained move', () => {
  const ctx = { ...play(undefined, 'e4 e5 d4 d5 Nf3', 'b'), review: true };
  const moves = ctx.history.filter(h => h.color === 'w');
  ctx.engine = { positions: moves.map(h => ({ fen: h.fenBefore, top: [h.san] })) };
  const text = "1.e4, 2.d4 and 3.Nf3 each answered a threat with the engine's first choice.";
  const write = () => {
    const r = { strengths: [{ text, refs: moves.map(({ply, label, fenBefore}) => ({ply, label, fenBefore})) }] };
    checkReview(r, ctx);
    return r.strengths[0].text;
  };
  assert.equal(write(), "1.e4, 2.d4 and 3.Nf3 were the engine's first choices.");
  ctx.engine.positions[1].top = ['Nc3'];
  assert.equal(write(), "1.e4 and 3.Nf3 were the engine's first choices.");
});

test('a board ray can be real in only one direction', () => {
  const ctx = play('6k1/8/8/8/8/3r4/8/1B5K w - - 0 1', 'Bc2');
  const line = 'Bishop to c2, and your rook on d3 is facing my bishop.';
  assert.equal(scrubText(line, ctx).text, 'Bishop to c2, attacking your rook on d3.');
  assert.doesNotMatch(scrubText(line.replace('d3','f3'), ctx).text, /attacking/);
});

test('receipt spans track the surviving prefix after narrowing', () => {
  const ctx = play('4k3/8/8/8/R1p5/8/8/7K w - - 0 1', 'Rxc4');
  const line = 'Rxc4, and the c-file runs straight to your king.';
  const out = scrubText(line, ctx);
  assert.equal(out.text, 'Rxc4.');
  assert.deepEqual(locateRanges(out.text, out.checks[0]), [[0, 4]]);
});

test('indefinite article permits additional guards, explicit counts do not', () => {
  const ctx = play('1r4k1/4n3/2p5/8/8/8/8/2R1R1K1 b - - 0 1', 'Rc8', 'b');
  const line = 'c6 has a guard.';
  assert.equal(scrubText(line, ctx).text, line);
  assert.equal(scrubText(line.replace('a guard', 'one guard'), ctx).text, '');
});

test('a prefixed date binds the defense witnesses and the evaluation separately', () => {
  for (const [color, line, voss, row] of [
    ['w', 'Rb1 Kd7 Rg1 Rhg8 Rf1', 'b', '1'], ['b', 'Rb8 Kd2 Rg8 Rhg1 Rf8', 'w', '8'],
  ]) {
    const ctx = play('r3k2r/8/8/8/8/8/8/R3K2R ' + color + ' - - 0 7', line, voss);
    ctx.review = true;
    const [first, , second, , last] = ctx.history;
    for (const [turn, file] of [[first,'a'], [second,'h'], [last,'g']]) {
      turn.tags = [{ tag: 'parried_threat' }];
      turn.threat = 'Rx' + file + row + '+';
    }
    last.playedCpHuman = -410;
    const tail = ', you kept parrying threats in a lost position.';
    for (const when of ['Before', 'After']) {
      const raw = when + ' ' + last.label + tail;
      const out = scrubText(raw, ctx);
      assert.equal(out.text, when === 'After' ? raw : raw.replace(' in a lost position', ''));
      const proof = out.checks.find(c => c.token === 'you kept parrying threats');
      assert.equal(proof.ply, when === 'After' ? 5 : 4);
      assert.equal(out.text.slice(...proof.span), proof.token);
      const review = { summary: raw, keyMoments: [{ ply: 5, comment: raw }] };
      checkReview(review, ctx);
      assert.equal(review.summary, out.text);
      assert.equal(review.keyMoments[0].comment, out.text);
    }
    assert.equal(scrubText('Before ' + second.label + tail, ctx).text, '');
  }
});

test('a second attack cannot inherit the evidence for a guard', () => {
  const ctx = play('6k1/8/8/8/2p5/8/8/1B5K w - - 0 1', 'Bd3');
  const first = 'Bd3 guards c2 and ';
  for (const target of ['your c4 pawn', 'my c4 pawn', 'your c4 queen', 'your c5 pawn']) {
    const s = first + 'swings at ' + target + '.';
    assert.equal(!!scrubText(s, ctx).text, target === 'your c4 pawn');
  }
});

test('a link to a different move cannot corroborate a dated source or pair', () => {
  const ctx = { ...play(undefined, 'd4 d5 Nc3 Nf6 Bg5', 'b'), review: true };
  for (const comment of ['You played 2.Nc3 before I played 2...Nf6.', 'Your knight came from b1 on 2.Nc3.']) {
    const r = { keyMoments: [{ ply: 1, comment }], strengths: [{ text: comment, refs: [{ ply: 3, label: '1.d4' }] }] };
    checkReview(r, ctx);
    assert.equal(r.keyMoments[0].comment, '');
    assert.equal(r.strengths[0].text, '');
  }
});

test('the march must belong to the same pawn as the promotion', () => {
  const ctx = play('7k/8/8/8/8/2p5/8/1BR4K b - - 0 1', 'c2 Rd1 cxd1=Q', 'b');
  const line = 'That pawn advanced from c3 to c2, and 2.Rd1 left your rook on a square that allowed the pawn to capture and promote.';
  assert.equal(scrubText(line, ctx).text, line);
  assert.equal(scrubText(line.replace('c3','b3'), ctx).text, '');
});

test('controlling an advance does not prove it is unavailable', () => {
  for (const [rank, legal] of [['8', true], ['3N4', false]]) {
    const ctx = play('6k1/2p5/8/8/8/' + rank + '/3P4/6K1 b - - 0 1', 'c5', 'b');
    const line = 'Pawn to c5, so d4 stays impossible.';
    assert.equal(scrubText(line, ctx).text, legal ? 'Pawn to c5, so d4 is covered.' : line);
  }
});

test('a projected pawn recapture can leave the file half open', () => {
  for (const [file, open] of [['8',true], ['1P6',false]]) {
    const ctx = play('7k/1p6/2n5/1B6/8/8/' + file + '/7K b - - 0 1', 'Kh7', 'b');
    const line = "If you capture on c6, I'll take the open b-file.";
    assert.equal(scrubText(line, ctx).text, open ? line : line.replace('open','half-open'));
  }
});

test('a pawn behind the rook does not block a ray toward the king', () => {
  for (const [king, check] of [['2k5', true], ['1k6', false]]) {
    const ctx = play(king + '/8/8/8/R7/8/2P5/7K w - - 0 1', 'Rc4');
    const line = 'Rc4, down the open c-file at your king.';
    assert.equal(!!scrubText(line, ctx).text, check);
  }
});

test('returning home can refer to an earlier post of the same knight', () => {
  const ctx = play(undefined, 'e4 c5 Nf3 d6 Nh4 Nf6 Nf3', 'b');
  const line = 'You brought the knight home.';
  assert.equal(scrubText(line, ctx).text, line);
  const other = play(undefined, 'e4 c5 Nf3 d6 Nh4 Nf6 Ng6', 'b');
  assert.notEqual(scrubText(line, other).text, line);
});

test('a king alongside a file can be far from the rook on it', () => {
  for (const [rank, adjacent] of [['1K6', true], ['5K2', false]]) {
    const ctx = play('7k/pp1ppppp/2r5/8/8/8/8/' + rank + ' b - - 0 1', 'Rc7', 'b');
    const line = 'My rook owns the only open file, and your king is next door to it.';
    assert.equal(scrubText(line, ctx).text === line, adjacent);
  }
});

test('a discovered attack can name the stationary attacker', () => {
  const ctx = play('7k/8/8/8/4n3/3P4/2B5/7K w - - 0 1', 'd4', 'b');
  const line = 'Bc2 hits my e4 knight.';
  assert.equal(scrubText(line, ctx).text, line);
  assert.equal(scrubText(line.replace('Bc2','Bc3'), ctx).text, '');
});

test('counted pressure and the only defender share a target distinct from the landing', () => {
  const ctx = play('4k3/4p3/8/3N4/7B/8/8/6K1 b - - 0 1', 'Kd8');
  const line = 'e7 has two attackers with only your king guarding it.';
  assert.equal(scrubText(line, ctx).text, line);
  for (const bad of ['one', 'three']) assert.equal(scrubText(line.replace('two', bad), ctx).text, '');
  assert.equal(scrubText(line.replace('king', 'rook'), ctx).text, '');
  assert.equal(scrubText(line.replace('your', 'my'), ctx).text, '');
  const extra = play('4r1k1/4p3/8/3N4/7B/8/8/3R2K1 b - - 0 1', 'Kf8');
  assert.equal(scrubText(line, extra).text, '');
  assert.equal(scrubText(line.replace('only ', ''), extra).text, line.replace('only ', ''));
});

test('a ranked reply answers check only when the incoming board requires an evasion', () => {
  for (const attacker of ['r', 'n']) {
    const ctx = play('4k3/8/8/8/8/8/8/' + attacker + '3K3 w - - 0 1', 'Ke2', 'b');
    const h = ctx.history[0];
    h.playedCpHuman = h.bestCpHuman = 0;
    ctx.engine = { positions: [{ fen: h.fenBefore, top: [h.san] }] };
    const rank = "1.Ke2 was the engine's top choice";
    const line = rank + ', and it was a good response to the check.';
    const expected = attacker === 'r' ? line : rank + '.';
    assert.equal(scrubText(line, ctx).text, expected);
    const review = { summary: line };
    checkReview(review, ctx);
    assert.equal(review.summary, expected);
    assert.equal(scrubText(line.slice(0, -1) + ' and won the game.', ctx).text, rank + '.');
  }
});

test('an independently defended square cannot establish a different attack', () => {
  for (const [fen, move, pawn, bishop, target] of [
    ['4k3/5p2/8/2b5/2B1p3/8/8/1N2K3 w - - 0 1', 'Nc3', 'e4', 'c5', 'f7'],
    ['1n2k3/8/8/2b1P3/2B5/8/5P2/4K3 b - - 0 1', 'Nc6', 'e5', 'c4', 'f2'],
  ]) {
    const ctx = play(fen, move, fen.split(' ')[1]);
    const clause = target + ' has one attacker and only your king guarding it.';
    const denial = 'It is not the case that ' + move + ' attacks your pawn on ' + pawn;
    assert.equal(scrubText(denial + ', but ' + clause, ctx).text, clause);
    for (const [victim, valid] of [
      ['your pawn on ' + pawn, true], ['your ' + pawn + ' pawn', true],
      ['your bishop on ' + bishop, false], ['your ' + bishop + ' bishop', false],
      ['my pawn on ' + pawn, false], ['your bishop on ' + pawn, false],
    ]) {
      const lead = move + ' attacks ' + victim;
      const line = lead + ', but ' + clause;
      const out = scrubText(line, ctx);
      assert.equal(out.text, valid ? line : clause, line);
      if (valid) assert.deepEqual(out.checks.find(c => c.token === lead)?.span, [0, lead.length]);
      const review = { keyMoments: [{ ply: 1, comment: line }] };
      checkReview(review, { ...ctx, review: true });
      assert.equal(review.keyMoments[0].comment, out.text);
    }
    for (const attacker of ['Your ' + move, move.replace('N', 'B')]) {
      assert.equal(scrubText(attacker + ' hits your pawn on ' + pawn + '.', ctx).text, '');
    }
  }
});

test('denial covers the full comparison only after both actual events are resolved', () => {
  for (const voss of ['w', 'b']) {
    const ctx = { ...play(undefined, 'c4 e5 Nc3 d6', voss), review: true, past: { callbacks: [] } };
    const a = voss === 'b' ? 'I' : 'you', b = voss === 'b' ? 'you' : 'I';
    for (const intro of ['', "It's not true that ", 'It is false that in this game, ', 'It isn’t true that ',
      'It is not true that, in fact, ', 'It is false that at ply 4, ']) {
      for (const order of ['before', 'after']) {
        const claim = intro + a + ' played 2...d6 ' + order + ' ' + b + ' played 2.Nc3';
        const line = claim + '.';
        const out = scrubText(line, ctx), expected = !!intro === (order === 'before') ? line : '';
        assert.equal(out.text, expected, line);
        if (expected) assert.deepEqual(out.checks.find(c => c.token === claim)?.span, [0, claim.length]);
        const r = { summary: line, keyMoments: [{ ply: 4, comment: line }] };
        checkReview(r, ctx);
        assert.equal(r.summary, expected);
        assert.equal(r.keyMoments[0].comment, expected);
      }
    }
  }
});

test('a disputed event, speculative line or unrelated denial supplies no inverse proof', () => {
  const ctx = { ...play(undefined, 'c4 e5 Nc3 d6', 'b'), review: true };
  const pair = 'I played 2...d6 before you played 2.Nc3.';
  const line = 'It is false that ' + pair;
  for (const invalid of [line.replace('d6', 'd5'), line.replace('I played', 'you played'),
    'If ' + pair, 'I did not hesitate, but ' + pair, 'Suppose I played 2...d6 after you played 2.Nc3.']) {
    assert.equal(scrubText(invalid, ctx).text, '', invalid);
  }
  for (const lead of ['I did not play', 'I didn’t play', 'I never played']) {
    const denial = pair.replace('I played', lead);
    assert.equal(scrubText(denial, ctx).text, denial);
    assert.equal(scrubText(denial.replace('before', 'after'), ctx).text, '');
  }
  const separate = 'I did not hesitate, but ' + pair.replace('before', 'after');
  assert.equal(scrubText(separate, ctx).text, separate);
  const r = { keyMoments: [{ ply: 1, comment: line }],
    strengths: [{ text: line, refs: [{ ply: 4, fenBefore: ctx.history[0].fenBefore }] }] };
  checkReview(r, ctx);
  assert.equal(r.keyMoments[0].comment, '');
  assert.equal(r.strengths[0].text, '');
  for (const field of ['fenBefore', 'fenAfter', 'uci', 'san', 'recordedSan']) {
    for (const index of [2, 3]) {
      const broken = structuredClone(ctx);
      broken.history[index][field] = ctx.history[0][field];
      assert.equal(scrubText(line, broken).text, '', field);
    }
  }
  assert.equal(scrubText(line, { ...ctx, history: [...ctx.history, ctx.history[3]] }).text, '');
});

test('a governing denial covers the adjacency qualifier and both dated events', () => {
  for (const voss of ['w', 'b']) {
    const ctx = { ...play(undefined, 'c4 e5 Nc3 d6', voss), review: true };
    const a = voss === 'b' ? 'I' : 'you', b = voss === 'b' ? 'you' : 'I';
    for (const [intro, negative] of [['It is untrue that ', true], ["It's incorrect that, in fact, ", true],
      ['It isn’t untrue that ', false], ['It is certainly not true that ', true],
      ['It is wrong that in our game, ', true]]) {
      for (const first of ['1.c4', '2.Nc3']) for (const relation of ['right before', 'right after', 'after']) {
        const claim = intro + a + ' played 2...d6 ' + relation + ' ' + b + ' played ' + first;
        const line = claim + '.';
        const actual = relation === 'after' || (relation === 'right after' && first === '2.Nc3');
        const expected = actual !== negative ? line : '';
        const out = scrubText(line, ctx);
        assert.equal(out.text, expected, line);
        if (expected) assert.deepEqual(out.checks.find(c => c.token === claim)?.span, [0, claim.length]);
        const r = { summary: line, keyMoments: [{ ply: 4, comment: line }] };
        checkReview(r, ctx);
        assert.equal(r.summary, expected, line);
        assert.equal(r.keyMoments[0].comment, expected, line);
      }
    }
    for (const lead of ['It is unclear that ', 'I doubt that ', 'It is untrue that perhaps ']) {
      assert.equal(scrubText(lead + a + ' played 2...d6 right after ' + b + ' played 2.Nc3.', ctx).text, '');
    }
  }
});

test('a stationary attacker belongs to its own side on the selected board', () => {
  for (const [fen, move, attacker, pawn, miss, block] of [
    ['6k1/4p3/8/8/1B6/8/8/6K1 b - - 0 1', 'Kh8', 'Bb4', 'e7', 'f7', 'c5'],
    ['6k1/8/8/1b6/8/8/4P3/6K1 w - - 0 1', 'Kh1', 'Bb5', 'e2', 'f2', 'c4'],
  ]) {
    const seat = fen.split(' ')[1];
    const board = new Chess(fen);
    board.put({ type: 'p', color: seat }, block);
    for (const voss of ['w', 'b']) {
      const ctx = play(fen, move, voss);
      const [owner, victim] = seat === voss ? ['Your', 'my'] : ['My', 'your'];
      const invented = (voss === seat ? 'You' : 'I') + ' just played ' + attacker + '.';
      assert.equal(scrubText(invented, ctx).text, '');
      for (const object of ['pawn on ' + pawn, pawn + ' pawn']) {
        const claim = owner + ' ' + attacker + ' hits ' + victim + ' ' + object;
        const line = claim + '.';
        const out = scrubText(line, ctx);
        assert.equal(out.text, line);
        assert.deepEqual(out.checks.find(c => c.token === claim)?.span, [0, claim.length]);
        const r = { keyMoments: [{ ply: 1, comment: line }] };
        checkReview(r, { ...ctx, review: true });
        assert.equal(r.keyMoments[0].comment, line);
        assert.equal(scrubText(line, play(board.fen(), move, voss)).text, '');
        for (const bad of [line.replace(owner, victim), line.replace(victim, owner), line.replace(pawn, miss),
          line.replace('pawn', 'knight'), line.replace('B', 'N')]) assert.equal(scrubText(bad, ctx).text, '', bad);
      }
    }
  }
});

test('the governing words apply to the whole comparison and attack', () => {
  const game = { ...play(undefined, 'c4 e5 Nc3 d6', 'b'), review: true };
  const board = play('6k1/4pp2/8/8/1B6/8/8/6K1 b - - 0 1', 'Kh8');
  for (const [ctx, yes, no] of [
    [game, 'I played 2...d6 right after you played 2.Nc3', 'I played 2...d6 right before you played 2.Nc3'],
    [game, 'you played 2.Nc3 before I played 2...d6', 'you played 2.Nc3 after I played 2...d6'],
    [board, 'my Bb4 hits your pawn on e7', 'my Bb4 hits your pawn on f7'],
    [board, 'my Bb4 attacks your e7 pawn', 'my Bb4 attacks your f7 pawn'],
  ]) {
    for (const [lead, truth] of [
      ['It is not the case that ', false], ['I deny that ', false],
      ['It is false that ', false], ['It is untrue that ', false],
      ['That said, ', true], ['Remember that ', true], ['In fact, ', true],
      ['Keep in mind that ', true], ['That said, remember that ', true],
      ['I deny that, in this game, ', false], ['I don’t think ', null],
      ['I am not sure that, in this position, ', null], ['I doubt that ', null], ['It is possible that ', null], ['Perhaps ', null],
    ]) {
      for (const inner of [yes, no]) {
        const line = lead + inner + '.';
        const want = truth === (inner === yes) ? line : '';
        const out = scrubText(line, ctx);
        assert.equal(out.text, want, line);
        if (want) assert.deepEqual(out.checks.find(c => c.ok && c.token === line.slice(0, -1))?.span, [0, line.length - 1], line);
        const r = { keyMoments: [{ ply: ctx.history.length, comment: line }] };
        checkReview(r, { ...ctx, review: true, past: { callbacks: [] } });
        assert.equal(r.keyMoments[0].comment, want, line);
      }
    }
    const separate = 'I was wrong about that, but ' + yes + '.';
    assert.equal(scrubText(separate, ctx).text, separate);
  }
});

test('only a resolved pair on the board can prove a denied attack', () => {
  const ctx = play('6k1/4p3/8/2p5/1B6/8/8/6K1 b - - 0 1', 'Kh8', 'b');
  const line = 'I deny that your Bb4 hits my pawn on e7.';
  assert.equal(scrubText(line, ctx).text, line);
  for (const bad of [line.replace('your', 'my'), line.replace('my', 'your'),
    line.replace('Bb4', 'Nb4'), line.replace('Bb4', 'Bb3'), line.replace('e7', 'f7'),
    line.replace('pawn', 'rook'), line.replace('e7', 'c5')]) {
    assert.equal(scrubText(bad, ctx).text, '', bad);
  }
});

test('a denial applies to the entire set of named attack targets', () => {
  for (const voss of ['w', 'b']) {
    const [who, whose] = voss === 'w' ? ['my', 'your'] : ['your', 'my'];
    const ctx = play('6k1/3ppp2/8/8/1B6/8/8/6K1 b - - 0 1', 'Kh8', voss);
    for (const [objects, value] of [
      ['f7 pawn or YOUR e7 pawn', true], ['e7 pawn or YOUR f7 pawn', true],
      ['pawn on f7 or YOUR pawn on e7', true], ['pawn on e7 or YOUR pawn on f7', true],
      ['f7 pawn and YOUR e7 pawn', false], ['e7 pawn and YOUR f7 pawn', false],
      ['d7 pawn or YOUR f7 pawn', false], ['pawn on f7 or hits YOUR pawn on e7', true],
      ['f7 pawn or e7 pawn', true], ['pawns on f7 or e7', true],
      ['f7 pawn or YOUR rook on e7', null], ['f7 pawn or YOUR g7 pawn', null],
      ['f7 pawn or OTHER e7 pawn', null], ['e7 pawn or YOUR other pawn', null],
      ['f7 pawn and rook on g7', null], ['e7 pawn or', null],
      ['d7 pawn, YOUR f7 pawn or YOUR e7 pawn', true],
    ]) {
      for (const [prefix, denied] of [['Notice that ', false], ['I deny that ', true]]) {
        const line = prefix + who + ' Bb4 hits ' + whose + ' ' + objects.replaceAll('YOUR', whose).replace('OTHER', who) + '.';
        const expected = value !== null && value !== denied ? line : '';
        const out = scrubText(line, ctx);
        assert.equal(out.text, expected, line);
        if (expected) assert.deepEqual(out.checks.find(c => c.token === line.slice(0, -1))?.span, [0, line.length - 1]);
        const review = { keyMoments: [{ ply: 1, comment: line }] };
        checkReview(review, { ...ctx, review: true });
        assert.equal(review.keyMoments[0].comment, expected, line);
      }
    }
  }
});

test('qualifiers inside a governing clause bind to the first actual event', () => {
  const ctx = { ...play(undefined, 'c4 e5 Nc3 d6', 'b'), review: true, past: { callbacks: [] } };
  for (const [intro, positive] of [
    ['It is not the case that at ply 4, ', false], ['I deny that, on move 2, ', false],
    ['It is not the case that in the actual game, ', false],
    ['I deny that, in this game, at ply 4, ', false], ['It is false that at ply 3, ', null],
    ['I deny that at ply 3, ', null], ['Observe that on move 3, ', null],
    ['I deny that at ply 4, at ply 2, ', null], ['I doubt that, in this game, ', null],
    ['I deny that in a different game, ', null], ['Without a doubt, ', true],
    ['Notice that, at ply 4, ', true], ['I can see that ', true],
  ]) {
    for (const order of ['before', 'after']) {
      const line = intro + 'I played 2...d6 right ' + order + ' you played 2.Nc3.';
      const expected = positive === (order === 'after') ? line : '';
      const out = scrubText(line, ctx);
      assert.equal(out.text, expected, line);
      if (expected) assert.deepEqual(out.checks.find(c => c.token === line.slice(0, -1))?.span, [0, line.length - 1]);
      const r = { summary: line, keyMoments: [{ ply: 4, comment: line }] };
      checkReview(r, ctx);
      assert.equal(r.summary, expected, line);
      assert.equal(r.keyMoments[0].comment, expected, line);
    }
  }
});

test('an affirmative observation and its dated inverse need the selected board', () => {
  for (const [rank, clear] of [['8', true], ['2p5', false]]) {
    const ctx = play('6k1/4pp2/8/' + rank + '/1B6/8/8/6K1 b - - 0 1', 'Kh8');
    for (const intro of ['I can see that ', 'Notice that ', 'Observe that ', 'Remember that ']) {
      const line = intro + 'my Bb4 attacks your pawn on e7.';
      const out = scrubText(line, ctx);
      assert.equal(out.text, clear ? line : '');
      if (clear) assert.deepEqual(out.checks.find(c => c.token === line.slice(0, -1))?.span, [0, line.length - 1]);
      assert.equal(scrubText(line.replace('e7', 'f7'), ctx).text, '');
      assert.equal(scrubText(line.replace(intro, 'I doubt that '), ctx).text, '');
    }
    const mixed = 'I deny that my Bb4 hits your f7 pawn and my Kg1 hits your e7 pawn.';
    const held = scrubText(mixed, ctx);
    assert.equal(held.text, '');
    assert.ok(!held.checks.some(c => c.ok && c.token.startsWith('I deny')));
    const denial = 'I deny that at ply 1, my Bb4 hits your pawn on f7 or your pawn on e7.';
    assert.equal(scrubText(denial, ctx).text, clear ? '' : denial);
    assert.equal(scrubText(denial.replace('ply 1', 'ply 2'), ctx).text, '');
  }
});

test('a new subject with its own predicate is not another victim', () => {
  const ctx = play('6k1/3ppp2/8/8/1B6/8/8/6K1 b - - 0 1', 'Kh8');
  const attack = 'My Bb4 hits your e7 pawn';
  for (const clause of ['your king can retreat', "your king isn't in check", "your king can't come to the rescue"]) {
    const line = attack + ', and ' + clause + '.';
    const out = scrubText(line, ctx);
    assert.equal(out.text, line);
    assert.deepEqual(out.checks.find(c => c.token === attack)?.span, [0, attack.length]);
  }
  assert.equal(scrubText(attack + ', and your pawn on d7.', ctx).text, '');
  assert.equal(scrubText(attack + ', and your other pawn.', ctx).text, '');
  assert.equal(scrubText(attack + ', and your pawn on another square.', ctx).text, '');
});

test('an attack on an undefended target needs both board facts', () => {
  for (const [back, guarded] of [['6k1', false], ['4r1k1', true]]) {
    const ctx = play(back + '/4np2/8/8/1B6/8/8/6K1 b - - 0 1', 'Kh8');
    const line = 'Bb4 hits your undefended e7 knight.';
    assert.equal(scrubText(line, ctx).text, guarded ? '' : line);
    assert.equal(scrubText(line.replace('e7 knight', 'f7 pawn'), ctx).text, '');
  }
});

test('a leading demonstrative can introduce an independent attack', () => {
  const ctx = play('6k1/4pp2/8/8/1B6/8/8/6K1 b - - 0 1', 'Kh8');
  for (const lead of ["That's my point: ", 'I saw that move: ']) {
    const line = lead + 'Bb4 hits your e7 pawn.';
    const out = scrubText(line, ctx);
    assert.equal(out.text, line);
    assert.deepEqual(out.checks.find(c => c.token === 'Bb4 hits your e7 pawn')?.span, [lead.length, line.length - 1]);
    assert.equal(scrubText(line.replace('e7', 'f7'), ctx).text, '');
  }
});

test('coordinators and repeated verbs keep the full list in scope', () => {
  for (const voss of ['w', 'b']) {
    const ctx = play('6k1/3ppp2/8/8/1B6/8/8/6K1 b - - 0 1', 'Kh8', voss);
    const [a, b] = voss === 'w' ? ['my', 'your'] : ['your', 'my'];
    for (const join of [' and ', ' and also ', ', as well as ', ' and also attacks ', ' and hits ']) {
      for (const [first, last] of [['e7', 'd7'], ['d7', 'e7']]) {
        const body = a + ' Bb4 hits ' + b + ' ' + first + ' pawn' + join + b + ' pawn on ' + last;
        for (const deny of [true, false]) {
          const line = (deny ? 'I deny that ' : 'Notice that ') + body + '.';
          const out = scrubText(line, ctx);
          assert.equal(out.text, deny ? line : '', line);
          const checks = out.checks.filter(c => c.ok && c.kind === 'consequence');
          assert.deepEqual(checks.map(c => c.span), deny ? [[0, line.length - 1]] : []);
          assert.equal(scrubText(line.replace('pawn on ' + last, 'rook on ' + last), ctx).text, '');
        }
      }
    }
  }
});

test('a second actor has to defend or attack the named victim on this board', () => {
  const ctx = play('6k1/5pp1/8/8/2B5/8/8/6K1 b - - 0 1', 'Kf8');
  const first = 'My Bc4 hits your f7 pawn';
  for (const tail of ['your king guards it', 'your king is guarding it', 'your king defends it from f8',
    'your king on f8 protects it', 'only your king guards it']) {
    const line = first + ', and ' + tail + '.';
    const out = scrubText(line, ctx);
    assert.equal(out.text, line);
    assert.ok(out.checks.some(c => c.ok && c.token === tail && c.span[0] === first.length + 6), line);
    const r = { keyMoments: [{ ply: 1, comment: line }] };
    checkReview(r, { ...ctx, review: true });
    assert.equal(r.keyMoments[0].comment, line);
  }
  for (const tail of ['my king guards it', 'your rook is guarding it', 'your king guards it from d8']) {
    assert.equal(scrubText(first + ', and ' + tail + '.', ctx).text, first + '.');
  }
  const pair = play('7k/5pp1/8/5n2/2B2P2/8/4N3/6K1 b - - 0 1', 'Nd4');
  const start = 'Your Nd4 hits my e2 knight';
  const second = 'my bishop attacks your pawn on f7';
  const line = start + ', and ' + second + '.';
  const out = scrubText(line, pair);
  assert.equal(out.text, line);
  for (const token of [start, second]) assert.ok(out.checks.some(c => c.ok && c.token === token));
  assert.equal(scrubText(line.replace('f7', 'g7'), pair).text, start + '.');
});

test('just moved refers to the last recorded turn of that actor even after trimming', () => {
  for (const voss of ['w', 'b']) {
    const ctx = play(undefined, 'e4 e5 Bc4 Nc6 Nf3 d6', voss);
    const [a, b, me, them] = voss === 'w' ? ['I', 'You', 'my', 'your'] : ['You', 'I', 'your', 'my'];
    for (const intro of ['', 'notice that ']) {
      const old = a + ' just moved ' + me + ' bishop to c4';
      const hit = intro + me + ' Bc4 hits ' + them + ' pawn on f7.';
      assert.equal(scrubText(old + '.', ctx).text, '');
      assert.equal(scrubText(old + ', and ' + hit, ctx).text, hit[0].toUpperCase() + hit.slice(1));
      assert.equal(scrubText(old + ', and ' + hit.replace('f7', 'e7'), ctx).text, '');
      for (const [prefix, p] of [[a + ' just moved ' + me + ' knight to f3', 5], [b + ' just moved ' + them + ' pawn to d6', 6]]) {
        const line = prefix + ', and ' + hit;
        const out = scrubText(line, ctx);
        assert.equal(out.text, line);
        assert.ok(out.checks.some(c => c.ok && c.ply === p && c.token === prefix));
        assert.equal(scrubText(line.replace('f7', 'e7'), ctx).text, prefix + '.');
        assert.equal(scrubText(prefix.replace(' ' + me + ' knight', ' ' + them + ' knight').replace(' ' + them + ' pawn', ' ' + me + ' pawn') + '.', ctx).text, '');
      }
    }
  }
});

test('movement receipts use the named cutoff, and linked narrowing rechecks its subject', () => {
  const ctx = { ...play(undefined, 'e4 e5 Bc4 Nc6 Nf3 d6 d3'), review: true };
  const claim = 'I just moved my knight to f3';
  const attack = 'my Bc4 hits your f7 pawn';
  const r = { summary: 'At ply 6, ' + claim + '.', keyMoments: [
    { ply: 6, comment: claim + ', and ' + attack.replace('f7', 'e7') + '.' },
    { ply: 6, comment: 'I just moved my bishop to c4, and ' + attack + '.' },
    { ply: 6, comment: 'My Bc4 hits your f7 pawn, and your rook guards it.' },
    { ply: 7, comment: claim + '.' },
  ] };
  checkReview(r, ctx);
  assert.equal(r.summary, 'At ply 6, ' + claim + '.');
  assert.deepEqual(r.keyMoments.map(m => m.comment), [claim + '.', 'My Bc4 hits your f7 pawn.', 'My Bc4 hits your f7 pawn.', '']);
  assert.equal(scrubText('At ply 6, ' + claim + '.', ctx).checks.find(c => c.token.includes('just moved'))?.ply, 5);
  const copy = structuredClone(ctx);
  copy.history[5].fenBefore = copy.history[3].fenBefore;
  assert.equal(scrubText('At ply 6, ' + claim + '.', copy).text, '');
});

test('a contrast negates only its own target, and shared hits still need the second attacker', () => {
  const ctx = play('6k1/3ppp2/8/6N1/1B6/8/8/6K1 b - - 0 1', 'Kh8');
  const start = 'My Bb4 hits your e7 pawn';
  for (const join of [' but not ', ', and not ', ' and it also hits ']) {
    const line = start + join + 'your f7 pawn.';
    assert.equal(scrubText(line, ctx).text, join.includes('not') ? line : '');
    const inverse = line.replace('f7', 'e7');
    assert.equal(scrubText(inverse, ctx).text, join.includes('not') ? '' : inverse);
  }
  const line = 'My Ng5 hits your f7 pawn, and so does my Bb4.';
  assert.equal(scrubText(line, ctx).text, 'My Ng5 hits your f7 pawn.');
  const pair = play('6k1/3ppp2/8/6N1/2B5/8/8/6K1 b - - 0 1', 'Kh8');
  assert.equal(scrubText(line.replace('Bb4', 'Bc4'), pair).text, line.replace('Bb4', 'Bc4'));
});

test('a square with its own finite predicate is a new subject, not an implied victim', () => {
  const ctx = play('6k1/4pp2/8/6N1/2B5/8/8/6K1 b - - 0 1', 'Kf8');
  const start = 'My Bc4 hits your pawn on f7';
  for (const adverb of ['', 'still ']) {
    const line = start + ', and f7 ' + adverb + 'has two attackers and only your king guarding it.';
    const out = scrubText(line, ctx);
    assert.equal(out.text, line);
    assert.ok(out.checks.some(c => c.ok && c.token === start));
    assert.ok(out.checks.some(c => c.ok && c.token.includes('two attackers')));
    assert.ok(!scrubText(line.replace('two', 'three'), ctx).text.includes('three attackers'));
  }
  assert.equal(scrubText(start + ' and e7.', ctx).text, '');
});

test('recent move order needs one connected comparison with both events at the requested cutoff', () => {
  for (const voss of ['w', 'b']) {
    const ctx = play(undefined, 'd4 Nc6 Nf3 Nb4 Bg5 Nc6', voss);
    const [w, b] = voss === 'w' ? ['I', 'you'] : ['you', 'I'];
    for (const [first, second, ply] of [
      [w + ' just played Bg5', b + ' played 3...Nc6', 5],
      [w + ' just played 3.Bg5', b + ' just played Nc6', 5],
      [w + ' played 3.Bg5', b + ' just played 3...Nc6', 5],
      [w + ' just played Bg5', b + ' just played Nc6', 5],
    ]) {
      for (const [a, z, p] of [[first, second, ply], [second, first, 6]]) {
        for (const link of [' before ', ' after ', ' right before ', ' immediately after ', ', and then ', ' and then ']) {
          const line = a + link + z;
          const out = scrubText(line + '.', ctx);
          const valid = /after/.test(link) === (p === 6);
          assert.equal(out.text, valid ? line + '.' : '', line);
          const proof = out.checks.find(c => c.ok && c.token === line);
          if (valid) {
            assert.equal(proof?.ply, p, line);
            assert.deepEqual(proof.span, [0, line.length]);
          } else assert.equal(proof, undefined);
        }
      }
    }
    for (const s of [w + ' just played Bg5', b + ' just played 3...Nc6',
      w + ' just played Bg5 after ' + b + ' played 1...Nc6']) {
      assert.equal(scrubText(s + '.', ctx).text, s + '.');
    }
    for (const s of [b + ' just played 1...Nc6', w + ' just played Bg5 right after ' + b + ' played 1...Nc6',
      b + ' just played Nc6 before ' + w + ' played 3.Bg5', b + ' just played Nc6 after ' + w + ' played 3.Nf3']) {
      assert.equal(scrubText(s + '.', ctx).text, '', s);
    }
  }
});

test('a definite guard object needs the named occupant, defending side and geometry', () => {
  const ctx = play('6k1/5ppp/8/8/2B5/8/8/6K1 b - - 0 1', 'Kf8');
  const first = 'My Bc4 hits your f7 pawn';
  for (const name of ['the pawn on f7', 'the f7 pawn', 'your pawn on f7', 'it']) {
    const tail = 'your king is guarding ' + name;
    const line = first + ', and ' + tail;
    const out = scrubText(line + '.', ctx);
    assert.equal(out.text, line + '.');
    assert.ok(out.checks.some(c => c.ok && c.token === tail && c.ply === 1));
  }
  for (const name of ['the pawn on h7', 'the pawn on e7', 'the rook on f7', 'my pawn on f7', 'the pawn']) {
    assert.equal(scrubText(first + ', and your king guards ' + name + '.', ctx).text, first + '.');
  }
});

test('a focus modifier cannot hide a further target', () => {
  const ctx = play('6k1/5pp1/8/8/2B5/8/8/6K1 b - - 0 1', 'Kf8');
  for (const join of ['and even', 'and indeed', 'and also', 'as well as']) {
    const line = 'My Bc4 hits your f7 pawn ' + join + ' your g7 pawn.';
    const out = scrubText(line, ctx);
    assert.equal(out.text, '', line);
    assert.ok(!out.checks.some(c => c.ok && c.token.includes('hits')));
  }
});

test('an explicit boundary cannot borrow the move on its far side', () => {
  const ctx = play(undefined, 'd4 Nc6 Nf3 Nb4 Bg5 Nc6');
  for (const [when, token, ok] of [['Before', 'Nb4', true], ['Before', 'Nc6', false],
    ['After', 'Nb4', false], ['After', 'Nc6', true]]) {
    const text = when + ' 3...Nc6, you just played ' + token + '.';
    const out = scrubText(text, ctx);
    assert.equal(out.text, ok ? text : '', text);
    if (ok) assert.ok(out.checks.some(c => c.ok && c.token === text.slice(0, -1)));
  }
  const pair = 'I just played Bg5 right before you played 3...Nc6.';
  for (const intro of ['I deny that ', 'I doubt that ']) assert.equal(scrubText(intro + pair, ctx).text, '');
  const inverse = 'I deny that ' + pair.replace('before', 'after');
  assert.equal(scrubText(inverse, ctx).text, inverse);
  for (const text of ['You just played Nc6 right before I played 3.Bg5.', pair]) {
    const r = { keyMoments: [{ ply: 6, comment: text }, { ply: 2, comment: text }] };
    checkReview(r, { ...ctx, review: true });
    assert.equal(r.keyMoments[0].comment, text === pair ? pair : '');
    assert.equal(r.keyMoments[1].comment, '');
  }
});

test('saying where the piece moved instead of SAN still asserts an order', () => {
  const ctx = play(undefined, 'd4 Nc6 Nf3 Nb4 Bg5 Nc6');
  for (const a of ['I just played Bg5', 'I just moved my bishop to g5']) {
    for (const b of ['you just played Nc6', 'you just moved your knight from b4 to c6']) {
      const correct = a + ' right before ' + b;
      const reversed = b + ', and then ' + a;
      assert.equal(scrubText(reversed + '.', ctx).text, '');
      const out = scrubText(correct + '.', ctx);
      assert.equal(out.text, correct + '.');
      assert.ok(out.checks.some(c => c.ok && c.token === correct && c.ply === 5));
    }
  }
});

test('all links of a move chain share the same recorded occurrence', () => {
  for (const seat of ['w', 'b']) {
    const ctx = play(undefined, 'd4 Nc6 Nf3 Nb4 Bg5 Nc6', seat);
    const [a,b] = seat === 'w' ? ['I', 'you'] : ['you', 'I'];
    const start = a + ' just played Bg5, and then ' + b + ' played 3...Nc6';
    for (const [end, ok] of [
      ['right before ' + a + ' played 2.Nf3', false],
      ['before ' + a + ' played 2.Nf3', false],
      ['right after ' + a + ' played 2.Nf3', false],
      ['after ' + a + ' played 2.Nf3', true],
      ['right after ' + a + ' played 3.Bg5', true],
      ['after ' + b + ' played 2.Nf3', false],
      ['after ' + a + ' played 1.Nf3', false],
    ]) {
      const line = start + ' ' + end;
      const out = scrubText(line + '.', ctx);
      assert.equal(out.text, ok ? line + '.' : start + '.', line);
      assert.ok(out.checks.some(c => c.ok && c.token === (ok ? line : start) && c.ply === 5), line);
    }
    const backward = b + ' just played Nc6 after ' + a + ' played 3.Bg5 right after ' + b + ' played 2...Nb4';
    assert.equal(scrubText(backward + '.', ctx).text, backward + '.');
    assert.equal(scrubText(b + ' just played Nc6, then ' + a + ' just played Bg5.', ctx).text, '');
    assert.equal(scrubText(backward.replace(' after ', ' before ') + '.', ctx).text, '');
    assert.equal(scrubText('I deny that ' + backward + '.', ctx).text, '');
    assert.equal(scrubText('I deny that ' + backward.replace('2...Nb4', '2...Nc6') + '.', ctx).text, '');
    const r = { keyMoments: [{ ply: 6, comment: start + ' before ' + a + ' played 2.Nf3.' }] };
    checkReview(r, { ...ctx, review: true });
    assert.equal(r.keyMoments[0].comment, start + '.');
  }
});

test('a geometric defender needs a legal reply to the named capture', () => {
  for (const supported of [false, true]) {
    const ctx = play('6k1/5pp1/8/' + (supported ? '8' : '4N3') + '/2B5/8/8/6K1 b - - 0 1', 'Kf8');
    for (const object of ['it', 'the pawn on f7', 'your f7 pawn']) {
      const start = 'My Bc4 hits your f7 pawn, and your king guards ' + object;
      for (const action of ['recapture there', 'legally recapture on f7', 'take back on f7', 'recapture my bishop']) {
        for (const [join, ok] of [[' and can ', supported], [' but cannot ', !supported]]) {
          const line = start + join + action;
          const out = scrubText(line + '.', ctx);
          assert.equal(out.text, (ok ? line : start) + '.', line);
          if (ok) assert.ok(out.checks.some(c => c.ok && c.token.includes(action) && c.ply === 1), line);
        }
      }
      for (const tail of [' and can recapture on e7', ' but cannot recapture on e7', ' from h8']) {
        assert.ok(!scrubText(start + tail + '.', ctx).text.includes(tail));
      }
    }
  }
});

test('a shared attack and attacker count use the named pieces on one board', () => {
  const ctx = play('6k1/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  const start = 'My Bc4 hits your f7 pawn';
  for (const [tail, ok] of [
    ['so does my knight on e5', true], ['so does my Ne5', true],
    ['my knight on e5 does too', true], ['my knight on b1 does too', false],
    ['now your f7 pawn is attacked twice', true], ['now your f7 pawn is attacked once', false],
    ['so does my knight on b1', false], ['so does your knight on e5', false],
    ['now the pawn on f7 has two attackers', true], ['now f7 has two attackers', true],
    ['now the pawn on g7 has two attackers', false], ['now my pawn on f7 has two attackers', false],
    ['now the pawn on f7 has three attackers', false],
  ]) {
    const line = start + ', and ' + tail;
    const out = scrubText(line + '.', ctx);
    assert.equal(out.text, (ok ? line : start) + '.', line);
    if (ok) assert.ok(out.checks.some(c => c.ok && c.token.includes(tail.replace(/^now /, ''))), line);
  }
  assert.equal(scrubText(start + ', and even your g7 pawn.', ctx).text, '');
});

test('a later second attacker must be present at the selected review board', () => {
  const ctx = play('6k1/5pp1/8/8/8/5N2/8/5BK1 w - - 0 1', 'Bc4 Kh8 Ne5 Kg8 Bxf7');
  const comment = 'My Bc4 hits your f7 pawn, and so does my knight on e5.';
  const r = { keyMoments: [{ ply: 2, comment }, { ply: 4, comment }], summary: comment };
  checkReview(r, { ...ctx, review: true });
  assert.equal(r.keyMoments[0].comment, 'My Bc4 hits your f7 pawn.');
  assert.equal(r.keyMoments[1].comment, comment);
  assert.equal(r.summary, comment);
});

test('an intervening reminder does not move a pre-event cutoff', () => {
  const ctx = play(undefined, 'd4 Nc6 Nf3 Nb4 Bg5 Nc6');
  for (const frame of ['remember that ', 'notice that ', 'in fact, ', '']) {
    for (const [when, token, ok] of [['Before', 'Nb4', true], ['Before', 'Nc6', false],
      ['After', 'Nb4', false], ['After', 'Nc6', true]]) {
      const text = when + ' 3...Nc6, ' + frame + 'you just played ' + token + '.';
      const out = scrubText(text, ctx);
      assert.equal(out.text, ok ? text : '', text);
      if (ok) assert.ok(out.checks.some(c => c.ok && c.token === text.slice(0, -1)));
    }
  }
  const prefix = 'Before 3...Nc6, I deny that I just played Bg5 right ';
  assert.equal(scrubText(prefix + 'after you played 2...Nb4.', ctx).text, '');
  const denial = prefix + 'before you played 2...Nb4.';
  assert.equal(scrubText(denial, ctx).text, denial);
});

test('an independent count may name a different target and guard', () => {
  const ctx = play('6k1/4pp2/8/6N1/2B5/8/4P3/6K1 b - - 0 1', 'Kf8');
  const head = 'My Bc4 hits your pawn on f7';
  for (const first of ['My Ng5 hits your pawn on h7', head]) {
    const board = first === head ? ctx : play('6k1/4pp1p/8/6N1/2B5/8/8/6K1 b - - 0 1', 'Kf8');
    const text = first + ', and f7 still has two attackers and only your king guarding it.';
    const out = scrubText(text, board);
    assert.equal(out.text, text);
    assert.equal(out.checks.filter(c => c.ok && c.token.includes('two attackers')).length, 1);
    assert.ok(!scrubText(text.replace('two', 'three'), board).text.includes('three attackers'));
  }
});

test('each participant in coordinated pressure needs its own witness', () => {
  const ctx = play('6k1/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  const head = 'My Bc4 hits your f7 pawn';
  const second = 'so does my knight on e5';
  const total = 'now the pawn on f7 has two attackers';
  for (const [a, b] of [[second, total], [total, second]]) {
    const line = head + ', and ' + a;
    for (const join of [', and ', ', but ']) {
      const truePair = line + join + b;
      const out = scrubText(truePair + '.', ctx);
      assert.equal(out.text, truePair + '.');
      for (const token of [head, a, b]) {
        const start = truePair.indexOf(token);
        assert.ok(out.checks.some(c => c.ok && c.ply === 1 && c.token === token &&
          c.span[0] === start && c.span[1] === start + token.length), token);
      }
      for (const falseTail of ['so does my knight on b1', 'so does your knight on e5',
        'now the pawn on f7 has three attackers', 'your king can recapture on f7',
        'no defenders', 'my knight on b1', 'your g7 pawn']) {
        const bad = scrubText(line + join + falseTail + '.', ctx);
        assert.equal(bad.text, line + '.', falseTail);
      }
    }
  }
});

test('one named pressure count produces one dated receipt', () => {
  const ctx = play('6k1/5pp1/8/4N3/2B5/8/8/6K1 b - - 0 1', 'Kf8');
  for (const victim of ['the pawn on f7', 'your f7 pawn']) {
    const text = 'My Bc4 hits your f7 pawn, and now ' + victim + ' has two attackers.';
    const out = scrubText(text, ctx);
    assert.equal(out.text, text);
    const count = out.checks.filter(c => c.ok && c.token.includes('two attackers'));
    assert.equal(count.length, 1);
    assert.deepEqual(count[0].span, [text.indexOf('now'), text.length - 1]);
  }
});

test('a reply after a count or shared attack still needs a legal capture and reply', () => {
  for (const legal of [false, true]) {
    const ctx = play('6k1/5pp1/8/' + (legal ? '8' : '4N3') + '/2B5/8/8/6K1 b - - 0 1', 'Kf8');
    const start = 'My Bc4 hits your f7 pawn';
    const count = 'now the pawn on f7 has ' + (legal ? 'one attacker' : 'two attackers');
    for (const tail of [count, 'your king guards it', ...legal ? [] : ['so does my knight on e5']]) {
      for (const join of [' and ', ', but ']) {
        const a = start + ', and ' + tail;
        for (const negative of [false, true]) {
          const b = 'your king can' + (negative ? 'not' : '') + ' recapture on f7';
          for (const [left, right] of [[a, b], [start + ', and ' + b, tail]]) {
            const sentence = left + join + right + '.';
            const out = scrubText(sentence, ctx);
            if (negative !== legal) {
              assert.equal(out.text, sentence);
              assert.ok(out.checks.some(c => c.ok && c.token === b && c.ply === 1));
            } else {
              assert.ok(!out.text.includes(b) && out.text.includes(start), sentence);
              if (right === tail) assert.ok(out.text.includes(tail), sentence);
            }
          }
        }
      }
    }
  }
});

test('a rejected explanation leaves a separately proved denial of recapture', () => {
  const ctx = play('6k1/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  const prefix = 'My Bc4 hits your f7 pawn, and your king guards it but cannot recapture there';
  for (const [reason, valid] of [['of Ne5', true], ['my knight covers f7', true],
    ['my knight on e5 covers f7', true], ['of Nb1', false], ['my knight on b1 covers f7', false],
    ['your knight covers f7', false], ['my knight covers g7', false], ['of Bc4', false]]) {
    const text = prefix + ' because ' + reason + '.';
    const out = scrubText(text, ctx);
    assert.equal(out.text, valid ? text : prefix + '.', reason);
    assert.ok(out.checks.some(c => c.ok && c.token === 'cannot recapture there'));
    if (valid) assert.ok(out.checks.some(c => c.ok && c.token.endsWith(reason) && c.via.includes('e5')));
  }
});

test('a shared defence respects the previous verb and independently proved guard', () => {
  const ctx = play('6k1/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  const prefix = 'My Bc4 hits your f7 pawn, and your king guards the pawn on f7';
  const result = scrubText(prefix + '.', ctx);
  assert.equal(result.checks.filter(c => c.ok && c.token === 'your king guards the pawn on f7').length, 1);
  for (const tail of [' and my knight on b1', ', and so does my knight on e5', ' and can take it back']) {
    assert.equal(scrubText(prefix + tail + '.', ctx).text, prefix + '.');
  }
});

test('a third attacker can share the predicate but must cover the same target', () => {
  const ctx = play('6k1/5pp1/8/4N1N1/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  const prefix = 'My Bc4 hits your f7 pawn, and so does my knight on e5';
  for (const join of [' and ', ', and so does ']) {
    const ok = prefix + join + 'my knight on g5.';
    const out = scrubText(ok, ctx);
    assert.equal(out.text, ok);
    assert.ok(out.checks.some(c => c.ok && c.via === 'attack from g5'));
    assert.equal(scrubText(ok.replace('g5', 'b1'), ctx).text, prefix + '.');
  }
});

test('a guard source cannot gain an extra square and a new SAN subject needs its own proof', () => {
  const ctx = play('6k1/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  const prefix = 'My Bc4 hits your f7 pawn, and your king guards it';
  assert.equal(scrubText(prefix + ' from f8 and g8.', ctx).text, prefix + ' from f8.');
  for (const [clause, ok] of [['my Ne5 attacks it', true], ['my Nb1 attacks it', false],
    ['your Ne5 hits it', false], ['your Kf8 guards it', true], ['my Be5 attacks it', false]]) {
    const s = prefix + ', and ' + clause + ' too.';
    const out = scrubText(s, ctx);
    assert.equal(out.text, ok ? s : prefix + '.', clause);
    if (ok) assert.ok(out.checks.some(c => c.ok && c.token === clause && c.ply === 1));
  }
});

test('an implicit take after a guard requires the same legal reply as a recapture', () => {
  for (const legal of [true, false]) {
    const ctx = play('6k1/5pp1/8/' + (legal ? '8' : '4N3') + '/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
    const prefix = 'My Bc4 hits your f7 pawn, and your king guards it';
    for (const verb of ['take', 'take there', 'take it back']) {
      for (const neg of ['', 'not']) {
        const s = prefix + ' but can' + neg + ' ' + verb + '.';
        assert.equal(scrubText(s, ctx).text, legal === !neg ? s : prefix + '.', s);
      }
    }
  }
});

test('the named capture chooses the reply board regardless of attacker or object order', () => {
  const ctx = play('6k1/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  for (const order of [['Bc4', 'Ne5'], ['Ne5', 'Bc4']]) {
    for (const object of ['it', 'your f7 pawn']) {
      const lead = 'My ' + order[0] + ' hits your f7 pawn, and my ' + order[1] + ' hits ' + object;
      for (const [piece, move, witness, wrong] of [['knight', 'Nxf7', 'Bc4', 'Ne5'], ['bishop', 'Bxf7', 'Ne5', 'Bc4']]) {
        for (const name of ['my ' + piece, 'on f7 after ' + move]) {
          const reply = 'your king cannot recapture ' + name;
          const start = lead + ', but ' + reply;
          const sentence = start + ' because of ' + witness + '.';
          const proof = scrubText(sentence, ctx);
          assert.equal(proof.text, sentence);
          assert.ok(proof.checks.some(c => c.token === reply && c.ok && c.via.startsWith(move) &&
            sentence.slice(...c.span) === reply));
          assert.ok(proof.checks.some(c => c.ok && c.token.endsWith(witness) && c.via.includes(witness.slice(1))));
          assert.equal(scrubText(start + ' because of ' + wrong + '.', ctx).text, start + '.');
        }
      }
      for (const name of ['my bishop after Nxf7', 'my knight after Bxf7', 'your knight', 'on f7 after Qxf7']) {
        assert.equal(scrubText(lead + ', but your king cannot recapture ' + name + '.', ctx).text, lead + '.');
      }
    }
  }
});

test('a count carried through a guard still requires the right target, side and quantity', () => {
  const ctx = play('6k1/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  const lead = 'My Bc4 hits your f7 pawn, and your king guards it';
  for (const subject of ['now it', 'it', 'now f7']) {
    for (const [count, ok] of [['two attackers', true], ['one defender', true],
      ['three attackers', false], ['no defenders', false]]) {
      const text = lead + ', and ' + subject + ' has ' + count + '.';
      const result = scrubText(text, ctx);
      assert.equal(result.text, ok ? text : lead + '.');
      assert.equal(result.checks.filter(c => c.ok && c.token.includes(count)).length, +ok);
    }
  }
});

test('every reason must still cover the destination after the named capture', () => {
  const ctx = play('6k1/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  const lead = 'My Bc4 hits your f7 pawn, and your king guards it, but cannot recapture there';
  for (const reason of ['of Ne5', 'of my knight on e5', 'my knight on e5 covers f7']) {
    const text = lead + ' because ' + reason;
    assert.equal(scrubText(text + '.', ctx).text, text + '.');
    for (const more of [' and Nb1', ' and Bc4', ' and my knight on b1', ' and f8']) {
      assert.equal(scrubText(text + more + '.', ctx).text, text + '.');
    }
  }
  const both = play('6k1/5pp1/8/4N1N1/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  const valid = lead + ' because of Ne5 and Ng5.';
  assert.equal(scrubText(valid, both).text, valid);
  assert.equal(scrubText(lead.replace('there', 'my knight') + '.', both).text, lead.split(', but')[0] + '.');
  const open = play('6k1/5pp1/8/8/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  const yes = lead.replace('cannot recapture there', 'can recapture my bishop after Bxf7') + '.';
  assert.equal(scrubText(yes, open).text, yes);
  assert.equal(scrubText(yes, ctx).text, lead.split(', but')[0] + '.');
});

test('a fronted capture still owns each reason and an inverted count still names its target', () => {
  const ctx = play('6k1/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  const start = 'My Bc4 hits your f7 pawn, and your king guards it';
  const reply = start + ', but after Nxf7, your king cannot recapture there';
  for (const [suffix, keep] of [[' because of Bc4', true], [' because of Ne5', false]]) {
    const out = scrubText(reply + suffix + '.', ctx);
    assert.equal(out.text, reply + (keep ? suffix : '') + '.');
    assert.ok(out.checks.some(c => c.ok && c.via.startsWith('Nxf7')));
  }
  for (const count of ['only one piece attacks it', 'three pieces attack it', 'two pieces attack it']) {
    const s = start + ', and ' + count + '.';
    assert.equal(scrubText(s, ctx).text, count.startsWith('two') ? s : start + '.');
  }
});

test('an undated review can locate the attack board from either subject, not the proposed capture', () => {
  const ctx = { ...play('6k1/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8 Bxf7'), review: true };
  for (const second of ['my Bc4 hits it', 'my Bc4 hits your f7 pawn', 'so does my bishop on c4']) {
    const stem = 'My Ne5 hits your f7 pawn, and ' + second + ', but your king cannot recapture ';
    for (const tail of ['my bishop because of Ne5', 'on f7 after Nxf7 because of Bc4']) {
      const text = stem + tail + '.';
      const result = scrubText(text, ctx);
      assert.equal(result.text, text);
      assert.ok(result.checks.some(c => c.ok && c.ply === 1 && c.via.startsWith(tail.startsWith('my') ? 'Bxf7' : 'Nxf7')));
    }
  }
});

test('a separate predicate after a recapture reason gets its own proof', () => {
  const ctx = play('6k1/5pp1/2n5/4N3/2B5/8/3P4/1N4K1 b - - 0 1', 'Kf8');
  const lead = 'My Bc4 hits your f7 pawn, and your king guards it but cannot recapture there';
  for (const why of ['', ' because of Ne5']) {
    for (const [tail, valid] of [
      ['and your knight on c6 attacks e5', true], ['but my knight on e5 attacks c6', true],
      ['and my knight on b1 also guards d2', true], ['and your knight on c6 attacks e4', false],
      ['but my knight on e5 attacks c5', false], ['and my knight on b1 guards e2', false],
    ]) {
      const text = lead + why + ', ' + tail + '.';
      const result = scrubText(text, ctx);
      assert.equal(result.text, valid ? text : lead + why + '.', text);
      const clause = tail.slice(4);
      assert.equal(result.checks.filter(c => c.ok && c.span && text.slice(...c.span) === clause).length, +valid);
    }
  }
  assert.equal(scrubText(lead + ' because of Ne5 and Nb1.', ctx).text, lead + ' because of Ne5.');
});

test('a named hypothetical governs subsequent facts independently of its reason', () => {
  const ctx = play('3q2k1/5pp1/2n5/4N3/2B5/8/3P4/1N4K1 b - - 0 1', 'Kf8');
  const lead = 'My Bc4 hits your f7 pawn, and my Ne5 hits it, but ';
  for (const why of ['', ' because of Bc4']) {
    const start = lead + 'after Nxf7, your king cannot recapture there' + why;
    for (const [clause, valid, witness] of [
      ['now it has one attacker', true, 'f8'], ['now it has two attackers', false],
      ['my knight on e5 attacks c6', false], ['my knight on f7 attacks d8', true, 'f7'],
      ['my knight on e5 guards c4', false], ['your knight on f7 attacks d8', false],
      ['my bishop on c4 covers f7', true, 'c4'], ['now it has one defender', true, 'c4'],
      ['my Ne5 hits your knight on c6', false], ['my Nf7 hits your queen on d8', true, 'f7'],
      ['now your f7 pawn has one attacker', false], ['now my f7 knight has one defender', true, 'c4'],
      ['back in the original position, it has two attackers', true, 'e5'],
      ['back in the original position, it has one attacker', false],
    ]) {
      const text = start + ', and ' + clause + '.';
      const result = scrubText(text, ctx);
      assert.equal(result.text, valid ? text : start + '.', text);
      if (valid) assert.ok(result.checks.some(c => c.ok && c.span && text.slice(...c.span).endsWith(clause.split(', ').at(-1)) &&
        c.via.includes(witness)), text);
    }
  }
  for (const [san, expected] of [['Nxf7', 'c4'], ['Bxf7', 'e5']]) {
    const text = lead + 'after 2.' + san + ', your king cannot recapture there, and it has one defender.';
    const result = scrubText(text, ctx);
    assert.equal(result.text, text);
    assert.ok(result.checks.some(c => c.ok && c.via.includes('defenders from ' + expected)));
    assert.ok(!scrubText(text.replace('2.', '8.'), ctx).text.includes('one defender'));
  }
});

test('intact reaction and linked review use the same capture and independent witnesses on upgrade', async () => {
  const { reverifyRecord } = await import('../server/saved-lines.js');
  const startFen = '3q2kr/5pp1/2n5/4N3/2B5/8/3P4/1N4K1 b - - 0 1';
  const ctx = play(startFen, 'Kf8 Bxf7');
  const claim = 'My Bc4 hits your f7 pawn, and your king guards it but cannot recapture there because of Ne5';
  const line = 'My Bc4 hits your f7 pawn, but after 2.Nxf7, your king cannot recapture there';
  for (const [lead, tail, valid, narrowed] of [
    [claim, 'your knight on c6 attacks e5', true], [claim, 'your knight on c6 attacks e4', false],
    [line, 'now it has one attacker', true], [line, 'now it has two attackers', false],
    [line, 'my knight on f7 attacks d8', true], [line, 'my knight on e5 attacks c6', false],
    [line, 'now my knight on f7 attacks d8', true], [line, 'now my knight on e5 attacks c6', false],
    [line, 'my knight attacks d8 and a3', false, 'my knight attacks d8'],
    [line, 'my knight attacks d8 but not a3', true],
    [line, 'my knight attacks d8 but not h8', false, 'my knight attacks d8'],
    [line, 'my knight on f7 attacks c6 and h8', false, 'my knight on f7 attacks h8'],
    [line, 'my bishop guards it while my knight on e5 attacks c6', false, 'my bishop guards it'],
    [line, 'my knight on f7 attacks d8, and that helps, and my knight on e5 attacks c6', false, 'my knight on f7 attacks d8'],
    [line, 'my knight on f7 attacks d8 as well as h8', true],
    [line + ', and my bishop guards it', 'my knight on e5 attacks c6', false],
    [line, 'my bishop guards it while my knight on f7 attacks d8', true],
    [line, 'my Nf7 covers d6', true], [line, 'now my Ne5 attacks c6', false],
    [line + ', and f7 has one attacker and my bishop guarding it', 'your king is also guarding it', false],
    [line + ', and f7 has one attacker and my bishop guarding it', 'my knight on e5 is still attacking c6', false],
    [line + ', and f7 has one attacker and my bishop guarding it', 'my knight on f7 is now attacking d8', true],
    [line + ', and f7 has one attacker', 'only my bishop guarding it', true],
    [line + ', and f7 has one attacker', 'only your king guarding it', false],
  ]) {
    const text = lead + ', and ' + tail + '.';
    const expected = valid ? text : lead + (narrowed ? ', and ' + narrowed : '') + '.';
    const game = { aiColor: 'w', moves: ctx.history, startFen, humanMoves: [], decisions: [],
      transcript: [{ speaker: 'ai', kind: 'reaction', ply: 1, text, verification: {} }],
      review: { keyMoments: [{ ply: 1, comment: text }] } };
    reverifyRecord(game, {});
    assert.equal(game.transcript[0].text, expected, text);
    assert.equal(game.review.keyMoments[0].comment, expected, text);
    assert.equal(reverifyRecord(game, {}), 0);
  }
});

test('a Black alternative uses the right move number and the resulting colors', () => {
  const ctx = play('6k1/8/8/2b5/4n3/8/5PP1/3Q2K1 w - - 9 12', 'Kf1', 'b');
  const lead = 'My Bc5 hits your f2 pawn, but ';
  const start = lead + 'after 12...Nxf2, your king cannot recapture there because of Bc5';
  for (const [tail, valid] of [
    ['my knight on f2 attacks d1', true], ['my knight on e4 attacks c3', false],
    ['my f2 knight has one defender', true], ['your f2 knight has one defender', false],
    ['it has two attackers', false], ['it has one attacker', true],
  ]) {
    const s = start + ', and ' + tail + '.';
    assert.equal(scrubText(s, ctx).text, valid ? s : start + '.', s);
  }
  assert.equal(scrubText(start.replace('12...', '12.') + '.', ctx).text, 'My Bc5 hits your f2 pawn.');
});

test('a count and each named guard use the occupant of the selected line', () => {
  const ctx = play('3q2k1/5pp1/2n5/4N3/2B5/8/3P4/1N4K1 b - - 0 1', 'Kf8');
  const start = 'My Bc4 hits your f7 pawn, but after ';
  for (const [san, name, source] of [['2.Nxf7', 'bishop', 'c4'], ['2.Bxf7', 'knight', 'e5']]) {
    const lead = start + san + ', your king cannot recapture there';
    const count = lead + ', and f7 has one attacker';
    for (const verb of ['guarding', 'guards', 'is guarding']) {
      for (const only of ['', 'only ']) {
        for (const subject of ['my ' + name, 'your king', 'your ' + name]) {
          const guard = only + subject + ' ' + verb + ' it';
          const text = count + ' and ' + guard + '.';
          const good = subject === 'my ' + name;
          const result = scrubText(text, ctx);
          assert.equal(result.text, good ? text : count + '.', text);
          const evidence = result.checks.filter(c => c.ok && c.span);
          assert.equal(evidence.filter(c => c.via.includes('attackers from f8')).length, 1);
          if (good) assert.ok(evidence.some(c => text.slice(...c.span) === guard &&
            c.via.includes(source) && c.via.includes(san.slice(2))), text);
        }
      }
    }
    for (const tail of ['only my bishop and knight guarding it', 'my bishop and your king guarding it', 'your king guarding f7']) {
      assert.equal(scrubText(count + ' and ' + tail + '.', ctx).text, count + '.', tail);
    }
    const reset = lead + ', but back in the original position, f7 has two attackers and only your king guarding it.';
    assert.equal(scrubText(reset, ctx).text, reset);
    assert.equal(scrubText(count.replace('one attacker', 'two attackers') + ' and your king guarding it.', ctx).text, lead + '.');
  }
  const black = play('6k1/8/8/2b5/4n3/8/5PP1/3Q2K1 w - - 9 12', 'Kf1', 'b');
  const line = 'My Bc5 hits your f2 pawn, but after 12...Nxf2, your king cannot recapture there, and f2 has one attacker';
  const text = line + ' and only my bishop guarding it.';
  assert.equal(scrubText(text, black).text, text);
  assert.equal(scrubText(text.replace('my bishop', 'your king'), black).text, line + '.');
});

test('modified predicates after a capture cannot revert to the earlier board', () => {
  for (const [fen, move, san, bishop, knight, target, queen, otherKnight, color] of [
    ['3q2k1/5pp1/2n5/4N3/2B5/8/3P4/1N4K1 b - - 0 1', 'Kf8', '2.Nxf7', 'c4', 'e5', 'f7', 'd8', 'c6', 'w'],
    ['6k1/3p4/8/2b5/4n3/2N5/5PP1/3Q2K1 w - - 9 12', 'Kf1', '12...Nxf2', 'c5', 'e4', 'f2', 'd1', 'c3', 'b'],
  ]) {
    const ctx = play(fen, move, color);
    const lead = 'My B' + bishop + ' hits your ' + target + ' pawn, but after ' + san + ', your king cannot recapture there';
    const count = lead + ', and ' + target + ' has one attacker';
    const start = count + ' and my bishop guarding it';
    const old = 'my knight on ' + knight, current = 'my knight on ' + target;
    for (const [tail, source] of [
      ['your king is still guarding it'], ['your king is also guarding it'], ['my rook also guards it'],
      ['your king still guards it'], ['your king is now attacking it', color === 'w' ? 'f8' : 'f1'],
      [old + ' is still attacking ' + otherKnight], [old + ' is directly attacking ' + otherKnight],
      [old + ' is still eyeing ' + otherKnight], [current + ' is possibly attacking ' + queen],
      [current + ' is also attacking your queen on ' + queen, target],
      [current + ' now attacks ' + queen, target], ['my ' + target + ' knight is still attacking ' + queen, target],
      ['my ' + knight + ' knight is still attacking ' + otherKnight],
    ]) {
      const text = start + ', and ' + tail + '.';
      const result = scrubText(text, ctx);
      assert.equal(result.text, source ? text : start + '.', text);
      const checks = result.checks.filter(c => c.ok);
      assert.ok(!checks.some(c => c.via === 'direct attack on the board'));
      if (source) assert.ok(checks.some(c => c.span && text.slice(...c.span) === tail &&
        c.via.includes('from ' + source + ' after Nx' + target)), text);
    }
    const dangling = count.replace('one attacker', 'two attackers') + ' and only my bishop guarding it.';
    assert.equal(scrubText(dangling, ctx).text, lead + '.');
    const reset = start + ', but back in the original position, ' + old + ' is still attacking ' + otherKnight + '.';
    assert.equal(scrubText(reset, ctx).text, reset);
  }
});

test('all objects and interrupted clauses stay on the proposed board', () => {
  for (const [fen, move, color, destination, end, old, bishop, bad] of [
    ['3q2kr/5pp1/2n5/4N3/2B5/8/3P4/1N4K1 b - - 0 1', 'Kf8', 'w', 'f7', '8', 'e5', 'c4', 'c6'],
    ['6k1/3p4/8/2b5/4n3/2N5/5PP1/3Q2KR w - - 9 12', 'Kf1', 'b', 'f2', '1', 'e4', 'c5', 'c3'],
  ]) {
    const ctx = play(fen, move, color);
    const lead = 'My B' + bishop + ' hits your ' + destination + ' pawn, but after Nx' + destination + ', your king cannot recapture there, and ';
    const attack = 'my knight on ' + destination + ' is now attacking ';
    const queen = 'd' + end, rook = 'h' + end;
    const gone = 'my knight on ' + old + ' is still attacking ' + bad;
    for (const join of [' and ', ' as well as ']) {
      for (const [a,b,c] of [[queen,rook,bad], ['your queen on ' + queen,'your rook on ' + rook,'your knight on ' + bad]]) {
        for (const [words, kept] of [
          [a + join + b, a + join + b], [a + join + c, a], [c + join + b, b],
          [a + ', ' + c + ' and ' + b, a + ' and ' + b],
        ]) {
          const result = scrubText(lead + attack + words + '.', ctx);
          assert.equal(result.text, lead + attack + kept + '.');
          assert.ok(result.checks.some(x => x.ok && x.span && result.text.slice(...x.span) === attack + kept &&
            x.via.includes('from ' + destination + ' after Nx' + destination)));
        }
      }
    }
    for (const join of [' while ', ', yet ', ', and this is important, and ']) {
      const first = lead + attack + queen;
      const guard = lead + 'my ' + bishop + ' bishop is still guarding it';
      for (const [start,tail] of [[first,gone],[guard,gone],[guard,'my rook is also guarding it']]) {
        const r = scrubText(start + join + tail + '.', ctx);
        assert.equal(r.text, start + '.');
        assert.ok(!r.checks.some(x => x.ok && x.via === 'direct attack on the board'));
      }
      const both = first + join + attack + rook + '.';
      assert.equal(scrubText(both, ctx).text, both);
    }
  }
});

test('a singular subject needs one witness for the entire coordinated claim', () => {
  for (const [fen, move, side, bishop, here, other, queen, rook, far] of [
    ['3q2kr/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8', 'w', 'c4', 'f7', 'b1', 'd8', 'h8', 'a3'],
    ['1n4k1/8/8/2b5/4n3/8/5PP1/3Q2KR w - - 0 1', 'Kf1', 'b', 'c5', 'f2', 'b8', 'd1', 'h1', 'a6'],
  ]) {
    const ctx = play(fen, move, side);
    const lead = 'My B' + bishop + ' hits your ' + here + ' pawn, but after Nx' + here + ', your king cannot recapture there, and ';
    for (const verb of ['is attacking', 'guards']) {
      const first = verb === 'guards' ? 'd' + (side === 'w' ? '6' : '3') : queen;
      const next = verb === 'guards' ? 'h' + first[1] : rook;
      const claim = 'my knight ' + verb + ' ';
      for (const [objects, keep, source] of [
        [first + ' and ' + far, first, here],
        [far + ' and ' + first, far, other],
        [first + ' but not ' + far, first + ' but not ' + far, here],
        [first + ' but not ' + next, first, here],
        [first + ', ' + far + ' and ' + next, first + ' and ' + next, here],
        [first + ' or ' + far, first + ' or ' + far],
      ]) {
        const r = scrubText(lead + claim + objects + '.', ctx);
        assert.equal(r.text, lead + claim + keep + '.');
        const c = r.checks.find(c => c.ok && c.span?.[0] === lead.length);
        assert.equal(r.text.slice(...c.span), claim + keep);
        if (source) assert.ok(c.via.endsWith('from ' + source + ' after Nx' + here), c.via);
      }
    }
    const named = lead + 'my knight on ' + other + ' attacks ';
    assert.equal(scrubText(named + queen + ' and ' + far + '.', ctx).text, named + far + '.');
    const wrong = lead + 'your knight on ' + here + ' attacks ' + queen + ' and ' + rook + '.';
    assert.equal(scrubText(wrong, ctx).text, lead.slice(0, -6) + '.');
    const separate = lead + 'my knight on ' + here + ' attacks ' + queen + ' and my knight on ' + other + ' attacks ' + far + '.';
    assert.equal(scrubText(separate, ctx).text, separate);
  }
});

for (const pair of ['both', 'never']) {
  test('coordinated targets keep their scope and witness with ' + pair, () => {
    const ctx = play('3q2kr/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8', 'w');
    const lead = 'My Bc4 hits your f7 pawn, but after Nxf7, your king cannot recapture there, and ';
    for (const [a, b, source, same] of [
      ['d8', 'h8', 'f7', true], ['h8', 'd8', 'f7', true],
      ['d8', 'a3', 'f7', false], ['a3', 'd8', 'b1', false],
    ]) {
      for (const subject of ['my knight', 'my knight on ' + source]) {
        const claim = subject + ' is now attacking ';
        const both = 'both ' + a + ' and ' + b;
        const cases = pair === 'both' ? [
          [both, same ? both : a],
          ['either ' + a + ' or ' + b, 'either ' + a + ' or ' + b],
        ] : [
          [a + ' but never ' + b, a],
          [a + ' and never ' + b, a],
          [a + ' and never your rook on h8', a],
          [a + ' but not ' + b, same ? a : a + ' but not ' + b],
        ];
        for (const [words, kept] of cases) {
          const result = scrubText(lead + claim + words + '.', ctx);
          assert.equal(result.text, lead + claim + kept + '.');
          const proof = result.checks.find(c => c.ok && c.span?.[0] === lead.length);
          assert.equal(result.text.slice(...proof.span), claim + kept);
          if (!words.startsWith('either') || subject.includes(' on '))
            assert.equal(proof.via, 'attack by knight from ' + source + ' after Nxf7');
        }
      }
    }
  });
}

test('emphasis preserves polarity while an absolute needs more than one position', () => {
  const ctx = play('3q2kr/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8', 'w');
  const lead = 'My Bc4 hits your f7 pawn, but after Nxf7, your king cannot recapture there, and ';
  const start = 'my knight is attacking d8 but not a3';
  for (const qualifier of ['never', 'certainly not', 'not', 'it attacks']) {
    for (const square of ['h8', 'c3']) {
      const text = start + ' and ' + qualifier + ' ' + square;
      const supported = qualifier !== 'never' && (qualifier === 'it attacks') === (square === 'h8');
      const kept = supported ? text : start;
      const result = scrubText(lead + text + '.', ctx);
      assert.equal(result.text, lead + kept + '.');
      const proof = result.checks.find(c => c.ok && c.span?.[0] === lead.length);
      assert.equal(result.text.slice(...proof.span), kept);
      assert.equal(proof.via, 'attack by knight from f7 after Nxf7');
    }
  }
});

test('elliptical contrasts need the same board, referent and full proof as the fork', () => {
  for (const [fen, move, side, bishop, here, queen, rook, safe, king] of [
    ['3q2kr/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8', 'w', 'c4', 'f7', 'd8', 'h8', 'c3', 'f8'],
    ['1n4k1/8/8/2b5/4n3/8/5PP1/3Q2KR w - - 0 1', 'Kf1', 'b', 'c5', 'f2', 'd1', 'h1', 'c6', 'f1'],
  ]) {
    const ctx = play(fen, move, side);
    const lead = 'My B' + bishop + ' hits your ' + here + ' pawn, but after Nx' + here + ', your king cannot recapture there, and ';
    const fork = 'my knight is now attacking both ' + queen + ' and ' + rook;
    const color = side === 'w' ? 'Black' : 'White';
    const check = (tail, kept = '', proved = kept) => {
      const r = scrubText(lead + fork + tail + '.', ctx);
      assert.equal(r.text, lead + fork + kept + '.', tail);
      const proof = r.checks.find(c => c.ok && c.span?.[0] === lead.length);
      assert.equal(r.text.slice(...proof.span), fork + proved);
      assert.equal(proof.via, 'attack by knight from ' + here + ' after Nx' + here);
    };
    for (const target of ['your queen', 'the rook', color + '’s queen', 'Q' + queen, 'R' + rook,
      'your rook on ' + rook, 'my king', 'Q' + safe]) {
      check(' but certainly never ' + target);
      check(' but surely not ' + target);
      check(' but not ' + target);
    }
    for (const target of [safe, 'your king', 'K' + king]) {
      const tail = ' but surely not ' + target;
      check(tail, tail);
      check(' but never ' + target);
      check(tail + ' before the capture');
    }
    for (const advice of [' but never forget to check the board', ' but watch your clock', ' but don’t forget your king'])
      check(advice, advice, '');
    const denial = ' but not ' + safe;
    check(denial + ' and your queen', denial);
    check(' but never before');
    check(' but not anymore');
    check(' but not ' + safe + ' from ' + here + ' earlier');
    check(' but surely not Qx' + queen + '+');
    const choice = fork.replace('both ', 'either ').replace(' and ', ' or ');
    const alternative = scrubText(lead + choice + ' but not your queen.', ctx);
    assert.equal(alternative.text, lead + choice + '.');
    assert.ok(alternative.checks.some(c => c.ok && c.token === choice && c.span[1] === lead.length + choice.length));
    check(' but don’t forget your king is under attack');
    check(' but watch your clock and absolutely never your rook', ' but watch your clock', '');
    check(' but certainly never your queen and watch your clock', ' and watch your clock', '');
  }
});

test('ordered alternatives and their qualifications share one attack witness', () => {
  const ctx = play('3q2kr/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  const lead = 'My Bc4 hits your f7 pawn, but after Nxf7, your king cannot recapture there, and ';
  const subject = 'my knight on f7 is now attacking ';
  function verify(pair, tail, supported) {
    const claim = subject + pair;
    const result = scrubText(lead + claim + tail + '.', ctx);
    assert.equal(result.text, lead + claim + (supported ? tail : '') + '.', pair + tail);
    const proof = result.checks.find(c => c.ok && c.span?.[0] === lead.length);
    assert.equal(result.text.slice(...proof.span), claim + (supported ? tail : ''));
    assert.equal(proof.via, 'attack by knight from f7 after Nxf7');
  }
  for (const [a, hitA] of [['your queen', true], ['Qd8', true], ['your king', false], ['c3', false]]) {
    for (const reverse of [true, false]) {
      const pair = 'either ' + (reverse ? 'your rook on h8 or ' + a : a + ' or your rook on h8');
      verify(pair, '', true);
      verify(pair, ', but not both', !hitA);
      verify(pair, ' but exactly one', !hitA);
      verify(pair, ' but just one', !hitA);
      verify(pair, ' but not either', false);
      verify(pair, ' but not earlier', false);
      verify(pair, ' but not on this move', false);
      verify(pair, ' but not ' + a, !hitA);
      verify(pair, ' but only your rook on h8', !hitA);
      verify(pair, ' but certainly not both at once', !hitA);
      verify(pair, ', but not the former', !hitA && !reverse);
      verify(pair, ' but surely not the latter', !hitA && reverse);
      verify(pair, ' but only the latter is attacked', !hitA && !reverse);
      verify(pair, ' though never both', false);
      verify(pair, ', or both', true);
    }
  }
  for (const tail of [' but only the latter is attacked', ' but not after the capture',
    ' but not the former', ' but keep in mind that my knight misses h8'])
    verify('both d8 and h8', tail, false);
  for (const pair of ['either c3 or a3', 'either my queen or h8', 'either your king or c3'])
    assert.equal(scrubText(lead + subject + pair + ', but not both.', ctx).text, lead.slice(0, -6) + '.');
});

test('independent imperatives do not extend the fork receipt', () => {
  const ctx = play('3q2kr/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8');
  const fork = 'my knight is now attacking both d8 and h8';
  for (const advice of ['keep your king safe', 'please watch your queen', 'keep an eye on your queen']) {
    const text = 'My Bc4 hits your f7 pawn, but after Nxf7, your king cannot recapture there, and ' + fork + ' but ' + advice + '.';
    const result = scrubText(text, ctx);
    assert.equal(result.text, text);
    assert.ok(result.checks.some(c => c.ok && c.token === fork && text.slice(...c.span) === fork));
  }
});

test('review fields reuse legal moves locally while checking each claim independently', t => {
  const ctx = { ...play('3q2kr/5pp1/8/4N3/2B5/8/8/1N4K1 b - - 0 1', 'Kf8 Bxf7'), review: true };
  const start = 'My Bc4 hits your f7 pawn, but after Nxf7, your king cannot recapture there, and my knight is now attacking ';
  const fork = start + 'both d8 and h8.';
  const contrast = start + 'either d8 or c3, but not both.';
  const draft = { headline: fork, summary: contrast, keyMoments: [{ ply: 1, comment: fork.replace('.', ' but not the former.') }],
    strengths: [{ refs: [{ ply: 1 }], text: contrast }] };
  const original = structuredClone(ctx.history);
  const moves = Chess.prototype.moves, calls = [];
  t.mock.method(Chess.prototype, 'moves', function (options) {
    if (options?.verbose) calls.push([this.fen(), options.piece]);
    return moves.call(this, options);
  });
  for (let i = 0; i < 2; i++) {
    calls.length = 0;
    const r = structuredClone(draft);
    checkReview(r, ctx);
    assert.deepEqual([r.headline, r.summary, r.keyMoments[0].comment, r.strengths[0].text], [fork, contrast, fork, contrast]);
    assert.equal(r.keyMoments[0].ply, 1);
    assert.equal(r.strengths[0].refs[0].ply, 1);
    assert.deepEqual(ctx.history, original);
    assert.equal(calls.length, 2);
    assert.equal(calls[0][0], ctx.history[0].fenAfter);
    assert.notEqual(calls[1][0], calls[0][0]);
  }
});
