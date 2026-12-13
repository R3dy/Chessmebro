# Capability gap analysis

*Internal · December 2026 · what it takes to turn the [concept](./) into the product*

For each capability on the concept page, this lists what the prototype already has (with the files where it lives), what's missing, and how hard the gap is. The last sections give a suggested build order and the risks that could change the plan.

**Effort scale:** S = days, M = 2–4 weeks, L = 1–3 months, XL = a quarter or more, for a small team.

## Summary

| Capability | Today | Gap | Effort |
|---|---|---|---|
| The live read (threat, fear, plan, safety check) | **Works** | Mobile-native game screen, lens UI, latency | M |
| Coaching that fades | None | Habit model, ask-first interaction, scoring | L |
| Rivals roster | One persona (Voss) | Persona system, style-aware move choice, voice per rival | L |
| Moments and rematch | Post-game review, Inspector | Moment selection, rematch mode, personal deck | M |
| Your read (habit metrics) | Evidence counts in the profile | Metrics pipeline, history, UI | M |
| Voss's notebook and game-plan reveal | Scouting report from evidence | Plan targeting, post-game reveal | M |
| Verified receipts | Fact-checker, Inspector Verify tab | Player-facing receipts | S |
| Duels | None | Real-time multiplayer, two private coaches, fair-play rules | XL |
| Reels | None | Clip rendering, TTS audio, share links | L |
| Daily Read | None | Position pipeline, answer grading, social comparison | M |
| The Climb | None | Curriculum, chapter rules, progression | L |
| Voice in and out | Browser TTS out only | Speech-to-text, character voices | M |
| Accounts, sync, payments | Browser-held games, no accounts | Identity, database, billing | L |
| Native mobile app | Mobile-first web | iOS and Android shells or native app | L |

## 1. Foundations we already have

These are the reasons the concept is credible, and they should be protected:

- **Engine-grounded coaching.** `server/coach.js` builds the threat sentence from a null-move probe (`describeThreat`), runs the pre-move `safetyCheck`, and writes one-sentence `moveFeedback`. None of it comes from the LLM.
- **Honest predictions.** `Game.checkPredictions` in `server/game.js` checks that a "worried about" move is really strong and a "hoped for" move is really a mistake before the player sees them.
- **Human-strength play.** `server/strength.js` draws Voss's move from the engine's candidates with softmax weighting (Club, Master, GM, Engine), and Voss never claims his move was best.
- **Fact-checking.** `server/verify.js` withholds any sentence that names an illegal or unverified move.
- **Player evidence.** `server/profile.js` collects evidence per move into categories with honest labels (isolated, emerging, recurring), and `server/report.js` writes a scouting report that must cite evidence ids.
- **Character.** `server/persona.js` defines Voss and four trash-talk levels that change delivery only, never analysis.
- **Deployment.** Stateless serverless mode with games in the browser (`public/js/store.js`), and bring-your-own-model via OpenRouter sign-in (`server/oauth.js`).

## 2. Gaps by capability

### 2.1 The live read on a phone · M

- **Have:** threat, fear, plan and safety check on the game card (`public/js/app.js`, `views.js`), with arrows on the board.
- **Missing:**
  - A game screen designed for the phone first, with the four lenses always visible and tappable, as in the concept.
  - A consistent colour system (threat red, fear green, plan amber, you blue) across board arrows, cards and the brand.
  - Latency. A turn takes roughly 6–12 s to Voss's move today (README, measured latency). The read for the player's turn has to appear within about a second of Voss's move, so the threat probe and safety check need to run before or alongside the LLM call, not after it.
- **Engineering notes:** the safety check already runs on a helper engine; move the threat probe there too, and stream the read separately from Voss's commentary.

### 2.2 Coaching that fades · L

- **Have:** the raw signals. Each human move is graded, tagged (for example missed or parried threat) and matched against Voss's predictions.
- **Missing:**
  - **Ask-first interaction.** Before revealing a lens, ask the player to tap a square (the threat target) or make a move (the defence). Grade the answer against the engine data that is already computed.
  - **Habit model.** For each player and habit (threat, fear, plan, safety check), track whether they found it before being told, with recency weighting. Promote and demote between Shown, Asked and Silent with hysteresis so levels don't flicker.
  - **Rules.** For example, the safety check never goes fully silent at Club and Master strength unless the player turns it off.
- **Open question:** how to score "found the threat" when there's no real threat. Probably only positions where the probe gain exceeds `THREAT_CP` count.

