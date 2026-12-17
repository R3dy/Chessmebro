import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildHistory, verifyText } from '../server/verify.js';
import { checkReview } from '../server/verify-review.js';
import { locateRanges } from '../public/js/receipt-checks.js';

// The d-pawn has already won a pawn on the e-file. It pushes past the
// second target in the game, so only the pre-move board supports taking it.
function position(fen, score, voss) {
  const board = new Chess(fen);
  const moves = score.split(' ').map((san, i) => {
    const num = board.moveNumber(), m = board.move(san);
    return { ...m, ply: i + 1, label: num + (m.color === 'w' ? '.' : '...') + m.san,
      fenBefore: m.before, fenAfter: m.after, uci: m.lan };
  });
  const history = buildHistory({ moves });
  return { history, voss, fens: [moves.at(-1).before, board.fen()], past: { callbacks: { games: [], habits: [] } } };
}

for (const [voss, score, capture, defended, loose] of [
  ['b', 'e5 dxe5 f6 e6', 'exf6', '4k1n1/4ppp1/8/8/3P4/8/8/4K3 b - - 0 4', '4k3/4pp2/8/8/3P4/8/8/4K3 b - - 0 4'],
  ['w', 'e4 dxe4 f3 e3', 'exf3', '4k3/8/8/3p4/8/8/4PPP1/4K1N1 w - - 0 4', '4k3/8/8/3p4/8/8/4PP2/4K3 w - - 0 4'],
]) {
  test('a legal alternative must earn the claimed extra material on its own ' + capture, () => {
    for (const [fen, free] of [[defended, false], [loose, true]]) {
      const ctx = position(fen, score, voss);
      const label = ctx.history.at(-1).label.replace(/e[36]$/, capture);
      const proposal = capture + ' was sitting there';
      for (const [text, expected] of [
        [proposal + '.', true], ['You could have played ' + capture + '.', true],
        [proposal + ', free pawn included.', free], [label + ' was available, free pawn included.', free],
        [capture + ' was a free pawn for you.', free], [capture + ' was a free pawn for me.', false],
        ['You missed a free pawn with ' + capture + '.', free],
        ['You could have played ' + capture + ' for a free pawn.', free],
        [capture + ' was a free bishop.', false], [capture + ' was a free pawn by move three.', false],
      ]) {
        const result = verifyText(text, ctx);
        assert.equal(result.ok, expected, text + JSON.stringify(result.checked));
        assert.ok(result.checked.length);
        for (const c of result.checked) assert.ok(locateRanges(text, c).length, c.token);
        if (text.includes('free')) assert.equal(result.checked.find(c => c.kind === 'free material')?.ok, expected);
        const review = { keyMoments: [{ ply: 4, comment: text }] };
        checkReview(review, ctx);
        assert.equal(review.keyMoments[0].comment, expected ? text : '');
      }
    }
  });
}

