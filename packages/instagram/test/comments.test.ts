// Abgleich und Auswertungen gegen die lokale Datenbank (zurückgerollt), Meta-API nachgebaut.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import { getOrCreateAccount, importSnapshot, openNonFollowers, unfollowCandidates } from '../src/snapshots.ts';
import { openComment } from '../src/suggest.ts';
import {
  apiCallLogger, apiCallStats,
  commentedNonFollowers, connectAccount, disconnectAccount, dismissComment, getApiAccount, ignoreCommenter, listIgnored, listSnoozed,
  neglectedCommenters, newCommenters, readToken, snooze, syncComments, topCommenters, unansweredComments, unansweredCount, unignoreCommenter, unsnooze,
} from '../src/comments.ts';
import type { IgComment, IgMedia, MetaClient } from '../src/meta-api.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';
const KEY = randomBytes(32);
const ME = { userId: '1784', username: 'echte_balance', accountType: 'BUSINESS' };

/** Nachgebaute Meta-API mit veränderbarem Zustand; zählt Kommentar-Abrufe */
function fakeClient(media: IgMedia[], comments: Record<string, IgComment[]>) {
  const calls = { comments: 0 };
  const client = {
    kind: 'instagram',
    expiresAt: async () => null,
    me: async () => ME,
    account: async () => ME,
    media: async () => media,
    comments: async (id: string) => {
      calls.comments++;
      return comments[id] ?? [];
    },
    refresh: async () => ({ token: 'IGAAneu', expiresIn: 5183944 }),
  } as MetaClient;
  return { client, calls };
}
const c = (id: string, username: string, text: string, replies: string[] = []): IgComment => ({
  id, username, text, timestamp: '2026-11-17T10:00:00+0000', fromId: null,
  replies: replies.map((u, i) => ({ id: `${id}-r${i}`, username: u, fromId: null, text: 'Danke!', timestamp: '2026-11-17T11:00:00+0000' })),
});
const m = (id: string, n: number, ts = '2026-11-17T09:00:00+0000'): IgMedia => ({ id, caption: 'Push Day', timestamp: ts, permalink: `https://instagram.com/p/${id}`, commentsCount: n });

