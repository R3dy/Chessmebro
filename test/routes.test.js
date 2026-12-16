// Pages, link previews and the 404 page on the local server: see routes.shared.js.
delete process.env.OUTPLAYED_STATELESS;
delete process.env.VERCEL;
await import('./routes.shared.js');
