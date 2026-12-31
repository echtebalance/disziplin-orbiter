// Tages-Statistik „📸 Instagram pro Tag“: Tagebuch, Rückgängig, Ziele je Tag, Quote, Serien, wer was sieht.
// Gegen die lokale Datenbank (zurückgerollt), Meta-API nachgebaut.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import { setNotification } from '@echte-balance/core/notifications';
import { getOrCreateAccount, importSnapshot, markCleanup, restartCleanup, undoCleanup } from '../src/snapshots.ts';
import { connectAccount, disconnectAccount, dismissComment, getApiAccount, ignoreCommenter, snooze, syncComments, undoSnooze, unignoreCommenter, unsnooze } from '../src/comments.ts';
import { dailyView, logAction, recordGoals, unlogAction } from '../src/daily.ts';
import type { IgComment, IgMedia, MetaClient } from '../src/meta-api.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';
const KEY = randomBytes(32);
const ME = { userId: '1784', username: 'echte_balance', accountType: 'BUSINESS' };
const TZ = 'Europe/Vienna';
after(closePool);

async function withAccount(fn: (db: pg.PoolClient, cid: number, acc: number) => Promise<void>) {
  const db = await getPool().connect();
  try {
    await db.query('BEGIN');
    const cid = Number((await db.query('INSERT INTO core.customers (telegram_user_id, timezone) VALUES (999000092, $1) RETURNING id', [TZ])).rows[0].id);
    const acc = await getOrCreateAccount(db, cid);
    await fn(db, cid, acc);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
}
const rows = async (db: pg.PoolClient, acc: number) =>
  (await db.query(`SELECT kind, to_char(day, 'YYYY-MM-DD') AS day FROM instagram.daily_actions WHERE account_id = $1 ORDER BY 1, 2`, [acc])).rows
    .map((r) => `${r.kind}:${r.day}`);
const today = async (db: pg.PoolClient) => (await db.query(`SELECT to_char((now() AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS d`, [TZ])).rows[0].d as string;
const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const ALL = { tracker: true, admin: true, paused: new Set<string>() };

test('Tag nach Zeitzone des Kunden, doppelt am selben Tag zählt einmal, Namen nur als Hash', { skip }, () =>
  withAccount(async (db, _cid, acc) => {
    await logAction(db, acc, 'reached_out', 'Anna', '2026-12-20T22:30:00Z'); // 23:30 in Wien = 20.12.
    await logAction(db, acc, 'reached_out', 'anna', '2026-12-20T21:00:00Z');
    await logAction(db, acc, 'reached_out', 'anna', '2026-12-20T23:30:00Z'); // 00:30 in Wien = 21.12.
    assert.deepEqual(await rows(db, acc), ['reached_out:2026-12-20', 'reached_out:2026-12-21']);
    const raw = await db.query('SELECT ref FROM instagram.daily_actions WHERE account_id = $1', [acc]);
    assert.ok(raw.rows.every((r) => /^[0-9a-f]{32}$/.test(r.ref)), 'kein Name lesbar');
    await unlogAction(db, acc, 'reached_out', 'ANNA', '2026-12-20T23:30:00Z');
    assert.deepEqual(await rows(db, acc), ['reached_out:2026-12-20']);
  }));

test('Entfolgen: einmal zählen, „behalten“ nimmt es zurück, Rückgängig nur bei entfolgt', { skip }, () =>
  withAccount(async (db, _cid, acc) => {
    const t = await today(db);
    await importSnapshot(db, acc, [{ username: 'z', followedAt: null }], [{ username: 'a', followedAt: null }, { username: 'b', followedAt: null }]);
    await markCleanup(db, acc, 'a', 'unfollowed');
    await markCleanup(db, acc, 'a', 'unfollowed');
    assert.deepEqual(await rows(db, acc), [`unfollowed:${t}`]);
    await markCleanup(db, acc, 'a', 'keep');
    assert.deepEqual(await rows(db, acc), []);
    await markCleanup(db, acc, 'b', 'unfollowed');
    // abgehakt gestern, Rückgängig heute: der Eintrag von gestern geht weg
    await db.query(`UPDATE instagram.cleanup SET updated_at = now() - interval '1 day' WHERE username = 'b'`);
    await db.query(`UPDATE instagram.daily_actions SET day = day - 1, at = at - interval '1 day' WHERE account_id = $1`, [acc]);
    assert.equal(await undoCleanup(db, acc, 'b'), 'b');
    assert.deepEqual(await rows(db, acc), []);
    // „behalten“ rückgängig machen löscht nichts aus der Statistik
    await markCleanup(db, acc, 'b', 'unfollowed');
    await markCleanup(db, acc, 'a', 'keep');
    await undoCleanup(db, acc);
    assert.deepEqual(await rows(db, acc), [`unfollowed:${t}`]);
  }));

test('Melden: ✅ zählt, ↶ nimmt es zurück, zurückholen nicht', { skip }, () =>
  withAccount(async (db, _cid, acc) => {
    const t = await today(db);
    await snooze(db, acc, 'anna');
    await snooze(db, acc, 'ben');
    assert.deepEqual(await rows(db, acc), [`reached_out:${t}`, `reached_out:${t}`]);
    assert.equal(await undoSnooze(db, acc, '@Anna'), true);
    assert.equal(await undoSnooze(db, acc, 'anna'), false, 'nicht mehr ausgeblendet');
    assert.equal(await unsnooze(db, acc, 'ben'), true);
    assert.deepEqual(await rows(db, acc), [`reached_out:${t}`]);
  }));

test('Beantwortet aus dem Abgleich (Tag der Antwort, je Diskussion einmal), 🙈 nur wenn offen', { skip }, () =>
  withAccount(async (db, _cid, acc) => {
    await connectAccount(db, acc, ME, 'IGAAgeheim', KEY, 'instagram', new Date(Date.now() + 60 * 86_400_000));
    const reply = (id: string, u: string, ts: string | null) => ({ id, username: u, fromId: null, text: 'Danke!', timestamp: ts });
    const comments: IgComment[] = [
      { id: 'c1', username: 'anna', text: 'Frage?', timestamp: '2026-12-20T10:00:00+0000', fromId: null,
        replies: [reply('r1', 'echte_balance', '2026-12-20T22:30:00+0000'), reply('r2', 'anna', '2026-12-20T22:40:00+0000'), reply('r3', 'echte_balance', '2026-12-20T22:50:00+0000')] },
      { id: 'c2', username: 'ben', text: 'Cool', timestamp: '2026-12-21T10:00:00+0000', fromId: null, replies: [reply('r4', 'echte_balance', null)] },
      { id: 'c3', username: 'cara', text: 'Hm', timestamp: '2026-12-21T10:00:00+0000', fromId: null, replies: [] },
    ];
    const media: IgMedia[] = [{ id: 'm1', caption: 'x', timestamp: '2026-12-20T09:00:00+0000', permalink: 'p', commentsCount: 7 }];
    const client = { media: async () => media, comments: async () => comments } as unknown as MetaClient;
    await syncComments(db, (await getApiAccount(db, acc))!, client, true);
    await syncComments(db, (await getApiAccount(db, acc))!, client, true); // zweiter Abgleich ändert nichts
    const t = await today(db);
    assert.deepEqual(await rows(db, acc), ['answered:2026-12-20', `answered:${t}`]); // c1 einmal (23:30 Wien), c2 ohne Zeit = heute
    await dismissComment(db, acc, 'c3');
    await dismissComment(db, acc, 'c3');
    await dismissComment(db, acc, 'c1'); // schon beantwortet
    assert.deepEqual((await rows(db, acc)).filter((r) => r.startsWith('ignored')), [`ignored:${t}`]);
    // Trennen: Tageszahlen bleiben, die Tabelle hat ohnehin keine Namen
    await disconnectAccount(db, acc);
    assert.equal((await rows(db, acc)).length, 3);
  }));

test('Ansicht: Ziel je Tag, Quote ohne heute (wenn offen) und ohne freie Tage, Serie, wer was sieht', { skip }, () =>
  withAccount(async (db, cid, acc) => {
    const t = await today(db);
    const d = (n: number) => addDays(t, -n);
    // Ziel 2 gilt ab vor 5 Tagen, ab vor 2 Tagen Ziel 1
    await recordGoals(db, acc, d(5), { reached_out: 2 }, true);
    await recordGoals(db, acc, d(2), { reached_out: 1 }, true);
    await setNotification(db, cid, 'today_tracker', { enabled: true, localTime: null, options: { reachGoal: 1, goal: 5 } });
    const at = (n: number, h = 12) => `${d(n)}T${String(h).padStart(2, '0')}:00:00+01:00`;
    for (const [n, who] of [[5, 'a'], [5, 'b'], [4, 'a'], [3, 'a'], [3, 'b'], [2, 'a'], [1, 'a']] as const) await logAction(db, acc, 'reached_out', who, at(n));
    // vor 5: 2/2 ✅, vor 4: 1/2 ❌, vor 3: 2/2 ✅, vor 2: 1/1 ✅, vor 1: 1/1 ✅, heute 0 (offen, zählt nicht)
    const v = (await dailyView(db, cid, t, d(6), t, { ...ALL, paused: new Set([d(4)]) }))!; // vor 4 frei
    const r = v.rows.find((x) => x.kind === 'reached_out')!;
    assert.equal(r.since, d(5));
    assert.deepEqual(r.days.map((x) => x.goal), [null, 2, 2, 2, 1, 1, 1]); // vor dem ersten Eintrag kein Ziel
    assert.equal(r.total, 7);
    assert.deepEqual([r.hit, r.counted, r.pct], [4, 4, 100]); // vor 4 frei, heute noch offen
    assert.deepEqual([r.streak, r.best], [4, 4]);
    // ohne freien Tag: vor 4 zählt als verfehlt
    const v2 = (await dailyView(db, cid, t, d(6), t, ALL))!.rows.find((x) => x.kind === 'reached_out')!;
    assert.deepEqual([v2.hit, v2.counted, v2.streak, v2.best], [4, 5, 3, 3]);
    // heute erreicht: zählt mit
    await logAction(db, acc, 'reached_out', 'c');
    const v3 = (await dailyView(db, cid, t, d(6), t, ALL))!.rows.find((x) => x.kind === 'reached_out')!;
    assert.deepEqual([v3.hit, v3.counted, v3.streak], [5, 6, 4]);
    // ohne Tracker kein 💬/🙈/👋, ohne Admin kein ❤️
    const kinds = async (o: { tracker: boolean; admin: boolean }) =>
      (await dailyView(db, cid, t, d(6), t, { ...o, paused: new Set() }))!.rows.map((x) => x.kind);
    assert.deepEqual(await kinds({ tracker: false, admin: false }), ['unfollowed']);
    assert.deepEqual(await kinds({ tracker: true, admin: false }), ['answered', 'ignored', 'unfollowed', 'reached_out']);
    assert.deepEqual(await kinds({ tracker: false, admin: true }), ['unfollowed', 'liked']);
    // Ziel ändern: alte Tage behalten ihres
    await recordGoals(db, acc, t, { reached_out: 3 }, true);
    const v4 = (await dailyView(db, cid, t, d(6), t, ALL))!.rows.find((x) => x.kind === 'reached_out')!;
    assert.deepEqual(v4.days.map((x) => x.goal), [null, 2, 2, 2, 1, 1, 3]);
    // Vorwoche (endet vor 3 Tagen): die Serie läuft trotzdem bis heute
    const v5 = (await dailyView(db, cid, t, d(6), d(3), ALL))!.rows.find((x) => x.kind === 'reached_out')!;
    assert.equal(v5.days.length, 4);
    assert.deepEqual([v5.streak, v5.best], [v4.streak, v4.best]);
    assert.ok(v5.best >= 3);
  }));

test('ohne Instagram-Konto keine Ansicht', { skip }, async () => {
  const db = await getPool().connect();
  try {
    await db.query('BEGIN');
    const cid = Number((await db.query('INSERT INTO core.customers (telegram_user_id) VALUES (999000093) RETURNING id')).rows[0].id);
    const view = () => dailyView(db, cid, '2026-12-25', '2026-12-19', '2026-12-25', ALL);
    assert.equal(await view(), null);
    // der Tracker legt das Konto schon beim Öffnen an: Das allein ist noch keine Statistik
    const acc = await getOrCreateAccount(db, cid);
    assert.equal(await view(), null);
    await logAction(db, acc, 'unfollowed', 'zz_probe', '2026-12-24T12:00:00Z');
    assert.equal((await view())!.rows.find((r) => r.kind === 'unfollowed')!.total, 1);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});

test('nach „neu abhaken“: altes Entfolgen bleibt, neues zählt', { skip }, () =>
  withAccount(async (db, _cid, acc) => {
    await importSnapshot(db, acc, [{ username: 'z', followedAt: null }], [{ username: 'x', followedAt: null }]);
    await markCleanup(db, acc, 'x', 'unfollowed');
    await db.query(`UPDATE instagram.daily_actions SET day = day - 30 WHERE account_id = $1`, [acc]);
    await db.query(`UPDATE instagram.cleanup SET updated_at = updated_at - interval '30 days' WHERE account_id = $1`, [acc]);
    await restartCleanup(db, acc);
    const t = await today(db);
    const old = addDays(t, -30);
    // 🛡 behalten löscht den alten Tag nicht
    await markCleanup(db, acc, 'x', 'keep');
    assert.deepEqual(await rows(db, acc), [`unfollowed:${old}`]);
    // nochmal ✅: zählt heute
    await markCleanup(db, acc, 'x', 'unfollowed');
    assert.deepEqual(await rows(db, acc), [`unfollowed:${old}`, `unfollowed:${t}`]);
  }));

test('🙈 Person ignorieren zählt einmal, auch bei zweimal tippen; wieder anzeigen nimmt es nicht zurück', { skip }, () =>
  withAccount(async (db, _cid, acc) => {
    const t = await today(db);
    await ignoreCommenter(db, acc, 'anna');
    await ignoreCommenter(db, acc, '@Anna');
    assert.deepEqual(await rows(db, acc), [`ignored:${t}`]);
    await unignoreCommenter(db, acc, 'anna');
    assert.deepEqual(await rows(db, acc), [`ignored:${t}`]);
    await ignoreCommenter(db, acc, 'anna'); // am selben Tag noch einmal
    await ignoreCommenter(db, acc, 'ben');
    assert.deepEqual(await rows(db, acc), [`ignored:${t}`, `ignored:${t}`]);
  }));
