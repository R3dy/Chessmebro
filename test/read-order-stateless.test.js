// Issue #16, stateless (Vercel) mode: see read-order.shared.js.
process.env.OUTPLAYED_STATELESS = '1';
process.env.OUTPLAYED_SECRET ||= 'unit-test-secret';
await import('./read-order.shared.js');
