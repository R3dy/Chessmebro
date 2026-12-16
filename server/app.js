// OUTPLAYED HTTP API + static UI. Used by `npm start` (server/index.js) and by Vercel (api/index.js).
import express from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import { Chess } from 'chess.js';
import { ROOT, listGames } from './store.js';
import { STATELESS, runWithContext, requestContext } from './runtime.js';
import { publicSettings, saveSettings, unsealSettings } from './settings.js';
import { testConnection } from './llm/index.js';
import { startOpenRouter, makeCallback } from './oauth.js';
import { Game, getGame } from './game.js';
import { VERIFIER_STAMP } from './saved-lines.js';
import { buildProfile } from './profile.js';
import { generateReport, cachedReport } from './report.js';
import { RIVAL, TRASH_LEVELS } from './persona.js';
import { STRENGTHS, DEFAULT_STRENGTH } from './strength.js';
import { publicOrigin, absolutePreviewUrls } from './public-url.js';
import fs from 'node:fs';

const ACCESS_CODE = process.env.OUTPLAYED_ACCESS_CODE || '';
const sameSecret = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

export const app = express();
app.disable('x-powered-by');
// stateless requests carry the current game plus a compact history of earlier games
app.use(express.json({ limit: STATELESS ? '4mb' : '200kb' }));

const nm = (p) => path.join(ROOT, 'node_modules', p);
app.use('/vendor/chessground', express.static(nm('chessground/dist')));
app.use('/vendor/chessground-assets', express.static(nm('chessground/assets')));
app.use('/vendor/chess.js', express.static(nm('chess.js/dist/esm')));
// /launch/ was a second landing page (PR #15, closed); the one landing page is /landing/ (VISION.md v1 line 9).
// vercel.json has the same redirect for the deployed site.
app.get(['/launch', '/launch/', '/launch/*rest'], (req, res) => res.redirect(302, '/landing/'));
// The landing page's link-preview URLs must be absolute (#51): fill in this site's origin. The Vercel build writes
// them into the static file instead (scripts/vendor.mjs), since the CDN serves /landing/ there.
const LANDING = path.join(ROOT, 'public/landing/index.html');
app.get(['/landing/', '/landing/index.html'], (req, res) => {
  res.type('html').set('Cache-Control', 'no-cache').send(absolutePreviewUrls(fs.readFileSync(LANDING, 'utf8'), publicOrigin(req)));
});
app.use(express.static(path.join(ROOT, 'public')));

app.get('/api/meta', (req, res) => res.json({ rival: RIVAL, trashLevels: TRASH_LEVELS, strengths: STRENGTHS.map(({ id, name, desc }) => ({ id, name, desc })), defaultStrength: DEFAULT_STRENGTH, stateless: STATELESS, needAccess: !!ACCESS_CODE, verifier: VERIFIER_STAMP }));

// OpenRouter sends the browser back here as a plain navigation, which cannot carry the access-code header.
// It is guarded instead by the one-time encrypted cookie that /api/auth/openrouter/start (behind the code) set.
app.get('/api/auth/openrouter/callback', makeCallback());

// Optional shared access code (OUTPLAYED_ACCESS_CODE) so a public deployment does not spend your API credits for strangers.
app.use('/api', (req, res, next) => {
  if (!ACCESS_CODE || sameSecret(req.get('x-outplayed-access') || '', ACCESS_CODE)) return next();
  res.status(401).json({ error: 'This deployment needs an access code.', needAccess: true });
});

// Stateless mode: build the request-scoped store from what the browser sent.
const ID_RE = /^g_[\w-]{1,64}$/;
function validRecord(g) {
  return g && typeof g === 'object' && typeof g.id === 'string' && ID_RE.test(g.id) && typeof g.createdAt === 'string'
    && Array.isArray(g.humanMoves);
}
app.use('/api', (req, res, next) => {
  if (!STATELESS) return next();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const c = { games: new Map(), saved: new Set(), settings: unsealSettings(req.get('x-outplayed-settings')) };
  const history = Array.isArray(body.ctx?.history) ? body.ctx.history : [];
  for (const g of history.slice(-200)) if (validRecord(g)) c.games.set(g.id, g);
  const game = body.ctx?.game;
  if (game !== undefined && game !== null) {
    if (!validRecord(game) || !Array.isArray(game.moves) || typeof game.startFen !== 'string') return res.status(400).json({ error: 'The saved game sent by the browser is not valid.' });
    c.games.set(game.id, game);
  }
  runWithContext(c, next);
});

function ndjson(res) {
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  return (obj) => { if (!res.writableEnded) res.write(JSON.stringify(obj) + '\n'); };
}

async function stream(res, fn) {
  const emit = ndjson(res);
  // heartbeats keep proxies and HTTP/1.1 clients from closing a quiet stream while the engine or model works
  const beat = setInterval(() => emit({ type: 'ping' }), 10_000);
  try { await fn(emit); } catch (e) {
    console.error('[stream]', e);
    emit({ type: 'error', message: e.message });
  }
  clearInterval(beat);
  // stateless: hand every record this request changed back to the browser, which is where it lives
  const c = requestContext();
  if (STATELESS && c) for (const id of c.saved) emit({ type: 'sync', game: c.games.get(id) });
  res.end();
}