for (const [fen, pushed, passed, san, side, color, opponent] of [
  ['4k3/5p2/8/4P3/8/8/8/4K3 b - - 0 6', 'f6', 'e6', 'exf6', 'w', 'White', 'Black'],
  ['4k3/8/8/8/4p3/8/5P2/4K3 w - - 0 7', 'f3', 'e3', 'exf3', 'b', 'Black', 'White'],
]) {
  test('the same ' + san + ' is available after the push and missed on the following turn', () => {
    const label = (side === 'w' ? '7.' : '7...') + san;
    const wrongSide = (side === 'b' ? '7.' : '7...') + san;
    for (const voss of ['w', 'b']) for (const missed of [false, true]) {
      const ctx = position(fen, missed ? pushed + ' ' + passed : pushed, voss);
      const [actor, other] = side === voss ? ['I', 'You'] : ['You', 'I'];
      const verb = missed ? 'missed' : 'have';
      const claim = verb + ' a free pawn with ';
      const text = actor + ' ' + claim;
      const available = missed ? ' was available' : ' is available';
      for (const [line, expected] of [
        [label + available, true], [wrongSide + available, false],
        [text + label, true], [other + ' ' + claim + san, false],
        [color + (missed ? ' had' : ' has') + ' a free pawn with ' + san, true],
        [opponent + (missed ? ' had' : ' has') + ' a free pawn with ' + san, false],
        [text + wrongSide, false], [text + label.replace('7', '6'), false],
        ['On move seven, ' + text + san, true], ['On move six, ' + text + label, false],
        ['At ply two ' + text + san, true], ['At ply one ' + text + san, false],
        [text + label + ' on ply 2', true], [text + label + ' on ply 3', false],
        [text + san + ' by move eight', true], [text + san + ' on move eight', false],
        [text + san + ' by move six', false],
        [actor + ' missed a free pawn with ' + san, missed],
        ['Now ' + san + ' wins a free pawn', !missed],
        [actor + ' can play ' + san + ' for a free pawn', !missed],
      ]) {
        const sentence = line + '.';
        const result = verifyText(sentence, ctx);
        assert.equal(result.ok, expected, sentence + JSON.stringify(result.checked));
        const move = result.checked.find(c => c.token.includes(san) && !c.kind);
        assert.equal(move?.ok, expected, sentence);
        if (line.includes('free')) assert.equal(result.checked.find(c => c.kind === 'free material')?.ok, expected, sentence);
        for (const c of result.checked) assert.ok(locateRanges(sentence, c).length, c.token);
        const item = { text: sentence, refs: [{ ply: ctx.history.length }] };
        checkReview({ strengths: [item] }, ctx);
        assert.equal(item.text, expected ? sentence : '', sentence);
      }
    }
  });
}

test('an earlier game cannot supply or suppress the gain from a current alternative', () => {
  const past = position(new Chess().fen(), 'd4 d5', 'b');
  const aside = 'Last game you played 1.d4';
  for (const [fen, free] of [['4k1n1/5p2/8/4P3/8/8/8/4K3 b - - 0 6', false],
    ['4k3/5p2/8/4P3/8/8/8/4K3 b - - 0 6', true]]) {
    const ctx = position(fen, 'f6 e6', 'b');
    const moves = past.history.map(h => ({ ...h, human: h.color === 'w' }));
    ctx.past.labels = new Set(moves.map(h => h.label));
    ctx.past.callbacks.games.push({ num: 1, ago: 1, humanColor: 'w',
      rec: { status: 'over', startFen: new Chess().fen(), moves },
      moves: new Map(moves.map(h => [h.label, h])) });
    for (const phrase of ['exf6 was sitting there', 'exf6 was sitting there, free pawn included']) {
      for (const text of [aside + ', but now ' + phrase + '.', phrase + ', but ' + aside + '.']) {
        const result = verifyText(text, ctx);
        const expected = free || !phrase.includes('free');
        assert.equal(result.ok, expected, text + JSON.stringify(result.checked));
        if (phrase.includes('free')) assert.equal(result.checked.find(c => c.kind === 'free material')?.ok, free);
        const item = { ply: 2, comment: text };
        checkReview({ keyMoments: [item] }, ctx);
        assert.equal(item.comment, expected ? text : '', text);
        const saved = { summary: text };
        checkReview(saved, { ...ctx, review: true, fens: ctx.fens.slice(-1) });
        assert.equal(saved.summary, expected ? text : '', text);
      }
    }
  }
});

