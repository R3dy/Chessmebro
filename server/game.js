import { checkedLesson } from './verify-lessons.js';
import { phraseStreak, withResults } from './verify-comparisons.js';
// Game orchestration: the decision loop, persistent strategic intent, live speech.
import { checkReview } from './verify-review.js';
import { Chess } from 'chess.js';
import crypto from 'node:crypto';
import { engines, scoreCp, winChances, MATE_CP } from './engine.js';
import * as B from './chess/board.js';
import { computeFeatures, summarizeFeatures } from './chess/features.js';
import { factsBlock } from './chess/facts.js';
import { analyzeMove, uciLineToSan, formatLine, describeLine, extractSanTokens, exchangeOnSquare } from './chess/motifs.js';
import { classifyMove, tagHumanMove, hungByPly, significance, matchPrediction, diffFeatures, firmTags, CLASS_LABEL, TAG_INFO } from './chess/analysis.js';
import { llmJson, llmStream, llmPrepare, closeBeforeTopKeys } from './llm/index.js';
import { SYSTEM, DELIBERATION_SCHEMA, REVIEW_SCHEMA, RIVAL } from './persona.js';
import { buildProfile, profileSummaryText, tendencyMatches, outcomeDetail } from './profile.js';
import { saveGame, loadGame, listGames } from './store.js';
import { getSettings } from './settings.js';
import { STATELESS } from './runtime.js';
import { answerBoards, buildHistory, sentenceVerifier, recordSentence, splitSentences, scrubText, takeSentences, pastRefs, pastWith, playedRefs, bothSides } from './verify.js';
import { callbackFacts, endPast, callbacksText, nextGameNumber, gameNumbers } from './callbacks.js';
import { usedCallbackPhrases, callbackVoiceText, introVoiceText, resultsText } from './voice.js';
import { enginePosFromCands, enginePosFromHuman } from './verify-engine.js';
import * as P from './prompts.js';
import { selfTalk } from './self-talk.js';
import { reverifyRecord, reviewEngine, VERIFIER_STAMP } from './saved-lines.js';
import { applyStrength, normalizeStrength, strengthOf } from './strength.js';
import { describeCheck, probeThreat, safetyCheck, moveFeedback, SEARCH } from './coach.js';

// Swappable in tests (a scripted, timed LLM stream); production always uses the real provider.
export const deps = { llmJson, llmStream, llmPrepare };

// Enough engine candidates for the human-like strength levels to have real alternatives.
const CAND_MULTIPV = 5;

