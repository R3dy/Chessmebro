// Builds test/fixtures/game-best-move.json from a game recorded with the Claude CLI provider: the game as saved, plus a
// reaction to the player's 11.Qe3 that makes a best-move claim, a false only-move claim,
// an evaluation claim and a best-move claim about Voss's reply that the engine data cannot check.
// Each sentence is verified the way Game.speak does it, with the reaction context Game builds from the saved analysis
// of 11.Qe3, so the saved verification is exactly what the server would have stored.
// Usage: node playtest/make-best-move-fixture.mjs <recorded game json> > test/fixtures/game-best-move.json
import fs from 'node:fs';
import { verifyText, buildHistory } from '../server/verify.js';
import { enginePosFromHuman } from '../server/verify-engine.js';

const rec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const a = rec.humanMoves.find((h) => h.label === '11.Qe3');
if (!a) throw new Error('no saved analysis for 11.Qe3');
const sentences = [
  'Qe3, the best move on the board.',
  'It was the only move, too.',
  'You are better here.',
  'My best reply is Nf5, so the knight escapes.',
];
const ctx = { fens: [a.fenBefore, a.fenAfter], lines: [a.aiReply?.sans || [], a.bestLineSans || [], a.humanThreat?.sans || []],
  history: buildHistory({ ...rec, moves: rec.moves.filter((m) => m.ply < a.ply) }), voss: rec.aiColor,
  engine: { positions: [enginePosFromHuman(a)].filter(Boolean), evalVoss: -a.playedCpHuman, subject: a.san, subjectOwner: 'your' } };
const spoken = [], removed = [], checks = [], unchecked = [];
for (const s of sentences) {
  const v = verifyText(s, ctx);
  checks.push(...v.checked);
  if (!v.ok) { removed.push({ sentence: s, bad: v.bad }); continue; }
  if (v.unchecked.length) unchecked.push({ sentence: s, claims: v.unchecked });
  spoken.push(s);
}
const entry = { id: 't_bestmove', at: a.at, speaker: 'ai', kind: 'reaction', ply: a.ply, text: spoken.join(' '),
  verification: { checks, removed, unchecked } };
const i = rec.transcript.findIndex((e) => e.ply > a.ply);
rec.transcript.splice(i < 0 ? rec.transcript.length : i, 0, entry);
process.stdout.write(JSON.stringify(rec) + '\n');