// The same pawn capture stays legal over two turns. Only the intervening
// knight move changes whether the pawn can be recaptured.
for (const [side, san, dots, start, shift, moves, reversed] of [
  ['w', 'exf6', '.', '4k3/5p2/7n/4P3/8/8/8/2B1K1N1 b - - 0 6',
    '4k1n1/5p2/8/4P3/8/8/8/2B1K1N1 b - - 0 6', 'f6 Nf3 Ng8 Bb2', 'f6 Nf3 Nh6 Bb2'],
  ['b', 'exf3', '...', '2b1k1n1/8/8/8/4p3/7N/5P2/4K3 w - - 0 7',
    '2b1k1n1/8/8/8/4p3/8/5P2/4K1N1 w - - 0 7', 'f3 Nf6 Ng1 Bb7', 'f3 Nf6 Nh3 Bb7'],
]) {
  test('dated alternatives replay each occurrence of ' + san + ' on its own board', () => {
    for (const voss of ['w', 'b']) for (const early of [true, false]) {
      const ctx = position(early ? start : shift, early ? moves : reversed, voss);
      const [who, wrong] = side === voss ? ['I', 'You'] : ['You', 'I'];
      const a = '7' + dots + san, b = '8' + dots + san;
      const legal = label => who + ' could have played ' + label + '.';
      const gain = label => who + ' missed a free pawn with ' + label + '.';
      for (const [line, ply, ok] of [
        [legal(a), 2, true], [legal(a.replace(dots, dots + ' ')), 2, true], [legal(b), 4, true], [gain(a), 2, early], [gain(b), 4, !early],
        [gain(san), 4, !early], [legal('9' + dots + san), null, false],
        [wrong + ' could have played ' + a + '.', null, false],
        ['On move seven ' + legal(san), 2, true], ['On move eight ' + legal(a), null, false],
        [legal(a).slice(0, -1) + ' on ply 4.', null, false],
        [legal(a).slice(0, -1) + ' on ply 2.', 2, true],
        [legal(san).slice(0, -1) + ' at ply 2.', 2, true],
        ['By move eight ' + gain(a), 2, early], ['By move six ' + legal(a), null, false],
        [a + ' was available, but ' + gain(b), 2, !early],
      ]) {
        const r = verifyText(line, ctx);
        assert.equal(r.ok, ok, line + JSON.stringify(r.checked));
        const move = r.checked.find(c => c.token.includes(san) && !c.kind);
        if (ply && line !== gain(san)) assert.equal(move.origin, ctx.history[ply - 1].fenBefore, line);
        if (!ply) assert.equal(move?.ok, false, line);
        for (const c of r.checked) assert.ok(locateRanges(line, c).length, c.token);
        const review = { summary: line };
        checkReview(review, ctx);
        assert.equal(review.summary, ok ? line : '', line);
      }
      const text = [legal(a), gain(a), legal(b), gain(b)].join(' ');
      const review = { summary: text, keyMoments: [2, 4].map(ply => ({ ply, comment: text })),
        strengths: [{ refs: [{ ply: 2 }, { ply: 4 }], text }] };
      checkReview(review, ctx);
      const first = early ? legal(a) + ' ' + gain(a) : legal(a);
      const second = early ? legal(b) : legal(b) + ' ' + gain(b);
      assert.equal(review.summary, first + ' ' + second);
      assert.equal(review.strengths[0].text, review.summary);
      assert.deepEqual(review.keyMoments.map(m => m.comment), [first, second]);
      const sparse = ctx.history.map((h, i) => i ? { ...h, fenBefore: null, fenAfter: null } : { ...h, fenAfter: null });
      assert.equal(verifyText(gain(a), { ...ctx, history: sparse }).ok, early);
      assert.equal(verifyText(legal(a), { ...ctx, history: ctx.history.slice(2) }).ok, false);
      assert.equal(verifyText(legal(b), { ...ctx, history: ctx.history.slice(0, 3) }).ok, false);
    }
  });

  test('a proposed ' + san + ' must replace the named move on the same turn', () => {
    for (const voss of ['w', 'b']) for (const early of [true, false]) {
      const ctx = position(early ? start : shift, early ? moves : reversed, voss);
      const [who, wrong] = side === voss ? ['I', 'you'] : ['you', 'I'];
      const sparse = ctx.history.map((h, i) => ({ ...h, fenBefore: i ? null : h.fenBefore, fenAfter: null }));
      for (const ply of [2, 4]) for (const replaced of [2, 4]) {
        const turn = ctx.history[ply - 1], actual = ctx.history[replaced - 1];
        const a = turn.num + dots + san, b = actual.label;
        const same = ply === replaced, loose = early === (ply === 2);
        const offer = who + ' could have played ' + a;
        for (const [line, ok] of [
          [offer + ' instead of ' + b, same],
          ['Instead of ' + b + ', ' + offer, same],
          [offer + ' rather than ' + actual.san, same],
          [offer + ' — instead  of the actual ' + b, same],
          [offer + ' but played ' + b + ' instead', same],
          [offer + ' instead of what ' + who + ' played, ' + b, same],
          [offer + ' instead of playing ' + b + ' for a free pawn', same && loose],
          [who + ' played ' + b + ' instead of ' + a, same],
          [offer + ', but ' + who + ' chose ' + b + ' instead', same],
          [offer + ' when ' + wrong + ' played ' + b, false],
          ['When ' + who + ' played ' + b + ', ' + who + ' missed a free pawn with ' + a, same && loose],
          ['On move ' + turn.num + ', instead of ' + b + ', ' + san + ' was available', same],
          [who + ' could have played ' + san + ' instead of ' + b + ' on ply ' + ply, same],
          [a.replace(dots, dots + ' ') + ' was available instead of ' + b.replace(dots, dots + ' '), same],
          [offer + ' instead of ' + turn.num + dots + (side === 'w' ? 'Nh3' : 'Nh6'), false],
          [offer + ' instead of ' + turn.num + dots + 'Ke5', false],
          [offer + ' for a free pawn, and ' + who + ' played ' + b, loose],
        ]) {
          const text = line + '.';
          const r = verifyText(text, ctx);
          assert.equal(r.ok, ok, text + JSON.stringify(r.checked));
          assert.equal(verifyText(text, { ...ctx, history: sparse }).ok, ok, text);
          for (const c of r.checked) assert.ok(locateRanges(text, c).length, c.token);
          if (ok) assert.ok(r.checked.some(c => c.origin === turn.fenBefore), text);
          const review = { summary: text, keyMoments: [ply, 6 - ply].map(ply => ({ ply, comment: text })) };
          checkReview(review, ctx);
          assert.equal(review.summary, ok ? text : '', text);
          assert.deepEqual(review.keyMoments.map(m => m.comment), [ok ? text : '', ''], text);
        }
      }
    }
  });
}

