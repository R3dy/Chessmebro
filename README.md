# OUTPLAYED — AI Chess Rival

A dark-mode chess game against **GM Dante Voss**, a fictional grandmaster persona. Voss thinks out loud, records a plan and predictions *before* you move, and grades your move against them. He trash-talks at the level you choose, teaches when you make a real mistake, and builds a scouting report on you across games.

Chess facts come from an embedded Stockfish (WASM, running inside the server; no remote engine API) plus our own board-feature and tactic detectors. The LLM decides among engine-verified candidates and does the talking. Every spoken sentence is fact-checked against the board before it is shown or spoken.

## Quick start

Requires Node 22 or 24.

```bash
npm install
```

```bash
npm start
```

Open http://localhost:3000. Go to **Settings** (top right), choose a provider, then enter an endpoint, API key and model. Press **Test connection**, then **Save**.

| Provider | Endpoint | Key |
|---|---|---|
| Anthropic Messages API (default) | blank = `https://api.anthropic.com`, or a proxy/gateway URL | settings page, or `ANTHROPIC_API_KEY` env |
| OpenAI-compatible `/chat/completions` | e.g. `https://api.openai.com/v1`, OpenRouter, vLLM, Ollama | settings page, or `OPENAI_API_KEY` env |
| OpenRouter | blank = `https://openrouter.ai/api/v1` | **Sign in with OpenRouter** button, settings page, or `OPENROUTER_API_KEY` env |
| Local Claude Code CLI (dev) | none — runs `claude -p` with your existing login | none |