### 2.3 Rivals roster · L

- **Have:** one persona prompt and a strength system that picks among engine candidates.
- **Missing:**
  - A persona format (voice, humour, catchphrase rules, memory) so a new rival is data, not code.
  - **Style-aware move choice.** Today strength only controls how often Voss finds the top move. Rivals need a style bias among near-equal candidates (attacking, positional, defensive, gambit), using features from `server/chess/features.js`, while still never choosing a losing move at their strength.
  - Opening repertoires per rival (to make gambits and slow systems actually happen).
  - A character voice per rival (see 2.12).
- **Risk:** style bias must not produce dishonest teaching. The fear and hope predictions stay engine-checked whatever the style.

### 2.4 Moments and rematch · M

- **Have:** per-move grades, engine evaluations, an after-game review that cites plies (`Game.review`), and the Inspector.
- **Missing:**
  - **Moment selection.** Pick two or three plies by win-chance swing, by Voss's own slips (moves where strength drew a lower candidate), and by habit relevance.
  - **Rematch mode.** Start a game from a FEN against the same rival with a short goal ("find a move that holds"), graded by engine thresholds.
  - **Personal deck.** Store moments with outcomes and resurface them over time.
  - The win-chance curve, using the same Lichess formula as `winChances` in `server/engine.js`.

### 2.5 Your read · M

- **Have:** evidence categories and counts in `server/profile.js`.
- **Missing:** the five habit metrics (threat first, fear named, plan read, checked before moving, converted when ahead), their history over time, sample-size rules so a metric isn't shown before it means anything, and the profile screen.

### 2.6 Voss's notebook and the game-plan reveal · M

- **Have:** the scouting report with cited evidence, and cross-game references checked by the verifier.
- **Missing:** turning tendencies into a *game plan* (for example, steering towards positions where the player tends to play h3 on reflex), recording that plan before the game, and revealing it after. Like predictions, the plan must be written down before the game so it can't be rewritten afterwards.

### 2.7 Verified receipts · S

- **Have:** every verification result is already recorded and shown in the Inspector's Verify tab.
- **Missing:** a player-facing receipt for each shown sentence (what was checked, the engine line, the verdict), and a count of withheld claims. Mostly UI.

### 2.8 Duels · XL

- **Missing everything:** real-time multiplayer (matchmaking or invite links, clocks, reconnection), two private coaching streams, and server-side engine capacity for both.
- **Fair play:** a coach in your ear is engine assistance. Duels must be casual and private, clearly labelled, never rated, and both players must opt in.

### 2.9 Reels · L

- **Missing:** a server-side renderer that turns a moment (board, arrows, captions, voice) into a 9:16 video, storage, share links that open the position in the app, and audio from a TTS provider with rights to use the voice.

### 2.10 Daily Read · M

- **Missing:** a pipeline that picks a position each day (from licensed or generated games) with a clear threat, fear and plan, all engine-checked; answer grading; and comparison with friends, which needs accounts and a social graph.

### 2.11 The Climb · L

- **Missing:** chapter definitions (habit, rival, strength, win conditions), progress tracking, and the rules that tie chapter completion to the habit model rather than just to wins.

### 2.12 Voice in and out · M

- **Have:** browser `speechSynthesis` (`public/js/voice.js`); quality varies by device, and headless browsers have none.
- **Missing:** speech-to-text for questions during the game (routed to the existing `Game.ask`), and a character voice per rival from a TTS provider, with streaming so audio keeps up with the text.

### 2.13 Accounts, sync and payments · L

