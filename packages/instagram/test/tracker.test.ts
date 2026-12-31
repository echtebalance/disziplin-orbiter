// Instagram-Tracker auf der Webseite: Übersicht, Abhaken, Ignorieren, tägliche Nachricht. Zurückgerollt.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import { getOrCreateAccount } from '../src/snapshots.ts';
import { connectAccount, getApiAccount, syncComments } from '../src/comments.ts';
import { trackerToday } from '../src/console.ts';
import type { IgComment, IgMedia, MetaClient } from '../src/meta-api.ts';
import {
  syncIfStale, trackerView, trackerSnooze, trackerUnsnooze, trackerIgnore, trackerUnignore, trackerDismiss, setTrackerNotify, neglectRules,
} from '../src/tracker.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';
const KEY = randomBytes(32);
const ME = { userId: '1784', username: 'echte_balance', accountType: 'BUSINESS' };
const now = new Date().toISOString();
const c = (id: string, username: string, text: string): IgComment => ({ id, username, text, timestamp: now, fromId: null, replies: [] });
const m = (id: string, n: number): IgMedia => ({ id, caption: 'Push Day', timestamp: now, permalink: `https://instagram.com/p/${id}`, commentsCount: n });
const client = (media: IgMedia[], comments: Record<string, IgComment[]>) =>
  ({ kind: 'instagram', expiresAt: async () => null, me: async () => ME, account: async () => ME, media: async () => media,
    comments: async (id: string) => comments[id] ?? [], refresh: async () => ({ token: 'x', expiresIn: 1 }) }) as MetaClient;

async function withCustomer(fn: (db: pg.PoolClient, cid: number, acc: number) => Promise<void>) {
  const db = await getPool().connect();
  try {
    await db.query('BEGIN');
    const cid = Number((await db.query('INSERT INTO core.customers (telegram_user_id) VALUES (999500077) RETURNING id')).rows[0].id);
    await fn(db, cid, await getOrCreateAccount(db, cid));
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
}
after(closePool);

test('ohne Verbindung: leer, kein Abgleich', { skip }, () =>
  withCustomer(async (db, cid, acc) => {
    const v = await trackerView(db, cid);
    assert.equal(v.connected, false);
    assert.deepEqual(v.top, []);
    assert.equal(v.notify.time, '19:00');
    assert.deepEqual(await syncIfStale(db, acc, KEY), { ok: false, reason: 'none' });
  }));

test('Übersicht, zurückkommentiert, zurückholen, ignorieren', { skip }, () =>
  withCustomer(async (db, cid, acc) => {
    await connectAccount(db, acc, ME, 'IGAAgeheim', KEY, 'instagram', null);
    await syncComments(db, (await getApiAccount(db, acc))!, client([m('p1', 3), m('p2', 1)], {
      p1: [c('1', 'anna', 'Stark!'), c('2', 'anna', 'Weiter so 💪'), c('3', 'ben', '🔥')],
      p2: [c('4', 'anna', 'Wie viele Sätze?')],
    }));

    let v = await trackerView(db, cid, { posts: 99, days: 0 });
    assert.equal(v.connected, true);
    assert.equal(v.username, 'echte_balance');
    assert.equal(v.posts, 25, 'höchstens 25 Beiträge');
    assert.equal(v.days, 1);
    assert.deepEqual(v.top.map((t) => [t.username, t.count]), [['anna', 3], ['ben', 1]]);
    assert.ok(v.unanswered.every((u) => u.username !== 'ben'), 'reine Emojis zählen nicht');
    assert.equal(v.neglected[0]?.username, 'anna', 'anna: 3 Kommentare, nie zurückkommentiert');

    assert.equal(await trackerSnooze(db, cid, '@Anna'), true);
    assert.equal(await trackerSnooze(db, cid, 'kein name!'), false);
    v = await trackerView(db, cid);
    assert.deepEqual(v.top.map((t) => t.username), ['ben']);
    assert.equal(v.snoozedCount, 1);
    assert.equal(v.snoozed[0]?.username, 'anna');
    assert.ok(v.snoozed[0]!.hoursLeft > 60);
    assert.deepEqual(v.neglected, []);

    assert.equal(await trackerUnsnooze(db, cid, 'anna'), true);
    assert.equal(await trackerUnsnooze(db, cid, 'anna'), false);
    assert.equal((await trackerView(db, cid)).top.length, 2);

    const open = (await trackerView(db, cid)).unanswered.length;
    assert.equal(await trackerDismiss(db, cid, '4'), true);
    assert.equal(await trackerDismiss(db, cid, "1' OR 1=1"), false);
    assert.equal((await trackerView(db, cid)).unanswered.length, open - 1);
    assert.equal((await trackerView(db, cid)).top.length, 2, 'nur der Kommentar ist weg, die Person bleibt');

    // 🙈 gilt für die Person
    assert.equal(await trackerIgnore(db, cid, '@Anna'), true);
    assert.equal(await trackerIgnore(db, cid, 'kein name!'), false);
    assert.equal(await trackerIgnore(db, cid, undefined), false);
    v = await trackerView(db, cid);
    assert.deepEqual([v.top.map((t) => t.username), v.snoozedCount, v.neglected, v.unanswered, v.unansweredTotal], [['ben'], 0, [], [], 0]);
    assert.deepEqual(v.newcomers.map((n) => n.username), ['ben']);
    assert.deepEqual(v.ignored.map((i) => [i.username, i.open, typeof i.at]), [['anna', open - 1, 'string']]);
    assert.deepEqual((await trackerView(db, cid, { part: 'people' })).ignored, []);
    const day = await trackerToday(db, cid, 'Europe/Vienna', true, ['comments', 'people']); // „Dein Tag“ und 🤖-Kasten
    assert.deepEqual([day.comments, day.people?.top.map((p) => p.username), day.people?.waiting], [{ count: 0, oldest: null }, ['ben'], 0]);
    assert.equal(await trackerUnignore(db, cid, 'anna'), true);
    assert.equal(await trackerUnignore(db, cid, 'anna'), false);
    v = await trackerView(db, cid);
    assert.deepEqual([v.ignored, v.unansweredTotal, v.top.length], [[], open - 1, 2]);
  }));

test('tägliche Nachricht einstellen wie /benachrichtigung', { skip }, () =>
  withCustomer(async (db, cid) => {
    assert.equal(await setTrackerNotify(db, cid, { time: '07:30', comments: false }), true);
    assert.equal(await setTrackerNotify(db, cid, { rules: { minComments: 5 } }), true);
    assert.equal(await setTrackerNotify(db, cid, { time: '25:00' }), false);
    assert.equal(await setTrackerNotify(db, cid, { rules: { afterDays: 0 } }), false);
    const v = await trackerView(db, cid);
    assert.deepEqual(v.notify, { time: '07:30', comments: false, active: true, rules: { minComments: 5, windowDays: 30, afterDays: 14 } });
    assert.equal(await setTrackerNotify(db, cid, { active: false }), true);
    assert.equal((await neglectRules(db, cid)).enabled, false);
  }));
