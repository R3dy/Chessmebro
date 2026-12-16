// Issue #88: a spoken reaction never comes back empty (retry, then a short line from the engine's grade), and max_tokens
// leaves room for reasoning. Issue #89: the model's notes on its own writing are never spoken, and a revision replaces
// its draft. No paid calls: the model is a stub.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.OUTPLAYED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-spoken-'));
delete process.env.OUTPLAYED_STATELESS;
const { Game, deps } = await import('../server/game.js');
const P = await import('../server/prompts.js');
const { selfTalk } = await import('../server/self-talk.js');
const { SYSTEM } = await import('../server/persona.js');
const real = { ...deps };
after(() => { Object.assign(deps, real); fs.rmSync(process.env.OUTPLAYED_DATA_DIR, { recursive: true, force: true }); });

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const setup = () => {
  const g = Game.create({ humanColor: 'w', trash: 2 });
  return { g, ctx: { fens: [START], lines: [], history: [], past: null, voss: g.rec.aiColor } };
};
// a stub model: each call streams the next reply ({ text, truncated }) and records what it was asked
function stub(replies) {
  const calls = [];
  deps.llmStream = async (role, opts, { onText }) => {
    calls.push(opts);
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (r.throws) throw new Error(r.throws);
    if (r.chunks) for (const chunk of r.chunks) onText(chunk);
    else if (r.text) onText(r.text);
    return { text: r.chunks?.join('') || r.text || '', meta: { outputTokens: 304, reasoningTokens: 300, ...(r.truncated ? { truncated: true } : {}) } };
  };
  return calls;
}

test('max_tokens for spoken lines leaves room for reasoning the model cannot turn off', () => {
  for (const l of ['brief', 'normal', 'major']) assert.ok(P.reactionMaxTokens(l) >= P.REASONING_ALLOWANCE + 1.3 * P.reactionWordCeiling(l), l);
  assert.ok(P.REASONING_ALLOWANCE >= 1024, 'Opus thought for up to 383 tokens before a reaction');
  assert.ok(P.SPOKEN_MAX_TOKENS > P.REASONING_ALLOWANCE);
});

test('an empty reaction is asked again once, with twice the tokens', async () => {
  const { g, ctx } = setup();
  const calls = stub([{ text: 'N', truncated: true }, { text: 'Bold, but your knight is loose now. ' }]);
  const events = [];
  const r = await g.speak({ kind: 'reaction', system: 's', prompt: 'p', ply: 1, emit: (e) => events.push(e), verifyCtx: ctx, maxTokens: 300, fallback: 'Fine. My move.' });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((c) => c.maxTokens), [300, 600]);
  assert.equal(r.text, 'Bold, but your knight is loose now.');
  assert.equal(r.meta.attempts, 2);
  assert.equal(r.meta.fallback, undefined);
  assert.deepEqual(r.entry.dropped, [{ sentence: 'N', reason: 'unfinished at max_tokens' }], 'the lost fragment stays on the record');
  assert.equal(events.filter((e) => e.type === 'speech_start').length, 1, 'one line on screen');
});

test('a reaction still empty after the retry says the engine-based fallback line', async () => {
  const { g, ctx } = setup();
  const calls = stub([{ text: '', truncated: true }]);
  const events = [];
  const a = { classification: 'blunder' };
  const r = await g.speak({ kind: 'reaction', system: 's', prompt: 'p', ply: 1, emit: (e) => events.push(e), verifyCtx: ctx, maxTokens: 300, fallback: P.reactionFallback(a) });
  assert.equal(calls.length, 2);
  assert.equal(r.text, P.reactionFallback(a));
  assert.equal(r.meta.fallback, true);
  assert.equal(events.at(-1).text, r.text);
  assert.ok(events.some((e) => e.type === 'speech_part'));
  // a provider error is retried too
  stub([{ throws: 'Endpoint returned 502' }, { text: 'Fine, a calm move. ' }]);
  const r2 = await g.speak({ kind: 'reaction', system: 's', prompt: 'p', ply: 1, emit: () => {}, verifyCtx: ctx, fallback: 'Noted. My move.' });
  assert.equal(r2.text, 'Fine, a calm move.');
  assert.equal(r2.error, null);
  // every grade has a short line with no board claim, and an unknown grade still gets one
  for (const c of ['brilliant', 'great', 'best', 'good', 'okay', 'inaccuracy', 'mistake', 'blunder', undefined]) {
    const line = P.reactionFallback({ classification: c });
    assert.ok(line && P.countWords(line) <= P.reactionWordBudget('brief'), String(c));
  }
  // without a fallback (an intro, say), an empty line stays empty and nothing is saved
  stub([{ text: '' }]);
  const r3 = await g.speak({ kind: 'intro', system: 's', prompt: 'p', ply: 0, emit: () => {}, verifyCtx: ctx });
  assert.equal(r3.text, '');
  assert.equal(r3.entry, null);
});

