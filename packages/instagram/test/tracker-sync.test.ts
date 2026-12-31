// Tracker auf der Webseite: Abgleich im Hintergrund (syncSoon, syncDone) und ein Reiter fragt nur seine Listen ab (part).
// Instagram ist hier ein Platzhalter für fetch. Zurückgerollt.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import { getOrCreateAccount, importSnapshot } from '../src/snapshots.ts';
import { connectAccount, getApiAccount } from '../src/comments.ts';
import { syncDone, syncIfStale, syncSoon, trackerView } from '../src/tracker.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';
const KEY = randomBytes(32);
const ME = { userId: '1784', username: 'echte_balance', accountType: 'BUSINESS' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
after(closePool);

/** Instagram als Platzhalter: gate hält die Antworten zurück, fail macht daraus einen Fehler */
function fakeMeta(comments: { id: string; username: string; text: string }[]) {
  const real = globalThis.fetch;
  const at = new Date().toISOString();
  let open = () => {};
  const state = { posts: 0, gate: Promise.resolve(), fail: null as null | { message: string; code?: number }, hold() { state.gate = new Promise((ok) => { open = ok; }); }, release() { open(); }, restore() { open(); globalThis.fetch = real; } };
  globalThis.fetch = (async (u: URL) => {
    if (!u.pathname.endsWith('/comments')) state.posts++;
    await state.gate;
    if (state.fail) return json({ error: state.fail }, 400);
    if (u.pathname.endsWith('/comments')) return json({ data: comments.map((c) => ({ ...c, timestamp: at })) });
    return json({ data: [{ id: 'p1', timestamp: at, permalink: 'https://instagram.com/p/p1', comments_count: comments.length }] });
  }) as never;
  return state;
}

async function connected(id: number, fn: (db: pg.PoolClient, cid: number, acc: number, meta: ReturnType<typeof fakeMeta>, comments: { id: string; username: string; text: string }[]) => Promise<void>) {
  const db = await getPool().connect();
  const comments = [{ id: '1', username: 'anna', text: 'Wie viele Sätze?' }];
  const meta = fakeMeta(comments);
  let acc = 0;
  try {
    await db.query('BEGIN');
    const cid = Number((await db.query('INSERT INTO core.customers (telegram_user_id) VALUES ($1) RETURNING id', [id])).rows[0].id);
    acc = await getOrCreateAccount(db, cid);
    await connectAccount(db, acc, ME, 'IGAAgeheim', KEY, 'instagram', null);
    await fn(db, cid, acc, meta, comments);
  } finally {
    meta.release();
    await syncDone(acc); // nichts mehr im Hintergrund, bevor zurückgerollt wird
    meta.restore();
    await db.query('ROLLBACK');
    db.release();
  }
}
const old = (db: pg.PoolClient, acc: number) => db.query(`UPDATE instagram.accounts SET last_sync_at = now() - interval '1 hour' WHERE id = $1`, [acc]);

test('erstes Mal: wartet, weil es noch nichts zu zeigen gibt', { skip }, () => connected(999500081, async (db, cid, acc) => {
  assert.deepEqual(await syncSoon(db, acc, KEY), { syncing: false, error: null });
  assert.equal((await trackerView(db, cid)).unanswered.length, 1);
}));

test('alter Stand: antwortet sofort, zwei Abrufe starten einen Abgleich, danach steht das Neue da', { skip }, () => connected(999500082, async (db, cid, acc, meta, comments) => {
  await syncSoon(db, acc, KEY);
  assert.deepEqual(await syncSoon(db, acc, KEY), { syncing: false, error: null }, 'frisch: nichts zu tun');
  await old(db, acc);
  comments.push({ id: '2', username: 'ben', text: 'Und wie oft?' });
  meta.posts = 0;
  meta.hold();
  assert.deepEqual(await syncSoon(db, acc, KEY), { syncing: true, error: null });
  assert.deepEqual(await syncSoon(db, acc, KEY), { syncing: true, error: null });
  assert.equal((await syncIfStale(db, acc, KEY)).ok, true, 'der Bot wartet nicht auf einen laufenden Abgleich');
  assert.equal((await trackerView(db, cid)).unanswered.length, 1, 'noch der Stand von vorher');
  let done = false;
  const wait = syncDone(acc).then(() => { done = true; });
  await new Promise((ok) => setTimeout(ok, 30));
  assert.equal(done, false, 'syncDone wartet wirklich');
  meta.release();
  await wait;
  assert.equal(meta.posts, 1, 'nur ein Abgleich');
  assert.deepEqual((await trackerView(db, cid)).unanswered.map((u) => u.username).sort(), ['anna', 'ben']);
  assert.deepEqual(await syncSoon(db, acc, KEY), { syncing: false, error: null });
}));

test('Fehler im Hintergrund: beim nächsten Abruf sichtbar, eine Minute Pause, danach wieder', { skip }, (t) => connected(999500083, async (db, cid, acc, meta) => {
  await syncSoon(db, acc, KEY);
  await old(db, acc);
  meta.fail = { message: 'Zu viele Anfragen', code: 4 };
  assert.equal((await syncSoon(db, acc, KEY)).syncing, true);
  await syncDone(acc);
  meta.posts = 0;
  const s = await syncSoon(db, acc, KEY);
  assert.equal(s.syncing, false);
  assert.match(s.error!, /Zu viele Anfragen/);
  assert.equal(meta.posts, 0, 'nicht gleich nochmal fragen');
  assert.equal((await trackerView(db, cid)).unanswered.length, 1, 'der alte Stand bleibt');
  meta.fail = null;
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 61_000);
  assert.deepEqual(await syncSoon(db, acc, KEY), { syncing: true, error: null });
  await syncDone(acc);
  t.mock.restoreAll();
  assert.deepEqual(await syncSoon(db, acc, KEY), { syncing: false, error: null });
}));