// The knight returns to its home square. Both choices are legal again,
// but the opposing knight now covers the pawn. It then moves away again.
for (const [side, fen, score, capture, knight, dots] of [
  ['w', '4k3/5p2/7n/4P3/8/8/8/2B1K1N1 b - - 0 6', 'f6 Nf3 Ng8 Ng1 Kd8 Nf3 Nh6 Ng1 Ke8', 'exf6', 'Nf3', '.'],
  ['b', '2b1k1n1/8/8/8/4p3/7N/5P2/4K3 w - - 0 7', 'f3 Nf6 Ng1 Ng8 Kd1 Nf6 Nh3 Ng8 Ke1', 'exf3', 'Nf6', '...'],
]) {
  test('live choices use one board even when ' + knight + ' was played earlier', () => {
    for (const voss of ['w', 'b']) {
      const [who, wrong, beneficiary] = side === voss ? ['I', 'You', 'me'] : ['You', 'I', 'you'];
      const can = who + ' can play ';
      const choice = capture + ' instead of ' + knight;
      const gain = 'Now ' + capture + ' wins a free pawn for ' + beneficiary + ' instead of ' + knight + '.';
      const past = who + ' could have played 7' + dots + capture + ' for a free pawn instead of 7' + dots + knight + '.';
      for (const ply of [1, 5, 9]) {
        const ctx = position(fen, score.split(' ').slice(0, ply).join(' '), voss);
        const loose = ply !== 5;
        const label = (7 + (ply - 1) / 2) + dots;
        const origin = ctx.history.at(-1).fenAfter;
        for (const [text, ok] of [
          [can + choice + '.', true],
          [can + knight + ' instead of ' + capture + '.', true],
          [can + capture + ' or ' + knight + '.', true],
          [can + label + capture + ' rather than ' + label + ' ' + knight + '.', true],
          ['Instead of ' + knight + ', ' + can + capture + '.', true],
          [gain, loose],
          ['Instead of ' + knight + ', ' + capture + ' is a free pawn for ' + beneficiary + '.', loose],
          [can + choice + ' for a free pawn.', loose],
          [can + capture + ' instead of Qh8.', false],
          [can + 'Qh8 instead of ' + capture + '.', false],
          [can + capture + ' instead of ' + knight + '+.', false],
          [wrong + ' can play ' + choice + '.', false],
          [can + '7' + dots + capture + ' instead of ' + knight + '.', ply === 1],
          [can + label + capture + ' instead of 9' + dots + knight + '.', ply === 5],
          [can + choice + ' on ply 6.', ply === 5],
        ]) {
          const result = verifyText(text, ctx);
          assert.equal(result.ok, ok, text + JSON.stringify(result.checked));
          if (ok) {
            const legal = result.checked.filter(c => c.via === 'legal');
            assert.deepEqual(legal.map(c => c.origin), [origin, origin], text);
            const suggested = text.startsWith(can + knight) ? knight : capture;
            assert.ok(legal[0].token.endsWith(suggested), text);
          }
          for (const c of result.checked) assert.ok(locateRanges(text, c).length, c.token);
          const review = { summary: text, keyMoments: [{ ply, comment: text }] };
          checkReview(review, ctx);
          assert.equal(review.summary, ok ? text : '', text);
          assert.equal(review.keyMoments[0].comment, review.summary, text);
        }
        assert.equal(verifyText(past, ctx).ok, ply !== 1);
        if (ply === 5) {
          const aside = who + ' played 7' + dots + knight + ', now ';
          assert.equal(verifyText(aside + gain.slice(4), ctx).ok, false);
          assert.equal(verifyText(aside + can + label + choice + '.', ctx).ok, true);
          const review = { summary: past + ' ' + gain, strengths: [1, 5].map(ply => ({ refs: [{ ply }], text: gain })) };
          checkReview(review, ctx);
          assert.equal(review.summary, past);
          assert.deepEqual(review.strengths.map(s => s.text), [gain, '']);
        }
      }
    }
  });
}

