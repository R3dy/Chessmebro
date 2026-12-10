// Imported first by serverless entry points (api/index.js): a function has no writable disk and keeps nothing
// between requests, so the server must run stateless even if the platform's VERCEL variable is not exposed.
process.env.OUTPLAYED_STATELESS ??= '1';
