// OUTPLAYED server: static UI + JSON/NDJSON API. Run: npm start  (http://localhost:3000)
import express from 'express';
import path from 'node:path';
import { Chess } from 'chess.js';
import { ROOT, listGames } from './store.js';
import { publicSettings, saveSettings } from './settings.js';
import { testConnection } from './llm/index.js';
import { Game, getGame } from './game.js';
import { buildProfile } from './profile.js';
import { generateReport, cachedReport } from './report.js';
import { warmEngines } from './engine.js';
import { RIVAL, TRASH_LEVELS } from './persona.js';

const app = express();
app.use(express.json({ limit: '200kb' }));

const nm = (p) => path.join(ROOT, 'node_modules', p);
app.use('/vendor/chessground', express.static(nm('chessground/dist')));
app.use('/vendor/chessground-assets', express.static(nm('chessground/assets')));
app.use('/vendor/chess.js', express.static(nm('chess.js/dist/esm')));
app.use(express.static(path.join(ROOT, 'public')));

function ndjson(res) {
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const emit = (obj) => { if (!res.writableEnded) res.write(JSON.stringify(obj) + '\n'); };
  return emit;
}

async function stream(res, fn) {
  const emit = ndjson(res);
  try { await fn(emit); } catch (e) {
    console.error('[stream]', e);
    emit({ type: 'error', message: e.message });
  }
  res.end();
}

app.get('/api/meta', (req, res) => res.json({ rival: RIVAL, trashLevels: TRASH_LEVELS }));
app.get('/api/settings', (req, res) => res.json(publicSettings()));
app.post('/api/settings', (req, res) => {
  try { res.json(saveSettings(req.body || {})); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/settings/test', async (req, res) => {
  try { res.json(await testConnection()); } catch (e) { res.status(200).json({ ok: false, error: e.message }); }
});

app.post('/api/game/new', (req, res) => {
  const { humanColor = 'w', fen = '', trash = 2 } = req.body || {};
  let g;
  try {
    if (fen) new Chess(fen.trim());
    g = Game.create({ humanColor: humanColor === 'b' ? 'b' : 'w', fen, trash: Number(trash) });
  } catch (e) { return res.status(400).json({ error: `Invalid position: ${e.message}` }); }
  stream(res, async (emit) => {
    emit({ type: 'game', state: g.publicState() });
    await g.start(emit);
  });
});

app.get('/api/game/latest', (req, res) => {
  const last = listGames().filter((x) => x.status === 'active').at(-1);
  if (!last) return res.json(null);
  res.json(getGame(last.id).publicState());
});

app.get('/api/game/:id', (req, res) => {
  const g = getGame(req.params.id);
  if (!g) return res.status(404).json({ error: 'not found' });
  res.json(g.publicState());
});

const withGame = (handler) => (req, res) => {
  const g = getGame(req.params.id);
  if (!g) return res.status(404).json({ error: 'Game not found' });
  return handler(g, req, res);
};

app.post('/api/game/:id/move', withGame((g, req, res) => {
  const { from, to, promotion } = req.body || {};
  if (!/^[a-h][1-8]$/.test(from || '') || !/^[a-h][1-8]$/.test(to || '')) return res.status(400).json({ error: 'Bad move' });
  stream(res, (emit) => g.humanMove({ from, to, promotion }, emit));
}));
app.post('/api/game/:id/ask', withGame((g, req, res) => stream(res, (emit) => g.ask(req.body?.question, emit))));
app.post('/api/game/:id/resign', withGame((g, req, res) => stream(res, (emit) => g.resign(emit))));
app.post('/api/game/:id/trash', withGame((g, req, res) => { g.setTrash(req.body?.level); res.json({ trash: g.rec.trash }); }));
app.post('/api/game/:id/resume', withGame((g, req, res) => {
  // resume after a reload: if it's the AI's turn and nothing is running, think again
  stream(res, async (emit) => {
    if (g.busy) return; // work in progress on the server; the client will receive its result by reloading state
    await g.exclusive(async () => {
      if (g.rec.status === 'active' && !g.turnIsHuman) await g.aiTurn(emit);
      else if (g.rec.status === 'active' && !g.ponder) g.startPonder();
    });
  });
}));

app.get('/api/games', (req, res) => res.json(listGames().map((g) => ({ id: g.id, createdAt: g.createdAt, humanColor: g.humanColor, status: g.status, result: g.result, plies: g.moves.length }))));
app.get('/api/profile', (req, res) => {
  const p = buildProfile();
  res.json({ ...p, evidence: undefined, tags: p.tags.map((t) => ({ ...t, examples: t.examples.map(({ fen, ...e }) => e) })) });
});
app.get('/api/report', (req, res) => res.json(cachedReport()));
app.post('/api/report', async (req, res) => {
  try { res.json(await generateReport()); } catch (e) { res.status(500).json({ error: e.message }); }
});

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => {
  console.log(`OUTPLAYED running at http://localhost:${PORT}`);
  warmEngines().then(() => console.log('Engines ready.')).catch((e) => console.error('Engine start failed', e));
});
