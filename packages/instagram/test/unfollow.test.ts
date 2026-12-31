// Entfolgen: 5 in Folge, dann Pause, 20 am Tag, Abstand zum eigenen Beitrag, Erinnerungen. Gegen die lokale Datenbank, zurückgerollt.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import { getNotification, setNotification } from '@echte-balance/core/notifications';
import { getOrCreateAccount, importSnapshot, markCleanup } from '../src/snapshots.ts';
import { igMark, igOverview, igUndo } from '../src/console.ts';
import {
  dueReminder, nearPost, reminderPlan, reminderTimes, runLength, saveUnfollowReminder, takeUnfollowReminder, unfollowReminder, unfollowReminderCustomers, unfollowState, UNFOLLOW,
} from '../src/unfollow.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';
const TZ = 'Europe/Vienna';
const list = (...names: string[]) => names.map((username) => ({ username, followedAt: null }));
const min = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
after(closePool);

async function withList(fn: (c: pg.PoolClient, cid: number, acc: number) => Promise<void>) {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const cid = Number((await c.query('INSERT INTO core.customers (telegram_user_id, timezone) VALUES (999000078, $1) RETURNING id', [TZ])).rows[0].id);
    const acc = await getOrCreateAccount(c, cid);
    await importSnapshot(c, acc, list('fan'), list('fan', ...Array.from({ length: 40 }, (_, i) => `u${i}`)));
    await fn(c, cid, acc);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}
/** Häkchen so tun, als wären sie früher gesetzt worden */
const age = (c: pg.PoolClient, acc: number, minutes: number) =>
  c.query(`UPDATE instagram.cleanup SET updated_at = updated_at - make_interval(mins => $2) WHERE account_id = $1`, [acc, minutes]);

test('Folge: Lücken unter zwei Stunden gehören zusammen', () => {
  const now = new Date('2026-12-28T12:00:00Z');
  const ago = (...m: number[]) => m.map((x) => new Date(now.getTime() - x * 60_000));
  assert.equal(runLength([], now), 0);
  assert.equal(runLength(ago(1, 2, 3), now), 3);
  assert.equal(runLength(ago(119, 238, 400), now), 2);
  assert.equal(runLength(ago(120, 121), now), 0, 'nach genau zwei Stunden beginnt eine neue Folge');
});

test('höchstens 5 in Folge, dann zwei Stunden Pause; behalten geht immer', { skip }, () =>
  withList(async (c, cid, acc) => {
    assert.deepEqual(await unfollowState(c, acc, TZ), { today: 0, left: 5, run: 0, wait: null });
    for (let i = 0; i < 5; i++) assert.deepEqual(await igMark(c, cid, TZ, `u${i}`, 'unfollowed'), { ok: true });
    const r = await igMark(c, cid, TZ, 'u5', 'unfollowed');
    assert.ok(!r.ok && r.reason === 'block' && /Pause bis \d\d:\d\d Uhr/.test(r.text));
    assert.deepEqual(await igMark(c, cid, TZ, 'u5', 'keep'), { ok: true });
    const o = await igOverview(c, cid, TZ);
    const wait = o.unfollow.wait!;
    assert.equal(o.block, 5);
    assert.ok(Math.abs(Date.parse(wait.until!) - Date.now() - UNFOLLOW.pauseMin * 60_000) < 10_000);
    // eins zurückgenommen: einer geht wieder
    await igUndo(c, cid, 'u4');
    assert.equal((await unfollowState(c, acc, TZ)).left, 1);
    await igMark(c, cid, TZ, 'u4', 'unfollowed');
    await age(c, acc, 119);
    assert.equal((await unfollowState(c, acc, TZ)).wait?.reason, 'block');
    await age(c, acc, 1);
    assert.deepEqual([(await unfollowState(c, acc, TZ)).left, (await unfollowState(c, acc, TZ)).wait], [5, null]);
  }));

