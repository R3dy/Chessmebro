// Pages, link previews and the 404 page in stateless (Vercel) mode: see routes.shared.js.
process.env.OUTPLAYED_STATELESS = '1';
process.env.OUTPLAYED_SECRET ||= 'unit-test-secret';
await import('./routes.shared.js');
