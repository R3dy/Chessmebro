# OUTPLAYED: VISION.md (v1)

*Gambit, 2026-12-15. The north star is https://chessmebro.vercel.app/vision/ (`public/vision/docs/vision.md`, `gaps.md`); this file only decides what v1 is.*

## Who v1 is for

The improving adult on a phone, roughly 800–1800 online, who loses games to one-move oversights and knows it. Short sessions, plays against Voss, wants to get better *at the board*, not in a puzzle trainer.

Not for v1: titled players, prep, multiplayer.

## The v1 promise

> Play a human-strength grandmaster on your phone who reads the board out loud while you play, saves you from blunders, and never lies about the position.

## v1 definition of done

v1 ships when every line is green, measured by a repeatable run, not a one-off:

1. **Gated public URL.** chessmebro.vercel.app is live; v1 needs an access code or per-player OpenRouter sign-in so strangers can't drain our key.
2. **Real providers proven.** At least one direct API provider (Anthropic or OpenRouter) has played 5 full games live. Today only the CLI provider has.
3. **Fast enough to feel live.** On the deployed site: the read visible ≤ 1 s after Voss's move; Voss's move ≤ 4 s after yours (p50), ≤ 8 s (p90). Today: 6.1–8.0 s to his move, locally, via CLI.
4. **Engine-honest.** The known-false regression set in npm test shows 0 false and 0 true withheld, and live regression runs show at most 1 false shown sentence per 100, measured over at least 300 shown sentences.
5. **Phone-first game screen.** The four-colour read (threat / fear / plan / you) always visible and tappable at 390 px, no hover-only UI, no console errors.
6. **Player-facing receipts.** Any shown sentence can be opened to see the engine check behind it (gap 2.7, size S).
7. **Cost known.** Tokens and dollars per game measured per provider/strength, so free limits can be set later.
8. **Comes back.** A returning player in the same browser gets callbacks to earlier games and the scouting report (works today; must keep working on Vercel's stateless mode).
9. **One landing page** at a single URL, linking to the game. (PRs #10–#15 produced several; pick one.)

## Non-goals for v1

- Accounts, cross-device sync, payments (gap 2.13). Browser-held games are enough to prove people return.
- Coaching that fades, Moments/rematch, habit metrics. v1.1 candidates, in that order.
- More rivals, Duels, Reels, Daily Read, the Climb, character voices, native app.
- Eval bars or a best-move button during play; any rating or Elo claim.

## Order of work

1. Measure: run the playtest harness against the live site with a real provider, record latency/cost/verify baselines.
2. Fix latency to the targets in line 3 (threat probe to helper engine, stream the read separately).
3. Phone-first screen + receipts.
4. Pick the landing page, gate access, go public (Royce's call).

## Parking lot

- Coaching that fades (strongest v1.1 retention bet).
- Moments and rematch from the moment.
- Game-plan reveal from Voss's notebook.
- Second rival via a persona format.
- Reels as the growth loop.
