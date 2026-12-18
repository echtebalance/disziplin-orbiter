// Token und KI-Schlüssel auf der Seite und im Bot: geprüft, verschlüsselt gespeichert, nie im Klartext.
// Meta wird nachgebaut, keine echten Aufrufe. Datenbank-Teile werden zurückgerollt.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import { connectWithToken, saveAiKey, tokenValidity } from '../src/connect.ts';
import { getApiAccount, disconnectAccount } from '../src/comments.ts';
import { getOrCreateAccount } from '../src/snapshots.ts';
import type { FetchFn } from '../src/meta-api.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';
after(closePool);

const TOKEN = 'IGAA' + 'z'.repeat(60);
const KEY = randomBytes(32);
const fake = (body: unknown, status = 200) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as FetchFn;

async function withAccount(fn: (c: pg.PoolClient, cid: number, accountId: number) => Promise<void>) {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const r = await c.query('INSERT INTO core.customers (telegram_user_id) VALUES (999300001) RETURNING id');
    const cid = Number(r.rows[0].id);
    await fn(c, cid, await getOrCreateAccount(c, cid));
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

test('Falsche Form wird ohne Aufruf abgelehnt', async () => {
  const db = null as never; // wird gar nicht erst benutzt
  assert.deepEqual((await connectWithToken(db, 1, 'hallo', KEY)).ok, false);
  const id = await connectWithToken(db, 1, TOKEN, KEY, { igUserId: '12ab' });
  assert.equal(id.ok || id.reason, 'id');
  const ai = await saveAiKey(db, 1, 'kein-schluessel', KEY);
  assert.equal(ai.ok, false);
  assert.match(tokenValidity(null, 'instagram'), /läuft nicht ab/);
});

test('Token verbinden: Meta lehnt ab → nichts gespeichert; klappt → nur verschlüsselt', { skip }, () =>
  withAccount(async (c, _cid, accountId) => {
    const no = await connectWithToken(c, accountId, TOKEN, KEY, { fetchFn: fake({ error: { message: 'Invalid OAuth access token', code: 190 } }, 400) });
    assert.equal(no.ok, false);
    assert.equal(await getApiAccount(c, accountId), null);

    const ok = await connectWithToken(c, accountId, TOKEN, KEY, { fetchFn: fake({ user_id: '1784000', username: 'Test_Konto' }) });
    assert.ok(ok.ok);
    if (ok.ok) assert.equal(ok.username, 'test_konto');
    const { rows } = await c.query('SELECT token_ciphertext FROM instagram.accounts WHERE id = $1', [accountId]);
    assert.ok(rows[0].token_ciphertext);
    assert.ok(!String(rows[0].token_ciphertext).includes(TOKEN), 'nicht im Klartext');
    assert.equal((await getApiAccount(c, accountId))?.username, 'test_konto');

    await disconnectAccount(c, accountId);
    assert.equal(await getApiAccount(c, accountId), null, 'Trennen löscht den Token');
  }));