test('zwei Stunden Abstand zum eigenen Beitrag', { skip }, () =>
  withList(async (c, cid, acc) => {
    await c.query(`INSERT INTO instagram.posts (account_id, media_id, posted_at) VALUES ($1, 'alt', now() - interval '3 hours'), ($1, 'morgen', now() + interval '1 day')`, [acc]);
    assert.equal((await unfollowState(c, acc, TZ)).wait, null);
    await c.query(`INSERT INTO instagram.posts (account_id, media_id, posted_at) VALUES ($1, 'neu', now() - interval '30 minutes')`, [acc]);
    const r = await igMark(c, cid, TZ, 'u1', 'unfollowed');
    assert.ok(!r.ok && r.reason === 'post');
    const until = Date.parse((await unfollowState(c, acc, TZ)).wait!.until!);
    assert.ok(Math.abs(until - Date.now() - 90 * 60_000) < 10_000);
    // Pause und Post zugleich: es gilt, was länger dauert
    for (let i = 0; i < 5; i++) await markCleanup(c, acc, `u${i}`, 'unfollowed');
    assert.equal((await unfollowState(c, acc, TZ)).wait!.reason, 'block');
  }));

test('Post-Zeit verschiebt Erinnerungen', () => {
  assert.ok(nearPost(min('17:00'), '18:00') && nearPost(min('19:59'), '18:00'));
  assert.ok(!nearPost(min('16:00'), '18:00') && !nearPost(min('20:00'), '18:00') && !nearPost(5, null));
  assert.ok(nearPost(min('00:30'), '23:30') && nearPost(min('23:00'), '00:30'), 'über Mitternacht');
  const times = ['09:00', '12:30', '16:00', '19:30'];
  assert.equal(dueReminder({ times, post: null }, min('08:59')), null);
  assert.equal(dueReminder({ times, post: null }, min('12:29')), '09:00');
  assert.equal(dueReminder({ times, post: null }, min('12:30')), '12:30');
  assert.equal(dueReminder({ times, post: null }, min('22:00')), null, 'nie in die Nacht');
  assert.equal(dueReminder({ times: ['23:00'], post: null }, min('23:05')), '23:00', 'außer man hat es so gewählt');
  assert.deepEqual(reminderPlan({ times, post: null }).map((p) => p.at), times);
  assert.deepEqual(reminderPlan({ times, post: '18:00' }).map((p) => p.at), ['09:00', '12:30', '16:00', '20:00']);
  assert.deepEqual(reminderPlan({ times: ['17:00', '19:00'], post: '18:00' }).map((p) => p.at), [null, '20:00']);
  assert.deepEqual(reminderPlan({ times: ['16:01'], post: '18:00' }).map((p) => p.at), ['20:00']);
  assert.deepEqual(reminderPlan({ times, post: '17:25' }).map((p) => p.at), ['09:00', '12:30', '19:25', '21:25'], 'nicht zwei kurz hintereinander');
  assert.deepEqual(reminderPlan({ times: ['09:00', '10:00'], post: null }).map((p) => p.at), ['09:00', '11:00']);
  assert.equal(reminderTimes({ times, post: '18:00' }), '09:00, 12:30, 16:00 und 20:00');
  assert.equal(reminderTimes({ times: ['19:30'], post: '20:00' }), '');
});

test('Erinnerungen: aus, bis man sie einschaltet; Uhrzeiten prüfen', { skip }, () =>
  withList(async (c, cid) => {
    const mine = async () => (await unfollowReminderCustomers(c)).filter((x) => x.customerId === cid).length;
    assert.deepEqual(await unfollowReminder(c, cid), { on: false, times: ['09:00', '12:30', '16:00', '19:30'], post: null });
    assert.equal(await mine(), 0);
    for (const bad of [{ times: [] }, { times: ['25:00'] }, { times: ['1', '2'] }, { times: 'x' }, { times: ['01:00', '02:00', '03:00', '04:00', '05:00'] }, { post: 'abends' }]) {
      assert.equal(await saveUnfollowReminder(c, cid, TZ, bad), false, JSON.stringify(bad));
    }
    assert.ok(await saveUnfollowReminder(c, cid, TZ, { on: true, times: ['20:00', '08:00', '20:00'], post: '18:00' }));
    assert.deepEqual(await unfollowReminder(c, cid), { on: true, times: ['08:00', '20:00'], post: '18:00' });
    assert.equal(await mine(), 1);
    assert.ok(await saveUnfollowReminder(c, cid, TZ, { post: null }));
    assert.deepEqual((await unfollowReminder(c, cid)).times, ['08:00', '20:00'], 'das andere bleibt');
    assert.equal((await getNotification(c, cid, 'ig_unfollow', { enabled: false, localTime: null, options: {} })).enabled, true);
  }));

