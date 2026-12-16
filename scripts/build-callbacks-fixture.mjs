// Builds test/fixtures/stateless-8586496-games.json from Arbiter's stateless run (8586496): the four games one browser
// stored, in the compact form the browser sends as history, plus each game's move list (no positions) so the current
// game's history can be rebuilt. Usage: node scripts/build-callbacks-fixture.mjs <run dir>/raw
import fs from 'node:fs';
import path from 'node:path';

const raw = process.argv[2];
const ls = JSON.parse(fs.readFileSync(path.join(raw, 'g4-localstorage.json'), 'utf8'));
// the browser's compact() (public/js/store.js), kept here so the fixture does not depend on browser code
const compact = (rec) => ({
  id: rec.id, createdAt: rec.createdAt, status: rec.status, result: rec.result, termination: rec.termination,
  humanColor: rec.humanColor, aiColor: rec.aiColor, startFen: rec.startFen, compact: true, moves: [],
  humanMoves: rec.humanMoves.map(({ ply, at, label, san, bestSan, cpLoss, tags, fenBefore, phase, classification }) => ({ ply, at, label, san, bestSan, cpLoss, tags, fenBefore, phase, classification })),
  gameTags: rec.gameTags || [], decisions: [],
});
const games = Object.entries(ls).filter(([k]) => k.startsWith('outplayed.game.')).map(([, v]) => (typeof v === 'string' ? JSON.parse(v) : v))
  .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  .map((rec) => ({ ...compact(rec), playedMoves: rec.moves.map(({ ply, san, uci, label, color, by }) => ({ ply, san, uci, label, color, by })) }));
const out = { about: 'Arbiter 8586496, stateless: the 4 games of one browser profile, compact as sent for history, with move lists. Built by scripts/build-callbacks-fixture.mjs.', games };
fs.writeFileSync(new URL('../test/fixtures/stateless-8586496-games.json', import.meta.url), JSON.stringify(out) + '\n');
console.log(games.map((g) => `${g.id} ${g.humanMoves.length} human moves, ${g.humanMoves.filter((h) => h.tags?.length).length} tagged`).join('\n'));
