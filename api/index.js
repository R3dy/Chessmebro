// Vercel entry point: the whole API runs as this one function (see vercel.json); static files come from public/.
// The server runs stateless here (server/runtime.js): games live in the browser and travel with each request.
import '../server/serverless.js'; // must stay the first import
import { app } from '../server/app.js';
import { warmEngines } from '../server/engine.js';

// start loading the engines while the first request is being handled
warmEngines().catch((e) => console.error('Engine start failed', e));

export default app;
