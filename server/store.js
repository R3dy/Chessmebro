// Local JSON persistence (single-user prototype): settings, games, cached reports.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');
export const DATA_DIR = process.env.OUTPLAYED_DATA_DIR || path.join(ROOT, 'data');
const GAMES_DIR = path.join(DATA_DIR, 'games');
fs.mkdirSync(GAMES_DIR, { recursive: true });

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

export function saveGame(rec) { writeJson(paths.game(rec.id), rec); }
export function loadGame(id) { return readJson(paths.game(id), null); }
export function listGames() {
  return fs.readdirSync(GAMES_DIR).filter((f) => f.endsWith('.json'))
    .map((f) => readJson(path.join(GAMES_DIR, f), null)).filter(Boolean)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