async function withAccount(fn: (db: pg.PoolClient, accId: number) => Promise<void>) {
  const db = await getPool().connect();
  try {
    await db.query('BEGIN');
    const cust = await db.query('INSERT INTO core.customers (telegram_user_id) VALUES (999500001) RETURNING id');
    const accId = await getOrCreateAccount(db, Number(cust.rows[0].id));
    await connectAccount(db, accId, ME, 'IGAAgeheim', KEY, 'instagram', new Date(Date.now() + 60 * 86_400_000));
    await fn(db, accId);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
}

after(closePool);

test('Token wird verschlüsselt gespeichert und lässt sich lesen', { skip }, () =>
  withAccount(async (db, accId) => {
    const raw = await db.query('SELECT token_ciphertext, status FROM instagram.accounts WHERE id = $1', [accId]);
    assert.ok(!raw.rows[0].token_ciphertext.includes('IGAAgeheim'));
    assert.equal(raw.rows[0].status, 'active');
    assert.equal(await readToken(db, accId, KEY), 'IGAAgeheim');
  }));

test('Abgleich: unbeantwortet, beantwortet, Emojis, eigene Kommentare', { skip }, () =>
  withAccount(async (db, accId) => {
    const { client } = fakeClient([m('m1', 5)], {
      m1: [
        c('c1', 'anna', 'Wie viele Sätze machst du?'),
        c('c2', 'ben', 'Stark!', ['echte_balance']), // schon beantwortet
        c('c3', 'carla', '🔥🔥🔥'), // nur Emojis
        c('c4', 'echte_balance', 'Danke euch!'), // eigener Kommentar
      ],
    });
    const acc = (await getApiAccount(db, accId))!;
    const r = await syncComments(db, acc, client);
    assert.equal(r.newComments, 3);
    assert.deepEqual((await unansweredComments(db, accId)).map((x) => x.username), ['anna']);
  }));

test('nur Beiträge mit geänderter Kommentarzahl werden neu geladen; Antwort wird erkannt', { skip }, () =>
  withAccount(async (db, accId) => {
    const media = [m('m1', 1), m('m2', 1, '2026-11-16T09:00:00+0000')];
    const comments: Record<string, IgComment[]> = { m1: [c('c1', 'anna', 'Frage?')], m2: [c('c2', 'ben', 'Cool')] };
    const { client, calls } = fakeClient(media, comments);
    const acc = (await getApiAccount(db, accId))!;
    await syncComments(db, acc, client);
    assert.equal(calls.comments, 2);
    await syncComments(db, acc, client);
    assert.equal(calls.comments, 2, 'nichts geändert → keine Kommentar-Abrufe');
    // Kontoinhaber antwortet auf anna → Zahl steigt (Antworten zählen mit)
    media[0] = m('m1', 2);
    comments.m1 = [c('c1', 'anna', 'Frage?', ['echte_balance'])];
    await syncComments(db, acc, client);
    assert.equal(calls.comments, 3);
    assert.deepEqual((await unansweredComments(db, accId)).map((x) => x.username), ['ben']);
  }));

test('/status: Häufigkeit, Ausblenden für einige Tage, Zurückholen', { skip }, () =>
  withAccount(async (db, accId) => {
    const { client } = fakeClient([m('m1', 3), m('m2', 1, '2026-11-16T09:00:00+0000')], {
      m1: [c('a1', 'anna', 'x'), c('a2', 'anna', 'y'), c('b1', 'ben', 'z')],
      m2: [c('a3', 'anna', 'w')],
    });
    await syncComments(db, (await getApiAccount(db, accId))!, client);
    let top = await topCommenters(db, accId, 10);
    assert.deepEqual(top.active.map((x) => [x.username, x.count]), [['anna', 3], ['ben', 1]]);
    assert.deepEqual((await topCommenters(db, accId, 1)).active.map((x) => x.count), [2, 1]); // nur neuester Beitrag
    await snooze(db, accId, 'anna');
    top = await topCommenters(db, accId, 10);
    assert.deepEqual(top.active.map((x) => x.username), ['ben']);
    assert.equal(top.snoozedCount, 1);
    assert.equal(await unsnooze(db, accId, '@Anna'), true);
    assert.equal((await topCommenters(db, accId, 10)).active.length, 2);
  }));

test('Vergessene aktive Kommentierer: nie oder lange nicht zurückkommentiert', { skip }, () =>
  withAccount(async (db, accId) => {
    const recent = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const cc = (id: string, u: string) => ({ ...c(id, u, 'Stark'), timestamp: recent });
    const { client } = fakeClient([m('m1', 3), m('m2', 2, '2026-11-16T09:00:00+0000')], {
      m1: [cc('a1', 'anna'), cc('a2', 'anna'), cc('b1', 'ben')],
      m2: [cc('a3', 'anna'), cc('b2', 'ben')],
    });
    await syncComments(db, (await getApiAccount(db, accId))!, client);
    const rules = { minComments: 3, windowDays: 30, afterDays: 14 };
    // anna: 3 Kommentare, nie zurückkommentiert → vergessen; ben: nur 2 → nicht aktiv genug
    assert.deepEqual((await neglectedCommenters(db, accId, rules)).map((r) => r.username), ['anna']);
    // Abgehakt → nicht mehr vergessen
    await snooze(db, accId, 'anna');
    assert.deepEqual(await neglectedCommenters(db, accId, rules), []);
    // Vor 20 Tagen zuletzt abgehakt, Ausblendung längst vorbei → wieder vergessen
    await db.query(`UPDATE instagram.commenter_snooze SET marked_at = now() - interval '20 days', snoozed_until = now() - interval '17 days' WHERE account_id = $1`, [accId]);
    const again = await neglectedCommenters(db, accId, rules);
    assert.equal(again[0]?.username, 'anna');
    assert.ok(again[0]?.marked_at);
    // Zurückholen (unsnooze) löscht den Zeitpunkt nicht
    await snooze(db, accId, 'anna');
    await unsnooze(db, accId, 'anna');
    const row = await db.query('SELECT marked_at FROM instagram.commenter_snooze WHERE account_id = $1', [accId]);
    assert.ok(Date.now() - new Date(row.rows[0].marked_at).getTime() < 60_000);
    // Schwellen lockern: ben (2 Kommentare) zählt bei minComments 2
    assert.deepEqual((await neglectedCommenters(db, accId, { ...rules, minComments: 2 })).map((r) => r.username), ['ben']);
  }));

test('/apicalls: Zählung, Fehler, Auslastung', { skip }, () =>
  withAccount(async (db, accId) => {
    const log = apiCallLogger(db, accId);
    log({ endpoint: 'media', ok: true, error: null, usagePct: 8 });
    log({ endpoint: 'comments', ok: true, error: null, usagePct: null });
    log({ endpoint: 'comments', ok: false, error: 'Rate limit', usagePct: 15 });
    const s = await apiCallStats(db, accId); // gleiche Verbindung → Einträge sind schon geschrieben
    assert.equal(s.last24h, 3);
    assert.equal(s.failed24h, 1);
    assert.deepEqual(s.byEndpoint24h, [{ endpoint: 'comments', n: 2 }, { endpoint: 'media', n: 1 }]);
    assert.equal(s.lastError?.error, 'Rate limit');
    assert.equal(s.usagePct, 15);
    assert.equal((await apiCallStats(db, null)).last24h >= 3, true);
  }));

test('Ignorieren und Trennen', { skip }, () =>
  withAccount(async (db, accId) => {
    const { client } = fakeClient([m('m1', 2)], { m1: [c('c1', 'anna', 'Frage?'), c('c2', 'ben', 'Noch eine?')] });
    await syncComments(db, (await getApiAccount(db, accId))!, client);
    await dismissComment(db, accId, 'c1');
    assert.deepEqual((await unansweredComments(db, accId)).map((x) => x.username), ['ben']);
    await disconnectAccount(db, accId);
    assert.equal(await getApiAccount(db, accId), null);
    const left = await db.query('SELECT count(*)::int AS n FROM instagram.comments WHERE account_id = $1', [accId]);
    assert.equal(left.rows[0].n, 0, 'Kommentardaten gelöscht');
  }));

test('🙈 Person ignorieren: fehlt überall, auch mit neuen Kommentaren; wieder anzeigen bringt die offenen zurück', { skip }, () =>
  withAccount(async (db, accId) => {
    const recent = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const cc = (id: string, u: string, text = 'Stark, wie oft?') => ({ ...c(id, u, text), timestamp: recent });
    const media = [m('m1', 4)];
    const comments: Record<string, IgComment[]> = { m1: [cc('s1', 'spam.bot'), cc('s2', 'spam.bot'), cc('s3', 'spam.bot'), cc('a1', 'anna')] };
    const { client } = fakeClient(media, comments);
    const sync = async () => syncComments(db, (await getApiAccount(db, accId))!, client);
    await sync();
    // Instagram liefert Namen klein, in der Tabelle könnte trotzdem einer mit Großbuchstaben stehen
    await db.query(`UPDATE instagram.comments SET username = 'Spam.Bot' WHERE account_id = $1 AND comment_id = 's2'`, [accId]);
    // beiden folgst du, sie dir nicht
    await importSnapshot(db, accId, [{ username: 'fan', followedAt: null }], ['spam.bot', 'anna', 'fremd'].map((username) => ({ username, followedAt: null })));
    const names = async () => ({
      top: (await topCommenters(db, accId, 10)).active.map((x) => x.username).sort(),
      snoozed: (await topCommenters(db, accId, 10)).snoozedCount,
      list: (await listSnoozed(db, accId)).map((x) => x.username),
      neglected: (await neglectedCommenters(db, accId)).map((x) => x.username),
      open: (await unansweredComments(db, accId)).map((x) => x.commentId).sort(),
      old: (await unansweredComments(db, accId, 50, 'old')).map((x) => x.commentId).sort(),
      count: (await unansweredCount(db, accId)).count,
      fresh: (await newCommenters(db, accId, 7)).map((x) => x.username).sort(),
      nonFollowers: (await commentedNonFollowers(db, accId)).sort(),
      ai: (await openComment(db, accId, 's1'))?.commentId ?? null,
    });
    const before = await names();
    assert.deepEqual(before, {
      top: ['anna', 'spam.bot'], snoozed: 0, list: [], neglected: ['spam.bot'], open: ['a1', 's1', 's2', 's3'], old: ['a1', 's1', 's2', 's3'], count: 4,
      fresh: ['anna', 'spam.bot'], nonFollowers: ['anna', 'spam.bot'], ai: 's1',
    });
    const cleanup = async () => [await openNonFollowers(db, accId), await unfollowCandidates(db, accId)];
    const cleanBefore = await cleanup();

    const without = { top: ['anna'], snoozed: 0, list: [], neglected: [], open: ['a1'], old: ['a1'], count: 1, fresh: ['anna'], nonFollowers: ['anna'], ai: null };
    assert.equal(await ignoreCommenter(db, accId, '@SPAM.bot'), true);
    assert.equal(await ignoreCommenter(db, accId, 'spam.bot'), false, 'schon ignoriert');
    assert.deepEqual(await names(), without);
    assert.deepEqual((await listIgnored(db, accId)).map((x) => [x.username, x.open]), [['spam.bot', 3]]);
    assert.deepEqual(await cleanup(), cleanBefore, 'Aufräumen und Entfolgen ändern sich nicht');
    // auch wer gerade ausgeblendet ist, steht nur noch bei den Ignorierten
    await snooze(db, accId, 'spam.bot');
    assert.deepEqual(await names(), without);
    await unsnooze(db, accId, 'spam.bot');
    await db.query('DELETE FROM instagram.commenter_snooze WHERE account_id = $1', [accId]);

    // neuer Kommentar: wird geladen, bleibt aber verborgen
    media[0] = m('m1', 5);
    comments.m1!.push(cc('s4', 'spam.bot', 'Schau auf mein Profil'));
    assert.equal((await sync()).newComments, 1);
    assert.deepEqual(await names(), without);
    assert.equal((await listIgnored(db, accId))[0]?.open, 4);

    assert.equal(await unignoreCommenter(db, accId, '@Spam.Bot'), true);
    assert.equal(await unignoreCommenter(db, accId, 'spam.bot'), false);
    const open = ['a1', 's1', 's2', 's3', 's4'];
    assert.deepEqual(await names(), { ...before, open, old: open, count: 5 });
    assert.deepEqual(await listIgnored(db, accId), []);
  }));

test('✓ nur diesen: die Person bleibt; Ignorieren gilt nur im eigenen Konto; Trennen und Löschen räumen auf', { skip }, () =>
  withAccount(async (db, accId) => {
    const { client } = fakeClient([m('m1', 2)], { m1: [c('c1', 'anna', 'Frage?'), c('c2', 'anna', 'Noch eine?')] });
    await syncComments(db, (await getApiAccount(db, accId))!, client);
    await dismissComment(db, accId, 'c1');
    assert.deepEqual((await unansweredComments(db, accId)).map((x) => x.commentId), ['c2']);
    assert.deepEqual((await topCommenters(db, accId, 10)).active.map((x) => [x.username, x.count]), [['anna', 2]]);

    const cust = Number((await db.query('INSERT INTO core.customers (telegram_user_id) VALUES (999500002) RETURNING id')).rows[0].id);
    const other = await getOrCreateAccount(db, cust);
    await connectAccount(db, other, { ...ME, userId: '1785', username: 'zweites' }, 'IGAAgeheim', KEY, 'instagram', null);
    await syncComments(db, (await getApiAccount(db, other))!, client);
    await ignoreCommenter(db, accId, 'anna');
    assert.equal((await unansweredCount(db, accId)).count, 0);
    assert.equal((await unansweredCount(db, other)).count, 2, 'fremdes Konto unberührt');
    assert.equal(await unignoreCommenter(db, other, 'anna'), false);
    assert.equal((await listIgnored(db, accId))[0]?.open, 1, 'der einzeln erledigte bleibt erledigt');

    const left = async (id: number) => (await db.query('SELECT 1 FROM instagram.commenter_ignored WHERE account_id = $1', [id])).rowCount;
    await ignoreCommenter(db, other, 'ben');
    await disconnectAccount(db, accId);
    assert.deepEqual([await left(accId), await left(other)], [0, 1]);
    await db.query('DELETE FROM core.customers WHERE id = $1', [cust]); // wie deleteCustomer: alles per CASCADE
    assert.equal(await left(other), 0);
  }));
