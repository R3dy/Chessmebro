import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';

const dir = mkdtempSync(join(tmpdir(), 'review-plies-'));
process.env.OUTPLAYED_DATA_DIR = dir;
process.env.OUTPLAYED_STATELESS = '1';
after(() => rmSync(dir, { recursive: true, force: true }));
const { Game, deps } = await import('../server/game.js');
const { runWithContext } = await import('../server/runtime.js');
const { lineContext, reverifyRecord } = await import('../server/saved-lines.js');
const { verifyText } = await import('../server/verify.js');
const { consequenceChecks } = await import('../server/verify-consequences.js');
const { compact } = await import('../public/js/store.js');
const { assignChecks, locate, locateRanges, claimKind, tally, splitSentences } = await import('../public/js/receipt-checks.js');

function record(score, startFen = new Chess().fen(), aiColor = 'b', num = 1) {
  const board = new Chess(startFen);
  const moves = score.split(' ').map((san, i) => {
    const number = board.moveNumber(), m = board.move(san);
    return { ply: i + 1, san: m.san, color: m.color, uci: m.lan, fenBefore: m.before, fenAfter: m.after,
      label: number + (m.color === 'w' ? '.' : '...') + m.san };
  });
  return { id: 'game' + num, num, createdAt: new Date(num * 1000).toISOString(), status: 'over',
    result: '0-1', termination: 'resignation', startFen, moves, aiColor, humanColor: aiColor === 'b' ? 'w' : 'b',
    humanMoves: [], decisions: [], evals: [], gameTags: [], transcript: [], trash: 2 };
}

function surfaces(rec, text, expected, { link = rec.moves.length, retrospective = false } = {}) {
  const r = structuredClone(rec), ply = r.moves.length;
  const kind = r.moves.at(-1).color === r.aiColor ? 'move' : 'reaction';
  const e = { speaker: 'ai', kind: retrospective ? 'review' : kind, ply, text, verification: {} };
  const live = verifyText(text, lineContext(r, e));
  assert.equal(live.ok, expected, JSON.stringify({ text, checks: live.checked }));
  r.transcript = [e];
  r.review = { summary: text, spoken: text, keyMoments: [{ ply: link, comment: text }], strengths: [{ refs: [{ ply: link }], text }] };
  reverifyRecord(r);
  const snapshot = structuredClone([r.review, r.transcript]);
  r.verifiedWith = 'force-reload';
  reverifyRecord(r);
  assert.deepEqual([r.review, r.transcript], snapshot);
  const review = r.review;
  for (const field of [e.text, review.spoken, review.summary, review.keyMoments[0].comment, review.strengths[0].text]) {
    assert.equal(field, expected ? text : '', text);
  }
  const { shown, withheld } = assignChecks(expected ? [text] : [], e.verification);
  const checks = (expected ? shown : withheld)[0];
  assert.ok(checks.some(c => c.ok === expected && locate(text, c)), text);
  return checks;
}

test('check and mate suffixes must match the legal move on the stated turn', () => {
  for (const [fen, setup, speaker, check, mate] of [
    ['8/k7/2K5/1Q6/8/8/8/8 b - - 0 1', 'Ka8', 'w', 'Qb8+', 'Qb7#'],
    ['8/8/8/8/1q6/2k5/K7/8 w - - 0 1', 'Ka1', 'b', 'Qb1+', 'Qb2#'],
  ]) {
    for (const san of [check, mate]) {
      for (const actual of [true, false]) {
        const r = record(actual ? setup + ' ' + san : setup, fen, speaker);
        surfaces(r, 'My answer is ' + san + '.', true);
        const wrong = san.slice(0, -1) + (san === check ? '#' : '+');
        const checks = surfaces(r, 'My answer is ' + wrong + '.', false);
        assert.ok(checks.some(c => !c.ok && c.why?.includes('check or mate')));
      }
    }
  }
});

test('castling keeps its check suffix for either speaker', () => {
  for (const [fen, color] of [
    ['5k2/8/8/8/8/8/8/4K2R w K - 0 1', 'w'],
    ['4k2r/8/8/8/8/8/8/5K2 b k - 0 1', 'b'],
  ]) {
    const r = record('O-O', fen, color);
    surfaces(r, 'I reply with O-O+.', true);
    surfaces(r, 'I reply with O-O#.', false);
  }
});

test('an actual move anchors the proposed reply until the next explicit citation', () => {
  for (const [score, color, actual, reply, wrong, later] of [
    ['d4 Nf6', 'b', 'Nf6', 'Nc3', 'Nc6', 'c3'],
    ['e4 e5 Bc4', 'w', 'Bc4', 'Nc6', 'Nf3', 'c6'],
  ]) {
    const game = record(score, undefined, color);
    const ply = game.moves.length;
    const longer = record(score + ' ' + later, undefined, color);
    for (const suffix of ['+', '#']) {
      surfaces(game, 'You can reply with ' + reply + suffix + '.', false);
      surfaces(game, 'I answer with ' + actual + suffix + '.', false);
    }
    const lead = 'I answer with ' + actual + ' and ';
    for (const [proposal, ok] of [[reply, true], [reply + '+', false], [wrong, false]]) {
      const text = lead + 'you can reply with ' + proposal + '.';
      const checks = surfaces(game, text, ok);
      assert.deepEqual(checks.map(c => [c.ply, c.ok]), [[ply, true], [ply, ok]]);
      const reviewed = surfaces(longer, text, ok, { link: ply, retrospective: true });
      assert.deepEqual(reviewed.map(c => [c.ply, c.ok]), [[ply, true], [ply, ok]]);
    }
    const back = structuredClone(longer);
    const first = 'I answer with ' + actual + '.';
    const second = ' You can reply with ' + reply + '.';
    back.review = { summary: first + second, spoken: first + second,
      headline: first + ' You can reply with ' + wrong + '.' };
    reverifyRecord(back);
    assert.equal(back.review.spoken, first + second);
    assert.equal(back.review.summary, first + second);
    assert.equal(back.review.headline, first);
    for (const ref of ['ply ' + (ply + 1), longer.moves.at(-1).label]) {
      const checks = surfaces(longer, lead + 'at ' + ref + ' I can reply with ' + wrong + '.', true,
        { link: ply, retrospective: true });
      assert.deepEqual(checks.filter(c => c.kind === 'consequence').map(c => c.ply), [ply, ply + 1]);
      surfaces(longer, lead + 'at ' + ref + ' you can reply with ' + reply + '.', false,
        { link: ply, retrospective: true });
    }
  }
});

test('exact pawn events, next turns and inclusive deadlines use different intervals', () => {
  for (const [score, color, from, to, beyond] of [
    ['b4 c5 bxc5 h6 c6', 'w', 'b4', 'c5', 'c6'],
    ['c4 b5 Nf3 bxc4 h3 c3', 'b', 'b5', 'c4', 'c3'],
  ]) {
    const r = record(score, undefined, color);
    const early = r.moves.at(-5), capture = r.moves.at(-3);
    const link = early.ply;
    const claim = sq => 'my b-pawn went to ' + sq;
    for (const ref of [capture.label, 'ply ' + capture.ply]) {
      surfaces(r, 'At ' + ref + ' ' + claim(from) + '.', false, { link });
      surfaces(r, claim(from) + ' on ' + ref + '.', false, { link });
      surfaces(r, 'On ' + ref + ' ' + claim(to) + '.', true, { link });
      surfaces(r, 'By ' + ref + ' ' + claim(from) + '.', true, { link });
      surfaces(r, 'As of ' + ref + ' ' + claim(from) + '.', true, { link });
    }
    surfaces(r, claim(beyond) + ' by the end of the game.', true, { link });
    surfaces(r, 'By the end ' + claim('a6') + '.', false, { link });
    for (const sq of [from, to, beyond]) {
      const next = 'On my next move ' + claim(sq) + '.';
      const checks = surfaces(r, 'At ply ' + link + ', ' + next, sq === to, { link });
      assert.ok(checks.some(c => c.ply === capture.ply && c.ok === (sq === to)));
      const linked = structuredClone(r);
      linked.review = { keyMoments: [{ ply: link, comment: next }, { ply: link, comment: claim(to) + '.' }],
        strengths: [{ refs: [{ ply: link }], text: next }] };
      reverifyRecord(linked);
      assert.deepEqual(linked.review.keyMoments.map(m => m.comment), [sq === to ? next : '', '']);
      assert.equal(linked.review.strengths[0].text, sq === to ? next : '');
    }
  }
});

test('present replies name the actual move while proposals need the next turn', () => {
  for (const [game, played, alternative, next] of [
    [record('e4 Nc6'), 'Nc6', 'e5', 'Bc4'],
    [record('e4 e5 Nf3', undefined, 'w'), 'Nf3', 'Bc4', 'Nc6'],
  ]) {
    for (const lead of ['I answer with ', 'My answer is ']) {
      const checks = surfaces(game, lead + played + '.', true);
      assert.ok(checks.some(c => c.via?.includes('played by the speaker') && c.ply === game.moves.length));
      surfaces(game, lead + alternative + '.', false);
      surfaces(game, lead + next + '.', false);
    }
    surfaces(game, 'You can reply with ' + next + '.', true);
    surfaces(game, 'At ply ' + game.moves.length + ' I will reply with ' + next + '.', false);
  }
});

test('each pawn path uses its own deadline, independent of clause order and later captures', () => {
  for (const [game, start, end] of [
    [record('c4 d5 cxd5', undefined, 'w'), 'c4', 'd5'],
    [record('d4 c5 Nf3 cxd4'), 'c5', 'd4'],
  ]) {
    const [early, , late] = game.moves.slice(-3);
    const claim = sq => 'my c-pawn had advanced to ' + sq;
    for (const [a, b] of [[early.label, late.label], ['ply ' + early.ply, 'ply ' + late.ply]]) {
      surfaces(game, 'By ' + a + ' ' + claim(end) + '.', false);
      surfaces(game, 'By ' + b + ' ' + claim(end) + '.', true);
      for (const reverse of [true, false]) {
        for (const valid of [true, false]) {
          const clauses = ['by ' + a + ' ' + claim(valid ? start : end), 'by ' + b + ' ' + claim(end)];
          if (reverse) clauses.reverse();
          const text = clauses.join(', and ') + '.';
          const checks = surfaces(game, text, valid).filter(c => c.kind === 'consequence');
          const expected = [[early.ply, valid], [late.ply, true]];
          assert.deepEqual(checks.map(c => [c.ply, c.ok]), reverse ? expected.reverse() : expected);
          assert.ok(checks[0].span[1] < checks[1].span[0]);
        }
      }
      surfaces(game, claim(end) + ' by ' + a + ' and ' + claim(end) + ' by ' + b + '.', false);
    }
    const bare = 'My c-pawn went to ' + end + '.';
    const later = 'By ' + late.label + ' ' + claim(end) + '.';
    game.review = { keyMoments: [{ ply: early.ply, comment: bare }, { ply: early.ply, comment: later }],
      strengths: [{ refs: [{ ply: early.ply }], text: bare }], summary: bare };
    reverifyRecord(game);
    assert.deepEqual(game.review.keyMoments.map(m => m.comment), ['', later]);
    assert.equal(game.review.strengths[0].text, '');
    assert.equal(game.review.summary, bare);
  }
});

