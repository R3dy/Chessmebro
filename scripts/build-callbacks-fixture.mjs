// Builds a callbacks fixture from a stateless run: the games one browser stored, in the compact form the browser sends
// as history, plus each game's move list (no positions) so the current game's history can be rebuilt.
// Usage: node scripts/build-callbacks-fixture.mjs <run dir>/raw [name] [localstorage file]
//   (writes test/fixtures/stateless-<name>-games.json; the localstorage file defaults to g4-localstorage.json)
//   test/fixtures/stateless-8586496-games.json: Arbiter's run on 8586496
//   test/fixtures/stateless-59f3e54-games.json: the 4-game run on 59f3e54 (this branch's first cut)
//   test/fixtures/stateless-6c04da2-games.json: Arbiter's 17-game run on 6c04da2 (g17-localstorage.json)
//   test/fixtures/stateless-8409103-games.json: Arbiter's 10-game run on 8409103 (g10-localstorage.json)
//   test/fixtures/stateless-d86be23-games.json: Arbiter's 10-game run on d86be23 (g10-localstorage.json)
//   test/fixtures/stateless-b82f61c-games.json: Arbiter's 14-game run on b82f61c (g14-localstorage.json)
import fs from 'node:fs';
import path from 'node:path';

const [raw, name = '8586496', file = 'g4-localstorage.json'] = process.argv.slice(2);
const ls = JSON.parse(fs.readFileSync(path.join(raw, file), 'utf8'));
// the browser's compact() (public/js/store.js), kept here so the fixture does not depend on browser code
const compact = (rec) => ({
  id: rec.id, createdAt: rec.createdAt, status: rec.status, result: rec.result, termination: rec.termination,
  humanColor: rec.humanColor, aiColor: rec.aiColor, startFen: rec.startFen, num: rec.num, compact: true, moves: [],
  humanMoves: rec.humanMoves.map(({ ply, at, label, san, bestSan, cpLoss, tags, fenBefore, phase, classification }) => {
    const next = tags?.length ? (rec.moves || []).find((m) => m.ply === ply + 1) : null;
    const reply = next ? { san: next.san, uci: next.uci, label: next.label } : rec.humanMoves.find((h) => h.ply === ply)?.reply;
    return { ply, at, label, san, bestSan, cpLoss, tags, fenBefore, phase, classification, ...(reply ? { reply } : {}) };
  }),
  gameTags: rec.gameTags || [], decisions: [],
});
// a game the browser had already compacted keeps its move list in the run's saved record (<raw>/gNN-record.json), if any
const index = ls['outplayed.games'] ? JSON.parse(ls['outplayed.games']) : [];
const full = new Map(fs.readdirSync(raw).filter((f) => /-record\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(raw, f), 'utf8'))).map((r) => [r.id, r]));
const games = Object.entries(ls).filter(([k]) => k.startsWith('outplayed.game.')).map(([, v]) => (typeof v === 'string' ? JSON.parse(v) : v))
  .map((rec) => ({ ...rec, num: rec.num ?? index.find((x) => x.id === rec.id)?.num }))
  .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  .map((rec) => ({ ...compact(rec), playedMoves: (rec.moves?.length ? rec.moves : full.get(rec.id)?.moves || []).map(({ ply, san, uci, label, color, by }) => ({ ply, san, uci, label, color, by })) }));
const out = { about: `Stateless run on ${name}: the ${games.length} games of one browser profile, compact as sent for history, with move lists. Built by scripts/build-callbacks-fixture.mjs.`, games };
fs.writeFileSync(new URL(`../test/fixtures/stateless-${name}-games.json`, import.meta.url), JSON.stringify(out) + '\n');
console.log(games.map((g) => `${g.id} ${g.humanMoves.length} human moves, ${g.humanMoves.filter((h) => h.tags?.length).length} tagged`).join('\n'));