The default model is `claude-opus-5-5` at effort `low`. Spoken lines (reactions, intro, Q&A, resign, game over) use the "fast model", which is the main model unless you set another on the settings page or with `OUTPLAYED_FAST_MODEL`. (A Sonnet 5.5 default was tried and reverted: its short reactions were blander and it stated more false board relations, issue #25.)

Effort (`OUTPLAYED_EFFORT`, `OUTPLAYED_FAST_EFFORT`, or the settings page) is sent to every provider: `output_config.effort` on the Anthropic API, OpenRouter's `reasoning` parameter, `reasoning_effort` on other OpenAI-compatible endpoints, `--effort` on the CLI. At `low`, reactions, the intro, game over and resigning run with reasoning off where the model allows it (Opus 5.5 and Sonnet 5.5 cannot turn thinking off, so they get effort `low`, and on OpenRouter `exclude: true`); see `server/llm/effort.js` and issue #61. Those calls also tell the model, in the system prompt, to reply at once without thinking it over: on OpenRouter Opus 5.5 rejects every way of turning reasoning off and ignores `reasoning.max_tokens`, and before this it thought for 150-380 tokens first (issue #88). Measured over 20 reaction calls on recorded positions (OpenRouter, `anthropic/claude-opus-5.5`, issue #88): first token p50 1.09 s, p90 4.38 s, 0 empty, 2 of 20 still reasoned (was 4.66 / 5.45 s and 7 of 37 empty). So Opus stays the default for spoken lines too. Spoken lines get 2048 tokens of room for reasoning on top of their text, an empty reaction is asked for again once, and if that is empty too Voss says a short line from the engine's grade of the move. Notes the model writes about its own wording or length are never spoken, and when it rewrites a line the final version replaces the draft (issue #89). Reactions are asked for 12, 30 or 50 words (brief, normal, major) on every model, and max_tokens is sized to match with headroom; the server never cuts a sentence, and past twice the budget it drops whole trailing sentences and saves them on the line (`dropped`). `scripts/reaction-length.mjs` replays recorded moves through the reaction path to compare lengths.

Keys stay on the server. They are saved to `data/settings.json` with file mode 0600, and the browser only ever learns whether a key is set and its last 4 characters. `data/` is gitignored.

A key from the environment is only ever sent to that provider's official endpoint, or to the one set in `OUTPLAYED_ENDPOINT` (or `ANTHROPIC_BASE_URL`). If you point the settings page at another endpoint, enter a key for it. Changing the endpoint or provider forgets a key saved for the old one.

### Sign in with OpenRouter

Players can connect their own OpenRouter account instead of pasting a key, so usage is billed to them. On the settings page choose **OpenRouter**, press **Sign in with OpenRouter**, and approve the key on openrouter.ai (you can set a credit limit and expiry there). You land back on the settings page with the key saved.

This uses OpenRouter's [OAuth PKCE flow](https://openrouter.ai/docs/use-cases/oauth-pkce):
1. `POST /api/auth/openrouter/start` makes a random `code_verifier` and returns the `openrouter.ai/auth` URL with its S256 `code_challenge`, a `state` value and the callback URL. The verifier stays on the server side, in a 10-minute, single-use, encrypted `HttpOnly` cookie.
2. OpenRouter redirects to `/api/auth/openrouter/callback`. The server checks `state`, sends the code and verifier to `https://openrouter.ai/api/v1/auth/keys`, and saves the returned key exactly like a pasted one: `data/settings.json` (mode 0600) locally, or the encrypted per-browser token on a stateless deployment (needs `OUTPLAYED_SECRET`). The key is never logged and never reaches the browser in readable form.

Inference then goes to `https://openrouter.ai/api/v1/chat/completions`. Use OpenRouter model names such as `anthropic/claude-opus-5.5`; signing in switches a bare `claude-…` model id to that default. **Clear saved key** forgets the key here; revoke it on openrouter.ai under Settings → Keys.

The callback URL is built from the request's host. Behind a proxy that rewrites the host, set `OUTPLAYED_PUBLIC_URL` (e.g. `https://chess.example.com`). OpenRouter accepts `http://localhost` callbacks on any port, so this works with `npm start` too.

**Optional environment variables:**
- `PORT` (default 3000)
- `OUTPLAYED_PROVIDER` (`anthropic`, `openai`, `openrouter`, `claude-cli`), `OUTPLAYED_ENDPOINT`, `OUTPLAYED_MODEL`, `OUTPLAYED_FAST_MODEL`, `OUTPLAYED_EFFORT`, `OUTPLAYED_FAST_EFFORT`
- `OUTPLAYED_REFUSAL_FALLBACK=0` — turns off the refusal fallback by default
- `OUTPLAYED_ENGINE_MS` — engine time per search, default 1400
- `OUTPLAYED_ENGINE_THREADS`, `OUTPLAYED_ENGINE_FILE`, `OUTPLAYED_HELPER_ENGINE_FILE` — engine overrides (files from `node_modules/stockfish/bin`)
- `OUTPLAYED_ACCESS_CODE` — if set, the API asks each browser for this code once
- `OUTPLAYED_SECRET` — on a stateless deployment, lets the settings page save personal settings (see below)
- `OPENROUTER_API_KEY` — server-wide OpenRouter key for `OUTPLAYED_PROVIDER=openrouter` (players can still sign in with their own)
- `OUTPLAYED_PUBLIC_URL` — public origin used to build the OpenRouter sign-in callback URL
- `OUTPLAYED_STATELESS=1` — run locally the way Vercel runs it (games kept in the browser)
- `OUTPLAYED_DATA_DIR`
- `OUTPLAYED_CLAUDE_BIN`
- `OUTPLAYED_DEBUG_PROMPTS=1` — dumps every prompt and response to `data/debug/`

**Notes on the Anthropic provider:**
- It uses `@anthropic-ai/sdk` 1.19, which sends the key as `Authorization: Bearer …`.
- With the endpoint left blank, the SDK honours `ANTHROPIC_BASE_URL` if it is set, and the settings page shows the URL actually in use.
- The server-side refusal fallback (a settings checkbox) is only requested on the official endpoint. If a gateway rejects it, the server retries without it.

## Deploying to Vercel

The repository deploys as-is: `vercel.json` sets everything up, so no framework preset or build settings need changing.

1. Import the repository in Vercel (or run `vercel` in the project folder). `.vercelignore` keeps `data/`, which can hold a saved API key, out of CLI uploads.
2. In **Project → Settings → Environment Variables**, add `ANTHROPIC_API_KEY`, or `OPENAI_API_KEY` plus `OUTPLAYED_PROVIDER=openai` and `OUTPLAYED_ENDPOINT`, or `OPENROUTER_API_KEY` plus `OUTPLAYED_PROVIDER=openrouter`. To let visitors use their own OpenRouter accounts instead, set `OUTPLAYED_SECRET` (below); "Sign in with OpenRouter" needs it to store their key. Optionally also set:
   - `OUTPLAYED_MODEL`
   - `OUTPLAYED_ACCESS_CODE` — **recommended**: a public URL would otherwise let anyone play on your API key.
   - `OUTPLAYED_SECRET` — any long random string. It lets visitors save their own endpoint, key and model from the settings page.
3. Deploy, then open the site.

**What is different on Vercel:**
- **The browser keeps the games.** A Vercel function has no writable disk and keeps nothing between requests. So the server runs *stateless*: each browser stores its own games in `localStorage`, and sends the current game plus a compact history of earlier games with each request. The server streams the updated record back.
  - Each browser has its own player profile, which fits a public URL with several players.
  - Clearing site data erases the history. Games don't follow you to another browser.
  - The current game and the last few are kept whole; older games are reduced to what the profile needs.
- **Settings come from environment variables.** With `OUTPLAYED_SECRET` set, the settings page can save personal settings for one browser. The server encrypts them (AES-256-GCM) and the browser keeps only that encrypted token, so a key entered there never sits readable in the browser. Without the secret, the settings page is read-only.
- **The engine is Stockfish 19 with its lite network** (1.8 MB, ready in about 0.5 s, one thread) instead of the full 99 MB network. This keeps cold starts fast and the function well under Vercel's 250 MB limit. The lite network searches deeper in the same time but evaluates less precisely; for grading human moves the difference is small.
- **No pondering between moves**, because a function gets no CPU between requests. Each move is graded with a fresh 0.6 s search.
- **Limits:**
  - Functions run for at most 300 s on Hobby (`maxDuration` in `vercel.json`); a turn normally takes 10–25 s.
  - Engine and server together use about 0.5 GB of the 2 GB function memory.
  - The Local Claude Code CLI provider is not offered, because there is no `claude` binary on Vercel.

You can try this locally:

```bash
OUTPLAYED_STATELESS=1 npm start
```

```bash
npx vercel build
```

After `vercel link`, `npx vercel build` produces the exact deployment output.

## Playing

- **Moves:** drag or click. While Voss is still writing down his plan (a second or two after his move appears), you can premove.
- **New game:** pick your colour and trash-talk level. Optionally paste a FEN.
- **Live coaching (under the board):** the point of OUTPLAYED is help *during* the game, so the card under the board shows only what you need to choose your move. Everything in it is checked by the engine. His threat and what he fears come from the engine alone and appear within about a second of his move, before the board unlocks; his plan follows when he has written it down:
  - **His threat:** what Voss would play if you passed (a null-move probe), in one sentence, with a red arrow on the board.
  - **What he's afraid of:** tap "Can you see what he's afraid of?" to reveal the move he fears (green arrow): at first the engine's strongest reply for you, then his own worried-about move once the engine has confirmed it is strong. A move you have revealed stays put for that turn.
  - **His plan:** his current objective and what would break it. Tap to read the whole line.
  - **Safety check:** before your move is sent, the engine looks at it. If it hangs material, allows mate, or ignores his threat, you get a warning with **Take back**, **Play it anyway** and **Show his answer**. Turn it off with the checkbox; premoves are not checked.
  - **After your move:** one plain sentence, e.g. "You missed his threat: Ng5 still works" or "You found the move he was afraid of."

  During a game the eval bar, centipawns, timing chips and verification tags are hidden. They come back when the game ends, and the Inspector always has them for study.
- **During the game:**
  - **Resign** and **Ask** — Q&A about his choices, answered from the recorded decision and engine data.
  - **Trash-talk slider:** can be changed at any time.
  - **Voice controls:** mute, stop or interrupt, and replay. Voice uses the browser's `speechSynthesis`. A voice and rate picker is in the controls card.
- **Trash-talk levels:** Coach, Friendly rival, Trash talker, Ruthless. Changing the level changes only *delivery*. The chess analysis prompt, candidate moves and the decision are the same at every level. This was checked with an A/B run on the same position: same move, same predictions, different wording.
- **Review:** after the game, a review cites real plies with drills.
- **Scouting report:** the scouting report (top bar) is generated from all stored games. It summarises your tendencies, citing evidence ids.
- **Inspector:** the right-hand inspector (the **Inspector** button) shows, for every AI move:
  - **Decision:** the candidates with evaluations, the chosen move and rationale, and the lesson.
  - **Intent:** objectives with their status history, predictions (likely, hoped, worried), opportunities and invalidation conditions.
  - **Their move:** your move graded by the engine, its tag, and how it matched the recorded predictions.
  - **Position:** feature extraction (material, mobility, king safety, pawn structure, hanging pieces, pins, forks, threats).
  - **Verify:** which spoken sentences passed or were withheld, and why.
  - **Latency:** per-stage timings.
  - **Player:** the profile evidence.

  Hovering a move in the inspector draws it on the board.

## How a turn works

1. **Your move is graded instantly.** The engine evaluates the position before and after your move; the cached ponder result usually answers this.
   - It classifies the move with lichess-style win-chance loss, with a centipawn floor so that hanging a piece is never called "Okay".
   - It tags the move: hung piece, walked into a tactic, dropped pawn, missed or parried threat, found a tactic, development, king safety, and so on.
   - It compares the move against Voss's recorded predictions: expected, hoped-for, surprise, or concerned.
2. **Reaction.** A short spoken reaction streams sentence by sentence while the engine searches. It is grounded in the grade and in your recorded tendencies from earlier games.
3. **Deliberation.** The LLM gets:
   - the board features
   - engine candidates with verified lines
   - each candidate's legal replies
   - its open objectives
   - the prediction match
   - your profile

   It follows a 12-step method (what changed; was it expected; their idea; is it sound; opportunities; objectives continue / achieved / adjusted / abandoned; key characteristics; weigh candidates; choose; predict replies; lesson). Only the conclusions are written: the move, a short rationale, objectives, predictions, commentary and the lesson. It may only choose a candidate marked playable. Which candidates are playable depends on the playing strength picked for the game (see below). Forced mates are always played.
4. **Streamed commitment.**
   - The move is played as soon as `chosen_move` appears in the streamed JSON.
   - Objectives and predictions are saved as soon as the stream reaches the commentary field, before the board unlocks for you, so a prediction can never be rewritten after the fact.
   - Commentary then streams sentence by sentence.
5. **Fact-check.** Every sentence that names a move must name one that is either:
   - legal in a relevant position
   - in an engine-verified line
   - in this game's history (numbered references need the right move number and colour)
   - or in the recorded evidence from an earlier game

   Anything else is withheld, never spoken, and shown in the inspector.
   The checker is the backstop. The main guard is at the source: every speaking call (reaction, commentary, intro, resign, game over, Q&A) gets a FACTS block computed from the board (`server/chess/facts.js`): who is in check, material, whether each side has castled in this game and its castling rights, every pawn by square with doubled, isolated and passed pawns, every piece with its complete attacker and defender lists, pieces en prise, pins, and the checks available. Voss is told to state only board facts found there or in a verified line.
6. **Ponder.** While you think, the engine analyses your likely replies, so the next grade is fast. Ponder is not available on stateless deployments.

A per-game lock serialises your moves, AI turns, resume and resign.

## Player profile

Each game is stored under `data/games/`, or in the browser on a stateless deployment. Evidence is collected per move into these categories:
- missed threats
- tactical oversights
- positional planning
- development
- king safety
- pawn structure
- exchanges
- calculation
- conversion
- endgame

**Pattern labels** come from counts only: *isolated* (1), *emerging* (2+), *recurring* (3+ across 2+ games). There are no invented ratings and **no Elo claims**.

Later games use the profile: the intro, reactions and deliberation all receive it, and cross-game callbacks ("same as 3...Bh3 in our first game") are checked against the stored record.

## Measured latency and cost (live inference)

Two 30-move games (Grandmaster and Club, trash talk 2) through the local CLI provider, `claude-opus-5-5` at effort `low` for everything (spoken lines included), engine 1400 ms, measured with `playtest/perf.mjs` and summarised with `playtest/perf-report.mjs`. The CLI adds process start-up, which the app hides by starting the process during the engine search.

| Stage, from your move | p50 | p90 |
|---|---|---|
| Engine verdict on your move | ~0.6 s | |
| Candidates ready (engine search) | 1.4 s | 1.4 s |
| **Voss's move on the board** | **1.6 s** | **3.7 s** |
| His threat on the card (~0.5 s after his move) | 2.1 s | 4.2 s |
| First reaction words | 2.7 s | 3.5 s |
| Plan recorded, board unlocked (premoves allowed before this) | 5.7 s | 7.3 s |

About $1.17 per 30-move game at list price (~$0.039 per Voss move, ~316k tokens): deliberation $0.89, spoken reactions $0.20, review $0.05, intro and game over $0.03. The deliberation writes about 430 output tokens a turn (the move, a short rationale, objectives, predictions, commentary, lesson); most of its cost is now the per-turn message, which the CLI writes to the prompt cache.

Why it is fast:
- When the strength level leaves exactly one playable candidate (about half of all turns), the engine has decided the move: it goes on the board before the LLM call, and the LLM writes the plan and commentary around it.
- Otherwise the decision record streams `chosen_move` first, then the plan (objectives and predictions, saved before you can reply and never rewritten), then the commentary and the lesson. Nothing is written after the commentary that the player never sees.
- CLI provider: JSON comes back as plain text in one model turn (the CLI's `--json-schema` mode needs a second turn), cache writes use the 5-minute TTL, and both processes start while the engine searches.

## Development

```bash
npm test
```

`npm test` runs the unit tests (node:test) for:
- the verifier, sentence streaming, and history and cross-game references
- move classification and prediction matching
- the fork and hanging-piece detectors
- the deployment pieces: sealed settings, the rule binding a key to its endpoint, the request-scoped store, and the browser store's merge and compaction

The tests that run the real engine set `OUTPLAYED_ENGINE_NODES_PER_MS` (600, about the lite engine's speed on an idle machine): every time limit becomes a node budget, so a busy machine searches exactly as deep as an idle one and the verdicts do not change with load (issue #90). A budget far too small for the engine still fails them.

`playtest/` contains the Playwright scripts used for acceptance testing:
- `ui.mjs` drives the real UI.
- `harness.mjs` uses a second Stockfish to pick realistic human moves: book moves, blunders, quiet moves, and moves that contradict Voss's prediction.
- `game1`–`game5.mjs` are the playtest games.

Run them against a live server, for example:

```bash
node playtest/game1.mjs
```

They call the configured LLM for real (they cost tokens) and write to `playtest/out/` and `playtest/shots/`.

`playtest/engine-agreement.mjs run` checks the deployed engine (lite network, stateless) against a stored Stockfish 19 full-network reference: the threat probe and the safety check, 5 runs per case, on a fixed position set. It needs no network and no LLM. Run it nightly and on changes to the engine or the code that reads it (`server/coach.js`, `server/engine.js`, `server/game.js`, the Stockfish files). It is not a per-merge gate: it takes about 9 minutes on 16 cores and longer on a small machine. Its searches are time-based, so it prints the search depths it reached. It exits 0 when clean and 1 when a disagreement counts. A disagreement counts only when the same case fails in at least 2 of its runs; one flip is listed as flaky. After an engine or network upgrade, regenerate the reference (`reference`, then `settle`) first.

## Acceptance playtest results

Five games were played through the real UI with live inference, with no scripted model output.

| Scenario | Result |
|---|---|
| Conventional opening | Book replies, every one recorded as "expected" against the pre-move predictions. 4.a3 correctly named as the Sämisch. |
| Terrible move exploited | 6.Ba6 hung the bishop and was taken with bxa6; the lesson card named the concept. In a later game, 5.Ba6 drew "three games running now: 3...Bh3, 6.Bh6, and now this". All three references were verified against stored games. |
| Quiet positional move | Discussed in terms of plans, with no invented tactics. |
| Surprise vs prediction | 5.Nbd2 marked "surprise" against the recorded likely replies. 4.d4 matched the "worried" prediction. |
| Verifiable tactic | From a custom FEN, Voss chose 1...Nc2+ (the engine's best), correctly described as a fork. In another game, the 2...Nb4 → 3...Nxc2+ fork was planned and then executed. |
| Plan across moves | The objective "Trade Bxc3 to double White's c-pawns" was set at 4...Bb4, kept through 5...bxa6 and executed at 7...Bxc3. In another game, b6 → Bb7 was developed over several moves. |
| Excellent human move | 1.Nc7+ fork graded "great" and acknowledged as such. |
| Later game references earlier tendency | Intros and reactions cited specific earlier moves (both hung bishops), and these were verified. |
| Post-game recommendation | The review cited real plies and gave drills. The scouting report cited evidence ids and distinguished emerging from isolated patterns, noting when data was thin. |

Problems found in playtesting and fixed:
- An 85 s first move: a stale game's ponder was hogging the engine.
- The board stayed locked for about 20 s on big moments. Fixed by streaming the decision record.
- A hung knight was graded "Okay". Fixed with the centipawn floor.
- A fork was mis-tagged as a dropped pawn.
- Commentary repeated the reaction.
- Lessons stopped appearing after a prompt change.
- A valid cross-game reference was withheld by the verifier.
- Words were glued together across stream chunks ("c4pawn").
- A hidden inspector blocked clicks.

## Known limitations

- **The Anthropic and OpenAI providers were not exercised with a real key here.** No API key was available in the build environment, so live playtesting used the CLI provider, with the same model and the same prompts and schemas. The Anthropic provider was checked against a local mock of the Messages API: the request shape, streaming, structured output (`output_config.format`) and prompt caching all checked out. The OpenAI-compatible provider was also checked against a local mock: streaming, Bearer auth, and falling back from `json_schema` to `json_object` when an endpoint rejects strict schemas. It was not tested against a live endpoint.
- **Prose is only partly verifiable.** The fact-checker validates move references and stated material balances ("a piece and a pawn up", "down the exchange", "my extra queen"), which must match the board or the sentence is withheld. Other qualitative claims, such as which piece "eyes" a square through another, are not checked.
- **TTS depends on the browser.** Headless Chromium has no voices, so first-audio latency was measured as first-text latency. Voice quality varies by OS.
- **Playing strength** is picked in the New game dialog (`server/strength.js`). Stockfish 19 (lite network on Vercel) always analyses about 1.4 s per move and returns its top 5 moves. At **Engine** strength only moves within a hair of the engine's #1 are playable. At **GM**, **Master** and **Club** strength one candidate is drawn at random, weighted towards the best moves, and Voss may play it or a move of the same value; better moves count as missed at the board, the prompt tells him a stronger move may exist, and the Inspector shows "missed engine #1". A forced mate is always played and he never walks into one. Measured over 180 self-play positions (top-move rate / average loss): GM about 65% / 7 centipawns, Master about 55% / 13, Club about 47% / 22. Club stays fairly strong because Voss only ever chooses from the engine's top 5. New games default to GM; games saved before this setting keep Engine strength. No rating is claimed.
- Stockfish is GPL-3.0 (served from `node_modules`). The rest of this code is provided as-is.
- **Local mode is single-user.** Starting a new game stops any other live game on that server. Stateless deployments have no such limit, because each browser holds its own games.
- **Not yet run on Vercel itself.** The deployment was verified without a Vercel account:
  - `vercel build` succeeds: Node 24, an 8.2 MB function, and only the lite engine files included.
  - The built function, run locally behind a stand-in for Vercel's routing, played games end to end, including resume after a reload.
  - Cold-start time on Vercel's hardware is not measured.