test('inevitable captures require the named owner on the cited board', () => {
  for (const [fen, move, sq, color] of [
    ['k7/8/8/8/8/6P1/5Pb1/K6N w - - 0 1', 'g4', 'h1', 'w'],
    ['k6n/5pB1/6p1/8/8/8/8/K7 b - - 0 1', 'g5', 'h8', 'b'],
  ]) {
    for (const speaker of ['w', 'b']) {
      const game = record(move, fen, speaker);
      const claim = ' knight on ' + sq + ' could not be saved.';
      const good = surfaces(game, (speaker === color ? 'My' : 'Your') + claim, true);
      assert.ok(good.some(c => c.via?.includes('every legal alternative')));
      const bad = surfaces(game, (speaker === color ? 'Your' : 'My') + claim, false);
      assert.ok(bad.some(c => c.why?.includes('other side')));
    }
  }
});

test('proposed answers use the speaker’s actual turn, even beside a real threat', () => {
  for (const [game, bad, good] of [[record('e4'), 'Bc4', 'Nc6'], [record('e5', new Chess().move('e4').after, 'w'), 'Bc5', 'Nc3']]) {
    surfaces(game, 'My answer is ' + bad + '.', false);
    surfaces(game, 'My answer is ' + good + '.', true);
    const ctx = lineContext(game, { kind: 'reaction', ply: game.moves.length });
    const v = verifyText('You threatened ' + bad + ' and my answer is ' + bad + '.', ctx);
    assert.equal(v.ok, false);
    assert.ok(v.checked.some(c => c.token === bad && !c.ok));
  }
});

test('a checking sacrifice differs from a move which no longer checks', () => {
  const fen = 'r6k/8/8/8/4N3/8/7K/8 w - - 0 1';
  for (const san of ['Nd2', 'Nc3']) {
    const r = record(san, fen);
    surfaces(r, 'That stopped my Ra2+ from giving check.', san === 'Nd2');
    surfaces(r, 'That neutralized my Ra2+ threat.', true);
    surfaces(r, 'Ra2+ is no longer legal.', false);
    const later = record(san + ' Kg8', fen);
    later.review = { summary: 'Your ' + san + ' stopped my Ra2+ from giving check.', spoken: san + ' stopped my Ra2+ check.' };
    reverifyRecord(later);
    assert.equal(!!later.review.summary, san === 'Nd2');
    assert.equal(!!later.review.spoken, san === 'Nd2');
  }
});

test('permission to exchange requires a legal capture and recapture for either color', () => {
  for (const pinned of [true, false]) {
    const black = record('Be5', (pinned ? '2r4k' : '1r5k') + '/8/5p2/8/5b2/2B5/8/2K5 b - - 0 1');
    const white = record('Be4', '2k5/8/2b5/5B2/8/5P2/8/' + (pinned ? '2R4K' : '1R5K') + ' w - - 0 1', 'w');
    for (const r of [black, white]) surfaces(r, 'You can trade it.', !pinned);
  }
});

test('unique SAN and explicit links resolve without falling back to the final position', () => {
  for (const forced of [true, false]) {
    const fen = '8/8/8/8/8/' + (forced ? '2k5' : '3k4') + '/8/K6r w - - 0 1';
    surfaces(record('Ka2', fen), 'Ka2 was forced.', forced);
    const r = record('Ka2 Rh2', fen);
    r.review = { summary: 'Ka2 was forced.', headline: '1.Ka2. It was forced.', spoken: 'Ka2 was forced.' };
    reverifyRecord(r);
    assert.equal(r.review.summary, forced ? 'Ka2 was forced.' : '');
    assert.equal(r.review.spoken, r.review.summary);
    assert.equal(r.review.headline, forced ? '1.Ka2. It was forced.' : '1.Ka2.');
  }
  const r = record('Nf3 Nf6 Ng1 Ng8 Nf3');
  const ctx = lineContext(r, { kind: 'review', ply: 5 });
  const text = 'Nf3 was forced.';
  assert.deepEqual(consequenceChecks(text, { ...ctx, written: true }), []);
  assert.ok(verifyText(text, ctx).unchecked.some(c => c.text === 'forced'));
  r.review = { summary: text, keyMoments: [{ ply: 1, comment: text }], spoken: text };
  reverifyRecord(r);
  assert.equal(r.review.summary, text);
  assert.equal(r.review.keyMoments[0].comment, '');
  assert.equal(r.review.spoken, text);
});

// Exercise the complete review boundary including raw fields, mapped
// links, the review transcript and a second pass on the retained text.
async function reviewCases(t, cases) {
  let data;
  t.mock.method(deps, 'llmJson', async () => ({ data, meta: {} }));
  for (const { game, link, text, expected, receipts, prior, indices, spans, reloadCompact } of cases) {
    const games = new Map(prior ? [[prior.id, prior]] : []);
    await runWithContext({ games, saved: new Set() }, async () => {
      const events = [];
      data = { headline: text, summary: text, spoken: text, key_moments: [{ ply: link, comment: text }],
        strengths: [{ plies: [link], text }], improvements: [{ focus: text, why: text, habit_or_drill: text, plies: [link] }] };
      await new Game(structuredClone(game)).review(e => events.push(structuredClone(e)));
      const saved = games.get(game.id), emitted = events.find(e => e.type === 'review').review;
      const entry = saved.transcript.at(-1);
      assert.deepEqual(emitted, saved.review);
      assert.deepEqual(events.find(e => e.type === 'speech_end').verification, entry.verification);
      assert.equal(emitted.keyMoments[0].ply, link);
      assert.equal(emitted.strengths[0].refs[0].ply, link);
      assert.equal(emitted.improvements[0].refs[0].ply, link);
      for (const field of [emitted.summary, emitted.spoken, emitted.headline, emitted.keyMoments[0].comment,
        emitted.strengths[0].text, emitted.improvements[0].focus, emitted.improvements[0].why, emitted.improvements[0].habit, entry.text]) assert.equal(field, expected, text);
      const checks = entry.verification.checks.filter(c => c.kind === 'consequence');
      assert.deepEqual(checks.map(c => [c.ply, c.ok]), receipts, text);
      if (indices) assert.deepEqual(checks.map(c => [c.shownIndex, c.removedIndex]), indices, text);
      else for (const c of checks) assert.equal(c.ok ? c.shownIndex != null : c.removedIndex != null, true);
      const sentences = splitSentences(entry.text);
      assert.deepEqual(events.filter(e => e.type === 'speech_part').map(e => e.text), sentences, text);
      const groups = assignChecks(sentences, entry.verification);
      for (const c of checks) {
        const i = c.shownIndex ?? c.removedIndex;
        const shown = c.shownIndex != null;
        assert.ok((shown ? groups.shown : groups.withheld)[i].includes(c), text);
        const sentence = shown ? sentences[i] : entry.verification.removed[i].sentence;
        const span = locate(sentence, c);
        assert.ok(span, text);
        if (spans) assert.equal(sentence.slice(...span), spans[checks.indexOf(c)], text);
      }
      if (checks.some(c => c.annotation)) {
        const sentence = (entry.verification.removed[0]?.sentence || sentences[1]);
        const ranges = checks.flatMap(c => locateRanges(sentence, c).map(r => sentence.slice(...r)));
        assert.deepEqual(ranges, spans);
        const failures = checks.filter(c => !c.ok).map(c => c.token);
        assert.deepEqual(entry.verification.removed[0]?.bad || [], failures);
        assert.deepEqual(tally(new Map([[1, entry]])), { checked: failures.length ? 0 : 4,
          withheldSentences: failures.length ? 1 : 0, withheldClaims: failures.length });
      }
      const snapshot = structuredClone([saved.review, saved.transcript]);
      assert.equal(reverifyRecord(saved, { others: prior ? [prior] : [] }), 0);
      saved.verifiedWith = 'stale';
      reverifyRecord(saved, { others: prior ? [prior] : [] });
      assert.deepEqual([saved.review, saved.transcript], snapshot, text);
      if (reloadCompact) {
        saved.verifiedWith = 'stale';
        reverifyRecord(saved, { others: [compact(prior)] });
        assert.deepEqual([saved.review, saved.transcript], snapshot, text);
      }
    });
  }
}

test('only retained actual citations advance the turn between review sentences', async t => {
  const cases = [];
  for (const [score, color, actual, mine, theirs] of [
    ['d4 Nf6 c3', 'b', 'Nf6', 'Nc6', 'Nc3'],
    ['e4 e5 Bc4 c6', 'w', 'Bc4', 'Nf3', 'Nc6'],
  ]) {
    const game = record(score, undefined, color);
    const { label, ply } = game.moves.at(-1), link = ply - 1;
    const opening = 'I answer with ' + actual;
    const own = ' I can reply with ' + mine + '.', other = ' You can reply with ' + theirs + '.';
    for (const ending of [' and you played ' + label, ', then at ply ' + ply + ' I can reply with ' + mine]) {
      const first = opening + ending + '.';
      const initial = [[link, true]];
      if (ending.includes('ply')) initial.push([ply, true]);
      for (const ok of [true, false]) {
        cases.push({ game, link, text: first + (ok ? own : other), expected: first + (ok ? own : ''),
          receipts: [...initial, [ply, ok]] });
      }
    }
    for (const optional of [' and you could have played ' + label, ' and you can reply with ' + label]) {
      const first = opening + optional + '.';
      const initial = [[link, true]];
      if (optional.includes('can reply')) initial.push([link, true]);
      cases.push({ game, link, text: first + other + own, expected: first + other,
        receipts: [...initial, [link, true], [link, false]] });
    }
    const transition = opening + '.' + other.slice(0, -1) + ', then you played ' + label + '.' + own;
    cases.push({ game, link, text: transition, expected: transition, receipts: [[link, true], [link, true], [ply, true]] });
    const rejected = ' At ply ' + ply + ' you can reply with ' + theirs + '.';
    cases.push({ game, link, text: opening + '.' + rejected + other, expected: opening + '.' + other,
      receipts: [[link, true], [ply, false], [link, true]] });
  }
  await reviewCases(t, cases);
});

