# OUTPLAYED: the product we should build

*Internal product vision · December 2026 · companion to the [concept page](./)*

This memo explains the product decisions behind the future-state OUTPLAYED concept. It describes where the product should be in a few years, not what it does today. Nothing here is a commercial claim. Player data and rivals in the concept are illustrative; every chess position and engine line in it is real and was checked with Stockfish 19.

## 1. The bet

Chess has never had more players, and almost all of their tools look backwards. Engines grade the game after it's lost. Puzzle trainers drill patterns out of context. Courses teach openings to memorize. Bots play a move and say nothing.

What a strong player actually has is a habit of seeing during the game: noticing the threat, asking what the opponent wants, checking a move before it's played. That habit is what a coach builds over years, sitting across the board. It has never been available on a phone.

**OUTPLAYED's bet: a rival who plays you like a human grandmaster, reads the board out loud while you play, and gradually stops reading it for you, because you've learned to read it yourself.**

The prototype already proves the hardest part. It gives honest, engine-checked coaching in the middle of a game (his threat, what he's afraid of, his plan, a safety check), and it delivers that coaching through a character people want to play.

## 2. Who it's for

- **The improving adult (core).** Plays on a phone in short sessions, rated roughly 800–1800 online, loses games to one-move oversights and knows it. Has tried puzzles and videos, and feels they don't transfer to real games. Will pay for something that makes them noticeably better at the board.
- **The returning player.** Played as a kid, came back. Wants to enjoy the game without being humiliated by anonymous opponents.
- **The social player.** Plays with a partner, a friend or a coworker, and wants those games to be fun and a little competitive.

Not for, at first: titled players and serious tournament preparation. Engines and databases already serve them well.

## 3. Five product decisions

### Decision 1: The read is the product, and it lives on the game screen

The core screen is a game, not a dashboard. Under the board sit four colours that make up **the read**: red for his threat, green for what he fears, amber for his plan, blue for your move and its safety check. These colours are the brand. They appear in the logo, on every board, in the reels and in the profile, so the product's identity *is* the way it teaches you to look.

- No eval bar, centipawns or depth during play. Each item in the read is one sentence you can act on.
- Everything is tappable and stays visible. Nothing depends on hover, because the core user is on a phone.
- The safety check is the emotional centre: the moment the app saves you from a blunder is the moment people tell friends about. In the demo position, 28 moves are legal and only two of them hold. That's what the read is for.

*Why:* this is the differentiator nobody else has, and the prototype already does it honestly. Everything else in the product should feed it or grow out of it.

### Decision 2: Coaching that fades

A coach who always tells you the threat trains you to wait for the coach. So every part of the read has three levels for each player:

1. **Shown:** the read appears, as in the prototype today.
2. **Asked:** Voss asks first ("What am I threatening? Tap the square."), you answer on the board, then he confirms or nudges.
3. **Silent:** the hint disappears. It comes back only if your results on that habit slip.

The levels move separately for each habit, based on what you saw before he told you. A player might be at Silent for threats, Asked for fears and Shown for plans.

*Why:* this turns a helpful feature into a training system with a visible arc. "I don't need the threat hints anymore" is the clearest proof of progress we can give, and it's the reason to keep paying. It also answers the obvious criticism of live coaching: that it's a crutch.

### Decision 3: Rivals, not difficulty levels

Voss is the first rival, not the only one. Each rival is a fictional character with a playing style, a voice, a memory of you, and a habit their style makes you practise:

| Rival | Style | Trains |
|---|---|---|
| Dante Voss | The Showman: attacks early, talks constantly | Seeing threats in time |
| Ines Calder | The Squeeze: slow, positional, takes away squares | Reading his plan |
| Tobias Wren | The Wall: defends everything, never resigns | Converting an advantage |
| Juno Vale | The Gambiteer: early sacrifices, chaos with a purpose | Calculating under pressure |

Strength stays a per-game setting (Club, Master, GM), and every rival plays like a person at that strength. No rival ever claims his move was the best one.

*Why:* characters create attachment, rivalry and retention in a way difficulty sliders never do, and each new rival is a content release we can market. Tying each rival to a habit keeps the roster coherent instead of cosmetic.

### Decision 4: Moments instead of reviews

After a game, Voss doesn't hand over a list of engine lines. He picks the two or three moments that decided it, including his own slips (a human-strength rival makes real mistakes), and offers a **rematch from the moment**: same position, same rival, your move again.

- Moments are chosen by engine swing and by the player's habits ("you missed his threat again").
- The rematch is played, not solved. If you find it, the moment is marked won and feeds the habit model.
- Your moments become a personal deck that resurfaces over time. This is spaced practice of *your own* mistakes, not memorization of lines.

*Why:* reviews are where engagement dies in every chess app. Replaying a moment against the same character is short, emotional and directly connected to the habit you need.

### Decision 5: A record of what you see, not a rating

We don't invent ratings or claim Elo. **Your read** measures habits: how often you saw the threat before he told you, named what he feared, read his plan, checked before moving, and converted when ahead. Voss keeps his own notebook on you, citing the games it came from, and after each game he reveals the plan he used against you.

*Why:* a rating says where you are. Habits tell you what to do next, and they make the coaching feel personal. Revealing his game plan against you is also one of the most entertaining things the product can do.

## 4. What grows from the core

These earn their place only because they amplify the read:

- **Duels.** Two friends play each other, and each gets a private read tuned to their own habits. Casual and private games only; never in rated or public competition.
- **Reels.** The game's turning point, cut into a ten-second vertical clip with his voice and the arrows, plus a link that drops a friend into the same position. This is the growth loop.
- **The Daily Read.** One position a day for everyone. You name his threat, fear and plan, then compare your read with your friends'.
- **The Climb.** A season is a path through habits (checks first, his plan, the quiet move, converting, defending), each chapter played against the rival who tests it hardest.
- **Voice.** Talk to him mid-game ("What do you want here?") and hear him answer in a voice that matches the character.
- **Verified receipts.** Every sentence he says can be opened to show the engine check behind it, and anything that fails the check is never shown. This is our answer to "AI makes things up".

## 5. How it makes money (hypotheses to test)

- **Free:** Voss at Club and Master strength, the full read in a limited number of coached games per day, the Daily Read, and reels.
- **Membership:** unlimited coached games, every rival and strength, coaching that fades, Moments and rematches, your full read and Voss's notebook, voice, and Duels.
- **Later:** rival packs and seasons as content drops; a family or classroom plan for coaches who assign Climb chapters.

The price point and free limits must be set by testing, after we measure inference cost per game (see the gap analysis).

## 6. What we will not build

- An opening course or a line memorizer.
- A "best move" button during play.
- Eval bars, centipawns or engine depth on the live screen.
- Invented ratings, or claims that the AI's moves are perfect.
- Coaching in rated or competitive games against other people.
- Hover-only interface elements.

## 7. How we'll know it's working

- **Habit lift:** the share of threats found before the hint rises across a player's first 20 games.
- **Fade progress:** the share of players who reach Silent on at least one habit within a month.
- **Rematch rate:** the share of games where the player replays at least one moment.
- **Retention:** week-4 retention of players who use the safety check versus those who don't.
- **Honesty:** zero shown claims that fail an engine check (withheld claims are tracked, not shown).

See the [capability gap analysis](doc.html?f=gaps) for what has to be engineered, and in what order.
