// Instagram auf der Webseite: Überblick, Abhaken mit Tageslimit, Rückgängig. Gegen die lokale Datenbank, zurückgerollt.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import { getOrCreateAccount, importSnapshot, markCleanup } from '../src/snapshots.ts';
import { igOverview, igMark, igUndo, igRecentMarks, igProtected, igRestart, igImportZip, igSaveJson, igImportPending, DAILY_LIMIT, TODAY_FIELDS, trackerToday } from '../src/console.ts';
import { connectAccount } from '../src/comments.ts';
import { trackerSnooze } from '../src/tracker.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';
const list = (...names: string[]) => names.map((username) => ({ username, followedAt: null }));
const TZ = 'Europe/Vienna';
after(closePool);

async function withCustomer(fn: (c: pg.PoolClient, cid: number, acc: number) => Promise<void>) {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const cid = Number((await c.query('INSERT INTO core.customers (telegram_user_id) VALUES (999000077) RETURNING id')).rows[0].id);
    await fn(c, cid, await getOrCreateAccount(c, cid));
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

test('Heute im Bot: Entfolgen erst mit Export, Kommentare und Melden nur mit verbundenem Tracker, alle gezählt', { skip }, () =>
  withCustomer(async (c, cid, acc) => {
    const none = { available: ['habits'], tokenInvalid: false, unfollow: null, comments: null, people: null };
    assert.deepEqual(await trackerToday(c, cid, TZ, true, TODAY_FIELDS), none, 'ohne Export und ohne Verbindung');
    await importSnapshot(c, acc, list('fan'), list('fan', 'a', 'b'));
    assert.deepEqual(await trackerToday(c, cid, TZ, false, TODAY_FIELDS), { ...none, available: ['habits', 'unfollow'], unfollow: { today: 0, open: 2 } });
    await igMark(c, cid, TZ, 'a', 'unfollowed');
    assert.deepEqual((await trackerToday(c, cid, TZ, true, TODAY_FIELDS)).unfollow, { today: 1, open: 1 });

    await connectAccount(c, acc, { userId: '1784', username: 'ich', accountType: 'BUSINESS' }, 'IGAAgeheim', randomBytes(32), 'instagram', new Date(Date.now() + 86_400_000));
    await c.query(`INSERT INTO instagram.posts (account_id, media_id, posted_at) VALUES ($1, 'm1', now())`, [acc]);
    // 60 Fragen von anna (die älteste 10 Tage alt), 2 von ben, eine beantwortete von carla
    await c.query(`INSERT INTO instagram.comments (account_id, comment_id, media_id, username, text, commented_at, emoji_only)
      SELECT $1::bigint, 'a' || i, 'm1', 'anna', 'Frage', now() - make_interval(hours => i * 4), false FROM generate_series(1, 60) i
      UNION ALL SELECT $1::bigint, 'b' || i, 'm1', 'Ben', 'Frage', now(), false FROM generate_series(1, 2) i`, [acc]);
    await c.query(`INSERT INTO instagram.comments (account_id, comment_id, media_id, username, text, commented_at, emoji_only, answered_at)
      VALUES ($1, 'c1', 'm1', 'carla', 'Frage', now(), false, now())`, [acc]);
    const t = await trackerToday(c, cid, TZ, true, TODAY_FIELDS);
    assert.deepEqual(t.available, ['habits', 'comments', 'people', 'unfollow']);
    assert.equal(t.comments!.count, 62, 'nicht bei 50 Schluss');
    assert.equal(Math.round((Date.now() - Date.parse(t.comments!.oldest!)) / 86_400_000), 10);
    assert.deepEqual(t.people, { count: 3, waiting: 1, top: [
      { username: 'anna', count: 60, waiting: true }, { username: 'ben', count: 2, waiting: false }, { username: 'carla', count: 1, waiting: false },
    ] });
    await trackerSnooze(c, cid, 'anna');
    assert.deepEqual([(await trackerToday(c, cid, TZ, true, ['people'])).people!.count, (await trackerToday(c, cid, TZ, true, ['people'])).people!.waiting], [2, 0], 'abgehakt');
    // ben kommentierte 3 Mal bei einem Beitrag, der nicht mehr unter den neuesten 25 ist: wartet, zählt mit, macht die Kommentare aber nicht rot
    await c.query(`INSERT INTO instagram.posts (account_id, media_id, posted_at) SELECT $1::bigint, 'n' || i, now() - make_interval(hours => i) FROM generate_series(1, 25) i`, [acc]);
    await c.query(`INSERT INTO instagram.posts (account_id, media_id, posted_at) VALUES ($1, 'alt', now() - interval '29 days')`, [acc]);
    await c.query(`INSERT INTO instagram.comments (account_id, comment_id, media_id, username, text, commented_at, emoji_only)
      SELECT $1::bigint, 'd' || i, 'alt', 'dora', 'Frage', now() - interval '28 days', false FROM generate_series(1, 3) i`, [acc]);
    const old = await trackerToday(c, cid, TZ, true, TODAY_FIELDS);
    assert.deepEqual([old.people!.count, old.people!.waiting, old.people!.top.at(-1)], [3, 1, { username: 'dora', count: 3, waiting: true }]);
    assert.equal(old.comments!.count, 65);
    assert.equal(Math.round((Date.now() - Date.parse(old.comments!.oldest!)) / 86_400_000), 10, 'der 28 Tage alte lässt sich nicht mehr abgleichen');
    assert.equal(old.tokenInvalid, false);
    await c.query(`UPDATE instagram.accounts SET status = 'token_invalid' WHERE id = $1`, [acc]);
    assert.equal((await trackerToday(c, cid, TZ, true, TODAY_FIELDS)).tokenInvalid, true);
    const some = await trackerToday(c, cid, TZ, true, ['habits']);
    assert.deepEqual([some.comments, some.people, some.unfollow, some.available.length], [null, null, null, 4], 'nicht gewählt: nicht berechnet');
    assert.deepEqual((await trackerToday(c, cid, TZ, false, TODAY_FIELDS)).available, ['habits', 'unfollow'], 'ohne Freischaltung keine Tracker-Zahlen');
  }));

test('Überblick ohne Export ist leer', { skip }, () =>
  withCustomer(async (c, cid) => {
    const o = await igOverview(c, cid, TZ);
    assert.equal(o.empty, true);
    assert.deepEqual(o.list, []);
    assert.equal(o.lost, null);
  }));

test('abhaken, behalten, rückgängig und Tageslimit', { skip }, () =>
  withCustomer(async (c, cid, acc) => {
    const many = Array.from({ length: DAILY_LIMIT + 2 }, (_, i) => `user${i}`);
    await importSnapshot(c, acc, list('fan'), list('fan', ...many));
    const o = await igOverview(c, cid, TZ);
    assert.equal(o.empty, false);
    assert.equal(o.open, many.length);
    assert.equal(o.today, 0);

    assert.deepEqual(await igMark(c, cid, TZ, 'fan', 'unfollowed'), { ok: false, reason: 'unknown' }, 'folgt zurück, steht nicht in der Liste');
    assert.deepEqual(await igMark(c, cid, TZ, 'user0', 'weg'), { ok: false, reason: 'name' });
    assert.deepEqual(await igMark(c, cid, TZ, '@User0', 'keep'), { ok: true }, '@ und Großschreibung egal');
    // die Pause nach 5 steht in unfollow.test.ts, hier zählt nur der Tag
    for (const u of many.slice(1, DAILY_LIMIT + 1)) await markCleanup(c, acc, u, 'unfollowed');
    assert.deepEqual(await igMark(c, cid, TZ, many.at(-1), 'unfollowed'), { ok: false, reason: 'day', text: 'Für heute genug (20 am Tag). Morgen geht es weiter.' });
    assert.ok((await igMark(c, cid, TZ, many.at(-1), 'keep')).ok, 'behalten zählt nicht ins Limit');

    const after = await igOverview(c, cid, TZ);
    assert.equal(after.today, DAILY_LIMIT);
    assert.equal(after.open, 0);
    assert.equal((await igRecentMarks(c, cid)).length, many.length);

    assert.equal(await igUndo(c, cid, 'user0'), 'user0');
    assert.equal(await igUndo(c, cid, 'user0'), null);
    assert.deepEqual((await igOverview(c, cid, TZ)).list.map((n) => n.username), ['user0']);
  }));

test('🔒 schützen (auch schon behaltene), neu abhaken über die Webseite', { skip }, () =>
  withCustomer(async (c, cid, acc) => {
    await importSnapshot(c, acc, list('fan'), list('fan', 'a', 'b', 'c'));
    assert.deepEqual(await igMark(c, cid, TZ, 'a', 'protect'), { ok: true });
    assert.deepEqual(await igMark(c, cid, TZ, 'b', 'keep'), { ok: true });
    assert.deepEqual(await igMark(c, cid, TZ, 'b', 'protect'), { ok: true }, 'behaltene aus „Zuletzt abgehakt“ schützen');
    assert.deepEqual(await igMark(c, cid, TZ, 'b', 'keep'), { ok: false, reason: 'unknown' }, 'geschützt steht nicht mehr in der Liste');
    assert.deepEqual(await igMark(c, cid, TZ, 'c', 'unfollowed'), { ok: true });
    assert.deepEqual((await igProtected(c, cid)).map((p) => p.username).sort(), ['a', 'b']);
    assert.deepEqual((await igRecentMarks(c, cid)).map((m) => m.username), ['c'], 'geschützte stehen extra');
    let o = await igOverview(c, cid, TZ);
    assert.deepEqual([o.protected, o.restartable, o.open], [2, 1, 0]);

    await igRestart(c, cid);
    o = await igOverview(c, cid, TZ);
    assert.deepEqual(o.list.map((n) => n.username), ['c']);
    assert.deepEqual([o.protected, o.restartable, o.today], [2, 0, 1]);
    assert.deepEqual(await igRecentMarks(c, cid), [], 'alte Häkchen gelten nicht mehr');
  }));

test('ZIP-Import: kaputte Datei gibt eine Meldung', async () => {
  const r = await igImportZip(1, new Uint8Array([1, 2, 3]));
  assert.equal(r.ok, false);
});

test('nur JSON-Dateien: erst merken, dann einlesen; fehlt eine, wird nichts verworfen', { skip }, async () => {
  const c = await getPool().connect();
  const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
  const entry = (u: string) => ({ string_list_data: [{ value: u, timestamp: 1700000000 }] });
  try {
    await c.query('BEGIN');
    const cid = Number((await c.query('INSERT INTO core.customers (telegram_user_id) VALUES (999000078) RETURNING id')).rows[0].id);
    assert.equal((await igSaveJson(c, cid, 'bild.json', enc([]))).ok, false, 'falscher Dateiname');
    assert.equal((await igSaveJson(c, cid, 'following.json', new TextEncoder().encode('kein json'))).ok, false);
    assert.deepEqual(await igSaveJson(c, cid, 'C:\\Downloads\\following.json', enc({ relationships_following: [entry('anna'), entry('ben')] })),
      { ok: true, name: 'following.json', count: 2 });
    // igImportPending läuft in eigener Transaktion: hier nur prüfen, dass etwas gemerkt ist
    const { rows } = await c.query('SELECT filename FROM instagram.pending_uploads p JOIN instagram.accounts a ON a.id = p.account_id WHERE a.customer_id = $1', [cid]);
    assert.deepEqual(rows.map((r) => r.filename), ['following.json']);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
});

test('nur JSON-Dateien: fehlt followers_1.json, wird gewartet; dann klappt der Import', { skip }, async () => {
  // igImportPending hat eine eigene Transaktion, darum ein echter Testkunde, der am Ende gelöscht wird
  const db = getPool();
  const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
  const entry = (u: string) => ({ string_list_data: [{ value: u, timestamp: 1700000000 }] });
  const cid = Number((await db.query('INSERT INTO core.customers (telegram_user_id) VALUES (999000079) RETURNING id')).rows[0].id);
  try {
    assert.ok((await igSaveJson(db, cid, 'following.json', enc({ relationships_following: [entry('anna'), entry('ben')] }))).ok);
    assert.deepEqual(await igImportPending(cid), { ok: false, missing: ['followers_1.json'] });
    assert.ok((await igSaveJson(db, cid, 'followers_1.json', enc([entry('anna')]))).ok);
    const r = await igImportPending(cid);
    assert.equal(r.ok, true);
    const o = await igOverview(db, cid, TZ);
    assert.deepEqual(o.list.map((n) => n.username), ['ben']);
    assert.deepEqual(await igImportPending(cid), { ok: false, missing: ['following.json', 'followers_1.json'] }, 'danach ist nichts mehr gemerkt');
  } finally {
    await db.query('DELETE FROM core.customers WHERE id = $1', [cid]);
  }
});
