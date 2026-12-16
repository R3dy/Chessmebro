// #44 on stateless servers (Vercel): the browser sends its saved record; loading it re-checks the saved lines and the
// /state response carries the updated record back (`sync`), so the browser stores it and shows the new receipts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

process.env.OUTPLAYED_STATELESS = '1';
const { app } = await import('../server/app.js');
const { VERIFIER_STAMP } = await import('../server/saved-lines.js');
const { games } = JSON.parse(fs.readFileSync(new URL('./fixtures/c64b42f-games.json', import.meta.url), 'utf8'));

test('stateless /state re-checks the saved lines and hands the updated record back', async () => {
  const server = app.listen(0);
  const port = server.address().port;
  try {
    const game = games.find((g) => g.id === 'g_20261216080032_70bcfab1');
    const history = games.filter((g) => g.id !== game.id);
    const res = await fetch(`http://127.0.0.1:${port}/api/game/${game.id}/state`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ctx: { game, history } }) });
    assert.equal(res.status, 200);
    const st = await res.json();
    const e = st.transcript.find((x) => x.kind === 'intro');
    assert.ok(!e.text.includes('cxd5'), 'the cxd5 sentence is withheld');
    assert.ok(e.verification.removed.some((r) => r.bad.includes('cxd5')));
    assert.ok(st.sync, 'the updated record comes back');
    assert.equal(st.sync.verifiedWith, VERIFIER_STAMP);
    assert.ok(st.sync.rev > game.rev, 'newer than the browser copy');
    // sent again with the stamped record: nothing to re-check, nothing to sync
    const again = await (await fetch(`http://127.0.0.1:${port}/api/game/${game.id}/state`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ctx: { game: st.sync, history } }) })).json();
    assert.equal(again.sync, undefined);
  } finally { server.close(); }
});
