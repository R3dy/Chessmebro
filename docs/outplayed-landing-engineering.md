# OUTPLAYED customer page: what it promises and what has to be built

This is the working document for the customer page at `/vision/` (`public/vision/index.html` and `public/vision/app.js`). It is for the founder and engineering. It lives outside `public/`, so it is not served, and the page does not link to it.

The page shows OUTPLAYED as a mature product. For each experience it promises, this document lists the customer promise, where it appears on the page, what the repository already does, what the page simulates, and what must be engineered to make the promise true.

## How the page is built

- Static HTML, CSS and vanilla JS. No framework and no build step beyond the existing `npm run build`, which copies chess.js into `public/vendor/` (used for legal-move dots; the page falls back to its own move table without it).
- Every chess claim on the page comes from Stockfish 19, run through the repo's own `server/engine.js`. The demo position's full table (all 28 legal moves, each with Black's best reply and the eval) is embedded in `app.js` as `ALL`. The check scripts were run locally; their output is summarised in the appendix.
- Demo data is fixed and in-page. Nothing reads or writes a real account, game or report, and no API is called.
- Portraits: `img/voss-{calm,pleased,impressed,think}.jpg`. These were generated with ElevenLabs (gpt-image-2.5-sunburst) on the project owner's account: one base portrait, plus three expression edits of it. Voice: `audio/{watched,your-move,kicked,saw-it}.mp3`, generated with ElevenLabs TTS (eleven_v4, stock voice "Richard Hall"). Before using them commercially, confirm the ElevenLabs plan's commercial-use terms, and consider a custom or designed voice so Voss doesn't share a stock voice. If the files are missing, the page draws a stand-in portrait and shows captions without sound.

## 1. The match: a rival who is present and reacts

**Promise.** You play a person, not a panel. Voss has a face, a voice and moods. He reacts to the move you are about to make, tempts you when it's bad, and changes expression when you find the right idea.

**Where it appears.** The hero (portrait, "Hear him", the live card), and the main app window under the hero: Voss's column with portrait, speech and "His tell"; the board with clocks and the move strip; "Your read" with the state badge and "Ask Voss" chips. The Coach / Rival / Ruthless switch is in the app bar.

**What exists today.**
- Stockfish analysis, the null-move threat probe and a safety check before a move is sent: `server/coach.js`, `server/engine.js`.
- Live speech from an LLM, fact-checked against legal moves and verified lines: `server/game.js`, `server/verify.js`, `server/persona.js`.
- Human-like strength levels (Club, Master, Grandmaster, Engine): `server/strength.js`.
- Browser text-to-speech: `public/js/voice.js`.

**What the page simulates.**
- One position (move 10 of an Italian) with a scripted state machine: start, call the tell, found, second look, play anyway, good move, then Voss's reply.
- Voss's lines are hand-written for each tone. The tone switch swaps the text; it doesn't change his chess.
- Four portrait expressions crossfade on state changes. There's no real-time facial animation.
- Four pre-generated voice clips, played only in the Rival tone. Everything else is text.
- The clocks don't run.

**What must be engineered.**
- Expression state from game state: map engine and coach signals (threat pending, player found the threat, player blundered, Voss is worse) to an expression set. Needs a finished, consistent set of character art, ideally many more than four.
- Tone as a persona parameter: three system-prompt variants in `persona.js` with tone-specific rules (Coach explains, Rival teases, Ruthless is terse), plus checks that each tone stays honest (no claiming his move was best; existing rule).
- Real voice: a production TTS voice for Voss with low latency, short streaming clips, captions, and a cost model per game. Today's browser TTS is not good enough for the character.
- The "second look" UI (ghosted piece, dimmed board, his reply arrow) is a presentation of what `coach.js` already computes. The safety check exists; this screen does not.

## 2. The discovery: a threat you would have missed

**Promise.** When Voss is planning something, he gives a tell: the square he's after glows and he goes quiet. You can call the tell by tapping the square. If you're right he shows the whole idea; if you play into it he punishes it, and you can rewind.

**Where it appears.** The match window (the f2 glow, "Call his tell", the "You read it" stamp, the arrows). The "His tells" section: three storyboard frames (He looks, You call it, He hides it) and the fade meter.

**What exists today.**
- The threat itself: `coach.js` finds "his threat" with a null-move probe, so the target square is already known.
- Engine-verified predictions of what he hopes and fears: `Game.checkPredictions` in `server/game.js`.
- The live "Your turn" card with his threat, his fear, his plan and the safety check (PR 9).

**What the page simulates.**
- The glow is fixed on f2. Tap checking is a simple comparison (f2 is right; g4 and a7 get "that's one of his pieces"; anything else gets "follow the bishop").
- The fade meter values (Threats 78%, His plans 47%, Tactics 22%) are illustrative for "one player after 15 games".

**What must be engineered.**
- A tell model: choose which square to glow from the threat probe (target square of the threat's first capture or the most attacked weak point), only when the threat is real (the eval gain passes a threshold).
- "Call it" input mode: a tap-to-guess interaction separate from move input, and scoring (right square, right piece, or near miss).
- Fading: per-player, per-category visibility levels (threats, plans, tactics). Each successful call or independent defence moves that category toward hidden; each miss moves it back. Needs categories that `coach.js` can label reliably. Tactics categories (fork, pin, discovered attack) need a motif detector; that doesn't exist yet.
- Rewind: take-back to the position before the mistake, with the punishment line shown. The server keeps history, so this is mostly UI and rules (does a rewind count in the rivalry record?).

## 3. The relationship: he knows you, and you change

**Promise.** Every game goes into the rivalry. Voss remembers your habits, tells you what he knows about you, plays to it, and acknowledges when you stop doing it. After a loss you replay the moment that decided it.

**Where it appears.** "The rivalry" section: the You vs. Voss tab (head-to-head 6–8–1, 15-game ledger with the f2 games outlined, his quote, the "threats spotted" trend, "What he knows about you" cards, the sealed plan for game 16) and the Last game tab (the game-14 swing curve, three moments, a playable rematch at move 26). Also the voice line "I've watched your last three games. You kick knights with h3."

**What exists today.**
- `server/profile.js`: evidence from engine-checked moves across games, with counts, rates and examples (no invented scores).
- `server/report.js`: an LLM scouting report where every claim must cite evidence ids.
- Per-move evals for finished games, and the Inspector for after-game study.

**What the page simulates.**
- The record, ledger, quote, trend (1 in 10 rising to 7 in 10) and the three "what he knows" cards are illustrative player data for one fictional player.
- The game-14 moments and curve are real engine output for a generated game (see appendix). The rematch accepts Re1 and Re2 (good), Nxc7 and Rd3 (bad, with his real reply), and gives a hint for anything else.
- The sealed plan button only shakes; there's no plan behind it.

**What must be engineered.**
- Habit detection with names a player recognises ("you kick knights with h3", "you grab pawns before checking"). `profile.js` has the evidence; it needs a habit taxonomy, thresholds and plain-language templates, then verification that each card's example position is real.
- Voss playing to habits: opening and move choice that steers toward positions where the player's known weakness appears, within the strength model. This is new work in `strength.js` or `game.js`.
- "Threats spotted" metric: count, per game, threats from `coach.js` that the player defended before they landed. It's computable from existing data once logged per move.
- Moments: pick the 2–3 decisive plies from the eval curve (largest swings, plus a good move the player found) and turn each into a replayable position with the engine's accepted moves. The Inspector already has most of the data.
- Sealed plan: pre-commit Voss's opening intent before a game (hash it, store it), reveal after. Small, and good for trust.
- Accounts and persistence across devices. Today, games live in local JSON files or in the browser (stateless mode).

## 4. Out loud and creator mode

**Promise.** Talk to Voss with your voice and hear him answer about this position. If you stream, your chat votes on moves, and Voss reacts on camera.

**Where it appears.** "Out loud" section: a voice conversation with playable clips, and a creator-mode mock with board, poll, cam and lower third.

**What exists today.** Browser TTS. Nothing for speech input, polls, overlays or streaming.

**What the page simulates.** Everything in this section. The two playable clips are pre-generated. The poll numbers are illustrative.

**What must be engineered.** Speech-to-text for moves and questions (with SAN disambiguation), a question-answering path that reuses `verify.js` so spoken answers are fact-checked, a production TTS voice, an OBS browser-source overlay, a Twitch/YouTube chat poll integration, and clip export of blunders.

## 5. Start

**Promise.** Pick a strength and a tone and play. Free to start, no account needed for the first games.

**Where it appears.** "Sit down. He's been expecting you." Strength and tone selectors and "Play Voss".

**What the page does.** "Play Voss" sets the strength label in the match window, resets the demo position and scrolls back to it. It does not start a real game. The CTA never leaves the page.

**What must be engineered.** The real app already supports strengths and playing without sign-in in local mode. A production version needs the tone setting, an account-less trial with limits, and a decision on what "free" includes. The page makes no pricing promise.

## Things the page deliberately does not claim

No testimonials, user counts, ratings gained, awards, logos or press. No guarantee of rating improvement. Voss never says his move was best. The footer says he is a fictional character.

## Appendix: chess checks

Engine: Stockfish 19 via `server/engine.js` (`engines.main.analyze`). Evals are for White, in pawns.

**Demo position** after 1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6 5.d3 d6 6.O-O O-O 7.Re1 a6 8.Bb3 Ba7 9.Nbd2 Ng4. FEN `r1bq1rk1/bpp2ppp/p1np4/4p3/4P1n1/1BPP1N2/PP1N1PPP/R1BQR1K1 w - - 4 10`. Black threatens Nxf2 (null-move gain about +7.5 for Black). Every legal move, 1.5 s each:

| Move | Eval | Black's reply and line |
|---|---|---|
| Re2 | +0.1 | Kh8 h3 f5 |
| Rf1 | 0.0 | Kh8 h3 Nh6 |
| d4 | −2.3 | exd4 Rf1 dxc3 bxc3 Qf6 |
| Qe2 | −4.8 | Bxf2+ Kh1 Bxe1 |
| Kf1 | −5.2 | Bxf2 Nc4 Bxe1 |
| Nf1 | −6.2 | Nxf2 Qe2 Nxd3+ |
| Re3 | −6.4 | Nxe3 fxe3 Bxe3+ |
| h3 | −6.8 | Nxf2 Qe2 Nxd3+ Kh2 Nxe1 |
| Bxf7+ | −6.9 | Rxf7 |
| Nc4 | −6.9 | Nxf2 Qe2 Nxd3+ |
| Qc2 | −7.0 | Bxf2+ Kh1 Bxe1 |
| h4 | −7.0 | Nxf2 Qe2 Nxd3+ |
| Bc2 | −7.2 | Nxf2 Qe2 Nxd3+ |
| Ba4, Rb1 | −7.3 | Nxf2 Qe2 Nxd3+ |
| a4 | −7.4 | Nxf2 Qe2 Nxd3+ |
| Bc4, Bd5, Nd4, a3 | −7.5 | Nxf2 … (Nd4: exd4) |
| Nb1 | −7.6 | Nxf2 Qe2 Nxd3+ |
| g3 | −7.7 | Nxf2 Qe2 Nxd3+ |
| c4 | −7.9 | Nxf2 Qe2 Nxd3+ |
| Nxe5 | −8.3 | Bxf2+ Kh1 Ncxe5 |
| Ng5 | −8.4 | Nxf2 Qe2 Nxd3+ |
| Be6 | −9.2 | Nxf2 Qe2 Nxd3+ |
| Kh1 | −10.0 | Nxf2+ Kg1 Nxd1+ |
| Nh4 | −10.8 | Qxh4 |

After 10.Re2 Kh8, White's best moves are h3 (0.0) and Nf1 (0.0). That is the basis for Voss's "what worries you" answer (h3 now works).

**Game 14** (an illustrative game produced with a local engine script, then annotated): the moves are in `app.js` history and in the curve data `WC`.
- 19…Bf5 (eval +0.96 for White). The engine preferred 19…h6 (−0.13 for Black ≈ +0.1 for White). After 20.Bxf5 the eval is +0.55.
- Move 26, FEN `r5qk/1pp3p1/p2nN2p/3n1r2/8/4RN1P/PP3PP1/R2Q2K1 w - - 4 26`. Black threatens Nxe3. Re1 +0.5 (reply c6), Re2 0.0 (reply Re8), Nxc7 −3.0 (Nxe3), Rd3 −3.1 (Qxe6: the rook was the e6 knight's only guard).

**Display-only positions** (not engine-checked; they illustrate a habit card): the "open center" card uses the game-14 position after 17.Bxc4.