test('a date on a relative pawn event constrains the move without advancing it twice', async t => {
  const cases = [];
  for (const [score, color, target, later] of [
    ['b4 c5 bxc5 h6 c6', 'w', 'c5', 'c6'],
    ['c4 b5 Nf3 bxc4 h3 c3', 'b', 'c4', 'c3'],
  ]) {
    const game = record(score, undefined, color);
    const link = game.moves.at(-5).ply, { ply, label } = game.moves.at(-3);
    const date = 'at ply ' + ply;
    for (const ok of [true, false]) {
      const claim = 'my b-pawn went to ' + (ok ? target : later);
      for (const clause of [date + ', ' + claim, claim + ' ' + date, label + ', ' + claim, claim + ' on ' + label]) {
        const text = 'On my next move, ' + clause + '.';
        cases.push({ game, link, text, expected: ok ? text : '', receipts: [[ply, ok]] });
      }
    }
    const first = 'At ply ' + link + ', on my next move, ' + date + ', my b-pawn went to ' + target + '.';
    cases.push({ game, link, text: first, expected: first, receipts: [[ply, true]] });
    const conflict = 'At ply ' + link + ', on my next move my b-pawn went to ' + later + ' at ply ' + (ply + 2) + '.';
    cases.push({ game, link, text: conflict, expected: '', receipts: [[ply, false]] });
    const ctx = lineContext(game, { kind: 'review', ply: game.moves.length });
    for (const dates of ['', ', ' + date + ' and at ply ' + (ply + 2) + ',']) {
      const v = verifyText('On my next move' + dates + ' my b-pawn went to ' + later + '.', ctx);
      assert.ok(!v.checked.some(c => c.kind === 'consequence' && c.ok));
    }
  }
  await reviewCases(t, cases);
});

function escapedBishop() {
  const prior = record('d4 h6 Bg5 a6 Bf4');
  prior.humanMoves = prior.moves.filter(m => m.color === 'w').map(m => ({
    ...m, tags: m.san === 'Bg5' ? [{ tag: 'hung_piece', detail: '2.Bg5 left the bishop on g5 en prise' }] : [],
  }));
  return prior;
}

const replyGames = [
  ['d4 Nf6 c3', 'b', 'Nf6', 'Nc6', 'Nc3'],
  ['e4 e5 Bc4 c6', 'w', 'Bc4', 'Nf3', 'Nc6'],
];

test('the governing verb distinguishes an actual move from a list of alternatives', async t => {
  const cases = [];
  for (const [score, color, actual, mine, theirs] of replyGames) {
    const game = record(score, undefined, color);
    const { label, ply } = game.moves.at(-1), link = ply - 1;
    const first = 'I answer with ' + actual + '.';
    const considered = ' You considered ' + theirs;
    const could = ' You could have played ' + theirs;
    const played = [
      considered + ', then played ', considered + ' then you played ',
      considered + ' and chose ', considered + ', yet you chose ',
      could + ' and instead you played ', could + ' and you actually played ',
      could + ', but you played ', could + ' instead of ', could + ', yet you chose ',
      could + ', then at ply ' + ply + ' you chose ',
      considered + ' and then at ply ' + ply + ' played ',
      considered + '; you chose at ply ' + ply + ' ',
    ];
    const alternatives = [' and ', ', or ', ' and then ', ' or tried ', ' or you could have played ',
      ' but you could also have played ', ', then you might have chosen ', ' or you should have played '].map(s => could + s);
    for (const prefix of [...played, ...alternatives]) {
      const resumed = played.includes(prefix);
      const middle = prefix + label;
      for (const ok of [true, false]) {
        const reply = ok === resumed ? 'I can reply with ' + mine : 'You can reply with ' + theirs;
        const receipts = [[link, true], [resumed ? ply : link, ok]];
        for (const together of [true, false]) {
          const text = first + middle + (together ? ' so ' : '. ') + reply + '.';
          const expected = ok ? text : together ? first : first + middle + '.';
          const indices = [[0, undefined], ok ? [together ? 1 : 2, undefined] : [undefined, 0]];
          cases.push({ game, link, text, expected, receipts, indices });
        }
      }
    }
  }
  await reviewCases(t, cases);
});

test('a dated present reply selects one recorded occurrence even when the move repeats', async t => {
  const cases = [];
  for (const [score, color, actual, blocked, mine, legal, first] of [
    ['d4 Nf6 c3 Ng8 Nd2 Nf6', 'b', 'Nf6', 'Nc3', 'Nc6', 'e4', 2],
    ['Nf3 d5 Ng1 c6 Nf3', 'w', 'Nf3', 'Nc6', 'Nc3', 'e5', 1],
  ]) {
    const game = record(score, undefined, color), last = game.moves.length;
    const claim = 'I answer with ' + actual;
    // No date and no link cannot disambiguate a repeated move.
    cases.push({ game, link: first, text: claim + '.', expected: claim + '.', receipts: [] });
    for (const ply of [first, last]) {
      const link = ply === first ? last : first;
      for (const sentence of ['At ply ' + ply + ' ' + claim, claim + ' at ply ' + ply,
        'At ply ' + ply + ' my response is ' + actual + ' on ply ' + ply]) {
        for (const [actor, san, ok] of [['You', legal, true], ['You', blocked, ply === first], ['I', mine, false]]) {
          const text = sentence + '. ' + actor + ' can reply with ' + san + '.';
          cases.push({ game, link, text, expected: ok ? text : sentence + '.',
            receipts: [[ply, true], [ply, ok]], indices: [[0, undefined], ok ? [1, undefined] : [undefined, 0]] });
        }
      }
    }
    const opener = claim + ' at ply ' + first + '.';
    const reply = ' You can reply with ' + blocked + '.';
    for (const [bad, at] of [
      ['At ply ' + last + ' ' + claim + ' at ply ' + first, last],
      [claim + ' at ply ' + (first + 1), first + 1],
      ['I reply with ' + mine + ' at ply ' + last, last],
      [claim + '+ at ply ' + last, last],
      [claim + '# on ply ' + last, last],
      [claim + ' at ply 99', undefined],
    ]) {
      cases.push({ game, link: first, text: opener + ' ' + bad + '.' + reply, expected: opener + reply,
        receipts: [[first, true], [at, false], [first, true]],
        indices: [[0, undefined], [undefined, 0], [1, undefined]] });
    }
    // The same move by the speaker can be proposed after the opponent's
    // turn without claiming the speaker actually played it at that ply.
    const proposal = 'At ply ' + (first + 1) + ' I can reply with ' + mine + '.';
    cases.push({ game, link: first, text: proposal, expected: proposal, receipts: [[first + 1, true]] });
    const both = claim + ' at ply ' + last + ', and at ply ' + first + ' I reply with ' + actual + '.';
    cases.push({ game, link: last, text: both + reply, expected: both + reply,
      receipts: [[last, true], [first, true], [first, true]] });
    const list = opener + ' You can reply with ' + legal + ' or ' + blocked + '.';
    cases.push({ game, link: last, text: list + reply, expected: list + reply,
      receipts: [[first, true], [first, true], [first, true]] });
  }
  await reviewCases(t, cases);
});

test('QA99 dM18 still allows the mating rook idea despite the stored parry tag', () => {
  const game = record('Kd6', 'B1Q2b1r/3pk1p1/4pp2/1Pp4p/2P4n/2N1P3/1BQPNP1P/R3K2R b KQ - 0 20', 'w');
  game.humanMoves = [{ ...game.moves[0], aiThreatBefore: { san: 'Ra7' }, tags: [{ tag: 'parried_threat' }] }];
  const checks = surfaces(game, '20...Kd6 parried my Ra7 idea.', false);
  assert.ok(checks.some(c => c.why?.includes('Ra7 remains available')));
  surfaces(game, 'I can reply with Ra7.', true);
  const board = new Chess(game.moves[0].fenAfter);
  for (const san of ['Ra7', 'Ng2+', 'Bxg2', 'Ke5', 'Qe4+', 'Kd6', 'Rxd7#']) board.move(san);
  assert.ok(board.isCheckmate());
});

test('a suffix date stays with its own move in either citation order', async t => {
  const cases = [];
  for (const [score, color, actual, mine, theirs] of replyGames) {
    const game = record(score, undefined, color);
    const [a, b] = game.moves.slice(-2);
    const link = a.ply, ply = b.ply;
    const first = 'I played ' + a.label, second = 'you played ' + b.label;
    const early = ' at ply ' + link, late = ' at ply ' + ply;
    const considered = 'You considered ' + theirs + early;
    const lists = [
      [first + ' and ' + second, ply],
      [first + early + ' and ' + second, ply],
      [first + ' and ' + second + late, ply],
      [first + early + ' and ' + second + late, ply],
      [first + early + ' and' + late + ' ' + second, ply],
      ['At ply ' + link + ' ' + first + early + ' and' + late + ' ' + second + late, ply],
      ['You played ' + b.label + late + ' and ' + first, link],
      ['You played ' + b.label + late + ' and' + early + ' ' + first + early, link],
      [considered + ', then played ' + b.label + late, ply],
      [considered + ', then' + late + ' chose ' + b.label, ply],
    ];
    for (const [middle, turn] of lists) {
      for (const opener of ['', 'I answer with ' + actual + '. ']) {
        for (const ok of [true, false]) {
          const prefix = opener + middle + '.';
          const reply = ok === (turn === ply) ? ' I can reply with ' + mine + '.' : ' You can reply with ' + theirs + '.';
          const receipts = opener ? [[link, true]] : [];
          const indices = opener ? [[0, undefined]] : [];
          receipts.push([turn, ok]);
          indices.push(ok ? [opener ? 2 : 1, undefined] : [undefined, 0]);
          cases.push({ game, link, text: prefix + reply, expected: ok ? prefix + reply : prefix, receipts, indices });
        }
      }
    }
  }
  await reviewCases(t, cases);
});

test('dates on alternatives do not advance the turn and invalid lists cannot supply one', async t => {
  const cases = [];
  for (const [score, color, actual, mine, theirs] of replyGames) {
    const game = record(score, undefined, color);
    const [a, b] = game.moves.slice(-2);
    const link = a.ply, ply = b.ply;
    const opener = 'I answer with ' + actual + '.';
    const first = 'I played ' + a.label + ' at ply ' + link;
    const second = 'you played ' + b.label + ' at ply ' + ply;
    for (const [middle, failure] of [
      [first + ' and you played ' + b.label + ' at ply ' + link, ply],
      ['I played ' + a.label + ' at ply ' + ply + ' and ' + second, link],
      [first + ' and I played ' + b.label + ' at ply ' + ply, ply],
      [first + ' and at ply ' + link + ' ' + second, ply],
      ['You considered ' + theirs + ' at ply ' + link + ' and then ' + b.label + ' at ply ' + ply, null],
      ['You could have played ' + theirs + ' on ply ' + link + ' or ' + b.label + ' on ply ' + ply, null],
    ]) {
      for (const ok of [true, false]) {
        const reply = ok ? ' You can reply with ' + theirs + '.' : ' I can reply with ' + mine + '.';
        const sentence = ' ' + middle + '.';
        const receipts = [[link, true]], indices = [[0, undefined]];
        if (failure) {
          receipts.push([failure, false]);
          indices.push([undefined, 0]);
        }
        receipts.push([link, ok]);
        indices.push(ok ? [failure ? 1 : 2, undefined] : [undefined, failure ? 1 : 0]);
        cases.push({ game, link, text: opener + sentence + reply, receipts, indices,
          expected: opener + (failure ? '' : sentence) + (ok ? reply : '') });
      }
    }
  }
  await reviewCases(t, cases);
});