test('beim Einschalten kommt nicht gleich eine Nachricht für vergangene Uhrzeiten', { skip }, () =>
  withList(async (c, cid) => {
    await saveUnfollowReminder(c, cid, TZ, { on: true, times: ['00:00'] });
    const { rows } = await c.query(`SELECT ref, sent_at < now() - interval '2 hours' AS old FROM core.notification_log WHERE customer_id = $1 AND kind = 'ig_unfollow'`, [cid]);
    assert.equal(rows.length, 1);
    assert.match(rows[0].ref, /^\d{4}-\d\d-\d\d:00:00$/);
    assert.equal(rows[0].old, true, 'die nächste Erinnerung hält davon keinen Abstand');
  }));

test('Erinnerung: einmal je Uhrzeit, wartet auf Pause und Post, hört beim Tagesziel auf', { skip }, () =>
  withList(async (c, cid, acc) => {
    const who = { customerId: cid, accountId: acc, timezone: TZ };
    const at = (t: string, refresh?: () => Promise<unknown>) => takeUnfollowReminder(c, who, { day: '2030-01-01', minutes: min(t) }, refresh);
    await saveUnfollowReminder(c, cid, TZ, { on: true });
    assert.equal(await at('08:00'), null);
    assert.deepEqual(await at('09:00'), { count: 5, today: 0, goal: 20, open: 40 });
    assert.equal(await at('09:01'), null, 'nur einmal');
    assert.equal(await at('12:30'), null, 'zwei Stunden Abstand zur letzten Erinnerung');
    const later = () => c.query(`UPDATE core.notification_log SET sent_at = sent_at - interval '2 hours' WHERE customer_id = $1`, [cid]);
    await later();
    // gerade gepostet: das kommt erst beim Nachsehen heraus, die Erinnerung wartet
    let asked = 0;
    const posted = async () => { asked++; await c.query(`INSERT INTO instagram.posts (account_id, media_id, posted_at) VALUES ($1, 'p', now()) ON CONFLICT DO NOTHING`, [acc]); };
    assert.equal(await at('12:30', posted), null);
    assert.equal(await at('12:31', posted), null);
    assert.equal(asked, 1, 'solange man wartet, wird nicht dauernd nachgefragt');
    await c.query(`UPDATE instagram.posts SET posted_at = now() - interval '3 hours' WHERE account_id = $1`, [acc]);
    assert.equal((await at('14:30'))?.count, 5);
    await later();
    // eben erst angefangen: nicht für den Rest der Folge stören
    await markCleanup(c, acc, 'u0', 'unfollowed');
    assert.equal(await at('16:00'), null);
    await c.query(`UPDATE instagram.cleanup SET updated_at = now() - interval '2 hours' WHERE account_id = $1`, [acc]);
    await setNotification(c, cid, 'today_tracker', { enabled: true, localTime: null, options: { goal: 3 } });
    const done = (await unfollowState(c, acc, TZ)).today; // kurz nach Mitternacht zählt das Häkchen zu gestern
    assert.equal((await at('16:00'))?.count, 3 - done);
    await later();
    await setNotification(c, cid, 'today_tracker', { enabled: true, localTime: null, options: { goal: 1 } });
    if (done) assert.equal(await at('19:30'), null, 'Tagesziel geschafft');
  }));