app.get('/api/settings', (req, res) => res.json(publicSettings()));
app.post('/api/settings', (req, res) => {
  try { res.json(saveSettings(req.body || {})); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/auth/openrouter/start', startOpenRouter);
app.post('/api/settings/test', async (req, res) => {
  try { res.json(await testConnection()); } catch (e) { res.status(200).json({ ok: false, error: e.message }); }
});

app.post('/api/game/new', (req, res) => {
  const { humanColor = 'w', fen = '', trash = 2, strength } = req.body || {};
  // stateless: the browser numbers its own games (game numbers as the player sees them, see game-numbers.js)
  const num = STATELESS ? Number(req.body?.ctx?.num) : undefined;
  let g;
  try {
    if (fen) new Chess(String(fen).trim());
    g = Game.create({ humanColor: humanColor === 'b' ? 'b' : 'w', fen: String(fen || ''), trash: Number(trash) || 0, strength: String(strength || ''), num });
  } catch (e) { return res.status(400).json({ error: `Invalid position: ${e.message}` }); }
  stream(res, async (emit) => {
    emit({ type: 'game', state: g.publicState() });
    // 'ready': the player may move now; the intro may still be streaming. Stateless: send the record first, so the
    // browser's copy holds Voss's first move before it posts the player's.
    await g.start(emit, { onReady: () => {
      if (STATELESS) emit({ type: 'sync', game: g.rec });
      emit({ type: 'ready' });
    } });
  });
});

app.get('/api/game/latest', (req, res) => {
  if (STATELESS) return res.json(null); // the browser knows its own games
  const last = listGames().filter((x) => x.status === 'active').at(-1);
  if (!last) return res.json(null);
  res.json(getGame(last.id).publicState());
});

const withGame = (handler) => (req, res) => {
  let g;
  try { g = getGame(req.params.id); } catch (e) { return res.status(400).json({ error: `Could not load that game: ${e.message}` }); }
  if (!g) return res.status(404).json({ error: 'Game not found' });
  return handler(g, req, res);
};

app.get('/api/game/:id', withGame((g, req, res) => res.json(g.publicState())));
// stateless: when loading changed the record (its saved lines re-checked by a newer verifier, #44), hand it back
app.post('/api/game/:id/state', withGame((g, req, res) => {
  const c = requestContext();
  res.json({ ...g.publicState(), ...(STATELESS && c?.saved.has(g.rec.id) ? { sync: g.rec } : {}) });
}));
app.post('/api/game/:id/move', withGame((g, req, res) => {
  const { from, to, promotion } = req.body || {};
  if (!/^[a-h][1-8]$/.test(from || '') || !/^[a-h][1-8]$/.test(to || '')) return res.status(400).json({ error: 'Bad move' });
  if (promotion != null && !/^[qrbn]$/.test(promotion)) return res.status(400).json({ error: 'Bad promotion piece' });
  stream(res, (emit) => g.humanMove({ from, to, promotion }, emit));
}));
// Safety check while the player picks a move: engine-verified warning only, nothing is played or saved.
app.post('/api/game/:id/check', withGame(async (g, req, res) => {
  const { from, to, promotion } = req.body || {};
  if (!/^[a-h][1-8]$/.test(from || '') || !/^[a-h][1-8]$/.test(to || '')) return res.status(400).json({ error: 'Bad move' });
  if (promotion != null && !/^[qrbn]$/.test(promotion)) return res.status(400).json({ error: 'Bad promotion piece' });
  try { res.json(await g.checkMove({ from, to, promotion })); } catch (e) { res.status(500).json({ error: e.message }); }
}));
app.post('/api/game/:id/ask', withGame((g, req, res) => stream(res, (emit) => g.ask(String(req.body?.question || '').slice(0, 500), emit))));
app.post('/api/game/:id/resign', withGame((g, req, res) => stream(res, (emit) => g.resign(emit))));
app.post('/api/game/:id/trash', withGame((g, req, res) => {
  g.setTrash(req.body?.level);
  res.json({ trash: g.rec.trash, game: STATELESS ? g.rec : undefined });
}));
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

app.get('/api/games', (req, res) => res.json(listGames().map((g) => ({ id: g.id, createdAt: g.createdAt, humanColor: g.humanColor, status: g.status, result: g.result, plies: g.moves?.length || 0 }))));

const profileView = () => {
  const p = buildProfile();
  return { ...p, evidence: undefined, tags: p.tags.map((t) => ({ ...t, examples: t.examples.map(({ fen, ...e }) => e) })) };
};
app.get('/api/profile', (req, res) => res.json(profileView()));
app.post('/api/profile', (req, res) => res.json(profileView()));
app.get('/api/report', (req, res) => res.json(cachedReport()));
app.post('/api/report', async (req, res) => {
  try { res.json(await generateReport()); } catch (e) { res.status(500).json({ error: e.message }); }
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
// Anything else is not a page: a real 404 with a way back to the game. On Vercel, every path the CDN has no file for
// is rewritten here (vercel.json), so this is the 404 there too. Read through import.meta.url so the function bundle
// includes the file.
const NOT_FOUND = fs.readFileSync(new URL('../public/404.html', import.meta.url), 'utf8');
app.use((req, res) => {
  res.status(404);
  if (req.method === 'GET' || req.method === 'HEAD') return res.type('html').set('Cache-Control', 'no-cache').send(NOT_FOUND);
  res.json({ error: 'Not found' });
});

export default app;