test('a wrong actor, date or SAN rejects the claim and leaves the incoming turn available', async t => {
  const cases = [];
  for (const [score, color, actual, , theirs] of replyGames) {
    const game = record(score, undefined, color);
    const { label, ply, san } = game.moves.at(-1), link = ply - 1;
    const first = 'I answer with ' + actual + '.', last = ' You can reply with ' + theirs + '.';
    for (const bad of [
      'You considered ' + theirs + ', then I chose ' + label,
      'I considered ' + theirs + ', then played ' + label,
      'You considered ' + theirs + ', then at ply ' + link + ' chose ' + label,
      'You considered ' + theirs + ', then played ' + label + ' at ply ' + link,
      'You considered ' + theirs + ', yet you chose ' + label.replace(san, theirs),
    ]) {
      cases.push({ game, link, text: first + ' ' + bad + '.' + last, expected: first + last,
        receipts: [[link, true], [ply, false], [link, true]],
        indices: [[0, undefined], [undefined, 0], [1, undefined]] });
    }
  }
  await reviewCases(t, cases);
});

test('both the historical and current claims must pass before a mixed sentence supplies the next turn', async t => {
  const prior = escapedBishop();
  const cases = [];
  for (const [score, color, actual, mine, theirs] of replyGames) {
    const game = record(score, undefined, color, 2);
    const { label, ply } = game.moves.at(-1), link = ply - 1;
    const first = 'I answer with ' + actual + '.';
    for (const [past, accepted, forced] of [
      ['you lost your bishop on g5', false, false], ['you played 1.e4', false, false],
      ['you played 1.d4', true, false], ['you played 1.d4', false, true],
    ]) {
      const current = forced ? label + ' was forced' : 'you played ' + label;
      const middle = ' Last game ' + past + ', but this game ' + current + '.';
      for (const ok of [true, false]) {
        const reply = ok === accepted ? ' I can reply with ' + mine + '.' : ' You can reply with ' + theirs + '.';
        const receipts = [[link, true]], indices = [[0, undefined]];
        if (forced) {
          receipts.push([ply, false]);
          indices.push([undefined, 0]);
        }
        receipts.push([accepted ? ply : link, ok]);
        indices.push(ok ? [accepted ? 2 : 1, undefined] : [undefined, accepted ? 0 : 1]);
        cases.push({ game, link, prior, text: first + middle + reply, receipts, indices,
          expected: first + (accepted ? middle : '') + (ok ? reply : '') });
      }
    }
  }
  await reviewCases(t, cases);
});

test('changed grades preserve prior removal indices and attach new failures to their own sentences', () => {
  const r = record('d4 Nf6 c3');
  r.humanMoves = [{ ...r.moves[2], bestCpHuman: 0, playedCpHuman: -600 }];
  const sentences = ['I answer with Nf6.', 'At ply 3 you can reply with Nc3.', '2.c3 cost you the game.', 'I can reply with Nc6.'];
  const text = sentences.join(' ');
  const entry = { speaker: 'ai', kind: 'review', ply: 3, text, verification: {} };
  r.transcript = [entry];
  r.review = { spoken: text, summary: text, keyMoments: [{ ply: 2, comment: text }] };
  reverifyRecord(r);
  assert.deepEqual(entry.verification.removed.map(x => x.sentence), [sentences[1]]);
  entry.verification.checks.find(c => c.shownIndex === 0).via = 'legacy';
  r.humanMoves[0].playedCpHuman = -60;
  r.verifiedWith = 'stale';
  reverifyRecord(r);
  for (const field of [entry.text, r.review.spoken, r.review.summary, r.review.keyMoments[0].comment]) {
    assert.equal(field, sentences[0]);
  }
  const { shown, withheld } = assignChecks([entry.text], entry.verification);
  assert.ok(shown[0].some(c => c.ok && c.ply === 2 && c.via !== 'legacy'));
  assert.deepEqual(entry.verification.removed.map(x => x.sentence), sentences.slice(1));
  assert.deepEqual(withheld.map(cs => cs.find(c => !c.ok).ply), [3, 3, 2]);
  withheld.forEach((cs, i) => assert.ok(cs.every(c => c.removedIndex === i && locate(sentences[i + 1], c))));
  assert.ok(withheld[1].some(c => c.ok && c.token === '2.c3'));
});

test('mixed review preserves the original order, evidence and indices of spoken removals', async t => {
  const prior = escapedBishop();
  const current = record('e4 e5 Nf3 Nc6', undefined, 'b', 2);
  const games = new Map([[prior.id, prior]]);
  const no = ['Last game you lost your bishop on g5.', '1.e4 was forced.', 'Last game you played 1.Nf3.'];
  const text = no.join(' ') + ' Nice fight.';
  await runWithContext({ games, saved: new Set() }, async () => {
    const g = new Game(current);
    const data = { headline: text, summary: text, spoken: text, key_moments: [{ ply: 1, comment: text }],
      strengths: [{ plies: [1], text }], improvements: [{ focus: text, why: text, habit_or_drill: text, plies: [1] }] };
    t.mock.method(deps, 'llmJson', async () => ({ data, meta: {} }));
    const events = [];
    await g.review(e => events.push(structuredClone(e)));
    const saved = games.get(current.id);
    const check = verification => {
      assert.deepEqual(verification.removed.map(r => r.sentence), no);
      const { withheld } = assignChecks(['Nice fight.'], verification);
      withheld.forEach((cs, i) => assert.ok(cs.some(c => c.removedIndex === i && !c.ok && locate(no[i], c))));
      assert.ok(withheld[0].some(c => c.ok && c.token === 'your bishop on g5'));
      assert.ok(withheld[0].some(c => !c.ok && c.kind === 'earlier position'));
      assert.ok(withheld[1].some(c => c.ok && c.token === '1.e4'));
      assert.ok(withheld[1].some(c => !c.ok && c.why.includes('20 legal replies')));
    };
    const emitted = events.find(e => e.type === 'review').review;
    assert.equal(emitted.spoken, 'Nice fight.');
    assert.deepEqual(saved.review, emitted);
    assert.equal(emitted.strengths[0].refs[0].ply, 1);
    for (const field of [emitted.headline, emitted.summary, emitted.keyMoments[0].comment, emitted.strengths[0].text,
      emitted.improvements[0].focus, emitted.improvements[0].why, emitted.improvements[0].habit]) {
      assert.equal(field, 'Nice fight.');
    }
    check(events.find(e => e.type === 'speech_end').verification);
    check(saved.transcript.at(-1).verification);
    saved.verifiedWith = 'old';
    saved.review.spoken = saved.review.summary = text;
    const evidence = structuredClone(saved.transcript.at(-1).verification);
    reverifyRecord(saved, { others: [prior] });
    assert.equal(saved.review.spoken, 'Nice fight.');
    assert.equal(saved.review.summary, 'Nice fight.');
    assert.deepEqual(saved.transcript.at(-1).verification, evidence);
    check(saved.transcript.at(-1).verification);
  });
});

test('capture ordinals follow the victim color and end at the named capture', async t => {
  const cases = [];
  for (const [fen, line, color, squares] of [
    ['r3k2r/8/8/8/8/8/8/Q3K3 w - - 0 1', 'Qxa8+ Kd7 Qxh8', 'w', ['a8', 'h8']],
    ['q3k3/8/8/8/8/8/8/R3K2R b - - 0 1', 'Qxa1+ Kd2 Qxh1', 'b', ['a1', 'h1']],
  ]) {
    const game = record(line, fen, color);
    for (const link of [1, 3]) {
      const label = game.moves[link - 1].label, square = squares[(link - 1) / 2];
      const sentence = ordinal => label + ', and I picked off your ' + ordinal + ' rook on ' + square + '.';
      const good = sentence(link === 1 ? 'first' : 'second'), bad = sentence(link === 1 ? 'second' : 'first');
      cases.push({ game, link, text: bad + ' ' + good, expected: good, receipts: [[link, false], [link, true]] });
    }
    const one = record(line.split(' ')[0], fen, color);
    surfaces(one, "That's your second rook's worth of furniture gone.", false);
    assert.ok(verifyText('Your second rook looks lonely.', lineContext(one, { kind: 'move', ply: 1 })).ok);
  }
  await reviewCases(t, cases);
});

test('capture promotions require an actual threat that disappeared, including underpromotions', async t => {
  const cases = [];
  for (const [fen, color, win, miss, threat] of [
    ['r3k3/1P6/8/8/8/8/8/4K3 b - - 0 1', 'w', 'Ra7', 'Kd7', 'bxa8'],
    ['4k3/8/8/8/8/8/6p1/4K2R w - - 0 1', 'b', 'Rh2', 'Kd2', 'gxh1'],
  ]) {
    for (const san of [win, miss]) {
      const game = record(san, fen, color);
      const text = game.moves[0].label + ' sidestepped ' + threat + ' promoting with capture.';
      cases.push({ game, link: 1, text, expected: san === win ? text : '', receipts: [[1, san === win]] });
      surfaces(game, san + ' prevented ' + threat + '=N.', san === win);
    }
  }
  await reviewCases(t, cases);
});

test('capture pronouns require the stated mover, origin, victim and date', async t => {
  const cases = [];
  for (const [fen, line, color, dest, pawn, wrong] of [
    ['4k3/8/8/2p5/8/8/3Q4/4K3 w - - 0 1', 'Qd4 cxd4', 'b', 'd4', 'c5', 'e5'],
    ['4k3/3q4/8/8/4P3/8/8/4K3 b - - 0 1', 'Qd5 exd5', 'w', 'd5', 'e4', 'c4'],
  ]) {
    const game = record(line, fen, color);
    const good = 'Your queen landed on ' + dest + ' where my ' + pawn + '-pawn simply ate it.';
    for (const bad of [good.replace(pawn, wrong), good.replace('queen', 'rook'), good.replace('my', 'your'),
      good.replace('pawn', 'bishop'), 'On move 9, when ' + good.toLowerCase()]) {
      cases.push({ game, link: 1, text: bad + ' ' + good, expected: good, receipts: [[bad.includes('rook') || bad.startsWith('On') ? undefined : 2, false], [2, true]] });
    }
  }
  await reviewCases(t, cases);
});