test('the reaction call carries its fallback line', () => {
  assert.match(Game.prototype.reactionSpeech.toString(), /fallback: P\.reactionFallback\(a\)/);
});

// Arbiter guillemot G2 ply 7 (Opus 5.5 on OpenRouter): the draft and its critique were shown, the final line dropped.
test('issue #89: self-commentary is never spoken, and the revision replaces the draft', async () => {
  const { g, ctx } = setup();
  stub([{ chunks: ["The bishop for my knight, as expected; enjoy those two lonely bishops' worth of nothing. ", "That's awkward wording. "
    + "Let me craft better, 12 words or fewer, anchored to fact: they traded bishop for knight, it's a standard capture, I'll recapture, bishop pair now mine. ",
    'Saw it coming: you trade your bishop, I collect the bishop pair. '] }]);
  const events = [];
  const r = await g.speak({ kind: 'reaction', system: 's', prompt: 'p', ply: 7, emit: (e) => events.push(e), verifyCtx: ctx, wordCeiling: P.reactionWordCeiling('brief') });
  assert.equal(r.text, 'Saw it coming: you trade your bishop, I collect the bishop pair.');
  assert.deepEqual(r.entry.dropped.map((d) => d.reason).sort(), ['draft, replaced by the revision', 'self-commentary', 'self-commentary']);
  const parts = events.filter((e) => e.type === 'speech_part').map((e) => e.text);
  assert.deepEqual(parts, [r.entry.text], 'only the final sentence reaches the live bubble and speech queue');
  assert.equal(events.at(-1).text, r.text, 'the final text replaces the draft on screen');
  // a revision label: the label goes, the new version replaces the old
  stub([{ text: 'You trade your bishop, fine. Final: Saw it coming, and the bishop pair is mine. ' }]);
  const r2 = await g.speak({ kind: 'reaction', system: 's', prompt: 'p', ply: 7, emit: () => {}, verifyCtx: ctx, wordCeiling: P.reactionWordCeiling('brief') });
  assert.equal(r2.text, 'Saw it coming, and the bishop pair is mine.');
  // a note at the end, with no revision after it: the line stands, the note goes
  stub([{ text: 'Saw it coming, and the bishop pair is mine. Too long, should trim it under 12 words. ' }]);
  const r3 = await g.speak({ kind: 'reaction', system: 's', prompt: 'p', ply: 7, emit: () => {}, verifyCtx: ctx });
  assert.equal(r3.text, 'Saw it coming, and the bishop pair is mine.');
  // a line wrapped whole in quotes (guillemot G1 ply 55) loses them
  stub([{ text: '"Saw it coming, and the bishop pair is mine." ' }]);
  assert.equal((await g.speak({ kind: 'reaction', system: 's', prompt: 'p', ply: 7, emit: () => {}, verifyCtx: ctx })).text, 'Saw it coming, and the bishop pair is mine.');
});

test('issue #89 G11 ply 25: both drafting instructions stay out of speech and the transcript', async () => {
  const { g, ctx } = setup();
  for (const move of 'd4 Nf6 h4 c6 Nf3 d5 Ng5 h6 Nf3 Qb6 c4 Bf5 e3 e6 Ng5 Bb4+ Nc3 hxg5 h5 Nbd7 cxd5 cxd5 Bd2 O-O f3'.split(' ')) g.chess.move(move);
  ctx.fens = [g.chess.fen()];
  const line = 'f3 pawn move, king still on e1, f1 bishop at home.';
  for (const question of ["Don't open with move?", '"Don’t open with move?"', "“Don't open with move?”"]) {
    const notes = ['Brief, ≤12 words.', question];
    stub([{ chunks: [line + ' ', notes[0] + ' ', notes[1]] }]);
    const events = [];
    const r = await g.speak({ kind: 'reaction', ply: 25, emit: (e) => events.push(e), verifyCtx: ctx, wordCeiling: P.reactionWordCeiling('brief') });
    assert.deepEqual(events.filter((e) => e.type === 'speech_part').map((e) => e.text), [line]);
    assert.equal(events.at(-1).text, line);
    assert.equal(r.entry.text, line);
    assert.deepEqual(r.entry.dropped, notes.map((sentence) => ({ sentence, reason: 'self-commentary' })));
  }
  assert.equal(selfTalk('“Don’t open the file.”').text, 'Don’t open the file.');
  assert.equal(selfTalk('"Don’t open with move orders you don’t know."').text, 'Don’t open with move orders you don’t know.');
});