- **Have:** none. On Vercel the browser keeps games in `localStorage`, so clearing site data erases history and games don't follow the player.
- **Missing:** identity, a database for games, habits and moments, cross-device sync, subscription billing with app-store compliance, and a server-paid inference path (today a player either uses the deployment's key or signs in with their own OpenRouter account).

### 2.14 Native mobile app · L

- The prototype is mobile-first web. The concept assumes an app: haptics on the safety check, notifications for the Daily Read, background audio, and app-store distribution.

## 3. Cross-cutting concerns

- **Inference cost.** Every Voss move is an LLM call, plus reactions and Q&A. Before pricing, measure tokens per game per rival and strength, and push work to the fast model or to templates where the engine already says it all (as `coach.js` does).
- **Latency.** Target: the read visible within 1 s of Voss's move; his move within 3–4 s of yours.
- **Engine capacity.** Stockfish runs in-process today. Duels, Moments and the Daily Read need a shared analysis service or a cache keyed by FEN.
- **Honesty guarantees.** Every new surface (moments, reels, plans, receipts) must go through the same engine checks and verifier. A claim that fails is withheld, never softened.
- **Privacy.** The notebook is a profile of a person's weaknesses. It should be private by default, and players should be able to see and delete it.

## 4. Suggested build order

1. **Phone-first game screen and fast read** (2.1, 2.7). Makes today's differentiator feel like the concept.
2. **Accounts and sync** (2.13). Nothing below works without persistent player history.
3. **Coaching that fades and Your read** (2.2, 2.5). The training arc and the main reason to subscribe.
4. **Moments and rematch** (2.4) and **the game-plan reveal** (2.6). Retention and delight after each game.
5. **Membership and billing** (2.13), once inference cost per game is measured.
6. **Second rival and the persona system** (2.3), then the Climb (2.11).
7. **Reels and the Daily Read** (2.9, 2.10). The growth loop.
8. **Voice** (2.12), **native app** (2.14) and **Duels** (2.8).

## Appendix: engine checks behind the concept page

All lines were checked with Stockfish 19 (full network, 2–8 s per position) using the repository's own engine wrapper (`server/engine.js`).

**Main position:** 1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6 5.d3 d6 6.O-O O-O 7.Re1 a6 8.Bb3 Ba7 9.Nbd2 Ng4, White to move. FEN `r1bq1rk1/bpp2ppp/p1np4/4p3/4P1n1/1BPP1N2/PP1N1PPP/R1BQR1K1 w - - 4 10`.

- Threat (null-move probe): 10…Nxf2 Qe2 Nxd3+ Kf1 Nxe1 Kxe1, worth about 7.5 pawns to Black.
- 28 legal moves. Only Re2 (+0.1) and Rf1 (0.0) hold; the next best is d4 (−2.1), and every other move is −4.4 or worse.
- Qe2? Bxf2+ Kh1 Bxe1 (about −4.4 to −5.1). h3? Nxf2 Qe2 Nxd3+ Kh2 Nxe1 (−6.9). Nf1? Nxf2 Qe2 Nxd3+ (−6.2). d4? exd4 Rf1 dxc3 bxc3 Qf6 (−2.4). Bc2? Nxf2 Qe2 Nxd3+ Kf1 Nxe1 (−7.2). Qc2? Bxf2+ Kh1 Bxe1 (−6.9). Re3? Nxe3 fxe3 Bxe3+ (−6.3). Bxf7+? Rxf7 (−6.9).
- After 10.Re2 the engine's choice for Black is Kh8, with …f5 in its main line (Kh8 h3 f5).

**Sample game (Moments):** 1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6 5.d3 d6 6.O-O O-O 7.Re1 a6 8.Bb3 Ba7 9.Nbd2 Ng4 10.Re2 Kh8 11.h3 f5 12.exf5 Nh6 13.Ne4 Nxf5 14.d4 exd4 15.Neg5 d5 16.c4 dxc4 17.Bxc4 d3 18.Re1 Nd6 19.Bxd3 Bf5 20.Bxf5 Rxf5 21.Qd3 Qg8 22.Be3 Bxe3 23.Rxe3 h6 24.Ne6 Nb4 25.Qd1 Nd5 26.Nxc7 Nxe3 27.Qxd6 Rd8 28.Qe7 Nd5 29.Nxd5 Qxd5 30.Re1 Rf6 31.Qc7 Qd7 32.Qe5 Kg8 33.Qe2 b5 34.Qe3 Rff8 35.Ne5 Qd2 36.Re2 Qxe3 37.fxe3 Rd1+ 38.Kh2 a5 39.Nf3 Rc8 40.a3 a4 41.Nd4 Rb8 42.Nf5 b4 43.axb4 Rxb4 44.Rc2 Rd7 45.Nd4 Kh7, and White resigned (−4.9).

- 19…Bf5: the engine preferred 19…h6 (−0.05); after Bf5, White is about +0.6.
- Before 26: Black threatens …Nxe3 (null-move gain about 8 pawns). Of 47 legal moves only Re1 (+0.6 to +0.9) and Re2 (about 0.0) hold. 26.Nxc7 is −3.1; 26.Rd3 Qxe6 is −2.6 to −3.3.
- The game itself was played out by Stockfish from these positions, with the two deviations above chosen deliberately to make the moments.