test('king mobility, rays and departure squares use the resulting position', () => {
  for (const [fen, san, color, square] of [
    ['7k/8/5K2/8/8/8/8/R7 w - - 0 1', 'Ra7', 'w', 'h8'],
    ['r7/8/8/8/8/5k2/8/7K b - - 0 1', 'Ra2', 'b', 'h1'],
  ]) {
    const text = 'Your king is stranded on ' + square + '.';
    surfaces(record(san, fen, color), text, false);
    surfaces(record(san, fen.replace('5K2', '5KQ1').replace('5k2', '5kq1'), color), text, true);
  }
  for (const [fen, color, blocker, clear, source] of [
    ['4k3/q7/8/8/8/8/N7/R3K3 w - - 0 1', 'w', 'Kd1', 'Nc3', 'a1'],
    ['r3k3/n7/8/8/8/8/Q7/4K3 b - - 0 1', 'b', 'Kd8', 'Nc6', 'a8'],
  ]) {
    for (const san of [blocker, clear]) {
      const game = record(san, fen, color);
      surfaces(game, 'My ' + source + ' rook keeps eyeing your queen.', san === clear);
      surfaces(game, 'My knight off ' + (color === 'w' ? 'a2' : 'a7') + '.', san === clear);
    }
  }
});

test('earlier minor development survives a capture and later moves do not backdate development', () => {
  for (const [line, color] of [['e4 Nc6 Bb5 a6 Bxc6 dxc6 Nf3 Nf6', 'b'], ['Nc3 e5 Nd5 Nf6 Nxf6+ Qxf6 Nf3', 'w']]) {
    const game = record(line, undefined, color);
    const first = game.moves.find(m => m.color === color && /^N/.test(m.san));
    const ctx = lineContext(game, { kind: 'move', ply: first.ply });
    assert.equal(verifyText('At last, a developing move.', ctx).ok, true);
    assert.equal(verifyText('Finally a developing move.', lineContext(game, { kind: 'move', ply: game.moves.length })).ok, false);
  }
  for (const [line, good] of [['e4 d5 exd5 Qxd5 Nc3', true], ['Nc3 d5 e4 c6 exd5', false]]) {
    const game = record(line, undefined, 'w');
    const ctx = lineContext(game, { kind: 'review', ply: game.moves.length });
    assert.equal(verifyText("I didn't even have to develop to do it.", { ...ctx, previous: 'I took your pawn on d5.' }).ok, good);
  }
});

test('the decisive turn and exact engine ranges use the cited plies for either color', () => {
  for (const color of ['w', 'b']) {
    const game = record('e4 e5 Nf3 Nc6 Bb5 a6', undefined, color);
    const human = game.moves.filter(m => m.color !== color);
    const first = human[0], last = human.at(-1);
    const claim = 'From ' + first.label + ' through ' + last.label + " you found the engine's first choice every time.";
    for (const exact of [true, false]) {
      game.humanMoves = human.map((m, i) => ({ ...m, bestSan: exact || i !== 1 ? m.san : 'd4', cpLoss: 2, isBest: false }));
      surfaces(game, claim, exact, { retrospective: true });
    }
    const knight = game.moves.find(m => m.color === color && m.san.startsWith('N'));
    for (const decisive of [true, false]) {
      game.evals = game.moves.map(m => ({ ply: m.ply, cpWhite: (color === 'w' ? 1 : -1) * (m.ply >= knight.ply + (decisive ? 0 : 1) ? 600 : -500) }));
      surfaces(game, 'Once my knight jumped to ' + knight.san.slice(1) + ', the game was over.', decisive, { retrospective: true });
      surfaces(game, 'It was all over after ' + knight.label + '.', decisive, { retrospective: true });
    }
  }
});

test('a parry label and a top grade cannot substitute for removing the named threat', async t => {
  const cases = [];
  for (const [fen, color, san, threat, ok] of [
    ['r1b5/pp2kp1p/4p1p1/8/2P1B2P/2q3P1/P3r3/1R4bK w - - 0 22', 'b', 'Rxg1', 'Rh2+', true],
    ['r2qk3/2p1ppQp/1p1p3B/p2P1p1P/1n6/P1N5/1PP2PP1/2KR1B1R b - - 0 19', 'w', 'Kd7', 'Bb5+', false],
    ['r1b5/pp2kp1p/4pqp1/2b5/2P1B2P/2P3P1/P2r1PK1/R4R2 w - - 1 18', 'b', 'Kh1', 'Rxf2+', true],
    ['r1b5/pp2kp1p/4pqp1/2b5/2P1B2P/2P3P1/P2r1PK1/R4R2 w - - 1 18', 'b', 'Kh1', 'Rxf2', false],
  ]) {
    const game = record(san, fen, color), move = game.moves[0];
    game.humanMoves = [{ ...move, bestSan: san, isBest: true, tags: [{ tag: 'parried_threat' }], aiThreatBefore: { san: threat } }];
    for (const text of [move.label + ' sidestepped my ' + threat + ' idea.', 'You found the precise defense to my threat with ' + move.label + '.']) {
      cases.push({ game, link: 1, text, expected: ok ? text : '', receipts: [[1, ok]] });
    }
  }
  await reviewCases(t, cases);
});

test('counts, pins and played recaptures and mates stay on their own turns', () => {
  const b = 'e4 c5 Nf3 Nc6 d4 g6 c3 Bg7 Be2 d6 d5 Nf6 dxc6 e5 Qc2 O-O Bg5 d5 cxb7 Bxb7 Nbd2 Qe7 exd5 Bxd5 Nc4 Qc7 O-O Bb7 Nfd2 Kh8 Bxf6 Bxf6 Rad1 Bg5 Bf3 Bf4 Kh1 Be3 Bxb7 Rae8 Bc6 Bxd2 Bxe8 Bxc3 Ba4 Bxb2 Qxb2';
  const c = 'd4 e6 c4 d5 Nc3 Nf6 Nf3 c5 Bg5 cxd4 e3 dxc3 Qb3 Be7 h4 Qa5 O-O-O Nbd7 Kc2 Nc5 Bxf6 Nxb3 Bxe7 Nd4+ Rxd4 Kxe7 Ng1 cxb2 Kxb2 Rd8 cxd5 e5 Bd3 exd4 Ne2 Qd2+ Bc2 Qxe2 a4 Bf5 e4 Bxe4 Rc1 Rac8 d6+ Kxd6 f4 Rxc2+ Ka1 Rxc1#';
  for (const [score, ply, good, word, wrong] of [
    [b, 34, 'Bishop poking my d2 knight, which has three bodyguards already.', 'three', 'four'],
    [c, 31, 'That pawn on d5 is hit three times, by my queen, my e6 pawn and my rook, and only your rook on d4 holds it.', 'three', 'four'],
    [c, 47, 'Saving f2 is tidy, but that pinned bishop on c2 is still crumbling.', 'bishop', 'knight'],
    [b, 12, '6...Nf6 ignored that d5 pawn staring at c6.', 'd5', 'h5'],
    [b, 46, '23...Bxb2 put the bishop on b2 where my queen simply took it with 24.Qxb2.', 'Qxb2', 'Qxa2'],
    [c, 50, 'You lost to checkmate at 25...Rxc1#.', 'Rxc1', 'Qxc1'],
  ]) {
    const game = record(score, undefined, score === b ? 'w' : 'b');
    const bad = good.replace(word, wrong);
    const entry = { kind: 'reaction', ply, speaker: 'ai', text: good + ' ' + bad, verification: {} };
    if (ply < 46 || ply === 47) game.transcript.push(entry);
    game.review = { keyMoments: [{ ply, comment: good + ' ' + bad }] };
    reverifyRecord(game);
    assert.equal(game.review.keyMoments[0].comment, good);
    if (game.transcript.length) assert.equal(entry.text, good);
  }
});

test('compact prior games cannot supply a missing rook capture on reload', () => {
  const fen = 'r3k2r/8/8/8/8/8/8/Q3K3 w - - 0 1';
  const prior = record('Qxa8+ Kd7 Qxh8', fen, 'w');
  prior.humanMoves = [prior.moves[1]];
  const current = record('Qxa8+', fen, 'w', 2);
  const good = 'I took your first rook on a8.', bad = 'I took your second rook on a8.';
  current.transcript.push({ kind: 'move', speaker: 'ai', ply: 1, text: bad + ' ' + good, verification: {} });
  current.review = { spoken: bad + ' ' + good, keyMoments: [{ ply: 1, comment: bad + ' ' + good }] };
  reverifyRecord(current, { others: [prior] });
  assert.equal(current.transcript[0].text, good);
  assert.equal(current.review.spoken, good);
  assert.equal(current.review.keyMoments[0].comment, good);
  const snapshot = structuredClone(current);
  current.verifiedWith = 'old';
  reverifyRecord(current, { others: [compact(prior)] });
  assert.deepEqual(current, snapshot);
});

test('each cited defence gets its own board even when the first and last succeed', () => {
  const game = record('c4 c5 Nc3 Nc6 g3 e6 Bg2 g6 Nf3 d5 d4 cxd4 O-O dxc3 bxc3 Nf6 Nd4 Bc5 Bh6 Nxd4 Bg7 Nxe2+ Qxe2 Rg8 Qe4 dxe4 Bxf6 Qxf6 Bxe4 Ke7 Kg2 Rd8 h4 Rd2 Kh1 Rxf2 Rg1 Qxc3 Rad1 Re2 Rb1 Bxg1 Rxg1');
  game.aiThreats = ['Rxg7', 'Rxf1+', 'Qe3', 'Rh2+'].map((san, i) => ({ san, ply: [26, 36, 40, 42][i] }));
  const good = '14.Bxf6, 19.Rg1 and 22.Rxg1 all correctly answered direct threats of mine.';
  const bad = good.replace(' and', ', 21.Rb1 and');
  const checks = surfaces(game, bad, false, { retrospective: true });
  assert.deepEqual(checks.filter(c => !c.ok).map(c => c.ply), [41]);
  surfaces(game, good, true, { retrospective: true });
});

test('arrival and capture dates have separate receipts and cannot substitute for each other', async t => {
  const cases = [];
  for (const [fen, line, color, destination, pawn] of [
    ['6k1/8/8/6p1/8/8/5Q2/6K1 w - - 0 1', 'Qf4 gxf4', 'b', 'f4', 'g5'],
    ['6k1/5q2/8/8/6P1/8/8/6K1 b - - 0 1', 'Qf5 gxf5', 'w', 'f5', 'g4'],
  ]) {
    const game = record(line, fen, color), link = 2;
    const claim = 'At ply 1 your queen went to ' + destination + ' where my ' + pawn + '-pawn took it.';
    const wrap = s => 'Nice game. ' + s + ' Good luck.';
    const expected = 'Nice game. Good luck.';
    cases.push({ game, link, text: wrap(claim), expected: wrap(claim), receipts: [[1, true], [2, true]] });
    for (const ply of [2, 9]) {
      cases.push({ game, link, text: wrap(claim.replace('ply 1', 'ply ' + ply)), expected, receipts: [[undefined, false]] });
    }
    cases.push({ game, link, text: wrap(claim.replace(pawn, 'e' + pawn[1])), expected,
      receipts: [[1, true], [2, false]], indices: [[undefined, 0], [undefined, 0]] });
    cases.push({ game, link, text: wrap(claim.replace('it.', 'it at ply 3.')), expected,
      receipts: [[1, true], [2, false], [2, true]], indices: [[undefined, 0], [undefined, 0], [undefined, 0]] });
  }
  await reviewCases(t, cases);
});