test('a rejected revision keeps the verified brief line until another sentence passes', async () => {
  const ceiling = P.reactionWordCeiling('brief');
  const tooLong = 'Very '.repeat(ceiling) + 'bold.';
  for (const [chunks, expected] of [
    [['Bold move. ', 'Don’t open with move? ', 'Qxh7 is mate.'], 'Bold move.'],
    [['Bold move. ', 'Final: Qxh7 is mate. ', 'My turn.'], 'My turn.'],
    [['Bold move. ', 'Final: ' + tooLong], 'Bold move.'],
    [['Qxh7 is mate.'], 'Noted.'],
  ]) {
    const { g, ctx } = setup();
    stub([{ chunks }]);
    const events = [];
    const r = await g.speak({ kind: 'reaction', ply: 1, emit: (e) => events.push(e), verifyCtx: ctx, wordCeiling: ceiling, fallback: 'Noted.' });
    assert.deepEqual(events.filter((e) => e.type === 'speech_part').map((e) => e.text), [expected]);
    assert.equal(events.at(-1).text, expected);
    assert.deepEqual(g.rec.transcript.map((t) => t.text), [expected]);
    assert.equal(!!r.meta.fallback, expected === 'Noted.');
    assert.equal(r.dropped.some((d) => d.sentence === 'Bold move.'), expected === 'My turn.');
    if (chunks.join('').includes('Qxh7')) assert.deepEqual(r.entry.verification.removed.map((v) => v.sentence), ['Qxh7 is mate.']);
  }
});

test('a curly-quoted instruction ends before the verified brief revision, even across chunks', async () => {
  for (const quoted of [['“Don’t open with move?” '], ['“Don’t open with move?', '”', ' ']]) {
    const { g, ctx } = setup();
    stub([{ chunks: ['Bold move. ', 'Brief, ≤12 words. ', ...quoted, 'My turn.'] }]);
    const events = [];
    const r = await g.speak({ kind: 'reaction', ply: 1, emit: (e) => events.push(e), verifyCtx: ctx, wordCeiling: P.reactionWordCeiling('brief') });
    assert.deepEqual(events.filter((e) => e.type === 'speech_part').map((e) => e.text), ['My turn.']);
    assert.equal(events.at(-1).text, 'My turn.');
    assert.equal(r.entry.text, 'My turn.');
    assert.deepEqual(r.dropped.filter((d) => d.reason === 'self-commentary').map((d) => d.sentence),
      ['Brief, ≤12 words.', '“Don’t open with move?”']);
  }
});

test('quoted chess sentences stream and verify separately, including a complete quote at the token limit', async () => {
  const { g, ctx } = setup();
  const parts = [];
  let early;
  deps.llmStream = async (role, opts, { onText }) => {
    onText('“Don’t open the file.” ');
    early = parts.slice();
    onText('“Qxh7 is mate.” ');
    onText('“My turn.”');
    return { meta: { truncated: true } };
  };
  const r = await g.speak({ kind: 'reaction', ply: 1, emit: (e) => { if (e.type === 'speech_part') parts.push(e.text); },
    verifyCtx: ctx, wordCeiling: P.reactionWordCeiling('normal') });
  assert.deepEqual(early, ['Don’t open the file.']);
  assert.deepEqual(parts, ['Don’t open the file.', 'My turn.']);
  assert.equal(r.entry.text, parts.join(' '));
  assert.deepEqual(r.entry.verification.removed.map((v) => v.sentence), ['Qxh7 is mate.']);
});

test('a hyphen inside a word is not a rewrite delimiter', () => {
  for (const label of ['Final', 'Revised', 'Revision', 'Better', 'Take two', 'Try again', 'Again', 'Rewrite', 'Redo']) {
    const compound = label + '-developed pieces control the center.';
    assert.deepEqual(selfTalk(compound), { text: compound, meta: false, restart: false });
    for (const delimiter of [': ', '—', '–', ' - ']) {
      assert.deepEqual(selfTalk(label + delimiter + 'My turn.'), { text: 'My turn.', meta: false, restart: true });
    }
  }
});

test('normal and major reactions preserve hyphenated advice but stop at real rewrite labels', async () => {
  const advice = ['Take your time.', 'Better-developed pieces control the center.', 'Try Nc3.'];
  for (const level of ['normal', 'major']) {
    for (const [middle, expected] of [
      [[advice[1]], advice],
      [['Better', '-', 'developed pieces control the center.'], advice],
      [['Final', ': My turn.'], [advice[0]]],
      [['Take two', '—My turn.'], [advice[0]]],
      [['Better', '-', ' My turn.'], [advice[0]]],
    ]) {
      const { g, ctx } = setup();
      stub([{ chunks: [advice[0] + ' ', ...middle, ' ' + advice[2]] }]);
      const events = [];
      await g.speak({ kind: 'reaction', ply: 1, emit: (e) => events.push(e), verifyCtx: ctx, wordCeiling: P.reactionWordCeiling(level) });
      assert.deepEqual(events.filter((e) => e.type === 'speech_part').map((e) => e.text), expected);
      assert.equal(events.at(-1).text, expected.join(' '));
      assert.deepEqual(g.rec.transcript.map((t) => t.text), [expected.join(' ')]);
    }
  }
});

