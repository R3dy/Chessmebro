// Player-facing receipts (VISION v1 line 6): the browser maps the server's per-line verification records back to
// the sentence each claim came from. These tests pin that mapping so nothing is ever shown as checked wrongly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitSentences as serverSplit, scrubText } from '../server/verify.js';
import fs from 'node:fs';
import { splitSentences, assignChecks, claimKind, tally, uncheckedClaims } from '../public/js/receipt-checks.js';

test('the browser splits sentences exactly like the server', () => {
  for (const t of [
    'After 12...Rd8 I am fine. You played 1.e4! Why not Nf3? Fine…',
    'Nxe4, and that pawn comes home with me. If your knight helps itself to e5, I\'ve got d5 ready.',
    'It happened on move 2. Good luck.',
    'One sentence without a stop',
    'You chose 2. c3 at ply 3. I can reply with Nc6.',
    '"Quoted." Then more.',
    '“Don’t open the file.” My turn.',
  ]) assert.deepEqual(splitSentences(t), serverSplit(t));
  assert.deepEqual(splitSentences('You chose 2. c3 at ply 3. I can reply with Nc6.'), ['You chose 2. c3 at ply 3.', 'I can reply with Nc6.']);
  assert.deepEqual(splitSentences('“Don’t open the file.” My turn.'), ['“Don’t open the file.”', 'My turn.']);
});

test('each check is given back to the sentence that made it; failing checks go to the withheld sentence', () => {
  const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  // ("played e4" is not a checked move token on the server, so that sentence carries no check)
  const text = 'You played e4. I like Nf6 here. Then Qxh7 wins. Nice weather.';
  const sc = scrubText(text, { fens: [fen], lines: [], history: [{ label: '1.e4', san: 'e4', num: 1, color: 'w' }] });
  const shown = splitSentences(sc.text);
  assert.equal(sc.removed.length, 1);
  const { shown: per, withheld } = assignChecks(shown, { checks: sc.checks, removed: sc.removed });
  assert.deepEqual(per.map((cs) => cs.map((c) => c.token)), [[], ['Nf6'], []]);
  assert.ok(per.flat().every((c) => c.ok), 'a shown sentence never carries a failing check');
  assert.deepEqual(withheld[0].map((c) => [c.token, c.ok]), [['Qxh7', false]]);
});

test('a token repeated across sentences is assigned in order', () => {
  const v = { checks: [{ token: 'Nf3', ok: true, via: 'legal' }, { token: 'Nf3', ok: true, via: 'history' }], removed: [] };
  const { shown } = assignChecks(['Nf3 is fine.', 'Later Nf3 again.'], v);
  assert.deepEqual(shown.map((x) => x.length), [1, 1]);
});

test('claim kinds and per-game tally', () => {
  assert.equal(claimKind({ token: 'Nxe5', via: 'legal' }), 'move');
  assert.equal(claimKind({ token: 'a piece down', via: 'material on the board' }), 'material');
  assert.equal(claimKind({ token: 'your knight hits my bishop', via: 'attacks on the board' }), 'relation');
  assert.equal(claimKind({ token: 'Qxh7', ok: false, via: null }), 'move');
  const receipts = new Map([
    ['a', { verification: { checks: [{ ok: true }, { ok: true }, { ok: false }], removed: [{ sentence: 'x', bad: ['Qxh7'] }] } }],
    ['b', { verification: null }],
    ['c', { verification: { checks: [], removed: [{ sentence: 'y', bad: ['a1', 'b2'] }] } }],
  ]);
  assert.deepEqual(tally(receipts), { checked: 2, withheldSentences: 2, withheldClaims: 3 });
});