test('joined ordinal captures keep local turns, actors and victims', async t => {
  const cases = [];
  for (const [fen, line, color] of [
    ['r3rk2/8/8/8/8/8/4Q3/6K1 w - - 0 1', 'Qxe8+ Kg7 Qxa8', 'w'],
    ['6k1/4q3/8/8/8/8/8/R3RK2 b - - 0 1', 'Qxe1+ Kg2 Qxa1', 'b'],
  ]) {
    const game = record(line, fen, color), link = 3;
    const [one, , two] = game.moves;
    const first = one.label + ' took your first rook on ' + one.uci.slice(2);
    const second = two.label + ' took your second rook on ' + two.uci.slice(2);
    for (const join of [' and ', '. ']) {
      const text = 'Nice game. ' + first + join + second + '. Good luck.';
      const receipts = [[1, true], [3, true]];
      cases.push({ game, link, text, expected: text, receipts });
      cases.push({ game, link, text: text.replace('first', 'second'), receipts: [[1, false], [3, true]],
        expected: join === ' and ' ? 'Nice game. Good luck.' : 'Nice game. ' + second + '. Good luck.',
        indices: [[undefined, 0], join === ' and ' ? [undefined, 0] : [1, undefined]] });
    }
    const plain = first.replace(one.label, 'I') + ' and then ' + second.split(' took ')[1] + '.';
    cases.push({ game, link, text: plain, expected: plain, receipts: [[1, true], [3, true]] });
    const spoken = second.replace(two.label, 'I') + '.';
    cases.push({ game, link, text: spoken, expected: spoken, receipts: [[3, true]] });
    for (const bad of [spoken.replace('I', 'You'), spoken.replace('your', 'my')]) {
      cases.push({ game, link, text: bad, expected: '', receipts: [[3, false]] });
    }
  }
  await reviewCases(t, cases);
});

test('development ends at the described pawn sequence even after another capture on the same square', async t => {
  const cases = [];
  const line = 'e4 Nf6 Nc3 g6 e5 Bg7 exf6 d6 fxg7 Rg8 d4 Nc6 Be3 Nb8 Qd2 Nc6 h4 Nb4 a3 Nc6 Nge2 a5 O-O-O Nb4 d5 Rxg7 Bh6 Kf8 h5 Bf5 Nd4 b6 Nxf5 gxf5 Qg5 Ke8 Qxg7';
  for (const color of ['w', 'b']) {
    const mirror = text => color === 'w' ? text : text.replace(/[1-8]/g, digit => 9 - digit);
    const start = new Chess().fen().replace(' w ', ' ' + color + ' ');
    const first = mirror('My e-pawn ate a knight on f6 and then a bishop on g7.');
    const next = "One pawn, two pieces, and I didn't even have to develop to do it.";
    for (const early of [true, false]) {
      const moves = mirror(line).split(' ');
      if (!early) [moves[2], moves[18]] = [moves[18], moves[2]];
      for (const link of [36, 37]) {
        const game = record(moves.slice(0, link).join(' '), start, color);
        const text = first + ' ' + next;
        cases.push({ game, link, text, expected: early ? first : text, receipts: [[9, !early]] });
        if (link === 37) {
          const rejected = 'At ply 99 your queen went to f4 where my g5-pawn took it.';
          cases.push({ game, link, text: first + ' ' + rejected + ' ' + next, expected: early ? first : text,
            receipts: [[undefined, false], [9, !early]] });
        }
        const ctx = lineContext(game, { kind: 'review', ply: link });
        for (const previous of [first.replace('e-pawn', 'd-pawn'), first.replace('knight', 'rook'),
          first.replace('bishop', 'rook'), first.replace('My', 'Your'), first.replace('pawn', 'queen')]) {
          assert.equal(verifyText(next, { ...ctx, previous }).ok, false, previous);
        }
      }
    }
  }
  await reviewCases(t, cases);
});

test('range receipts require the cited player as well as every exact pick', async t => {
  const cases = [];
  for (const color of ['w', 'b']) {
    const game = record('d4 d5 Bf4 Bf5 Nc3 Nc6', undefined, color);
    game.humanMoves = game.moves.filter(m => m.color !== color).map(m => ({ ...m, bestSan: m.san, cpLoss: 0, tags: [] }));
    const [first, , last] = game.humanMoves, link = last.ply;
    const text = 'From ' + first.label + ' through ' + last.label + ' you found the top pick every time.';
    cases.push({ game, link, text, expected: text, receipts: game.humanMoves.map(m => [m.ply, true]) });
    cases.push({ game, link, text: text.replace('you found', 'I found'), expected: '', receipts: [[first.ply, false]] });
  }
  await reviewCases(t, cases);
});

test('local receipts for dated losses, range predicates and immediate reply dates', async t => {
  const prior = record('e4 e5 Nf3 Nc6');
  prior.humanMoves = [prior.moves[0]];
  const cases = [];
  const held = [undefined, 0];
  function check(game, claim, receipts, spans, retained = '', indices) {
    const kept = receipts.every(([, ok]) => ok);
    const surround = s => ['Nice game.', s, 'Good luck.'].filter(Boolean).join(' ');
    cases.push({ game, prior, reloadCompact: true, link: game.moves.length, text: surround(claim),
      expected: surround(kept ? claim : retained), receipts, spans, indices: kept ? undefined : indices ?? receipts.map(() => held) });
  }
  for (const white of [true, false]) {
    const color = white ? 'w' : 'b';
    const flip = s => white ? s : s.replace(/[1-8]/g, n => 9 - n);
    const game = record(flip('Qxe8+ Kg7 Qxa8'), white ? 'r3rk2/8/8/8/8/8/4Q3/6K1 w - - 0 1'
      : '6k1/4q3/8/8/8/8/8/R3RK2 b - - 0 1', color, 2);
    const a = game.moves[0].label, b = game.moves[2].label;
    const x = flip('your first rook on e8'), y = flip('your second rook on a8');
    const both = [[1, true], [3, true]];
    for (const join of [' and ', '. ']) {
      for (const leading of [true, false]) {
        const dated = (san, noun, ply) => leading ? 'At ply ' + ply + ', ' + san + ' took ' + noun
          : san + ' took ' + noun + ' at ply ' + ply;
        for (const date of [1, 3]) {
          const first = dated(a, x, date), second = dated(b, y, 3);
          check(game, first + join + second + '.', [[1, date === 1], [3, true]],
            [first, second].map(s => s.replace(/^At /, '')), join === '. ' ? second + '.' : '',
            [held, join === '. ' ? [1, undefined] : held]);
        }
      }
      for (const [verb, prep, wrong] of [['You lost ', ' to ', 'I lost '], ['I took ', ' with ', 'You took ']]) {
        const first = verb + x + prep + a;
        for (const actor of [verb, wrong, ...(join === ' and ' ? [''] : [])]) {
          const second = actor + y + prep + b;
          check(game, first + join + second + '.', [[1, true], [3, actor !== wrong]], [first, second],
            join === '. ' ? first + '.' : '', [join === '. ' ? [1, undefined] : held, held]);
        }
        const swapped = [verb + x + prep + b, verb + y + prep + a];
        check(game, swapped.join(join) + '.', [[3, false], [1, false]], swapped, '', [held, join === '. ' ? [undefined, 1] : held]);
      }
    }
    const change = ['You lost ' + x, 'I took ' + y];
    check(game, change.join(' and ') + '.', both, change);
    for (const actor of ['I', 'you']) {
      const parts = [change[0], actor + ' then took ' + y];
      check(game, parts.join(' and ') + '.', [[1, true], [3, actor === 'I']], parts);
    }
    const conflict = 'At ply 1, you lost ' + x + ' to ' + a + ' at ply 3';
    check(game, conflict + '.', [[1, false]], [conflict.slice(3)]);
    const range = record('d4 d5 Bf4 Bf5 Nc3 Nc6', undefined, color, 2);
    range.humanMoves = range.moves.filter(m => m.color !== color).map(m => ({ ...m, bestSan: m.san, cpLoss: 0, tags: [] }));
    const [from, , to] = range.humanMoves;
    const prefix = 'from ' + from.label + ' through ' + to.label;
    check(range, 'I played ' + range.moves.find(m => m.color === color).label + ', but ' + prefix +
      ' you found the top pick every time.', range.humanMoves.map(m => [m.ply, true]), Array(3).fill('top pick'));
    check(range, 'You played ' + from.label + ', and ' + prefix + ' I found the top pick every time.',
      [[from.ply, false]], ['I found']);
    const pawn = record(flip('Qf4 gxf4'), white ? '6k1/8/8/6p1/8/8/5Q2/6K1 w - - 0 1'
      : '6k1/5q2/8/8/6P1/8/8/6K1 b - - 0 1', white ? 'b' : 'w', 2);
    const claim = flip('your queen went to f4 where my g5-pawn took it');
    for (const move of [1, 2]) {
      check(pawn, 'On move 1, ' + claim + ' on move ' + move + '.', [[1, true], [2, move === (white ? 1 : 2)], [2, true]],
        ['move 1', 'on move ' + move, claim]);
    }
  }
  await reviewCases(t, cases);
});

