// Build step for static hosting (Vercel): copy the browser libraries the UI imports into public/vendor,
// so they are served from the CDN. `npm start` serves the same files straight from node_modules.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOrigin, absolutePreviewUrls } from '../server/public-url.js';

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

// Link previews need absolute og:image / og:url (#51). On Vercel the CDN serves public/landing/index.html as is, so
// write this deployment's origin into it here (a fresh checkout each build). Locally the server fills it in per request.
if (process.env.VERCEL) {
  const origin = buildOrigin();
  const file = path.join(root, 'public/landing/index.html');
  if (origin) {
    fs.writeFileSync(file, absolutePreviewUrls(fs.readFileSync(file, 'utf8'), origin));
    console.log(`landing preview URLs -> ${origin}`);
  } else console.warn('No public origin at build time: landing preview URLs stay relative.');
}