const live = new Map();
const now = () => new Date().toISOString();
const uid = () => crypto.randomBytes(4).toString('hex');
const norm = (s) => (s || '').replace(/[+#!?]/g, '');
// moves actually played in the other recorded games (on stateless, the records the browser sent), for the verifier
const earlierPlayed = (id) => playedRefs(listGames().filter((g) => g.id !== id));

// The best line of a multipv search: the first, unless it is a mate against the side to move. Then the line that holds
// out longest, since a stopped search can report a shorter mate ahead of a longer one. (Elsewhere the first line
// stands: a line left from the previous depth can show a higher score than the deeper first line.)
const isMatedCp = (cp) => cp <= -(MATE_CP - 1000);
function bestLine(top) {
  const lines = (top?.lines || []).filter((x) => x?.pv?.length);
  if (!lines.length) return null;
  if (!isMatedCp(scoreCp(lines[0].score))) return lines[0];
  return lines.reduce((a, b) => (scoreCp(b.score) > scoreCp(a.score) ? b : a));
}
// What Voss fears, from the engine alone: the player's strongest reply in a multipv search of the position (bestLine):
// when Voss mates whatever the player does, the reply that holds out longest.
export function strongestReply(fen, top) {
  const l = bestLine(top);
  if (!l) return null;
  const sans = uciLineToSan(fen, l.pv, 4);
  if (!sans[0]) return null;
  return { move: sans[0], why: "engine's strongest reply", source: 'engine', engine: { cp: scoreCp(l.score), loss: 0, wcLoss: 0, best: true, line: formatLine(fen, sans) } };
}

// Lost by this much (player's side), "He fears" looks deeper for a mate against the player. Set high because the
// deeper search costs up to a second on the shared helper, and only positions this far gone tend to hide a mate
// (Arbiter e64ff80 s43: -27 on the lite network's short search, mate in 7 on its deeper one).
const DECIDED_CP = 2500;
// The best line of a multipv search of the player's position (player to move) is a forced mate against the player.
export function playerMated(top) {
  const best = bestLine(top);
  return !!best && isMatedCp(scoreCp(best.score));
}

// The search "He fears" is read from. Voss mates whatever the player does: a short search ranks the mates poorly, or
// does not see the mate yet (Arbiter e64ff80: "He fears" named moves mated sooner than the longest defence). So when
// the short search `top` sees a mate, or has the player lost by DECIDED_CP or more, search again deeper. The deeper
// search is used when it sees the mate, so that "He fears" (and the audit of his worries, checkPredictions) is the
// longest defence. Otherwise the short search stands: in a lost position without a mate, the deeper lite search is
// not the better judge (s03: it preferred a move the full network sees mated).
export async function fearSearch(fen, top, eng = engines.helper) {
  const best = bestLine(top);
  if (!best || scoreCp(best.score) > -DECIDED_CP) return top;
  const deep = await eng.analyze(fen, { multipv: 3, ...SEARCH.confirm }).catch(() => null);
  return bestLine(deep) && (playerMated(deep) || playerMated(top)) ? deep : top;
}

// Re-check a loaded record's saved lines with the current verifier. True when the record changed (lines or stamp).
export function reverifySaved(rec) {
  const stamp = rec.verifiedWith;
  try {
    const others = listGames().filter((g) => g.id !== rec.id);
    reverifyRecord(rec, { others, profileText: profileSummaryText(buildProfile(), rec.id), tendencyText: P.tendencyText });
  } catch (e) { console.warn('[reverify]', rec.id, e.message); return false; }
  return rec.verifiedWith !== stamp;
}

export function getGame(id) {
  // Stateless: the record comes with the request, so every request gets a fresh Game around it.
  if (!STATELESS && live.has(id)) return live.get(id);
  const rec = loadGame(id);
  if (!rec) return null;
  // Lines saved under an older verifier are checked again with the current one (#44); a line that now fails is
  // withheld. Runs once per verifier version (the record is stamped), then the record is saved.
  if (reverifySaved(rec)) saveGame(rec);
  const g = new Game(rec);
  if (!STATELESS) live.set(id, g);
  return g;
}

// Engine data for checking the spoken review (issue #38 / Arbiter c64b42f): see saved-lines.js.
export { reviewEngine };

// #79: the review when the model gave none that fits the schema (after one retry): the engine's grades of the player's
// moves only, nothing the verifier would have to check. `llmError` keeps why the written review is missing.
export function engineReview(r, llmError = null) {
  const hm = r.humanMoves || [];
  const byPly = Object.fromEntries((r.moves || []).map((m) => [m.ply, m]));
  const ref = (h) => ({ ply: h.ply, label: h.label, fenBefore: byPly[h.ply]?.fenBefore });
  const count = (c) => hm.filter((h) => h.classification === c).length;
  const worst = [...hm].sort((a, b) => b.cpLoss - a.cpLoss).filter((h) => h.cpLoss >= 50).slice(0, 4);
  const best = hm.filter((h) => h.isBest);
  const avg = hm.length ? Math.round(hm.reduce((s, h) => s + (h.cpLoss || 0), 0) / hm.length) : 0;
  const lost = (h) => `${CLASS_LABEL[h.classification] || 'Inaccurate'}: ${h.cpLoss} cp lost; the engine preferred ${h.bestSan}${h.bestLine ? ` (${h.bestLine})` : ''}.`;
  return {
    engineOnly: true,
    headline: `Result ${r.result || '*'}${r.termination ? ` (${r.termination})` : ''}. Engine summary only: the written review could not be generated.`,
    summary: hm.length
      ? `${hm.length} of your moves graded: ${best.length} the engine's top choice, ${count('inaccuracy')} inaccuracies, ${count('mistake')} mistakes, ${count('blunder')} blunders; average loss ${avg} cp.`
      : 'No moves of yours to grade.',
    keyMoments: worst.map((h) => ({ ply: h.ply, label: h.label, comment: lost(h) })),
    strengths: best.length ? [{ text: `${best.length} move(s) matched the engine's top choice.`, refs: best.slice(0, 6).map(ref) }] : [],
    improvements: worst.map((h) => ({ focus: `${h.label}`, why: lost(h), habit: `Set up the position before ${h.label} and find ${h.bestSan} yourself.`, refs: [ref(h)] })),
    droppedRefs: [], llmError, at: now(),
  };
}

// The player's previous move and the pieces it hung (analysis.js hungPieces reads a move with the one before it).
function prevHumanMove(rec, ply) {
  const prev = (rec?.humanMoves || []).find((h) => h.ply === ply - 2);
  if (!prev?.fenBefore) return null;
  return { fenBefore: prev.fenBefore, san: prev.san, hung: (hungByPly(rec).get(prev.ply) || []).map((p) => p.square) };
}

export class Game {
  constructor(rec) {
    this.rec = rec;
    this.chess = new Chess(rec.startFen);
    for (const m of rec.moves) this.chess.move(m.san);
    this.ponder = null;
    this.busy = false;
    this.lock = Promise.resolve();
    this.abort = new AbortController();
  }

  static create({ humanColor = 'w', fen, trash = 2, strength, num }) {
    const startFen = fen?.trim() || new Chess().fen();
    const test = new Chess(startFen); // throws on invalid FEN
    if (test.isGameOver()) throw new Error('That position is already game over.');
    const d = new Date();
    const id = `g_${d.toISOString().replace(/[-:T]/g, '').slice(0, 14)}_${uid()}`;
    const rec = {
      id, createdAt: now(), startFen, customStart: !!fen?.trim(), humanColor, aiColor: B.other(humanColor), trash, strength: normalizeStrength(strength),
      // the game's number as the player sees it: the browser numbers its own games (stateless); here, the next one
      num: STATELESS && Number.isInteger(num) && num > 0 ? num : STATELESS ? undefined : nextGameNumber(listGames()),
      status: 'active', result: null, termination: null,
      moves: [], humanMoves: [], decisions: [], objectives: [], objectiveCounter: 0, transcript: [], evals: [], aiThreats: [], gameTags: [], review: null, latency: [],
      verifiedWith: VERIFIER_STAMP, // its lines are checked live by this verifier; a later verifier re-checks them on load (#44)
    };
    const g = new Game(rec);
    if (!STATELESS) {
      // local single-player server: only one live game at a time, so stop every other game's work (ponder, LLM calls)
      for (const other of [...live.values()]) other.shutdown();
      live.set(id, g);
    }
    saveGame(rec);
    return g;
  }

  shutdown() {
    this.abort.abort();
    this.ponder?.promise.stop();
    this.ponder = null;
    if (live.get(this.rec.id) === this) live.delete(this.rec.id);
  }
  get fen() { return this.chess.fen(); }
  get turnIsHuman() { return this.chess.turn() === this.rec.humanColor; }
  save() { saveGame(this.rec); }
  // What Voss may say about earlier games (callbacks.js), from the other recorded games. ply/tags/san: see callbackFacts.
  callbacks(opts) { return callbackFacts(listGames().filter((g) => g.id !== this.rec.id), this.rec, opts); }
  // How he has already flagged repeats, this game (before `ply`) and in the last few games (voice.js).
  callbackVoice(ply = Infinity) { return callbackVoiceText(usedCallbackPhrases(this.rec, listGames().filter((g) => g.id !== this.rec.id), { ply })); }
  // The intro call (also used by scripts/callback-voice.mjs): the angle turns from game to game (voice.js).
  introSpeech() {
    const profile = buildProfile();
    const history = profileSummaryText(profile, this.rec.id);
    const cb = this.callbacks({ ply: 0 });
    const others = listGames().filter((g) => g.id !== this.rec.id);
    const results = resultsText(others, this.rec, gameNumbers([...others, this.rec]));
    const habit = cb.habits.some((h) => h.instances.length >= 2) || (cb.uncastled?.instances.length || 0) >= 2;
    const voice = introVoiceText(this.rec, others, { num: cb.current?.num, has: { moment: cb.games.length > 0, habit, result: !!results }, results });
    const prompt = [
      `You play ${P.C[this.rec.aiColor]}; your opponent plays ${P.C[this.rec.humanColor]}.${this.rec.customStart ? ` The game starts from a custom position (FEN ${this.rec.startFen}).` : ''}`,
      P.trashLine(this.rec.trash),
      `This is game number ${cb.current.num} you have recorded against this player.`,
      this.rec.customStart ? `## FACTS (computed from the board)\n${this.facts()}` : null,
      '## PLAYER HISTORY (recorded evidence)',
      history,
      '## CALLBACKS (the only earlier-game facts you may cite)',
      callbacksText(cb),
      'Rules for what you say about earlier games: a piece was won only where the evidence says "I took it"; "en prise" means it could have been taken, and "I did not take it" means it was not. Quote only moves written in CALLBACKS, with the game and count written there.',
      voice,
    ].filter(Boolean).join('\n');
    return { kind: 'intro', system: SYSTEM.intro, prompt, verifyCtx: { fens: [this.fen], lines: [], history: [], past: pastWith(cb, earlierPlayed(this.rec.id), history, results || ''), voss: this.rec.aiColor } };
  }
  // The move being reacted to: its tags count toward a habit only once they are firm (see firmTags).
  liveOpts(a) {
    const firm = firmTags(a.tags, a.cpLoss, a.refined);
    return { ply: a.ply, tags: firm, san: a.san, label: a.label, tentative: (a.tags || []).filter((t) => !firm.includes(t)) };
  }
  // The FACTS block for the current position (issue #25): the only board facts Voss may state.
  facts(opts = {}) { return factsBlock(this.fen, { moves: this.rec.moves, custom: this.rec.customStart, ...opts }); }

  publicState() {
    const r = this.rec;
    return {
      id: r.id, fen: this.fen, startFen: r.startFen, humanColor: r.humanColor, aiColor: r.aiColor, trash: r.trash, strength: r.strength || 'engine', status: r.status, result: r.result,
      termination: r.termination, moves: r.moves.map(({ ply, san, uci, label, by, color, fenAfter }) => ({ ply, san, uci, label, by, color, fenAfter })),
      transcript: r.transcript, evals: r.evals, decisions: r.decisions, humanMoves: r.humanMoves, objectives: r.objectives, review: r.review,
      turn: this.chess.turn(), rival: RIVAL, latency: r.latency,
    };
  }

  pushMove(mv, by, fenBefore) {
    const ply = this.rec.moves.length + 1;
    const label = formatLine(fenBefore, [mv.san]);
    const m = { ply, san: mv.san, uci: mv.from + mv.to + (mv.promotion || ''), color: mv.color, by, label, fenBefore, fenAfter: mv.after, at: now() };
    this.rec.moves.push(m);
    return m;
  }

  addTranscript(entry) {
    const e = { id: entry.id || `t_${uid()}`, at: now(), ...entry };
    this.rec.transcript.push(e);
    return e;
  }

  // ---------------- speech ----------------
  // Streams a spoken line sentence by sentence; each sentence is fact-checked before it is emitted.
  // `wordCeiling`: a hard stop well past the length the prompt asks for. Sentences that would take the line past it
  // are dropped whole (the first sentence is always spoken), and so is an unfinished last sentence when the reply hit
  // max_tokens; nothing is cut mid-sentence. Dropped sentences are saved on the line (`dropped`) with the reason.
  // Self-commentary (issue #89: "That's awkward wording.", "Let me craft better, 12 words or fewer: ...") is never
  // spoken. A brief reaction can be revised before emission. Longer reactions keep what the player already heard.
  // A reply with nothing to say (issue #88: a model that always thinks spent max_tokens on reasoning) is asked again
  // once with twice the tokens; if that is empty too, `fallback` (a short line built from the engine's grade) is said.
  async speak({ kind, system, prompt, cachePrefix, ply, emit, verifyCtx, role = 'fast', t0 = Date.now(), prepared = null, wordCeiling = null, maxTokens = P.SPOKEN_MAX_TOKENS, fallback = null }) {
    const id = `t_${uid()}`;
    emit({ type: 'speech_start', id, kind, ply });
    let buffer = '';
    let spoken = [], words = 0, revisionPending = false, overCeiling = false;
    const removed = [], unchecked = [], dropped = [];
    let checks = [];
    let firstSentenceMs = null;
    // A brief reaction asks for one sentence. A later chunk can replace it (#89), and
    // speech_part goes straight to both the live bubble and irreversible browser speech.
    const brief = kind === 'reaction' && wordCeiling === P.reactionWordCeiling('brief');
    const sendPart = (text) => {
      if (firstSentenceMs == null) firstSentenceMs = Date.now() - t0;
      emit({ type: 'speech_part', id, kind, ply, text });
    };
    verifyCtx = withResults(verifyCtx);
    let verify = sentenceVerifier(verifyCtx);
    const say = (s) => {
      if (revisionPending) verify = sentenceVerifier(verifyCtx);
      s = verify.prepare(phraseStreak(s, verifyCtx));
      const n = P.countWords(s);
      // A replacement gets a fresh budget. Keep the verified line until a candidate fits and passes verification.
      if (wordCeiling && spoken.length && (revisionPending ? n > wordCeiling : overCeiling || words + n > wordCeiling)) {
        if (!revisionPending) overCeiling = true;
        verify.skip();
        dropped.push({ sentence: s, reason: 'over the word ceiling' });
        return;
      }
      // A replacement starts a new line. Its discarded draft cannot anchor a claim.
      const v = verify(s);
      if (v.ok && revisionPending) {
        // Keep the withheld sentences and their checks, but discard all
        // evidence from the draft being replaced.
        checks = checks.filter(c => c.removedIndex != null);
        unchecked.length = 0;
        for (const d of spoken) dropped.push({ sentence: d, reason: 'draft, replaced by the revision' });
        spoken = []; words = 0; overCeiling = false; revisionPending = false;
      }
      if (!recordSentence({ checks, removed, unchecked }, s, spoken.length, v)) return;
      words += n;
      spoken.push(s);
      if (!brief) sendPart(s);
    };
    const flush = (final) => {
      const { ready, rest } = takeSentences(buffer, final);
      buffer = rest;
      for (const raw of ready) {
        const { text: s, meta: isMeta, restart } = selfTalk(raw);
        if ((isMeta || restart) && spoken.length) revisionPending = true;
        if (isMeta) { dropped.push({ sentence: raw, reason: 'self-commentary' }); continue; }
        // The browser may already be speaking this reaction. Once a rewrite starts, its
        // remaining sentences belong to the new version, not to the line we sent.
        if (revisionPending && kind === 'reaction' && !brief) {
          dropped.push({ sentence: raw, reason: 'revision after speech started' });
          continue;
        }
        if (s) say(s);
      }
    };
    let meta = null, error = null, attempts = 0;
    const empty = () => !spoken.length && !removed.length;
    while (attempts < 2 && !this.abort.signal.aborted) {
      attempts++;
      try {
        const r = await deps.llmStream(role, { system, prompt, cachePrefix, maxTokens: attempts === 1 ? maxTokens : 2 * maxTokens, kind }, {
          signal: this.abort.signal, prepared: attempts === 1 ? prepared : null,
          onText: (d) => { buffer += d; if (/[.!?…]["”')\]]?\s/.test(buffer)) flush(false); },
        });
        meta = r.meta;
        error = null;
        // the reply ran out of tokens mid-sentence: that sentence is not spoken
        if (meta?.truncated && buffer.trim() && !/[.!?…]["”')\]]?\s*$/.test(buffer)) {
          const { ready, rest } = takeSentences(buffer, false);
          buffer = ready.join(' ');
          if (buffer) buffer += ' ';
          if (rest.trim()) dropped.push({ sentence: rest.trim(), reason: 'unfinished at max_tokens' });
        }
        flush(true);
      } catch (e) { error = e.message; buffer = ''; }
      if (!empty()) break;
    }
    if (this.abort.signal.aborted) return null;
    let usedFallback = false;
    if (!spoken.length && fallback) { buffer = `${fallback} `; flush(true); usedFallback = spoken.length > 0; if (usedFallback) error = null; }
    if (meta || attempts > 1 || usedFallback) meta = { ...(meta || {}), ...(attempts > 1 ? { attempts } : {}), ...(usedFallback ? { fallback: true } : {}) };
    if (dropped.length && meta) meta = { ...meta, sentencesDropped: dropped.length };
    if (brief) for (const sentence of spoken) sendPart(sentence);
    const text = spoken.join(' ').trim();
    const extra = dropped.length ? { dropped } : {};
    // A line whose every sentence was withheld is saved too (empty text, `withheld`), so its withheld count and
    // receipts survive a reload; nothing of it is shown or put in a prompt (they read only lines with text). So is a
    // line that ended empty with only dropped sentences, so the loss shows in the record.
    const entry = text ? this.addTranscript({ id, speaker: 'ai', kind, ply, text, verification: { checks, removed, unchecked }, meta, ...extra })
      : removed.length || dropped.length ? this.addTranscript({ id, speaker: 'ai', kind, ply, text: '', ...(removed.length ? { withheld: true } : {}), verification: { checks, removed, unchecked }, meta, ...extra }) : null;
    emit({ type: 'speech_end', id, kind, ply, text, verification: { checks, removed, unchecked }, meta, firstSentenceMs, error, ...extra });
    return { id, text, meta, firstSentenceMs, error, entry, dropped };
  }

  emitLine({ kind, text, ply, emit, verification, meta }) {
    if (!text) {
      if (!verification?.removed?.length) return null;
      const w = this.addTranscript({ speaker: 'ai', kind, ply, text: '', withheld: true, verification, meta });
      emit({ type: 'speech_end', id: w.id, kind, ply, text: '', verification, meta });
      return null;
    }
    const e = this.addTranscript({ speaker: 'ai', kind, ply, text, verification, meta });
    emit({ type: 'speech_start', id: e.id, kind, ply });
    for (const s of splitSentences(text)) emit({ type: 'speech_part', id: e.id, kind, ply, text: s });
    emit({ type: 'speech_end', id: e.id, kind, ply, text, verification, meta });
    return e;
  }

  // ---------------- game start ----------------
  // The intro streams on the new-game request but never holds up a move (Arbiter, 35ad6ba: a 7.2 s cold intro delayed
  // the player's first move). onReady fires as soon as the player may move: at once, or after Voss's first move.
  async start(emit, { onReady } = {}) {
    const intro = this.speak({ ...this.introSpeech(), ply: 0, emit });
    // Voss's first move and its commentary do not wait for the intro either; the intro's line opened first.
    if (!this.turnIsHuman) await this.exclusive(() => this.aiTurn(emit));
    else this.startPonder();
    onReady?.();
    await intro;
    this.save();
  }

  // ---------------- engine helpers ----------------
  startPonder() {
    // Stateless deployments get no CPU between requests, so there is nothing to ponder with.
    if (STATELESS || this.rec.status !== 'active' || !this.turnIsHuman) return;
    const fen = this.fen;
    this.ponder = { fen, promise: engines.main.analyze(fen, { multipv: 3, movetime: 90_000 }) };
  }
  async stopPonder(fen) {
    const p = this.ponder;
    this.ponder = null;
    if (p && p.fen === fen) {
      p.promise.stop();
      const r = await p.promise;
      if (r && r.lines.length && r.depth >= 8) return r;
    } else p?.promise.stop();
    return engines.helper.analyze(fen, { multipv: 3, movetime: 600 });
  }

  // ---------------- human move ----------------
  // Game actions run one at a time: a reply that arrives while Voss is finishing his turn waits.
  exclusive(fn) {
    const run = this.lock.then(async () => {
      this.busy = true;
      try { return await fn(); } finally { this.busy = false; }
    });
    this.lock = run.catch(() => {});
    return run;
  }

  humanMove(args, emit) { return this.exclusive(() => this.playHumanMove(args, emit)); }

  async playHumanMove({ from, to, promotion }, emit) {
    if (this.rec.status !== 'active') throw new Error('Game is over.');
    if (!this.turnIsHuman) throw new Error('Not your turn.');
    const lastMove = this.rec.moves.at(-1);
    if (lastMove?.by === 'ai' && !this.rec.decisions.some((d) => d.ply === lastMove.ply)) throw new Error('Voss has not recorded his plan for his last move.');
    const t0 = Date.now();
    const lat = { ply: null, receivedAt: t0 };
    let pre = null;
    try {
      const fenBefore = this.fen;
      const piece = this.chess.get(from);
      const needsPromo = piece?.type === 'p' && (to[1] === '8' || to[1] === '1');
      let mv;
      try { mv = this.chess.move({ from, to, ...(needsPromo ? { promotion: promotion || 'q' } : {}) }); } catch { throw new Error('Illegal move.'); }
      const m = this.pushMove(mv, 'human', fenBefore);
      lat.ply = m.ply;
      emit({ type: 'move', by: 'human', san: m.san, uci: m.uci, label: m.label, ply: m.ply, fen: this.fen });
      const fenAfter = this.fen;
      const over = this.chess.isGameOver();
      const settings = getSettings();
      // Start both LLM calls' processes now, so their start-up overlaps the engine search (CLI provider only).
      if (!over) pre = { reaction: deps.llmPrepare('fast', { system: SYSTEM.react }), deliberation: deps.llmPrepare('deep', { system: this.deliberationSystem(), schema: DELIBERATION_SCHEMA }) };

      // 1) engine: ponder result for the position they moved from; quick look + intention probe after it
      const ponderP = this.stopPonder(fenBefore);
      const mainP = over ? null : engines.main.analyze(fenAfter, { multipv: CAND_MULTIPV, movetime: settings.engineMs });
      const quickP = over ? null : engines.helper.analyze(fenAfter, { multipv: 1, movetime: 300 });
      const threatFen = over ? null : B.nullMoveFen(fenAfter);
      const threatP = threatFen ? engines.helper.analyze(threatFen, { multipv: 1, movetime: 250 }) : null;
      const [ponder, quick, threat] = await Promise.all([ponderP, quickP, threatP]);
      lat.engineQuickMs = Date.now() - t0;

      await this.predCheck; // grade against the engine-checked predictions
      const a = this.analyseHumanMove({ mv, m, fenBefore, fenAfter, ponder, quick, threat, over });
      lat.analysisMs = Date.now() - t0;
      emit({ type: 'analysis', ply: m.ply, analysis: publicAnalysis(a), ms: lat.analysisMs });

      // 2) immediate spoken reaction (runs while the deliberation is prepared)
      const reactionP = a.significance.level === 'silent' ? Promise.resolve(null)
        : this.speak({ ...this.reactionSpeech(a, { fenBefore, fenAfter, over }), ply: m.ply, emit, t0, prepared: pre?.reaction });

      if (over) {
        this.rec.humanMoves.push(a);
        const r = await reactionP;
        lat.reactionFirstSentenceMs = r?.firstSentenceMs;
        this.rec.latency.push(lat);
        await this.finishGame(emit);
        return;
      }

      // 3) deep search → refine the verdict → deliberate
      const main = await mainP;
      lat.engineMainMs = Date.now() - t0;
      this.refineHumanMove(a, main);
      this.rec.humanMoves.push(a);
      emit({ type: 'analysis', ply: m.ply, analysis: publicAnalysis(a), final: true });
      this.save();
      const res = await this.aiTurn(emit, { humanAnalysis: a, main, t0, reactionP, prepared: pre?.deliberation });
      const r = await reactionP;
      Object.assign(lat, { reactionFirstSentenceMs: r?.firstSentenceMs, reactionTtftMs: r?.meta?.ttftMs, reactionTotalMs: r?.meta?.totalMs, ...(res?.lat || {}) });
      this.rec.latency.push(lat);
      emit({ type: 'latency', latency: lat });
      this.save();
    } finally {
      this.busy = false;
      pre?.reaction?.cancel();
      pre?.deliberation?.cancel();
    }
  }

  analyseHumanMove({ mv, m, fenBefore, fenAfter, ponder, quick, threat, over }) {
    const human = this.rec.humanColor;
    const fb = computeFeatures(fenBefore), fa = computeFeatures(fenAfter);
    const moveInfo = analyzeMove(fenBefore, mv.san);
    const lines = ponder?.lines || [];
    const best = lines[0];
    const inPonder = lines.find((l) => l.pv[0] === m.uci);
    let bestCp = best ? scoreCp(best.score) : 0;
    let playedCp;
    if (this.chess.isCheckmate()) playedCp = 10000;
    else if (over) playedCp = 0;
    else if (inPonder) playedCp = scoreCp(inPonder.score);
    else playedCp = quick?.lines[0] ? -scoreCp(quick.lines[0].score) : bestCp;
    if (this.chess.isCheckmate()) bestCp = 10000;
    const isBest = best?.pv[0] === m.uci || this.chess.isCheckmate();
    const second = lines[1];
    const bestSan = best ? uciLineToSan(fenBefore, best.pv, 1)[0] : m.san;
    const bestLineSans = best ? uciLineToSan(fenBefore, best.pv, 8) : [];
    const bestMove = bestSan ? analyzeMove(fenBefore, bestSan) : null;
    const isRecapture = !!mv.captured && this.rec.moves.length >= 2 && this.rec.moves.at(-2).uci.slice(2, 4) === mv.to;
    const cls = classifyMove({ bestCp, playedCp, isBest, secondCp: second ? scoreCp(second.score) : null, isRecapture,
      isSacrifice: moveInfo.movedPieceHangs || (mv.captured && B.VALUES[mv.captured] < B.VALUES[mv.piece] && moveInfo.moverLoss > 0) });

    // the opponent's (my) refutation / best reply
    let aiReplyLine = null;
    if (inPonder && inPonder.pv.length > 1) aiReplyLine = inPonder.pv.slice(1);
    else if (quick?.lines[0]) aiReplyLine = quick.lines[0].pv;
    const aiReply = aiReplyLine && !over ? this.describeReply(fenAfter, aiReplyLine) : null;

    // what they might be up to: null-move probe
    let humanThreat = null;
    if (threat?.lines[0]) {
      const sans = uciLineToSan(B.nullMoveFen(fenAfter), threat.lines[0].pv, 4);
      const gain = scoreCp(threat.lines[0].score) - playedCp; // human POV both
      humanThreat = { san: sans[0], sans, gain: Math.round(gain), line: formatLine(B.nullMoveFen(fenAfter), sans) };
    }
    const aiThreatBefore = this.rec.aiThreats.find((t) => t.ply === m.ply - 1 && !t.check) || null;
    const lastIntent = [...this.rec.decisions].reverse().find((d) => d.ply === m.ply - 1)?.intent || null;
    const prediction = matchPrediction(lastIntent, m.san);
    const humanFullmove = Number(m.label.match(/^(\d+)/)[1]);
    const pieceAlreadyMoved = this.rec.moves.slice(0, -1).some((x) => x.color === human && x.uci.slice(2, 4) === mv.from);
    const castled = !!fa.king[human]?.castled;
    const allowsForcedMate = !over && quick?.lines[0]?.score.mate > 0;
    // Issue #29: a move cannot "allow" a mate that was already forced: the best move, the only legal move, or any
    // move once the engine's best line already ends in mate against the player
    const mateAlreadyForced = isBest || new Chess(fenBefore).moves().length <= 1 || best?.score?.mate < 0;
    const ctx = {
      move: { ...moveInfo, piece: mv.piece, captured: mv.captured }, cls, bestCp, playedCp, bestSan, isBest,
      bestIsForcing: !!bestMove && (bestMove.captured || bestMove.tags.includes('check')), aiReply, aiThreatBefore,
      phase: fb.phase, humanFullmove, pawnsBefore: fb.pawns[human], pawnsAfter: fa.pawns[human], undevelopedAfter: fa.undeveloped[human],
      castled, label: m.label, pieceAlreadyMoved, allowsForcedMate, mateAlreadyForced, checkDevelopmentMilestone: true,
      fenBefore, prevMove: prevHumanMove(this.rec, m.ply),
    };
    const tags = tagHumanMove(ctx);
    const profile = buildProfile();
    const keepCtx = (obj) => { Object.defineProperty(obj, '_ctx', { value: ctx, enumerable: false }); obj.feedback = moveFeedback(obj); return obj; };
    // quick look: only tags clear of their threshold count as a repeat (firmTags); refineHumanMove recomputes this
    const tendency = tendencyMatches(profile, firmTags(tags, cls.cpLoss, false), this.rec.id, m.ply);
    const evalSwing = playedCp - (this.rec.evals.at(-1)?.cpHuman ?? 0);
    const objectiveEvents = this.rec.objectives.filter((o) => o.status === 'active').length && (prediction.status === 'concerned' || prediction.status === 'surprise') ? 1 : 0;
    const sig = significance({ cls, move: moveInfo, prediction, tendency: tendency.length > 0, evalSwing, ply: m.ply, objectiveEvents, phaseChange: fb.phase !== fa.phase });
    this.rec.evals.push({ ply: m.ply, cpWhite: human === 'w' ? playedCp : -playedCp, cpHuman: playedCp });
    return keepCtx({
      ply: m.ply, at: now(), san: m.san, uci: m.uci, label: m.label, fenBefore, fenAfter, phase: fb.phase,
      classification: cls.classification, cpLoss: cls.cpLoss, wcLoss: cls.wcLoss, isBest, onlyMoveGap: cls.onlyMoveGap, playedInPonder: !!inPonder,
      bestSan, bestLine: formatLine(fenBefore, bestLineSans), bestLineSans, bestCpHuman: bestCp, playedCpHuman: playedCp,
      ponderDepth: ponder?.depth || 0, facts: moveInfo.facts, moveTags: moveInfo.tags, attacksNow: moveInfo.attacksNow,
      changes: diffFeatures(fb, fa, human), humanThreat, aiReply, aiThreatBefore, prediction, tags, tendency, significance: sig,
      featuresAfter: summarizeFeatures(fa),
    });
  }

  describeReply(fen, pv) {
    const sans = uciLineToSan(fen, pv, 6);
    if (!sans.length) return null;
    const first = analyzeMove(fen, sans[0]);
    const desc = describeLine(fen, sans, 6);
    const before = B.parseFen(fen).board;
    const capSq = first.captured ? B.idx(first.to) : -1;
    // Hung means the capture itself wins material: statically en prise (a defender pinned to its king or queen not
    // counted), or the line's exchange on that square nets something and the line as a whole keeps it. A trade that
    // the line wins back later (13...Nxd2 14.Qh5+ Ke7 15.Bxd2, #77) is not a hung piece.
    const capturedWasHanging = capSq >= 0 ? B.see(before, capSq, first.color, { pins: true }) > 0 || (exchangeOnSquare(fen, sans) > 0 && desc.materialSwing > 0) : false;
    return { san: sans[0], uci: first.uci, to: first.to, sans, line: desc.text, notes: desc.notes, motifs: first.tags,
      capturedValue: first.captured ? B.VALUES[first.captured] : 0, capturedName: first.captured ? B.NAMES[first.captured] : null,
      captureSquare: first.captured ? first.to : null, capturedWasHanging, materialSwing: desc.materialSwing };
  }

  // Re-grade with the deep search (same position, more depth) and recompute evidence.
  refineHumanMove(a, main) {
    if (!main?.lines[0]) return;
    const playedCp = -scoreCp(main.lines[0].score);
    if (a.isBest) return;
    const cls = classifyMove({ bestCp: a.bestCpHuman, playedCp, isBest: false, secondCp: null });
    a.playedCpHuman = playedCp;
    a.classification = cls.classification; a.cpLoss = cls.cpLoss; a.wcLoss = cls.wcLoss; a.refined = true;
    const ev = this.rec.evals.find((e) => e.ply === a.ply);
    if (ev) { ev.cpHuman = playedCp; ev.cpWhite = this.rec.humanColor === 'w' ? playedCp : -playedCp; }
    a.aiReply = this.describeReply(a.fenAfter, main.lines[0].pv) || a.aiReply;
    if (a._ctx) {
      a.tags = tagHumanMove({ ...a._ctx, cls, playedCp, aiReply: a.aiReply, allowsForcedMate: main.lines[0].score.mate > 0, prevMove: prevHumanMove(this.rec, a.ply) });
      a.tendency = tendencyMatches(buildProfile(), a.tags, this.rec.id, a.ply);
    }
    a.feedback = moveFeedback(a);
  }

  // Live safety check of a move the player is about to make (nothing is played or saved).
  async checkMove({ from, to, promotion }) {
    const r = this.rec;
    if (r.status !== 'active' || !this.turnIsHuman) return { warn: false };
    const ply = r.moves.length;
    const dec = r.decisions.find((d) => d.ply === ply);
    const pc = dec?.intent?.predictionCheck;
    const baseCp = pc ? -pc.bestCp : dec ? dec.evalCp : null;
    const threat = r.aiThreats.find((t) => t.ply === ply && !t.check) || null;
    return safetyCheck({ fen: this.fen, from, to, promotion, baseCp, threat });
  }

  // What Game.speak needs for the spoken reaction to the player's move `a` (also used by scripts/reaction-length.mjs).
  reactionSpeech(a, { fenBefore, fenAfter, over = false }) {
    const level = a.significance.level;
    return {
      kind: 'reaction', system: SYSTEM.react, ...this.reactionPrompt(a), wordCeiling: P.reactionWordCeiling(level), maxTokens: P.reactionMaxTokens(level),
      fallback: P.reactionFallback(a),
      verifyCtx: { fens: [fenBefore, fenAfter], lines: [a.aiReply?.sans || [], a.bestLineSans || [], a.humanThreat?.sans || []], history: buildHistory(this.rec), voss: this.rec.aiColor,
        engine: { positions: [enginePosFromHuman(a)].filter(Boolean), evalVoss: over ? null : -a.playedCpHuman, subject: a.san, subjectOwner: 'your' },
        past: pastWith(this.callbacks(this.liveOpts(a)), earlierPlayed(this.rec.id), P.tendencyText(a.tendency), ...a.tendency.flatMap((t) => t.instances.map((i) => i.where))) },
    };
  }

  // Returns { prompt, cachePrefix }: the game log (stable, cacheable) first, then this move's part.
  reactionPrompt(a) {
    const r = this.rec;
    const log = P.gameLogBlocks(r, a.ply - 1);
    const turn = [
      '## NOW',
      `Your opponent just played ${a.label}.`,
      P.recentOpeners(r),
      `Significance of this moment: ${a.significance.level} (${a.significance.why.join(', ') || 'routine'}). Length budget: ${P.reactionLength(a.significance.level)}.`,
      '## VERIFIED FACTS ABOUT THEIR MOVE',
      P.humanMoveBlock(a),
      '## FACTS (computed from the board after their move)',
      this.facts(),
      '## YOUR PREDICTION RECORD',
      P.predictionText([...r.decisions].reverse().find((d) => d.ply === a.ply - 1)?.intent, a.prediction),
      '## RECORDED TENDENCIES (previous games / earlier this game)',
      P.tendencyText(a.tendency),
      '## CALLBACKS (the only earlier-game facts you may cite)',
      callbacksText(this.callbacks(this.liveOpts(a))),
      this.callbackVoice(a.ply),
    ].filter(Boolean).join('\n');
    return { prompt: log.join('') + turn, cachePrefix: log };
  }

  // ---------------- AI move ----------------
  // The deliberation system prompt: the static persona + task, then the opponent profile from earlier games, which
  // cannot change while this game is played. Both are cached by the provider (read at a fraction of the input
  // price every turn after the first); evidence from this game arrives in each turn's message.
  // Standing instructions that do not change from move to move (the strength note, how to fill the record) are here
  // too, not in each turn's message, so they are read from the cache instead of processed again before chosen_move.
  deliberationSystem() {
    const prior = profileSummaryText(buildProfile(this.rec.id), this.rec.id);
    const strength = strengthOf(this.rec.strength || 'engine');
    return `${SYSTEM.deliberate}
Even when the reaction was silent you may say something short if your own move is notable. Objective ids: reuse existing ids exactly; use "new" for a new objective.${strength.engine ? '' : `
STRENGTH: you are playing at "${strength.name}" strength: the candidate moves are the moves you saw at the board that turn. A stronger move may exist that you did not spot, so never call your move the best move, the engine move or the only move.`}

## OPPONENT PROFILE FROM YOUR EARLIER GAMES (recorded evidence, fixed for this game; this game's evidence arrives with each move)
${prior}

## CALLBACKS (the only earlier-game facts you may cite; counts are before this game, so add this game's instances)
${callbacksText(this.callbacks({ ply: 0 }))}`;
  }

  buildCandidates(fen, lines) {
    // The engine can report the same first move twice (two multipv lines); keep the first, higher-ranked one.
    const firsts = new Set();
    const out = lines.filter((l) => l.pv?.length && !firsts.has(l.pv[0]) && firsts.add(l.pv[0])).map((l) => {
      const sans = uciLineToSan(fen, l.pv, 10);
      const san = sans[0];
      const desc = describeLine(fen, sans, 8);
      const info = analyzeMove(fen, san);
      const c = new Chess(fen); c.move(san);
      return { san, uci: l.pv[0], cp: scoreCp(l.score), mate: l.score.mate, depth: l.depth, sans, line: desc.text, notes: desc.notes,
        materialSwing: desc.materialSwing, facts: info.facts, tags: info.tags, replies: c.moves(), expectedReply: sans[1] || null };
    });
    // Games saved before strength levels existed keep the original full-strength behaviour.
    applyStrength(out, this.rec.strength || 'engine');
    // What each playable move changes on the board, so the commentary can speak about the position after it.
    const fb = computeFeatures(fen);
    for (const c of out) if (c.playable) { const x = new Chess(fen); x.move(c.san); c.after = diffFeatures(fb, computeFeatures(x.fen()), this.rec.aiColor); }
    return out;
  }

  async aiTurn(emit, { humanAnalysis = null, main = null, t0 = Date.now(), reactionP = null, prepared = null } = {}) {
    const r = this.rec;
    const fen = this.fen;
    const lat = {};
    emit({ type: 'thinking', stage: 'engine' });
    if (!main) main = await engines.main.analyze(fen, { multipv: CAND_MULTIPV, movetime: getSettings().engineMs });
    if (this.abort.signal.aborted) return null;
    const cands = this.buildCandidates(fen, main.lines);
    if (!cands.length) return null;
    const best = cands[0];
    const strength = strengthOf(r.strength || 'engine');
    const seen = cands.filter((c) => !c.unseen);
    const playable = cands.filter((c) => c.playable);
    // One playable candidate means the engine has already decided the move: it goes on the board now, and the
    // LLM only writes the plan, the commentary and the record around it.
    const decided = playable.length === 1 ? playable[0] : null;

    // A grandmaster resigns lost positions.
    const prevAi = [...r.decisions].reverse()[0];
    if (best.cp <= -900 && (prevAi?.evalCp ?? 0) <= -900 && r.moves.length > 20) return this.aiResign(emit);

    const tp = Date.now();
    const feats = computeFeatures(fen);
    const facts = this.facts({ strategic: true });
    const profile = buildProfile();
    const lastIntent = prevAi?.intent || null;
    const sig = humanAnalysis?.significance || { level: r.moves.length === 0 ? 'brief' : 'normal', why: ['your move'] };
    // The game log is the stable, cacheable part; their last move (if any) and everything about this turn follow it.
    const log = P.gameLogBlocks(r, humanAnalysis ? r.moves.length - 1 : r.moves.length);
    const prompt = log.join('') + [
      '## NOW',
      `You are to move (move ${new Chess(fen).moveNumber()}). Phase: ${feats.phase}.`,
      P.recentOpeners(r),
      `Commentary significance for this move: ${sig.level} (${(sig.why || []).join(', ') || 'routine'}). Length: ${P.lengthGuide(sig.level)}.`,
      humanAnalysis && sig.level !== 'silent'
        ? 'A separate spoken reaction to their move is being delivered right now. Your commentary is only about your own move and plan.'
        : humanAnalysis ? 'No reaction to their move was spoken (routine move); your commentary may acknowledge it in a few words.' : null,
      `Lessons already taught this game: ${r.decisions.filter((x) => x.lesson?.teach).map((x) => `"${x.lesson.concept}" (${x.label})`).join('; ') || 'none'}.`,
      humanAnalysis ? `## THEIR LAST MOVE: ${humanAnalysis.label}` : '## OPENING MOVE',
      P.humanMoveBlock(humanAnalysis),
      '## YOUR RECORDED INTENT FROM YOUR PREVIOUS TURN',
      P.predictionText(lastIntent, humanAnalysis?.prediction),
      '## YOUR OBJECTIVES (your own records; ids are stable)',
      P.objectivesText(r, { recentMoves: 4 }),
      '## FACTS (computed from the board, before your move)',
      facts,
      `## CANDIDATE MOVES (engine-verified, depth ${main.depth}; eval from YOUR side)`,
      P.candidatesText(seen),
      decided ? `Only one candidate is playable this turn, so your move is ${decided.san}: it is already on the board. chosen_move must be ${decided.san}.` : null,
      // no section when nothing matched: "No match" told the deliberation nothing it needs
      humanAnalysis?.tendency?.length ? `## TENDENCY MATCH FOR THEIR LAST MOVE (earlier games and this one)\n${P.tendencyText(humanAnalysis.tendency)}` : null,
      sig.level !== 'silent' ? this.callbackVoice() : null,
    ].filter(Boolean).join('\n');

    emit({ type: 'thinking', stage: 'llm' });
    const tl = Date.now();
    lat.llmStartMs = tl - t0;
    lat.promptMs = tl - tp;
    const fenBefore = fen;
    const issues = [];
    let out = null, err = null, early = null, m = null, decision = null, read = null;
    // speech order: the reaction to their move first, then the commentary on mine
    let reactionDone = !reactionP;
    const reactionGate = (reactionP || Promise.resolve()).then(() => { reactionDone = true; });

    // The move is revealed as soon as the streamed decision names a playable candidate.
    const playMove = (pick, how) => {
      const mv = this.chess.move(pick.san);
      m = this.pushMove(mv, 'ai', fenBefore);
      lat.aiMoveMs = Date.now() - t0;
      lat.moveRevealedBy = how;
      emit({ type: 'move', by: 'ai', san: m.san, uci: m.uci, label: m.label, ply: m.ply, fen: this.fen, ms: lat.aiMoveMs, intentPending: true });
      // The engine half of the player's Read starts now, alongside the rest of the LLM stream (issue #16).
      read = this.startRead(m, pick, emit, () => decision, lat, t0);
    };

    // Persist the decision record (objectives + predictions). With streaming this happens as soon as the
    // JSON reaches the lesson field, i.e. before the commentary is finished and before any reply is accepted.
    const recordDecision = (dd, chosen) => {
      const replyChess = new Chess(this.fen);
      const replies = replyChess.moves();
      const legalReplies = new Set(replies.map(norm));
      const cleanPred = (arr, kind) => (arr || []).filter((p) => {
        const ok = legalReplies.has(norm(p.move));
        if (!ok) issues.push(`dropped ${kind} prediction "${p.move}" (not a legal reply)`);
        return ok;
      }).map((p) => ({ move: replies.find((x) => norm(x) === norm(p.move)), why: p.why }));
      const predictions = dd?.predictions ? {
        likely: cleanPred(dd.predictions.likely, 'likely'), hope: cleanPred(dd.predictions.hope, 'hope'), worry: cleanPred(dd.predictions.worry, 'worry'),
        developing: dd.predictions.developing || [], invalidated_if: dd.predictions.invalidated_if || [],
      } : { likely: chosen.expectedReply ? [{ move: chosen.expectedReply, why: 'engine expectation' }] : [], hope: [], worry: [], developing: [], invalidated_if: [] };
      if (dd) this.updateObjectives(dd.objectives || [], m);
      const intent = {
        recordedAt: now(), ply: m.ply, label: m.label, fenAfter: this.fen,
        objectives: r.objectives.filter((o) => o.status === 'active').map((o) => ({ id: o.id, text: o.text })),
        predictions, engineExpectedReply: chosen.expectedReply,
      };
      decision = {
        ply: m.ply, at: now(), label: m.label, san: m.san, fenBefore, evalCp: chosen.cp, evalMate: chosen.mate ?? null, engineDepth: main.depth,
        engineBest: best.san, deviatedFromEngine: chosen.san !== best.san, strength: strength.id,
        candidates: cands.map((c) => ({ san: c.san, cp: c.cp, mate: c.mate ?? null, playable: c.playable, unseen: !!c.unseen, why: c.why, line: c.line, notes: c.notes, facts: c.facts,
          llm: dd?.candidates?.find((x) => norm(x.move) === norm(c.san)) || null })),
        llmCandidatesOutsideList: (dd?.candidates || []).filter((x) => !cands.some((c) => norm(c.san) === norm(x.move))).map((x) => x.move),
        assessment: dd?.assessment || null, keyCharacteristics: dd?.key_characteristics || [], rationale: dd?.rationale || '(engine fallback)',
        lesson: null, commentary: '', intent, issues, verification: [], featureSummary: facts.split('\n').map((l) => l.replace(/^- /, '')),
        llmMeta: null, error: null, complete: false,
        ...(read?.threat ? { threat: read.threat } : {}),
      };
      r.decisions.push(decision);
      r.evals.push({ ply: m.ply, cpWhite: r.aiColor === 'w' ? chosen.cp : -chosen.cp, cpHuman: -chosen.cp });
      this.save();
      lat.intentMs = Date.now() - t0;
      emit({ type: 'decision', decision });
      // The engine audits "worried about" / "hoped for" before the student's reply is graded against them.
      const rec = decision;
      // The engine's look at the player's replies was started with the move; the audit reuses it.
      this.predCheck = (read?.fearTopP || Promise.resolve(null)).then((top) => this.checkPredictions(rec, top)).then((changed) => {
        if (!changed) return;
        this.save();
        emit({ type: 'decision', decision: rec });
      }).catch((e) => console.warn('[prediction check]', e.message));
    };

    // Streamed commentary: each sentence is fact-checked before it is spoken.
    const past = pastWith(this.callbacks(humanAnalysis ? this.liveOpts(humanAnalysis) : {}), earlierPlayed(r.id), profileSummaryText(profile, r.id), humanAnalysis ? P.tendencyText(humanAnalysis.tendency) : '');
    const verifyCtx = () => ({ fens: [fenBefore, this.fen], lines: cands.map((c) => c.sans).concat([humanAnalysis?.aiReply?.sans || []]), history: buildHistory(r), past, voss: r.aiColor,
      engine: { positions: [enginePosFromCands(fenBefore, cands, m?.san), enginePosFromHuman(humanAnalysis)].filter(Boolean),
        evalVoss: m ? cands.find((c) => norm(c.san) === norm(m.san))?.cp ?? null : null, subject: m?.san || null, subjectOwner: 'my' } });
    const talk = { id: `t_${uid()}`, raw: '', buf: '', queue: [], spoken: [], removed: [], checks: [], unchecked: [], started: false, max: sig.level === 'silent' ? 1 : 12 };
    const sayQueued = () => {
      if (!reactionDone || !m) return;
      while (talk.queue.length) {
        const text = talk.queue.shift();
        if (!talk.started) { talk.started = true; lat.commentaryFirstMs = Date.now() - t0; emit({ type: 'speech_start', id: talk.id, kind: 'move', ply: m.ply }); }
        emit({ type: 'speech_part', id: talk.id, kind: 'move', ply: m.ply, text });
      }
    };
    reactionGate.then(sayQueued);
    const verifyCommentary = sentenceVerifier();
    const feedCommentary = (text, final) => {
      if (text.length > talk.raw.length && text.startsWith(talk.raw)) { talk.buf += text.slice(talk.raw.length); talk.raw = text; }
      const { ready, rest } = takeSentences(talk.buf, final);
      talk.buf = rest;
      for (const raw of ready) {
        if (talk.spoken.length >= talk.max) break;
        // notes on the writing itself are never spoken (issue #89)
        const { text: draft, meta: selfNote } = selfTalk(raw);
        if (selfNote || !draft) continue;
        const ctx = withResults(verifyCtx());
        const v = verifyCommentary(phraseStreak(draft, ctx), ctx), sentence = v.sentence;
        if (!recordSentence(talk, sentence, talk.spoken.length, v)) continue;
        talk.spoken.push(sentence);
        talk.queue.push(sentence);
      }
      sayQueued();
    };

    const onPartial = (acc) => {
      if (!early && !m) {
        const mm = acc.match(/"chosen_move"\s*:\s*"([^"]+)"/);
        if (mm) {
          const pick = cands.find((c) => norm(c.san) === norm(mm[1]));
          if (pick?.playable) { early = pick; playMove(pick, 'stream'); } else early = 'invalid';
        }
      }
      if (!m || early === 'invalid') return;
      if (!decision) {
        const k = recordCut(acc);
        if (k < 0) return;
        let dd = null;
        try { dd = JSON.parse(acc.slice(0, k).replace(/,\s*$/, '') + '}'); } catch {
          // "predictions" left unclosed before "commentary": close it (see closeBeforeTopKeys)
          try { dd = JSON.parse(closeBeforeTopKeys(`${acc.slice(0, k)}${acc.slice(k).match(/^"\w+"/)[0]}:null}`)); } catch { return; }
        }
        if (!validRecordPrefix(dd)) return; // e.g. a malformed first attempt: wait for the final record
        recordDecision(dd, early);
      }
      const c = partialJsonString(acc, 'commentary');
      if (c) feedCommentary(c.text, false);
    };
    if (decided) { early = decided; playMove(decided, 'engine'); }
    try {
      out = await deps.llmJson('deep', { system: this.deliberationSystem(), prompt, cachePrefix: log, schema: DELIBERATION_SCHEMA, maxTokens: 8000, kind: 'deliberation' }, { signal: this.abort.signal, onPartial, prepared });
    } catch (e) { err = e.message; out = e.meta ? { data: null, meta: e.meta } : null; }
    if (this.abort.signal.aborted) return null;
    lat.deliberationMs = Date.now() - tl;
    if (out?.meta) Object.assign(lat, { deliberationTtftMs: out.meta.ttftMs, deliberationOutTokens: out.meta.outputTokens });

    // ---- validate the decision against verified facts ----
    const d = out?.data || null;
    // Fallback: the first move Voss saw this turn (the engine's #1 at Engine strength).
    const fallback = cands.find((c) => c.playable) || best;
    let chosen = fallback;
    if (d) {
      const pick = cands.find((c) => norm(c.san) === norm(d.chosen_move));
      if (!pick) issues.push(`chosen move "${d.chosen_move}" is not an engine-verified candidate; ${fallback.san} used`);
      else if (!pick.playable) issues.push(`chosen move ${pick.san} is outside the playable tolerance (${pick.why}); ${fallback.san} used`);
      else chosen = pick;
    } else if (decision) issues.push(`the record broke after its plan was saved (${err}); the move, plan and streamed commentary stand, the explanation fields are missing`);
    else issues.push(`LLM unavailable (${err}); ${fallback.san} played with the engine's expected reply as the plan`);
    if (m && early && early !== 'invalid') {
      if (chosen !== early) issues.push(lat.moveRevealedBy === 'engine'
        ? `${early.san} was the only playable candidate and was played at once; the record named ${d?.chosen_move}`
        : `move ${early.san} was revealed from the streamed decision; final record differs`);
      chosen = early;
    } else if (!m) playMove(chosen, d ? 'final' : 'fallback');
    if (!decision) { recordDecision(d, chosen); lat.recordedBy = 'final'; } else lat.recordedBy = 'stream';

    // finish the commentary (the whole text when the provider did not stream)
    const full = (d?.commentary || '').trim();
    feedCommentary(full.startsWith(talk.raw) ? full : talk.raw, true);
    await reactionGate;
    sayQueued();
    const commentary = talk.spoken.join(' ');
    if (talk.removed.length) issues.push(`withheld ${talk.removed.length} commentary sentence(s) with unverifiable claims: ${talk.removed.map((x) => x.bad.join(',')).join('; ')}`);
    if (lat.recordedBy === 'stream' && d) {
      // The explanation is written after the plan was saved; fill it in. The move, objectives and predictions stay
      // exactly as recorded before the player could reply.
      Object.assign(decision, { assessment: d.assessment || decision.assessment, keyCharacteristics: d.key_characteristics || decision.keyCharacteristics,
        rationale: decision.rationale === '(engine fallback)' ? d.rationale || decision.rationale : decision.rationale,
        llmCandidatesOutsideList: (d.candidates || []).filter((x) => !cands.some((c) => norm(c.san) === norm(x.move))).map((x) => x.move) });
      for (const c of decision.candidates) c.llm ||= (d.candidates || []).find((x) => norm(x.move) === norm(c.san)) || null;
    }
    Object.assign(decision, { lesson: d?.lesson || null, commentary, verification: talk.checks, llmMeta: out?.meta || null, error: err, complete: true });
    if (talk.started) {
      const verification = { checks: talk.checks, removed: talk.removed, unchecked: talk.unchecked };
      this.addTranscript({ id: talk.id, speaker: 'ai', kind: 'move', ply: m.ply, text: commentary, verification, meta: out?.meta });
      emit({ type: 'speech_end', id: talk.id, kind: 'move', ply: m.ply, text: commentary, verification, meta: out?.meta });
    } else if (talk.removed.length) {
      // all of it withheld: keep the record (empty text) so the withheld count survives a reload
      const verification = { checks: talk.checks, removed: talk.removed, unchecked: talk.unchecked };
      this.addTranscript({ id: talk.id, speaker: 'ai', kind: 'move', ply: m.ply, text: '', withheld: true, verification, meta: out?.meta });
      emit({ type: 'speech_end', id: talk.id, kind: 'move', ply: m.ply, text: '', verification, meta: out?.meta });
    }
    await this.predCheck;
    if (decision.lesson?.teach) {
      const { concept, takeaway, category } = decision.lesson;
      const entry = { id: `t_${uid()}`, at: now(), speaker: 'system', kind: 'lesson', ply: m.ply, text: `${concept}: ${takeaway}`, category };
      r.transcript.push(checkedLesson(entry, r, listGames(), decision.lesson));
    }
    this.save();
    emit({ type: 'decision', decision });

    if (this.chess.isGameOver()) { await this.finishGame(emit); return { lat }; }
    // The threat probe started with the move. Finish it before the stream ends: the live coaching card and the
    // safety check need it (and stateless: the record goes back to the browser when this request ends).
    await read?.threatP;
    this.startPonder();
    return { lat };
  }

  // The engine-only part of the player's Read, started the moment Voss's move is on the board (not after his
  // commentary): what he threatens (a null-move probe) and what he fears (the player's strongest reply).
  // Both are emitted as they resolve, independent of the LLM. His plan still needs the LLM's objectives and is
  // shown when the decision record arrives; the engine-audited worry then replaces the engine's own fear.
  startRead(m, pick, emit, getDecision, lat = {}, t0 = Date.now()) {
    const r = this.rec;
    const fen = this.fen;
    if (this.chess.isGameOver()) return null;
    const read = { threat: null, fear: null };
    const current = () => !this.abort.signal.aborted && r.moves.length === m.ply;
    const nf = B.nullMoveFen(fen);
    const record = (threat) => {
      r.aiThreats.push(threat);
      read.threat = threat;
      const d = getDecision();
      if (d) d.threat = threat;
      this.save();
      lat.threatMs = Date.now() - t0;
      emit({ type: 'threat', ply: m.ply, threat });
      return threat;
    };
    // In check there is no free move to probe; the check itself is what he threatens.
    read.threatP = !nf ? Promise.resolve(describeCheck(fen, m)).then((t) => (t && current() ? record(t) : null)) : probeThreat({ fen, baseCp: pick.cp, top: () => read.topP }).then((t) => {
      if (!t || !current()) return null;
      return record({ ply: m.ply, ...t });
    }).catch((e) => { console.warn('[threat probe]', e.message); return null; });
    // Locally the main engine is idle while the LLM writes, so the two probes run side by side. Serverless has one
    // vCPU, so both queue on the helper.
    const eng = STATELESS ? engines.helper : engines.main;
    read.topP = eng.analyze(fen, { multipv: 3, movetime: STATELESS ? 250 : 400 }).catch(() => null);
    read.fearTopP = read.topP.then((top) => (current() ? fearSearch(fen, top, eng) : top));
    read.fearTopP.then((top) => {
      if (!top?.lines?.length || !current()) return;
      read.fear = strongestReply(fen, top);
      lat.fearMs = Date.now() - t0;
      emit({ type: 'fear', ply: m.ply, fear: read.fear });
    });
    return read;
  }

  // The LLM names the reply it is "worried about" and the one it "hopes for", but only the engine knows whether
  // they are good. A worried-about move must be one of the student's strongest replies; a hoped-for move must be
  // a real mistake. Anything that fails is dropped (and logged), and an empty worry list falls back to the
  // engine's strongest reply, so the inspector never tells the student to fear a bad move.
  async checkPredictions(decision, pre = null) {
    const intent = decision.intent;
    const fen = intent.fenAfter;
    const p = intent.predictions;
    if (new Chess(fen).isGameOver()) return false;
    const top = pre?.fen === fen && pre.lines?.length ? pre : await engines.helper.analyze(fen, { multipv: 3, movetime: STATELESS ? 250 : 400 });
    if (!bestLine(top)) return false;
    const toUci = (san) => { try { const m = new Chess(fen).move(san); return m.from + m.to + (m.promotion || ''); } catch { return null; } };
    const evals = new Map(top.lines.map((l) => [l.pv[0], { cp: scoreCp(l.score), pv: l.pv }]));
    const named = [...p.worry, ...p.hope].map((x) => toUci(x.move)).filter(Boolean);
    const missing = [...new Set(named.filter((u) => !evals.has(u)))];
    if (missing.length) {
      const more = await engines.helper.analyze(fen, { multipv: missing.length, movetime: STATELESS ? 200 : 300, searchmoves: missing });
      for (const l of more?.lines || []) if (!evals.has(l.pv[0])) evals.set(l.pv[0], { cp: scoreCp(l.score), pv: l.pv });
    }
    const bestUci = bestLine(top).pv[0];
    const bestCp = scoreCp(bestLine(top).score);
    const line = (pv) => formatLine(fen, uciLineToSan(fen, pv, 4));
    const judge = (x) => {
      const e = evals.get(toUci(x.move));
      if (!e) return null;
      const loss = Math.max(0, bestCp - e.cp);
      return { cp: e.cp, loss, wcLoss: +(winChances(bestCp) - winChances(e.cp)).toFixed(3), best: toUci(x.move) === bestUci, line: line(e.pv) };
    };
    // When Voss mates whatever the player does, every reply has a win-chance loss of 0, so only the longest defence
    // (or one as long) counts as a move he fears.
    const strong = (j) => j && (j.best || (playerMated(top) ? j.loss <= 0 : j.loss <= 40 || j.wcLoss <= 0.03));
    const mistake = (j) => j && j.loss >= 70 && j.wcLoss >= 0.05;
    const rejected = [];
    const keep = (arr, kind, ok) => arr.filter((x) => {
      const j = judge(x);
      x.engine = j;
      if (!j || ok(j)) return true;
      rejected.push({ kind, move: x.move, why: x.why, loss: j.loss, line: j.line });
      decision.issues.push(kind === 'worry'
        ? `dropped worried-about ${x.move}: engine rates it ${(j.loss / 100).toFixed(2)} pawns worse than the best reply`
        : `dropped hoped-for ${x.move}: engine says it is not a mistake (only ${(j.loss / 100).toFixed(2)} pawns worse than the best reply)`);
      return false;
    });
    p.worry = keep(p.worry, 'worry', strong);
    p.hope = keep(p.hope, 'hope', mistake);
    if (!p.worry.length) {
      const fear = strongestReply(fen, top);
      if (fear) p.worry.push(fear);
    }
    intent.predictionCheck = { depth: top.depth, bestUci, bestCp, rejected };
    return true;
  }

  updateObjectives(list, m) {
    const r = this.rec;
    for (const o of list) {
      const ex = r.objectives.find((x) => x.id === o.id);
      if (!ex || o.status === 'new') {
        if (o.status === 'abandoned' || o.status === 'achieved' || !o.text?.trim()) continue;
        if (r.objectives.filter((x) => x.status === 'active').length >= 3) continue;
        r.objectiveCounter += 1;
        r.objectives.push({ id: `O${r.objectiveCounter}`, text: o.text, createdPly: m.ply, createdLabel: m.label, status: 'active',
          history: [{ ply: m.ply, label: m.label, status: 'new', note: o.note }], linkedMoves: o.served_by_this_move ? [m.label] : [] });
        continue;
      }
      if (ex.status !== 'active') continue;
      ex.history.push({ ply: m.ply, label: m.label, status: o.status, note: o.note });
      if (o.status === 'adjusted' && o.text) ex.text = o.text;
      if (o.served_by_this_move && !ex.linkedMoves.includes(m.label)) ex.linkedMoves.push(m.label);
      if (o.status === 'achieved' || o.status === 'abandoned') { ex.status = o.status; ex.closedLabel = m.label; }
    }
  }

  async aiResign(emit) {
    const r = this.rec;
    r.status = 'over'; r.termination = 'resignation (AI)'; r.result = r.aiColor === 'w' ? '0-1' : '1-0';
    this.save();
    emit({ type: 'game_over', result: r.result, termination: r.termination, winner: r.humanColor });
    const good = r.humanMoves.filter((h) => ['great', 'brilliant', 'best'].includes(h.classification) && h.tags.some((t) => t.polarity > 0)).slice(-3);
    await this.speak({ kind: 'resign', system: SYSTEM.resign, ply: r.moves.length, emit,
      prompt: `${P.trashLine(r.trash)}\nMoves: ${P.movesText(r)}\nTheir best moments (records): ${good.map((h) => `${h.label} (${h.tags.map((t) => t.detail).join('; ')})`).join(' | ') || 'they outplayed you steadily'}\n## FACTS (computed from the board)\n${this.facts()}`,
      // the last evaluation, so "a dead-level position" is checked against the engine, not only the material (#84)
      verifyCtx: { fens: bothSides(this.fen), lines: [], history: buildHistory(r), voss: r.aiColor,
        past: endPast(r, () => listGames().filter(g => g.id !== r.id)), engine: reviewEngine(r) } });
    await this.review(emit);
    return null;
  }

  // ---------------- end of game ----------------
  resign(emit) { return this.exclusive(() => this.playResign(emit)); }

  async playResign(emit) {
    if (this.rec.status !== 'active') throw new Error('Game is already over.');
    this.ponder?.promise.stop(); this.ponder = null;
    const r = this.rec;
    r.status = 'over'; r.termination = 'resignation'; r.result = r.humanColor === 'w' ? '0-1' : '1-0';
    await this.finishGame(emit, true);
  }

  async finishGame(emit, resigned = false) {
    const r = this.rec;
    const c = this.chess;
    if (!resigned) {
      r.status = 'over';
      if (c.isCheckmate()) { r.result = c.turn() === 'w' ? '0-1' : '1-0'; r.termination = 'checkmate'; }
      else if (c.isStalemate()) { r.result = '1/2-1/2'; r.termination = 'stalemate'; }
      else if (c.isThreefoldRepetition()) { r.result = '1/2-1/2'; r.termination = 'threefold repetition'; }
      else if (c.isInsufficientMaterial()) { r.result = '1/2-1/2'; r.termination = 'insufficient material'; }
      else if (c.isDraw()) { r.result = '1/2-1/2'; r.termination = '50-move rule'; }
    }
    this.ponder?.promise.stop(); this.ponder = null;
    // conversion evidence (game level)
    const hm = r.humanMoves;
    const humanWon = (r.result === '1-0' && r.humanColor === 'w') || (r.result === '0-1' && r.humanColor === 'b');
    let peak = null;
    for (const h of hm) if (!peak || h.playedCpHuman > peak.playedCpHuman) peak = h;
    if (peak && peak.playedCpHuman >= 300) {
      if (humanWon) r.gameTags.push({ ...pickMove(peak), tag: 'converted_advantage', detail: `Reached ${(peak.playedCpHuman / 100).toFixed(1)} after ${peak.label} and converted the win` });
      else {
        const after = hm.filter((h) => h.ply > peak.ply).sort((a, b) => b.cpLoss - a.cpLoss)[0] || peak;
        r.gameTags.push({ ...pickMove(after), tag: 'conversion_failure', detail: `Was winning (${(peak.playedCpHuman / 100).toFixed(1)} after ${peak.label}) but did not win; biggest slip ${after.label}` });
      }
    }
    this.save();
    emit({ type: 'game_over', result: r.result, termination: r.termination, winner: r.result === '1/2-1/2' ? null : humanWon ? r.humanColor : r.aiColor });
    await this.speak({ kind: 'gameover', system: SYSTEM.gameover, ply: r.moves.length, emit,
      prompt: `${P.trashLine(r.trash)}\nYou played ${P.C[r.aiColor]}. Result: ${r.result} by ${r.termination}${resigned ? ' (your opponent resigned)' : ''}. ${humanWon ? 'You LOST.' : r.result === '1/2-1/2' ? 'Draw.' : 'You WON.'}\nMoves: ${P.movesText(r)}\n## FACTS (computed from the final position)\n${this.facts()}`,
      // the last evaluation, so "a dead-level position" is checked against the engine, not only the material (#84)
      verifyCtx: { fens: bothSides(this.fen), lines: [], history: buildHistory(r), voss: r.aiColor,
        past: endPast(r, () => listGames().filter(g => g.id !== r.id)), engine: reviewEngine(r) } });
    await this.review(emit);
  }

  async review(emit) {
    const r = this.rec;
    emit({ type: 'thinking', stage: 'review' });
    const hm = r.humanMoves;
    const worst = [...hm].sort((a, b) => b.cpLoss - a.cpLoss).slice(0, 4).filter((h) => h.cpLoss >= 50);
    const bestOnes = hm.filter((h) => h.tags.some((t) => t.polarity > 0)).slice(0, 5);
    // Tags state what you actually replied (issue #38); "Best" only for the engine's top choice (final grade).
    const fmt = (h) => `ply ${h.ply} ${h.label}: ${h.isBest ? 'Best (the engine\'s top choice)' : `${h.classification === 'best' ? 'Close to best' : CLASS_LABEL[h.classification]}, cp loss ${h.cpLoss}, engine preferred ${h.bestSan} (${h.bestLine})`}. Tags: ${h.tags.map((t) => `${t.label} — ${outcomeDetail(t, h, r.moves)}`).join(' | ') || 'none'}`;
    const lessons = r.decisions.filter((d) => d.lesson?.teach).map((d) => `ply ${d.ply}: ${d.lesson.concept} — ${d.lesson.takeaway}`);
    // by move label, not ply number: "ply 12" was read as "move twelve" (Arbiter, c64b42f)
    const labelOf = (ply) => r.moves.find((m) => m.ply === ply)?.label || `ply ${ply}`;
    const evals = r.evals.filter((_, i) => i % 4 === 3 || i === r.evals.length - 1).map((e) => `after ${labelOf(e.ply)}: ${P.pawns(e.cpWhite)}`).join(', ');
    const profile = buildProfile();
    const prompt = [
      `You played ${P.C[r.aiColor]}. Result: ${r.result} (${r.termination}). ${P.trashLine(r.trash)}`,
      `Moves: ${P.movesText(r, 200)}`,
      `Evaluation trajectory (White's view; + is good for White): ${evals || 'n/a'}`,
      '## FACTS (computed from the final position)', this.facts(),
      'Rules for what you say: a piece was won only if a capture in the moves above took it; "en prise" means it could have been taken, not that it was. Say "best move" only of a move marked Best.',
      '## THEIR MOST COSTLY MOVES', worst.map(fmt).join('\n') || 'none above 50 cp',
      '## THEIR BEST MOMENTS', bestOnes.map(fmt).join('\n') || 'none tagged',
      '## GAME-LEVEL EVIDENCE', r.gameTags.map((t) => `${t.tag}: ${t.detail}`).join('\n') || 'none',
      '## LESSONS YOU TAUGHT DURING THE GAME', lessons.join('\n') || 'none',
      '## PLAYER HISTORY ACROSS GAMES', profileSummaryText(profile, r.id),
      '## CALLBACKS (the only earlier-game facts you may cite; counts include this game)', callbacksText(this.callbacks()),
      this.callbackVoice(),
      `Valid ply numbers: 1-${r.moves.length}. Their moves are on plies: ${hm.map((h) => h.ply).join(', ')}.`,
    ].join('\n');
    let out, err;
    const ask = (p) => deps.llmJson('deep', { system: SYSTEM.review, prompt: p, schema: REVIEW_SCHEMA, maxTokens: 6000, kind: 'review' }, { signal: this.abort.signal });
    try { out = await ask(prompt); } catch (e) { err = e.message; }
    // #79: a reply that did not fit the schema ("$.improvements[0].plies missing") gets one retry that names the errors
    if (!out && !this.abort.signal.aborted && /does not match the schema|did not return JSON/i.test(err || '')) {
      const again = `${prompt}\n\nYour last reply did not fit the required JSON (${err}). Reply again with every required field: each strengths and improvements item needs "plies", an array of ply numbers (empty if none).`;
      try { out = await ask(again); err = null; } catch (e) { err = e.message; }
    }
    if (this.abort.signal.aborted) return;
    // still none: a short review from the engine's grades of the moves rather than no review at all
    if (!out) { r.review = engineReview(r, err); this.save(); emit({ type: 'review', review: r.review }); return; }
    const valid = new Set(r.moves.map((m) => m.ply));
    const byPly = Object.fromEntries(r.moves.map((m) => [m.ply, m]));
    const fix = (plies) => (plies || []).filter((p) => valid.has(p)).map((p) => ({ ply: p, label: byPly[p].label, fenBefore: byPly[p].fenBefore }));
    const v = structuredClone(out.data);
    const review = {
      headline: v.headline, summary: v.summary, spoken: v.spoken,
      keyMoments: (v.key_moments || []).filter((k) => valid.has(k.ply)).map((k) => ({ ...k, label: byPly[k.ply].label })),
      strengths: (v.strengths || []).map((s) => ({ text: s.text, refs: fix(s.plies) })),
      improvements: (v.improvements || []).map((s) => ({ focus: s.focus, why: s.why, habit: s.habit_or_drill, refs: fix(s.plies) })),
      droppedRefs: [...(v.key_moments || []).map((k) => k.ply), ...(v.strengths || []).flatMap((s) => s.plies), ...(v.improvements || []).flatMap((s) => s.plies)].filter((p) => !valid.has(p)),
      meta: out.meta, at: now(),
    };
    const ctx = withResults({ review: true, fens: [this.fen], lines: [], history: buildHistory(r), past: pastWith(this.callbacks(), earlierPlayed(r.id), profileSummaryText(profile, r.id)), voss: r.aiColor, engine: reviewEngine(r) });
    checkReview(review, ctx);
    const sc = review.spoken ? scrubText(review.spoken, ctx) : null;
    if (sc) review.spoken = sc.text;
    r.review = review;
    this.save();
    emit({ type: 'review', review });
    if (sc) {
      this.emitLine({ kind: 'review', text: sc.text, ply: r.moves.length, emit, verification: { checks: sc.checks, removed: sc.removed, unchecked: sc.unchecked } });
      this.save(); // the spoken review is part of the transcript (it was lost after a resignation; Arbiter, c64b42f)
    }
  }

  // ---------------- questions ----------------
  async ask(question, emit) {
    const r = this.rec;
    const q = String(question || '').slice(0, 600).trim();
    if (!q) throw new Error('Empty question');
    const qe = this.addTranscript({ speaker: 'human', kind: 'question', ply: r.moves.length, text: q });
    emit({ type: 'question', entry: qe });
    const lastDec = r.decisions.at(-1);
    const positions = [{ fen: this.fen, label: `current position (${this.turnIsHuman ? 'your opponent' : 'you'} to move)` }];
    if (lastDec) positions.push({ fen: lastDec.fenBefore, label: `the position before your move ${lastDec.label} (you to move)`, played: lastDec });
    // engine-verify any move mentioned in the question
    const tokens = [...new Set(extractSanTokens(q).map((t) => norm(t.token)))].slice(0, 4);
    const checks = [];
    for (const pos of positions) {
      const c = new Chess(pos.fen);
      for (const tok of tokens) {
        const mv = c.moves({ verbose: true }).find((x) => norm(x.san) === tok);
        if (!mv) continue;
        const res = await engines.helper.analyze(pos.fen, { multipv: 1, movetime: 500, searchmoves: [mv.from + mv.to + (mv.promotion || '')] });
        if (!res?.lines[0]) continue;
        const sans = uciLineToSan(pos.fen, res.lines[0].pv, 8);
        const moverIsAi = c.turn() === r.aiColor;
        const cp = scoreCp(res.lines[0].score) * (moverIsAi ? 1 : -1);
        const desc = describeLine(pos.fen, sans, 8);
        checks.push({ where: pos.label, move: mv.san, evalForYou: cp, line: desc.text, notes: desc.notes, sans,
          compare: pos.played ? `your actual move ${pos.played.san} was evaluated ${P.pawns(pos.played.evalCp)} for you` : null });
      }
    }
    const prompt = [
      `You play ${P.C[r.aiColor]}. ${P.trashLine(r.trash)}`,
      `Moves so far: ${P.movesText(r)}. ${r.status === 'over' ? `Game over: ${r.result} (${r.termination}).` : `${this.turnIsHuman ? 'Your opponent' : 'You'} to move.`}`,
      '## FACTS (computed from the current position)', this.facts({ strategic: true }),
      '## YOUR MOST RECENT DECISION RECORD',
      lastDec ? [
        `You played ${lastDec.label} (engine eval for you ${P.pawns(lastDec.evalCp)}; engine top choice ${lastDec.engineBest}).`,
        `Rationale: ${lastDec.rationale}`,
        `Candidates you weighed: ${lastDec.candidates.map((c) => `${c.san} ${P.pawns(c.cp)}${c.playable ? '' : ' (not playable)'}${c.llm ? ` — ${c.llm.strategic} / ${c.llm.tactical}` : ''}`).join(' | ')}`,
        `Predictions you recorded: likely ${lastDec.intent.predictions.likely.map((x) => x.move).join(', ') || '-'}; hoped ${lastDec.intent.predictions.hope.map((x) => x.move).join(', ') || '-'}; worried ${lastDec.intent.predictions.worry.map((x) => x.move).join(', ') || '-'}.`,
      ].join('\n') : 'No decisions yet.',
      '## YOUR OBJECTIVES', P.objectivesText(r),
      '## ENGINE VERIFICATION OF MOVES MENTIONED IN THE QUESTION',
      checks.length ? checks.map((c) => `- In ${c.where}: ${c.move} → ${P.evalWords(c.evalForYou)}; line ${c.line}${c.notes.length ? ` (${c.notes.join('; ')})` : ''}${c.compare ? `; ${c.compare}` : ''}`).join('\n') : '(no concrete moves mentioned, or none legal in the relevant positions)',
      '## THE QUESTION', `"${q}"`,
    ].join('\n');
    const lines = checks.map((c) => c.sans).concat(r.decisions.slice(-3).flatMap((d) => d.candidates.map((c) => (c.line || '').replace(/\d+\.(\.\.)?/g, '').split(/\s+/).filter(Boolean))));
    // A resignation can occur while the answer streams, without advancing
    // the ply. Save what the prompt and verifier knew at generation time.
    const resultKnown = r.status === 'over';
    const res = await this.speak({ kind: 'answer', system: SYSTEM.answer, prompt, ply: r.moves.length, emit,
      verifyCtx: { ...answerBoards(this.fen, r.moves.at(-1), lastDec), lines, history: buildHistory(r), past: pastWith(this.callbacks(), earlierPlayed(r.id), profileSummaryText(buildProfile(), r.id)), voss: r.aiColor,
        engine: { positions: [lastDec && enginePosFromCands(lastDec.fenBefore, lastDec.candidates, lastDec.san), enginePosFromHuman(r.humanMoves.at(-1))].filter(Boolean), evalVoss: null, subject: null } } });
    if (res?.entry) {
      res.entry.engineChecks = checks;
      res.entry.resultKnown = resultKnown;
    }
    this.save();
  }

  setTrash(level) {
    this.rec.trash = Math.max(0, Math.min(3, Number(level)));
    this.save();
  }
}

// Structural check of the streamed record before it is persisted early: the move and the whole plan
// (objectives + predictions) must be complete. The explanation fields may still be streaming.
const OBJ_STATUS = ['new', 'continue', 'achieved', 'adjusted', 'abandoned'];
export function validRecordPrefix(dd) {
  const preds = dd?.predictions;
  const list = (a) => Array.isArray(a) && a.every((x) => x && typeof x.move === 'string');
  return !!dd && Array.isArray(dd.objectives) && dd.objectives.every((o) => o && typeof o.id === 'string' && typeof o.text === 'string' && OBJ_STATUS.includes(o.status))
    && !!preds && list(preds.likely) && list(preds.hope) && list(preds.worry) && typeof dd.chosen_move === 'string';
}

// Where the streamed record's plan ends: the first top-level field after "predictions" (commentary in the current
// schema order; lesson in the old one). Returns -1 while the plan is still streaming.
const AFTER_PLAN = /"(commentary|lesson|assessment|key_characteristics|candidates)"\s*:/g;
export function recordCut(acc) {
  const p = acc.search(/"predictions"\s*:/);
  if (p < 0) return -1;
  AFTER_PLAN.lastIndex = p;
  const mm = AFTER_PLAN.exec(acc);
  return mm ? mm.index : -1;
}

// Decode the (possibly unfinished) JSON string value of `key` from a streamed JSON prefix.
function partialJsonString(acc, key) {
  const re = new RegExp(`"${key}"\\s*:\\s*"`);
  const mm = re.exec(acc);
  if (!mm) return null;
  let i = mm.index + mm[0].length, out = '';
  while (i < acc.length) {
    const ch = acc[i];
    if (ch === '\\') {
      if (i + 1 >= acc.length) break;
      const n = acc[i + 1];
      if (n === 'u') { if (i + 6 > acc.length) break; out += String.fromCharCode(parseInt(acc.slice(i + 2, i + 6), 16)); i += 6; continue; }
      out += { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }[n] ?? n;
      i += 2;
      continue;
    }
    if (ch === '"') return { text: out, done: true };
    out += ch;
    i++;
  }
  return { text: out, done: false };
}

function pickMove(h) { return { ply: h.ply, label: h.label, san: h.san, bestSan: h.bestSan, cpLoss: h.cpLoss, fenBefore: h.fenBefore, at: h.at }; }

export function publicAnalysis(a) {
  const { featuresAfter, ...rest } = a;
  return { ...rest, classLabel: CLASS_LABEL[a.classification], featuresAfter };
}

export { TAG_INFO };