test('temporal rook captures and coordinated engine picks keep their own evidence across review and streaming', async t => {
  const prior = record('e4 e5 Nf3 Nc6');
  prior.humanMoves = [prior.moves[0]];
  const cases = [];
  const line = 'e4 c5 Nf3 d6 Bc4 Nc6 d3 e6 Nc3 Be7 h3 Nf6 O-O O-O Re1 a6 a4 h6 Rb1 Rb8 b4 cxb4 Ne2 d5 exd5 Na5 Bf4 Bd6 dxe6 fxe6 Qd2 Ne4 Qe3 Bxf4 Nxf4 Nd6 Bb3 Re8 Nxe6 Bxe6 Bxe6+ Kh7 Rxb4 Qf6 Rg4 Nc6 d4 Nb4 d5 Nxd5 Qd3+ g6 Qxd5 Rbd8 g3 b6 Rf4 Nf5 Kg2 Rxd5 Kh2 Rxe6 Kg2 Rd7 Kh2 Rde7 Kg2 Rxe1';
  for (const mirror of [false, true]) {
    const flip = s => mirror ? s.replace(/[1-8]/g, d => 9 - d) : s;
    const start = new Chess().fen().replace(' w ', mirror ? ' b ' : ' w ');
    const game = record(flip(line), start, mirror ? 'w' : 'b', 2);
    const label = ply => game.moves[ply - 1].label;
    game.humanMoves = game.moves.filter(m => m.color === game.humanColor).map(m =>
      ({ ...m, bestSan: m.ply === 31 ? flip('Ba2') : m.san, cpLoss: 0, tags: [] }));
    function check(link, claim, receipts, spans, stream = false, history = game) {
      const text = 'Nice game. ' + claim + '. Good luck.';
      const keep = receipts.every(([, ok]) => ok);
      cases.push({ game: history, prior, link, text, receipts, spans, stream, reloadCompact: true,
        expected: keep ? text : 'Nice game. Good luck.', indices: receipts.map(() => keep ? [1, undefined] : [undefined, 0]) });
    }
    const capture = label(68) + flip(' took your first rook on e1');
    for (const [intro, action, before, after] of [
      [label(67), capture, true, true],
      [label(67), capture.replace('first', 'second'), true, false],
      [label(67) + ' at ply 66', capture, false, true],
      [label(67), capture + ' at ply 67', true, false],
      [label(67), 'ply 68, ' + capture + ' at ply 68', true, true],
    ]) {
      check(68, 'After ' + intro + ', ' + action, [[67, before], [68, after]], [intro, action], intro === label(67) && !action.includes('ply'));
    }
    const wrong = capture + ' with ' + label(66);
    check(68, 'After ' + label(67) + ', ' + wrong, [[67, true], [undefined, false]], [label(67), wrong]);
    // Kg2 was also played at 59 and 63. Only the final visit at 67
    // immediately precedes the first rook loss. Test the reflected game too.
    const arrival = flip('your king moved to g2');
    const state = flip('your first rook on e1 was gone');
    const longer = record(flip(line + ' Rd4 Ne3+ fxe3 Re2+ Kh1 Qxf3+ Kg1 Qg2#'), start, game.aiColor, 2);
    for (const ply of [67, 68, 69]) {
      const at = longer.moves[ply - 1].label;
      const prefix = { ...longer, moves: longer.moves.slice(0, ply) };
      for (const history of [prefix, longer]) {
        for (const comma of ['', ',']) {
          check(ply, 'After ' + at + comma + ' ' + state, [[ply, true], [Math.min(ply, 68), ply >= 68]],
            [at, state], history === longer && comma && ply <= 68, history);
        }
      }
    }
    check(68, 'After ' + arrival + ', ' + capture, [[67, true], [68, true]], [arrival, capture], true);
    check(68, 'After ' + label(68) + ', ' + capture, [[68, false], [68, true]], [label(68), capture]);
    const earlier = arrival + ' at ply 63';
    check(68, 'After ' + earlier + ', ' + capture, [[63, true], [68, true]], [earlier, capture]);
    const past = flip('you had already lost your first rook on e1');
    check(67, 'After ' + label(67) + ', ' + past, [[67, true], [67, false]], [label(67), past]);

    const passive = flip('your first rook on e1 fell to ') + label(68);
    for (const ply of [67, 68, 69]) {
      const at = longer.moves[ply - 1].label;
      check(ply, 'After ' + at + ', ' + passive, [[ply, ply < 68], [68, true]], [at, passive], true, longer);
      const loss = past + ' to ' + label(68);
      check(ply, 'After ' + at + ' ' + loss, [[ply, true], [68, ply >= 68]], [at, loss], true, longer);
    }
    const at69 = longer.moves[68].label;
    for (const ply of [66, 67, 69]) {
      const loss = past + ' to ' + longer.moves[ply - 1].label;
      check(69, 'After ' + at69 + ', ' + loss, [[69, true], [ply, false]], [at69, loss], true, longer);
    }
    check(68, 'After ' + arrival + ', ' + passive, [[67, true], [68, true]], [arrival, passive], true);
    check(67, 'After ' + label(67) + ', ' + passive, [[67, true], [undefined, false]], [label(67), passive],
      false, { ...longer, moves: longer.moves.slice(0, 67) });

    // Moving the time clause cannot turn the king move into a capture.
    // Check both word orders on the same complete record.
    for (const ply of [67, 68, 69]) {
      const at = longer.moves[ply - 1].label;
      const timing = [[ply, ply < 68], [68, true]];
      for (const phrase of [passive, flip('your first rook on e1 was captured'), flip('I took your first rook on e1'), capture]) {
        check(ply, phrase + ' after ' + at, timing, [at, phrase], phrase === passive, longer);
      }
      for (const phrase of [state, past + ' to ' + label(68)]) {
        const lossPly = phrase === state && ply < 68 ? ply : 68;
        check(ply, phrase + ' after ' + at, [[ply, true], [lossPly, ply >= 68]], [at, phrase], false, longer);
      }
    }
    for (const time of [arrival, earlier]) {
      check(68, passive + ' after ' + time, [[time === arrival ? 67 : 63, true], [68, true]], [time, passive], true);
    }
    const lateVisit = arrival + ' at ply 69';
    check(69, passive + ' after ' + lateVisit, [[undefined, false], [68, true]], [lateVisit, passive], false, longer);
    const after = label(67) + ' at ply 67';
    const timed = passive + ' at ply 68';
    check(68, timed + ' after ' + after, [[67, true], [68, true]], [after, timed], true);
    const wrongTime = label(67) + ' at ply 68';
    check(68, timed + ' after ' + wrongTime, [[67, false], [68, true]], [wrongTime, timed]);
    const wrongCapture = passive + ' at ply 67';
    check(68, wrongCapture + ' after ' + after, [[67, true], [68, false]], [after, wrongCapture]);
    check(67, passive + ' after ' + label(67), [[67, true], [undefined, false]], [label(67), passive],
      false, { ...longer, moves: longer.moves.slice(0, 67) });

    const short = [23, 25, 27, 29].map(p => [p, true]);
    for (const end of [29, 33]) {
      const range = label(23) + ' through ' + label(end);
      const receipts = end === 29 ? short : [...short, [31, false], [33, true]];
      for (const [claim, stream] of [
        ['From ' + range + ', you found the top pick each and every time', true],
        ['You found the top pick every time from ' + range, false],
      ]) check(23, claim, receipts, receipts.map(() => 'top pick'), stream);
    }
    const range = 'from ' + label(23) + ' through ' + label(29);
    const picks = ' the top pick each and every time ' + range;
    check(23, 'I played ' + label(22) + ', then found' + picks, [[23, false]], ['then found']);
    check(23, 'I played ' + label(22) + ' and you, ' + range + ', found the top pick every time',
      short, short.map(() => 'top pick'));
    check(23, 'You played ' + label(23) + ' and I, ' + range + ', found the top pick every time',
      [[23, false]], ['found']);
    for (const [subject, ply, verb, ok] of [
      ['I', 22, 'found', false], ['I', 22, 'you found', true],
      ['You', 23, 'found', true], ['You', 23, 'I found', false],
    ]) {
      const prefix = subject + ' played ' + label(ply) + ', and ';
      check(23, prefix + verb + picks, ok ? short : [[23, false]], ok ? short.map(() => 'top pick') : [verb], verb === 'found');
    }
  }
  await reviewCases(t, cases);
  let input, size;
  t.mock.method(deps, 'llmStream', async (_, options, { onText }) => {
    for (let i = 0; i < input.length; i += size) onText(input.slice(i, i + size));
    return { meta: {} };
  });
  for (const { game, text, expected, receipts, indices, link, stream, spans } of cases) {
    if (!stream) continue;
    input = text;
    const kind = link >= 67 && link <= 68 ? 'move' : 'review', ply = kind === 'move' ? 68 : game.moves.length;
    const verifyCtx = lineContext(game, { kind, ply }, { others: [prior] });
    for (size of [1, 7, text.length]) {
      const events = [];
      const { entry } = await new Game(structuredClone(game)).speak({ kind, ply, verifyCtx, emit: e => events.push(e) });
      assert.equal(entry.text, expected, text);
      assert.deepEqual(events.filter(e => e.type === 'speech_part').map(e => e.text), splitSentences(expected));
      const checks = entry.verification.checks.filter(c => c.kind === 'consequence');
      assert.deepEqual(checks.map(c => [c.ply, c.ok]), receipts, text);
      assert.deepEqual(checks.map(c => [c.shownIndex, c.removedIndex]), indices, text);
      const shown = splitSentences(expected), groups = assignChecks(shown, entry.verification);
      for (const [i, c] of checks.entries()) {
        const kept = c.shownIndex != null;
        const sentence = kept ? shown[c.shownIndex] : entry.verification.removed[c.removedIndex].sentence;
        assert.ok((kept ? groups.shown[c.shownIndex] : groups.withheld[c.removedIndex]).includes(c), text);
        assert.equal(sentence.slice(...locate(sentence, c)), spans[i], text);
      }
    }
  }
});

test('a cited board includes earlier and same-turn losses, and a named destination is distinct from pawn SAN', async t => {
  const cases = [], prior = record('e4 e5 Nf3 Nc6');
  prior.humanMoves = [prior.moves[0]];
  function check(game, intro, claim, receipts, comma = ',') {
    const text = 'Nice game. After ' + intro + comma + ' ' + claim + '. Good luck.';
    const keep = receipts.every(([, ok]) => ok);
    cases.push({ game, prior, link: game.moves.length, text, receipts, reloadCompact: true, spans: [intro, claim],
      expected: keep ? text : 'Nice game. Good luck.', indices: receipts.map(() => keep ? [1, undefined] : [undefined, 0]) });
  }
  for (const white of [true, false]) {
    const flip = s => white ? s : s.replace(/[1-8]/g, d => 9 - d);
    const color = white ? 'w' : 'b';
    const game = record(flip('Qxe8+ Kg7 Qxa8 Kh7 Qa3 Kg7'), white ? 'r3rk2/8/8/8/8/8/4Q3/6K1 w - - 0 1'
      : '6k1/4q3/8/8/8/8/8/R3RK2 b - - 0 1', color, 2);
    const [a, k, b] = game.moves;
    const first = flip('your first rook on e8 was gone'), second = flip('your second rook on a8 was gone');
    for (const move of [a, k, b]) {
      for (const g of [game, { ...game, moves: game.moves.slice(0, move.ply) }]) {
        for (const comma of ['', ',']) {
          check(g, move.label, first, [[move.ply, true], [1, true]], comma);
          check(g, move.label, second, [[move.ply, true], [move.ply, move === b]], comma);
        }
      }
    }
    const joined = 'Nice game. After ' + k.label + ', ' + first + ' and ' + second + '. Good luck.';
    cases.push({ game, prior, link: k.ply, text: joined, expected: 'Nice game. Good luck.', reloadCompact: true,
      receipts: [[2, true], [1, true], [2, false]], spans: [k.label, first, second], indices: Array(3).fill([undefined, 0]) });
    const action = b.label + flip(' took your second rook on a8');
    const king = flip('your king went to g7');
    for (const comma of ['', ',']) {
      check(game, king, action, [[2, true], [3, true]], comma);
      check(game, k.label, action, [[2, true], [3, true]], comma);
    }
    for (const bad of [king.replace('your', 'my'), king.replace('king', 'bishop'), flip('your king went to h7'), flip('g7')]) {
      check(game, bad, action, [[undefined, false], [3, true]]);
    }
    const pawn = record(flip('h6 Qxa8+'), white ? 'r4k2/7p/8/8/8/8/8/Q5K1 b - - 0 1'
      : 'q5k1/8/8/8/8/8/7P/R4K2 w - - 0 1', color, 2);
    const take = pawn.moves[1].label + flip(' took your first rook on a8');
    for (const intro of ['h6', 'your pawn moved to h6', 'your king moved to h6', 'g6']) {
      const ok = intro === 'h6' || intro.includes('pawn');
      check(pawn, flip(intro), take, [[ok ? 1 : undefined, ok], [2, true]]);
    }
  }
  await reviewCases(t, cases);
});