// Issue #34: a sentence whose only checked token is a move name must not read as verified.
test('claims nobody checked are listed as not checked', () => {
  const s1 = "Okay, Re1 check wasn't on my list, and it's the best move on the board: you dodged my rook trade by making my king answer first.";
  const u1 = uncheckedClaims(s1, [{ token: 'Re1', ok: true, via: 'legal' }]);
  assert.ok(u1.some((x) => /best move on the board/.test(x)), 'the "best move" claim is flagged');
  const s2 = "That's the third quiet detour tonight after 7.Bg5 and 10.e5, and my d3 pawn is still sitting there undefended, waiting for you to notice it.";
  assert.ok(uncheckedClaims(s2, [{ token: '7.Bg5' }, { token: '10.e5' }]).some((x) => /undefended/.test(x)));
  for (const s of ['Re2, and my rook plants itself right next to the knight on b2 so your rook on b1 is just staring at a protected piece.',
    'Your queen parked on the one square my knight on d3 already hits, with nothing behind it.']) {
    assert.ok(uncheckedClaims(s, [{ token: 'Re2' }]).length > 0, s);
  }
  // a checked attack phrase is not reported as unchecked
  assert.deepEqual(uncheckedClaims('Your knight hits my bishop.', [{ token: 'Your knight hits my bishop', ok: true, via: 'attacks on the board' }]), []);
  // every part no check covered is listed (#40), even a one-word sentence; a lone word joins its neighbour
  assert.deepEqual(uncheckedClaims('Good.', []), ['Good']);
  assert.deepEqual(uncheckedClaims('Qxe4 was juicier, though.', [{ token: 'Qxe4', ok: true, via: 'legal' }]), ['Qxe4 was juicier, though']);
  assert.deepEqual(uncheckedClaims('a4, and now your queenside pawns get a nasty little shove.', []), ['a4, and now your queenside pawns get a nasty little shove']);
  // a part that is only a checked move name is covered by its move row
  assert.deepEqual(uncheckedClaims('Rd1, not Rc1?', [{ token: 'Rd1', ok: true, via: 'legal' }, { token: 'Rc1', ok: true, via: 'legal' }]), ['not Rc1']);
});