// The f-pawn is free. Taking the d-pawn permits a bishop recapture.
// A legal knight move is also available, but wins neither pawn.
for (const [fen, push, free, defended, quiet, prefix] of [
  ['4kb2/5p2/3p4/4P3/8/8/8/4K1N1 b - - 0 6', 'f6', 'exf6', 'exd6', 'Nf3', '7.'],
  ['4k1n1/8/8/8/4p3/3P4/5P2/4KB2 w - - 0 7', 'f3', 'exf3', 'exd3', 'Nf6', '7...'],
]) {
  test('both choice owners and the move earning the gain matter for ' + free, () => {
    for (const voss of ['w', 'b']) {
      const ctx = position(fen, push, voss);
      const own = voss === new Chess(ctx.fens.at(-1)).turn();
      const [right, wrong, who] = own ? ['My', 'Your', 'I'] : ['Your', 'My', 'You'];
      for (const label of ['', prefix]) for (const [first, second] of [
        [quiet, free], [free, quiet], [defended, free], [free, defended],
      ]) {
        const a = label + first, b = label + second;
        const wins = first === free;
        for (const [line, ok, credited] of [
          [right + ' ' + a + ' is available instead of ' + b, true],
          [wrong + ' ' + a + ' is available instead of ' + b, false],
          ['Instead of ' + b + ', ' + right + ' ' + a + ' is available', true],
          ['Instead of ' + b + ', ' + wrong + ' ' + a + ' is available', false],
          [right + ' ' + a + ' is available instead of ' + wrong + ' ' + b, false],
          ['Instead of ' + wrong + ' ' + b + ', ' + right + ' ' + a + ' is available', false],
          [who + ' can play ' + a + ' instead of ' + b, true],
          [who + ' can play ' + a + ' instead of ' + b + ' for a free pawn', wins, first],
          [a + ' wins a free pawn instead of ' + b, wins, first],
          ['Instead of ' + b + ', ' + a + ' wins a free pawn', wins, first],
          [who + ' can play ' + a + ' instead of ' + b + ', which wins a free pawn', !wins, second],
        ]) {
          const text = line + '.';
          const result = verifyText(text, ctx);
          assert.equal(result.ok, ok, text + JSON.stringify(result.checked));
          assert.equal(verifyText(text, { ...ctx, history: [] }).ok, ok, text);
          for (const c of result.checked) assert.ok(locateRanges(text, c).length, text);
          if (ok) {
            const moves = result.checked.filter(c => c.via === 'legal');
            assert.deepEqual(moves.map(c => c.token), [a, b], text);
            for (const move of moves) assert.equal(move.origin, ctx.fens.at(-1), text);
          }
          if (credited) {
            const gain = result.checked.find(c => c.kind === 'free material');
            assert.equal(gain?.ok, ok, text);
            if (ok) assert.ok(gain.via.startsWith(credited + ' '), text);
          }
          const review = { summary: text, strengths: [{ text, refs: [{ ply: 1 }] }] };
          checkReview(review, ctx);
          assert.equal(review.summary, ok ? text : '', text);
          assert.equal(review.strengths[0].text, review.summary, text);
        }
      }
    }
  });
}