test('abgelaufener Token: einmal gemerkt, dann wird nicht mehr gefragt', { skip }, () => connected(999500084, async (db, _cid, acc, meta) => {
  await syncSoon(db, acc, KEY);
  await old(db, acc);
  meta.fail = { message: 'Error validating access token', code: 190 };
  assert.equal((await syncSoon(db, acc, KEY)).syncing, true);
  await syncDone(acc);
  assert.equal((await getApiAccount(db, acc))!.status, 'token_invalid');
  meta.posts = 0;
  assert.deepEqual(await syncSoon(db, acc, KEY), { syncing: false, error: null });
  assert.equal(meta.posts, 0);
}));

test('part: jeder Reiter bekommt genau seine Listen, zusammen ist es die ganze Übersicht', { skip }, () => connected(999500085, async (db, cid, acc, _meta, comments) => {
  comments.push({ id: '2', username: 'Ben', text: 'Stark!' }, { id: '3', username: 'ben', text: 'Weiter so' });
  await syncSoon(db, acc, KEY);
  const list = (...names: string[]) => names.map((username) => ({ username, followedAt: null }));
  await importSnapshot(db, acc, list('anna'), list('anna', 'ben', 'carla')); // ben und carla folgen nicht zurück, nur ben hat kommentiert
  const all = await trackerView(db, cid);
  const [c, p, s] = await Promise.all((['comments', 'people', 'settings'] as const).map((part) => trackerView(db, cid, { part })));
  const lists = ['top', 'snoozed', 'neglected', 'unanswered'] as const;
  assert.ok(all.top.length && all.unanswered.length && all.newcomers.length);
  assert.deepEqual(all.commentedNonFollowers, ['ben']);
  for (const k of [...lists, 'unansweredTotal', 'goals'] as const) assert.deepEqual((c as never)[k], (all as never)[k], k);
  for (const k of ['newcomers', 'commentedNonFollowers'] as const) { assert.deepEqual(p![k], all[k], k); assert.deepEqual(c![k], [], k); assert.deepEqual(s![k], [], k); }
  for (const k of lists) { assert.deepEqual(p![k], [], k); assert.deepEqual(s![k], [], k); }
  for (const v of [c, p, s]) assert.deepEqual([v!.username, v!.notify, v!.connected], [all.username, all.notify, true]);
}));