test('no receipt wording claims a whole sentence passed or is verified', () => {
  const src = fs.readFileSync(new URL('../public/js/receipts.js', import.meta.url), 'utf8') + fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /all passed|Checked before it appeared|✓ \$\{checks\.length\} checked`/);
});

// #45: an attack check whose phrase starts with "your" (rewritten by the server: "your pawn on c4 just stares at my d5
// pawn") was located from an earlier "d5" (in "cxd5") and swallowed a whole clause; the leftovers were glued together.
test('a rewritten attack phrase covers only its own words; the clause before it stays under Not checked', async () => {
  const { notChecked, locate } = await import('../public/js/receipt-checks.js');
  const s = "I had you down for cxd5, and instead your king tiptoes back to g1, the same kind of quiet king shuffle as 33.Kh1 in game 3, while your c4 pawn just stares at my d5 pawn and doesn't take it.";
  const checks = [{ token: 'cxd5', ok: true, via: 'legal' }, { token: '33.Kh1', ok: true, via: 'earlier game record' },
    { token: 'your pawn on c4 just stares at my d5 pawn', ok: true, via: 'attacks on the board' }];
  assert.equal(s.slice(...locate(s, checks[2])), 'your c4 pawn just stares at my d5 pawn');
  assert.deepEqual(notChecked(s, checks).map((x) => x.text), ['I had you down for cxd5', 'instead your king tiptoes back to g1',
    'the same kind of quiet king shuffle as 33.Kh1 in game 3', "doesn't take it"]);
});

test('bubbles split into rows only when long: 3+ sentences or over 20 words', async () => {
  const { bubbleRows, splitSentences } = await import('../public/js/receipt-checks.js');
  assert.equal(bubbleRows(splitSentences('Not f3? Surprised.')), false);
  assert.equal(bubbleRows(splitSentences('d5.')), false);
  assert.equal(bubbleRows(splitSentences('Not Ne5, huh? Fine, that bishop finally sees daylight. Solid choice.')), true);
  assert.equal(bubbleRows(splitSentences('Ugh, Nbd2, the one I did not want, because it is quiet, flexible, and does not hang anything I can grab right now, sadly.')), true);
});

// Arbiter (6c04da2, game 12 intro): a passed "which game" check was labelled "Attack / defence / check", and the same
// words ("including 5.Bh6 last game") were also listed under "Not checked".
test('a callback check is labelled as one and its words are not also "not checked"', async () => {
  const { notChecked } = await import('../public/js/receipt-checks.js');
  const s = "Game twelve, and you've left a piece en prise in every single one of our eleven games, including 5.Bh6 last game, which I happily took with 5...Nxh6.";
  const which = { token: '5.Bh6 … last game', ok: true, via: 'earlier game record (game 11, last game)', span: [s.indexOf('5.Bh6'), s.indexOf('last game') + 9], kind: 'which game' };
  assert.equal(claimKind(which), 'callback');
  assert.equal(claimKind({ token: 'the eighth queen', ok: false, via: null, span: [0, 1], kind: 'count' }), 'callback');
  const items = notChecked(s, [{ token: '5.Bh6', ok: true, via: 'earlier game record' }, which], []).map((x) => x.text);
  assert.ok(!items.some((t) => /last game/.test(t)), JSON.stringify(items));
});

test('explicit origins separate identical shown and withheld claims, even at repeated squares', () => {
  const claim = { token: 'your knight is sitting on b3', ok: true, via: 'game record' };
  const sentence = 'Your knight is sitting on b3.';
  const removed = [{ sentence: 'Your knight is sitting on b3 and Qxh7 is mate.', bad: ['Qxh7'] }];
  const checks = [{ ...claim, removedIndex: 0 }, { ...claim, shownIndex: 2 }];
  const { shown, withheld } = assignChecks(['Remember 3.Nb3?', sentence, sentence], { checks, removed });
  assert.deepEqual(shown, [[], [], [checks[1]]]);
  assert.deepEqual(withheld, [[checks[0]]]);
  // Before sentence indices were recorded, prefer full text to a square inside SAN.
  assert.deepEqual(assignChecks(['Remember 3.Nb3?', sentence], { checks: [claim] }).shown, [[], [claim]]);
  assert.deepEqual(assignChecks(['Remember 3.Nb3?'], { checks: [claim], removed }).withheld, [[claim]]);
});

test('each checked occurrence masks only its own words, with or without offsets', () => {
  const token = 'my pawn is sitting on a6';
  const sentence = `Three moves later ${token}, and ${token} for good reason.`;
  const check = { token, via: 'game record', ok: true };
  const interval = { ...check, token: 'Three moves later ' + token };
  const i = sentence.lastIndexOf(token);
  const last = { ...check, span: [i, i + token.length] };
  assert.deepEqual(uncheckedClaims(sentence, [check, check, interval]), ['for good reason']);
  assert.deepEqual(uncheckedClaims(sentence, [interval, check]), [token + ' for good reason']);
  assert.deepEqual(uncheckedClaims(sentence, [last, last]), [interval.token, 'for good reason']);
  assert.deepEqual(uncheckedClaims(sentence, [check, last]), ['Three moves later', 'for good reason']);
});

test('old interrupted captures keep both ranges without merging repeated verdicts or other failures', async () => {
  const { locateRanges, notChecked, repairCaptureReceipts } = await import('../public/js/receipt-checks.js');
  const sentence = 'I took your first rook on e1 after 34.Kg2 with 34...Rxe1.';
  const time = { kind: 'consequence', token: '34.Kg2', ok: true, span: [35, 41], shownIndex: 0, ply: 67 };
  const head = { ...time, token: 'your first rook on e1', span: [0, 28], ply: 68, via: '34...Rxe1 is capture 1 of that type' };
  const suffix = { ...head, token: 'with 34...Rxe1', span: [42, 56] };
  const old = { checks: [time, head, suffix, { ...head }], removed: [] };
  const { shown } = assignChecks([sentence], old);
  assert.equal(shown[0].length, 3);
  assert.deepEqual(locateRanges(sentence, shown[0][1]), [[0, 28], [42, 56]]);
  assert.equal(claimKind(shown[0][1]), 'material');
  assert.deepEqual(shown[0][2], head);
  assert.equal(tally(new Map([[1, { verification: old }]])).checked, 3);
  assert.ok(!notChecked(sentence, shown[0], []).some(u => u.text.includes('with')));
  assert.equal(old.checks.length, 4);
  const unrelated = { checks: [time, head, { ...suffix, shownIndex: 1 }] };
  assert.equal(repairCaptureReceipts(unrelated), unrelated);
  const failed = [time, head, suffix, head].map((c, i) => ({ ...c, shownIndex: undefined, removedIndex: 0,
    ...(i ? { ok: false, via: null, why: 'capture order, date, square or players do not match the recorded move' } : {}) }));
  const bad = [head.token, suffix.token, head.token];
  const withheld = { checks: failed, removed: [{ sentence, bad }] };
  const fixed = repairCaptureReceipts(withheld);
  assert.deepEqual(fixed.removed[0].bad, [head.token, head.token]);
  assert.equal(fixed.checks.length, 3);
  assert.equal(repairCaptureReceipts(fixed), fixed);
  assert.equal(bad.length, 3);
  assert.equal(tally(new Map([[1, { verification: withheld }]])).withheldClaims, 2);
});