for (const [fen, push, free, defended, quiet, prefix, reply] of [
  ['4kb2/5p2/3p4/4P3/8/8/8/4K1N1 b - - 0 6', 'f6', 'exf6', 'exd6', 'Nf3', '7.', 'Bxd6'],
  ['4k1n1/8/8/8/4p3/3P4/5P2/4KB2 w - - 0 7', 'f3', 'exf3', 'exd3', 'Nf6', '7...', 'Bxd3'],
]) {
  test('a relative clause about the played move keeps its own gain and history label for ' + free, () => {
    for (const voss of ['w', 'b']) for (const [suggested, played, response = ''] of [
      [free, defended], [defended, free], [quiet, free], [free, quiet], [free, defended, reply],
    ]) {
      const ctx = position(fen, [push, played, response].filter(Boolean).join(' '), voss);
      const [who, own, wrong, recipient] = ctx.history[1].color === voss
        ? ['I', 'my', 'your', 'me'] : ['You', 'your', 'my', 'you'];
      for (const label of ['', prefix]) {
        const a = label + suggested, b = label + played;
        const proposal = who + ' could have played ';
        const gain = ', which won a free pawn for ' + recipient;
        const direct = who + ' played ' + b + gain + '.';
        const recorded = verifyText(direct, ctx);
        assert.equal(recorded.ok, played === free, direct);
        assert.equal(recorded.checked[0].via, 'history', direct);
        const summary = { summary: direct };
        checkReview(summary, ctx);
        assert.equal(summary.summary, played === free ? direct : '', direct);
        for (const [line, credited] of [
          [proposal + a + ' instead of ' + b + gain, played],
          ['Instead of ' + own + ' ' + b + gain + ', ' + proposal + a, played],
          [proposal + a + ' for a free pawn instead of ' + b, suggested],
          ['Instead of ' + b + ', ' + proposal + a + ' for a free pawn', suggested],
          [proposal + a + ' instead of ' + wrong + ' ' + b + gain, null],
          [proposal + '8' + prefix.slice(1) + suggested + ' instead of ' + b + gain, null],
        ]) {
          const text = line + '.', ok = credited === free;
          const result = verifyText(text, ctx);
          assert.equal(result.ok, ok, text + JSON.stringify(result.checked));
          if (credited) {
            const [option, actual] = result.checked;
            assert.deepEqual([option.token, option.via, option.origin], [a, 'legal', ctx.history[1].fenBefore], text);
            assert.deepEqual([actual.token, actual.via, actual.origin], [b, 'history', undefined], text);
            const material = result.checked.find(c => c.kind === 'free material');
            assert.equal(material.ok, ok, text);
            assert.ok((material.via ?? material.why).startsWith(credited === defended ? reply : credited), text);
            for (const c of [option, actual, material]) assert.equal(text.slice(...c.span), c.token, text);
          }
          const review = { summary: text, strengths: [2, 1].map(ply => ({ text, refs: [{ ply }] })) };
          checkReview(review, ctx);
          assert.equal(review.summary, ok ? text : '', text);
          assert.deepEqual(review.strengths.map(s => s.text), [review.summary, ''], text);
        }
      }
    }
  });

  test('fronting a comparison preserves the roles set by the main verb for ' + free, () => {
    for (const voss of ['w', 'b']) for (const [played, option] of [
      [free, defended], [defended, free], [free, quiet], [quiet, free],
    ]) {
      const ctx = position(fen, push + ' ' + played, voss);
      const [who, wrong, own, theirs, recipient] = ctx.history[1].color === voss
        ? ['I', 'You', 'my', 'your', 'me'] : ['You', 'I', 'your', 'my', 'you'];
      const won = ', which won a free pawn for ' + recipient;
      for (const label of ['', prefix]) {
        const a = label + option, b = label + played;
        const actual = who + ' played ' + b;
        const missed = who + ' could have played ' + a;
        const cases = [];
        for (const marker of ['instead of ', 'instead of playing ']) {
          const front = marker + a + ', ';
          const back = ' ' + marker + a;
          cases.push(
            [front + actual, true], [actual + back, true],
            [front + actual + won, played === free, played],
            [actual + won + back, played === free, played],
            [actual + back + won, played === free, played],
            [marker + b + ', ' + missed, true], [missed + ' ' + marker + b, true],
            [marker + b + ', ' + missed + ' for a free pawn', option === free, option],
            [marker + own + ' ' + a + ', ' + who + ' actually played ' + own + ' ' + b, true],
            [marker + theirs + ' ' + a + ', ' + actual, false],
            [front + who + ' played ' + theirs + ' ' + b, false],
            [front + wrong + ' played ' + b, false],
            [front + who + ' could have played ' + b, false],
            [marker + b + ', ' + who + ' played ' + a, false],
          );
        }
        cases.push(
          [missed + ', but ' + actual + ' instead' + won, played === free, played],
          [missed + ', but ' + actual + ' instead' + won + ' on move 8', false],
          [actual + ' instead of ' + a + won.replace('won', 'would win'), option === free, option],
          ['rather than ' + a + ', ' + who + ' chose ' + b, true],
          ['in place of ' + a + ', ' + who + ' went for ' + b, true],
          ['instead of ' + a + ', ' + actual + ' on move 8', false],
          ['instead of 8' + prefix.slice(1) + option + ', ' + actual, false],
          ['instead of ' + a + ', ' + who + ' played 8' + prefix.slice(1) + played, false],
        );
        for (const [line, ok, credited] of cases) {
          const text = line[0].toUpperCase() + line.slice(1) + '.';
          const result = verifyText(text, ctx);
          assert.equal(result.ok, ok, text + JSON.stringify(result.checked));
          if (ok || credited) {
            const [legal, recorded] = result.checked;
            assert.deepEqual([legal.token, legal.via, legal.origin], [a, 'legal', ctx.history[1].fenBefore], text);
            assert.deepEqual([recorded.token, recorded.via, recorded.origin], [b, 'history', undefined], text);
            for (const c of [legal, recorded]) assert.equal(text.slice(...c.span), c.token, text);
          }
          if (credited) {
            const material = result.checked.find(c => c.kind === 'free material');
            assert.equal(material.ok, ok, text);
            assert.ok((material.via ?? material.why).startsWith(credited === defended ? reply : credited), text);
          }
          const review = { summary: text, strengths: [2, 1].map(ply => ({ text, refs: [{ ply }] })) };
          checkReview(review, ctx);
          assert.equal(review.summary, ok ? text : '', text);
          assert.deepEqual(review.strengths.map(s => s.text), [review.summary, ''], text);
        }
      }
    }
  });
}
