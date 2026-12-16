// The site's public origin, and absolute link-preview URLs (#51): Open Graph wants og:image as an absolute URL, and
// several preview crawlers ignore a relative one. Used by the server (from the request) and by the Vercel build.

const trimOrigin = (s) => String(s || '').trim().replace(/\/+$/, '');

// OUTPLAYED_PUBLIC_URL if set, else the host the request came in on.
export function publicOrigin(req) {
  const fixed = trimOrigin(process.env.OUTPLAYED_PUBLIC_URL);
  if (fixed) return fixed;
  const proto = String(req.get('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
  return `${proto === 'https' ? 'https' : 'http'}://${req.get('x-forwarded-host')?.split(',')[0].trim() || req.get('host')}`;
}

// At build time there is no request: OUTPLAYED_PUBLIC_URL, else Vercel's production domain, else this deployment's URL.
export function buildOrigin(env = process.env) {
  const fixed = trimOrigin(env.OUTPLAYED_PUBLIC_URL);
  if (fixed) return fixed;
  const host = trimOrigin(env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL);
  return host ? `https://${host.replace(/^https?:\/\//, '')}` : '';
}

// Rewrites root-relative og:image / og:url / twitter:image values to absolute URLs on `origin`.
const PREVIEW_META = /(<meta\s+(?:property|name)="(?:og:image|og:url|twitter:image)"\s+content=")(\/[^"]*)"/g;
export function absolutePreviewUrls(html, origin) {
  const o = trimOrigin(origin);
  return o ? html.replace(PREVIEW_META, (_, head, p) => `${head}${o}${p}"`) : html;
}
