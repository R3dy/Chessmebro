// Variety in callbacks and intros (Arbiter, 21b9bb5: "you keep doing this" 7 times in 8 games, "h4 again?" twice word
// for word, every intro "Game N, and I'm still thinking about last game's X...").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callbackPhrase, usedCallbackPhrases, callbackVoiceText, introAngle, introVoiceText, resultsText } from '../server/voice.js';
import { tendencyText } from '../server/prompts.js';
import { SYSTEM } from '../server/persona.js';

const line = (ply, text, kind = 'reaction') => ({ speaker: 'ai', kind, ply, text });
const game = (id, day, transcript, extra = {}) => ({ id, createdAt: `2026-12-${day}T10:00:00Z`, humanColor: 'w', humanMoves: [{ ply: 1 }], transcript, ...extra });

test('the repeat phrase of a sentence is the clause that flags it', () => {
  assert.equal(callbackPhrase('You keep doing this, just like 8.Bg5 last game.'), 'You keep doing this');
  assert.equal(callbackPhrase('h4 again?'), 'h4 again?');
  assert.equal(callbackPhrase('Your king is fine.'), null);
  assert.ok(callbackPhrase('Five games ago 10.Bh6 hung a bishop on the same square, and you keep doing this.').split(' ').length <= 8);
});

test('the phrasings he already used, this game before the ply and in the last three games, are listed to avoid', () => {
  const cur = game('g5', 16, [line(3, 'h4 again? Fine.'), line(9, 'Later line that you keep doing.')]);
  const earlier = [
    game('g1', 11, [line(9, 'Not counted: four games back, outside the window. You keep doing this.')]),
    game('g2', 12, [line(9, 'You keep doing this.')]),
    game('g3', 13, [line(9, 'You keep doing this, again.')]),
    game('g4', 14, [line(0, 'Game four, and still thinking about it.', 'intro'), line(11, 'h4 again?')]),
    game('g6', 17, [line(5, 'Played after this one: you keep doing this.')]),
  ];
  const used = usedCallbackPhrases(cur, earlier, { ply: 9 });
  assert.deepEqual(used.thisGame.map((x) => x.phrase), ['h4 again?']);
  assert.equal(used.games, 3);
  assert.equal(used.earlier.find((x) => /you keep doing this/i.test(x.phrase)).n, 2, 'g2 and g3, not g1 (too old) or g6 (later)');
  const text = callbackVoiceText(used);
  assert.match(text, /Already said this game: "h4 again\?"/);
  assert.match(text, /"You keep doing this" \(2 times\)/);
  assert.match(text, /Worn openings for a callback: [^\n]*"you keep …"/);
  assert.match(text, /Above five, still give no number/);
});

test('no fixed list of words to read from: the prompts no longer hand him "again" / "you keep doing this" for a repeat', () => {
  assert.doesNotMatch(SYSTEM.react, /"again", "another one", "you keep doing this"/);
  assert.match(SYSTEM.react, /only up to five; past five, no number/);
  const t = tendencyText([{ label: 'Left a piece en prise', priorCount: 8, instances: [] }]);
  assert.match(t, /another one \(more than 5 times; give no number/);
  assert.doesNotMatch(t, /you keep doing this/);
});

test('the intro angle turns from game to game, and only to angles the records support', () => {
  const all = { moment: true, habit: true, result: true };
  const seq = [5, 6, 7, 8, 9, 10, 11, 12].map((n) => introAngle(n, all));
  for (let i = 1; i < seq.length; i++) assert.notEqual(seq[i], seq[i - 1], `games ${i + 4} and ${i + 5}`);
  assert.deepEqual(new Set(seq), new Set(['moment', 'habit', 'result', 'fresh']));
  assert.ok([1, 2, 3, 4].every((n) => ['moment', 'fresh'].includes(introAngle(n, { moment: true }))));
  assert.equal(introAngle(3, {}), 'fresh');
});

test('the intro is told how the last intros began, and not to open on the game number', () => {
  const cur = game('g4', 14, []);
  const earlier = [game('g3', 13, [line(0, "Game three, and I'm still thinking about last game's 6.Nd5, the knight.", 'intro')], { result: '0-1', termination: 'resignation' })];
  const t = introVoiceText(cur, earlier, { num: 4, has: { moment: true, habit: true, result: true }, results: resultsText(earlier, cur, null) });
  assert.match(t, /Your last 1 intro began: "Game three, and I'm still thinking about last/);
  assert.match(t, /do not start with the game number/);
  assert.equal(introVoiceText(game('g1', 11, []), [], { num: 1 }), null, 'no history: nothing to vary from');
});

test('results for the intro: no streak number above five', () => {
  const cur = game('g9', 20, []);
  const earlier = [1, 2, 3, 4, 5, 6, 7].map((i) => game(`g${i}`, 10 + i, [], { result: '0-1', termination: 'resignation' }));
  const t = resultsText(earlier, cur, null);
  assert.match(t, /^Recent results, most recent first: last game: you \(Voss\) won \(they resigned\);/);
  assert.match(t, /more than five games in a row \(give no number\)/);
  assert.match(resultsText(earlier.slice(0, 3), cur, null), /Streak: you \(Voss\) won all 3 games so far/);
  const lost = [...earlier.slice(0, 2), game('g8', 19, [], { result: '1-0', termination: 'resignation (AI)' })];
  assert.match(resultsText(lost, cur, null), /^Recent results, most recent first: last game: they won \(I resigned\);/);
});