test('an ordinal loss checks the entire cited predicate before applying action or completed-state timing', () => {
  for (const white of [true, false]) {
    const flip = s => white ? s : s.replace(/[1-8]/g, d => 9 - d);
    const game = record(flip('Qxe8+ Kg7 Qxa8 Kh7 Qa3 Kg7'), white ? 'r3rk2/8/8/8/8/8/4Q3/6K1 w - - 0 1'
      : '6k1/4q3/8/8/8/8/8/R3RK2 b - - 0 1', white ? 'w' : 'b');
    const ctx = lineContext(game, { kind: 'review', ply: 6 });
    const [first, quiet, second, later] = game.moves;
    const victim = flip('your second rook on a8');
    function check(at, comma, phrase, receipts, paired = true, relation = 'after') {
      const texts = [relation + ' ' + at.label + comma + ' ' + phrase + '.'];
      if (paired) texts.push(phrase + comma + ' ' + relation + ' ' + at.label + '.');
      for (const text of texts) {
        for (const written of [true, false]) {
          const checks = consequenceChecks(text, { ...ctx, written });
          assert.deepEqual(checks.map(c => [c.ply, c.ok]), receipts, text);
          assert.deepEqual(checks.map(c => text.slice(...locate(text, c))), [at.label, phrase], text);
        }
      }
    }
    for (const comma of ['', ',']) {
      for (const at of [first, quiet, second, later]) {
        for (const phrase of ['I took ' + victim, victim + ' was captured', victim + ' was taken', victim + ' fell']) {
          check(at, comma, phrase, [[at.ply, at.ply < second.ply], [second.ply, true]]);
        }
        check(at, comma, victim + ' was taken by ' + second.label,
          [[at.ply, second.ply < at.ply], [second.ply, true]], true, 'before');
        for (const phrase of [victim + ' was gone', 'you had already lost ' + victim]) {
          check(at, comma, phrase, [[at.ply, true], [Math.min(at.ply, second.ply), at.ply >= second.ply]]);
        }
        for (const cited of [first, quiet, second]) {
          const san = cited.label;
          const action = [[at.ply, at.ply < cited.ply], [cited.ply, cited === second]];
          for (const phrase of [san + ' took ' + victim, 'you lost ' + victim + ' to ' + san,
            ...['fell to', 'was taken by', 'was captured by'].map(v => victim + ' ' + v + ' ' + san)]) {
            check(at, comma, phrase, action);
          }
          const completed = [[at.ply, true], [cited.ply, cited === second && cited.ply <= at.ply]];
          for (const phrase of [san + ' had already taken ' + victim, 'you had already lost ' + victim + ' to ' + san,
            victim + ' had already been captured by ' + san]) {
            check(at, comma, phrase, completed);
          }
          // Here two separate after clauses already name the board and the cause.
          check(at, comma, victim + ' was gone after ' + san, completed, false);
        }
      }
      const loss = 'you had already lost ' + victim + ' to ' + second.label;
      for (const bad of [loss.replace('second', 'first'), loss.replace('your', 'my'), loss.replace(flip('a8'), flip('e8')),
        loss + ' at ply 2', loss + ' on move 1']) {
        check(later, comma, bad, [[4, true], [3, false]]);
      }
      check(later, comma, loss + ' at ply 3', [[4, true], [3, true]]);
      check(later, comma, loss.replace(second.label, second.san), [[4, true], [3, true]]);
      check(later, comma, loss.replace(second.label, later.san), [[4, true], [4, false]]);
      check(later, comma, loss + '+', [[4, true], [undefined, false]]);
      check(quiet, comma, victim + ' was captured by ' + first.label, [[2, false], [1, false]]);
      check(quiet, comma, victim + ' was captured by ' + second.label + ' with ' + first.label,
        [[2, true], [undefined, false]]);
      check(later, comma, loss + ' with ' + first.label, [[4, true], [undefined, false]]);
      check(quiet, comma, victim + ' fell to ' + second.label + ' at ply 1', [[2, true], [3, false]]);
      check(quiet, comma, victim + ' fell to ' + second.label + ' at ply 3', [[2, true], [3, true]]);
    }
  }
});

test('interrupted capture annotations and coordinated loss cutoffs stay attached to each victim', async t => {
  const cases = [], prior = record('e4 e5 Nf3 Nc6');
  prior.humanMoves = [prior.moves[0]];
  for (const white of [true, false]) {
    const flip = s => white ? s : s.replace(/[1-8]/g, d => 9 - d);
    const game = record(flip('Qxe8+ Kg7 Qxa8 Kh7 Qa3 Kg7'), white ? 'r3rk2/8/8/8/8/8/4Q3/6K1 w - - 0 1'
      : '6k1/4q3/8/8/8/8/8/R3RK2 b - - 0 1', white ? 'w' : 'b', 2);
    const ctx = lineContext(game, { kind: 'review', ply: 6 });
    const [first, king, second, later] = game.moves;
    const a = flip('your first rook on e8 was gone'), victim = flip('your second rook on a8'), b = victim + ' was gone';
    function check(phrase, receipts, spans, mapped = false) {
      const sentence = phrase + '.';
      for (const written of [true, false]) {
        const checks = consequenceChecks(sentence, { ...ctx, written });
        assert.deepEqual(checks.map(c => [c.ply, c.ok]), receipts, phrase);
        assert.deepEqual(checks.flatMap(c => locateRanges(sentence, c).map(r => sentence.slice(...r))), spans, phrase);
        if (spans.length > checks.length) assert.equal(claimKind(checks.at(-1)), 'material');
      }
      if (!mapped) return;
      const text = 'Nice game. ' + sentence + ' Good luck.', keep = receipts.every(([, ok]) => ok);
      cases.push({ game, prior, link: 3, text, receipts, spans, reloadCompact: true,
        expected: keep ? text : 'Nice game. Good luck.', indices: receipts.map(() => keep ? [1, undefined] : [undefined, 0]) });
    }
    for (const at of [king, second, later]) {
      for (const before of [true, false]) {
        const intro = (before ? 'Before ' : 'After ') + at.label + ', ';
        const ok = before ? at.ply > 3 : at.ply >= 3;
        const loss = [ok ? 3 : at.ply, ok], time = [at.ply, true];
        check(intro + b, [time, loss], [at.label, b]);
        check(intro + a + ' and ' + b, [time, [1, true], loss], [at.label, a, b], true);
        check(intro + b + ' and ' + a, [time, loss, [1, true]], [at.label, b, a]);
        const lost = 'you had already lost ' + victim;
        check(intro + a + ' and ' + lost, [time, [1, true], loss], [at.label, a, lost]);
        check(intro + a + ' and after ' + second.label + ', ' + b,
          [time, [1, true], [3, true], [3, true]], [at.label, a, second.label, b]);
        check(intro + a + ' and ' + b + ' before ' + second.label,
          [time, [1, true], [3, true], [3, false]], [at.label, a, second.label, b]);
      }
    }
    const when = king.label + ' at ply 2';
    for (const [claim, prep] of [['I took ' + victim, 'with'], [victim + ' was captured', 'by'], [victim + ' fell', 'to']]) {
      for (const move of [first, king, second, later]) {
        const suffix = prep + ' ' + move.label + ' at ply ' + move.ply;
        const time = [2, move.ply > 2], take = [move.ply, move === second];
        check(claim + ' after ' + when + ', ' + suffix, [time, take], [when, claim, suffix], true);
        check(claim + ' ' + suffix + ' after ' + when, [time, take], [when, claim + ' ' + suffix]);
      }
      for (const bad of [claim.replace('second', 'first'), claim.replace('your', 'my'), claim.replace(flip('a8'), flip('e8')), claim]) {
        const suffix = prep + ' ' + second.label + (bad === claim ? ' at ply 2' : '');
        check(bad + ' after ' + when + ' ' + suffix, [[2, true], [3, false]], [when, bad, suffix]);
      }
    }
  }
  await reviewCases(t, cases);
});

test('migrating split capture citations keeps the withheld sentence between surviving claims', async () => {
  const { scrubText } = await import('../server/verify.js');
  const prior = record('e4 e5 Nf3 Nc6');
  prior.humanMoves = [prior.moves[0]];
  const game = record('Qxe8+ Kg7 Qxa8 Kh7 Qa3 Kg7', 'r3rk2/8/8/8/8/8/4Q3/6K1 w - - 0 1', 'w', 2);
  const entry = { speaker: 'ai', kind: 'review', ply: 6 };
  const first = 'I took your second rook on a8 after 1...Kg7 with 2.Qxa8.';
  const middle = first.replace('2.Qxa8', '2...Kh7');
  const last = 'After 2.Qxa8, your first rook on e8 was gone.';
  for (const others of [[prior], [compact(prior)]]) {
    const { text, ...verification } = scrubText([first, middle, last].join(' '), lineContext(game, entry, { others }));
    assert.equal(text, first + ' ' + last);
    assert.deepEqual(verification.checks.filter(c => c.annotation).map(c => c.ok), [true, false]);
    const legacy = JSON.parse(JSON.stringify(verification));
    legacy.checks = legacy.checks.flatMap(({ annotation, ...head }) => {
      if (!annotation) return head;
      if (!head.ok) legacy.removed[head.removedIndex].bad.push(annotation.token);
      return [head, { ...head, ...annotation }];
    });
    const saved = { ...game, transcript: [{ ...entry, text, verification: legacy }] };
    for (let pass = 0; pass < 2; pass++) {
      delete saved.verifiedWith;
      assert.equal(reverifyRecord(saved, { others }), pass === 0 ? 1 : 0);
      assert.deepEqual(saved.transcript[0].verification, verification);
    }
  }
});
