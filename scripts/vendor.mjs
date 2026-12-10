// Build step for static hosting (Vercel): copy the browser libraries the UI imports into public/vendor,
// so they are served from the CDN. `npm start` serves the same files straight from node_modules.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const copies = [
  ['node_modules/chessground/dist', 'public/vendor/chessground'],
  ['node_modules/chessground/assets', 'public/vendor/chessground-assets'],
  ['node_modules/chess.js/dist/esm', 'public/vendor/chess.js'],
];
fs.rmSync(path.join(root, 'public/vendor'), { recursive: true, force: true });
for (const [from, to] of copies) {
  fs.cpSync(path.join(root, from), path.join(root, to), { recursive: true, filter: (src) => !src.endsWith('.d.ts') });
  console.log(`copied ${from} -> ${to}`);
}
