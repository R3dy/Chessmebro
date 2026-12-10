// Persistence for games and the cached scouting report.
// Local mode: JSON files under data/. Stateless mode: the request-scoped copy the browser sent (see runtime.js).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATELESS, requestContext } from './runtime.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');
export const DATA_DIR = process.env.OUTPLAYED_DATA_DIR || path.join(ROOT, 'data');
const GAMES_DIR = path.join(DATA_DIR, 'games');
if (!STATELESS) fs.mkdirSync(GAMES_DIR, { recursive: true });

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
export function writeJson(file, obj, mode) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
  if (mode) fs.chmodSync(file, mode);
}

export const paths = {
  settings: path.join(DATA_DIR, 'settings.json'),
  report: path.join(DATA_DIR, 'report.json'),
  game: (id) => path.join(GAMES_DIR, `${id.replace(/[^\w-]/g, '')}.json`),
};

function ctx() {
  const c = requestContext();
  if (!c) throw new Error('No request context for game storage');
  return c;
}

// Every save bumps `rev`, so the browser can tell which copy of a record is newer.
export function saveGame(rec) {
  rec.rev = (rec.rev || 0) + 1;
  if (STATELESS) {
    const c = ctx();
    c.games.set(rec.id, rec);
    c.saved.add(rec.id);
    return;
  }
  writeJson(paths.game(rec.id), rec);
}

export function loadGame(id) {
  if (STATELESS) return requestContext()?.games.get(id) || null;
  return readJson(paths.game(id), null);
}

export function listGames() {
  const all = STATELESS
    ? [...(requestContext()?.games.values() || [])]
    : fs.readdirSync(GAMES_DIR).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(GAMES_DIR, f), null)).filter(Boolean);
  return all.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

// The scouting report is cached on disk locally; in stateless mode the browser keeps it.
export function loadReport() { return STATELESS ? null : readJson(paths.report, null); }
export function saveReport(report) { if (!STATELESS) writeJson(paths.report, report); }
