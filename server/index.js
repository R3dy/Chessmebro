// OUTPLAYED local server. Run: npm start  (http://localhost:3000)
import { app } from './app.js';
import { warmEngines } from './engine.js';

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => {
  console.log(`OUTPLAYED running at http://localhost:${PORT}`);
  warmEngines().then(() => console.log('Engines ready.')).catch((e) => console.error('Engine start failed', e));
});