test('a hyphen immediately before a quoted revision is a delimiter even across chunks', async () => {
  for (const level of ['brief', 'normal', 'major']) {
    for (const quoted of ['“My turn.”', '"My turn."']) {
      const { g, ctx } = setup();
      stub([{ chunks: ['Bold move. ', 'Final', '-', quoted] }]);
      const events = [];
      await g.speak({ kind: 'reaction', ply: 1, emit: (e) => events.push(e), verifyCtx: ctx, wordCeiling: P.reactionWordCeiling(level) });
      const expected = level === 'brief' ? 'My turn.' : 'Bold move.';
      assert.deepEqual(events.filter((e) => e.type === 'speech_part').map((e) => e.text), [expected]);
      assert.equal(events.at(-1).text, expected);
      assert.deepEqual(g.rec.transcript.map((t) => t.text), [expected]);
    }
  }
});

test('a late rewrite cannot replace or repeat already streamed reaction sentences', async () => {
  for (const level of ['normal', 'major']) {
    for (const rewrite of [
      ["That's awkward wording. ", 'My turn. ', 'Try again: Something else.'],
      ['Final: Bold move. ', 'Take two: My turn.'],
    ]) {
      const { g, ctx } = setup();
      stub([{ chunks: ['Bold move. ', 'I like it. ', ...rewrite] }]);
      const events = [];
      const r = await g.speak({ kind: 'reaction', ply: 1, emit: (e) => events.push(e), verifyCtx: ctx, wordCeiling: P.reactionWordCeiling(level) });
      const parts = events.filter((e) => e.type === 'speech_part').map((e) => e.text);
      assert.deepEqual(parts, ['Bold move.', 'I like it.']);
      assert.equal(events.at(-1).text, parts.join(' '));
      assert.deepEqual(g.rec.transcript.map((t) => t.text), [parts.join(' ')]);
      assert.deepEqual(r.dropped.map((d) => d.sentence), rewrite.map((s) => s.trim()));
    }
  }
});

test('normal and major reactions stream before the next chunk arrives', async () => {
  for (const level of ['normal', 'major']) {
    const { g, ctx } = setup();
    const parts = [];
    let early;
    deps.llmStream = async (role, opts, { onText }) => {
      onText('Bold move. ');
      early = parts.slice();
      onText('My turn.');
      return { meta: {} };
    };
    await g.speak({ kind: 'reaction', ply: 1, emit: (e) => { if (e.type === 'speech_part') parts.push(e.text); },
      verifyCtx: ctx, wordCeiling: P.reactionWordCeiling(level) });
    assert.deepEqual(early, ['Bold move.'], level);
    assert.deepEqual(parts, ['Bold move.', 'My turn.'], level);
  }
});

test('selfTalk flags notes about the writing, not chess talk', () => {
  for (const s of ["That's awkward wording.", 'Let me craft better, 12 words or fewer, anchored to fact: bishop pair now mine.', 'Better phrasing needed.',
    'Too long, should trim it under 12 words.', 'Let me rephrase that.', 'First draft, ignore it.', 'Final version below.', 'That breaks the word budget.']) assert.equal(selfTalk(s).meta, true, s);
  // real reactions from the Opus runs (guillemot report and the issue #88 measurement)
  for (const s of ["Bold, attacking my bishop on c5 like it owes you money.", 'One problem: your knight on e4 has zero defenders, and my knight on f6 is already staring right at it.',
    "Not on my list: you've signed away castling forever to walk your king to f1, and your rook on h1 is still sitting there with zero backup.",
    "Move sixteen again, and another queen strolls into my knight's reach, just like 16.Qc5 last game.", 'Grab the free pawn first, decorate later.',
    "Before any forward jump, ask: who defends the landing square?", "That's awkward for your king.", 'You had a better line with Nf3.',
    'Pawn moves don\'t guard pawns; check what\'s hanging first.', "Draw? Not a chance.", 'Your final rook move was the problem.']) assert.equal(selfTalk(s).meta, false, s);
});

test('the persona asks for one final version, with no remarks on the writing', () => {
  assert.match(SYSTEM.react, /one final version only/i);
  assert.match(SYSTEM.react, /no remarks about your own wording/i);
});
