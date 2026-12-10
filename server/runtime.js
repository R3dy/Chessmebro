// Where the server runs decides where games live.
//  - Local (`npm start`): games, reports and settings are JSON files under data/.
//  - Stateless (Vercel, or OUTPLAYED_STATELESS=1): no disk and no memory survives between requests, so the
//    browser keeps the games and sends what a request needs; the server works on a request-scoped copy and
//    streams the updated record back ("sync" events).
import { AsyncLocalStorage } from 'node:async_hooks';

export const STATELESS = process.env.OUTPLAYED_STATELESS === '1' || (!!process.env.VERCEL && process.env.OUTPLAYED_STATELESS !== '0');

const als = new AsyncLocalStorage();

// The per-request context: { games: Map<id, record>, saved: Set<id>, settings: object|null }
export function runWithContext(ctx, fn) { return als.run(ctx, fn); }
export function requestContext() { return als.getStore() || null; }
