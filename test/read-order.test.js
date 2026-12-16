// Issue #16, local server: see read-order.shared.js.
delete process.env.OUTPLAYED_STATELESS;
delete process.env.VERCEL;
await import('./read-order.shared.js');
