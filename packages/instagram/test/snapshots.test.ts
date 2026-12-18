// Gegen die lokale Datenbank, jeder Test wird zurückgerollt.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import {
  getOrCreateAccount,
  importSnapshot,
  openNonFollowers,
  unfollowCandidates,
  followerChanges,
  markCleanup,
  undoCleanup,
  unfollowedToday,
  cleanupStats,
  savePending,
  takePending,
  restartCleanup,
  restartableMarks,
  activeMarks,
  KEEP_SNAPSHOTS,
} from '../src/snapshots.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';
const list = (...names: string[]) => names.map((username) => ({ username, followedAt: null }));

async function withAccount(fn: (c: pg.PoolClient, accountId: number) => Promise<void>) {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const cust = await c.query('INSERT INTO core.customers (telegram_user_id) VALUES (999000001) RETURNING id');
    await fn(c, await getOrCreateAccount(c, Number(cust.rows[0].id)));
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

after(closePool);

test('erster Import: Nicht-Follower, noch kein Vergleich', { skip }, () =>
  withAccount(async (c, acc) => {
    const r = await importSnapshot(c, acc, list('a', 'b', 'c'), list('b', 'c', 'd', 'e'));
    assert.deepEqual(r, { status: 'new', asOf: null, currentAsOf: null, followers: 3, following: 4, hasPrevious: false, newFollowers: 0, lostFollowers: 0, stillFollowingMarked: 0 });
    assert.deepEqual((await openNonFollowers(c, acc)).map((n) => n.username), ['d', 'e']);
    assert.equal(await followerChanges(c, acc, 'lost'), null);
  }));

test('zweiter Import erkennt Unfollower und neue Follower', { skip }, () =>
  withAccount(async (c, acc) => {
    await importSnapshot(c, acc, list('a', 'b', 'c'), list('b', 'c'));
    const r = await importSnapshot(c, acc, list('a', 'c', 'f'), list('c', 'f'));
    assert.equal(r.lostFollowers, 1);
    assert.equal(r.newFollowers, 1);
    assert.deepEqual((await followerChanges(c, acc, 'lost'))?.usernames, ['b']);
    assert.deepEqual((await followerChanges(c, acc, 'new'))?.usernames, ['f']);
  }));

test('Abhaken, Tageszähler, Rückgängig und Warnung bei veraltetem Export', { skip }, () =>
  withAccount(async (c, acc) => {
    await importSnapshot(c, acc, list('a'), list('a', 'd', 'e'));
    await markCleanup(c, acc, 'd', 'unfollowed');
    await markCleanup(c, acc, 'e', 'keep');
    assert.deepEqual(await openNonFollowers(c, acc), []);
    assert.equal(await unfollowedToday(c, acc, 'Europe/Vienna'), 1);

    const stats = await cleanupStats(c, acc);
    assert.equal(stats.nonFollowers, 2);
    assert.equal(stats.unfollowed, 1);
    assert.equal(stats.kept, 1);

    assert.equal(await undoCleanup(c, acc), 'e'); // letzter geschützter
    assert.deepEqual((await openNonFollowers(c, acc)).map((n) => n.username), ['e']);

    // Neuer Export, in dem "d" noch drinsteht, obwohl als entfolgt abgehakt
    const r = await importSnapshot(c, acc, list('a'), list('a', 'd'));
    assert.equal(r.stillFollowingMarked, 1);
  }));

test('Kommentierer werden nie zum Entfolgen vorgeschlagen', { skip }, () =>
  withAccount(async (c, acc) => {
    await importSnapshot(c, acc, list('a'), list('a', 'x', 'y'));
    await c.query(`INSERT INTO instagram.posts (account_id, media_id) VALUES ($1, 'm1')`, [acc]);
    await c.query(
      `INSERT INTO instagram.comments (account_id, comment_id, media_id, username, text) VALUES ($1, 'c1', 'm1', 'X', 'Stark!')`,
      [acc],
    );
    const open = await openNonFollowers(c, acc);
    assert.deepEqual(open.map((n) => [n.username, n.commented]), [['x', true], ['y', false]]);
    assert.deepEqual((await unfollowCandidates(c, acc)).map((n) => n.username), ['y']);
  }));

test('nur die letzten Snapshots werden aufbewahrt', { skip }, () =>
  withAccount(async (c, acc) => {
    for (let i = 0; i < KEEP_SNAPSHOTS + 2; i++) await importSnapshot(c, acc, list('a'), list('a', `x${i}`));
    const { rows } = await c.query('SELECT count(*)::int AS n FROM instagram.snapshots WHERE account_id = $1', [acc]);
    assert.equal(rows[0].n, KEEP_SNAPSHOTS);
  }));

test('Einzeldateien warten und werden beim Abholen entfernt', { skip }, () =>
  withAccount(async (c, acc) => {
    await savePending(c, acc, 'followers_1.json', 'follower', list('a'));
    await savePending(c, acc, 'followers_1.json', 'follower', list('a', 'b')); // ersetzt
    await savePending(c, acc, 'following.json', 'following', list('z'));
    const parts = await takePending(c, acc);
    assert.equal(parts.length, 2);
    assert.equal(parts.find((p) => p.kind === 'follower')?.entries.length, 2);
    assert.deepEqual(await takePending(c, acc), []);
  }));

test('fehlende Liste wird abgelehnt', { skip }, () =>
  withAccount(async (c, acc) => {
    await assert.rejects(importSnapshot(c, acc, [], list('a')), /Follower-Liste/);
  }));

// Zeitstempel wie im Export: wann jemand gefolgt ist bzw. wann man selbst gefolgt ist
const at = (day: string, ...names: string[]) => names.map((username) => ({ username, followedAt: new Date(`${day}T12:00:00Z`) }));

test('älterer Export überspielt den neueren nicht, gleicher Export wird nicht doppelt gespeichert', { skip }, () =>
  withAccount(async (c, acc) => {
    // Export vom März: anna folgt, ben ist dir entfolgt, carl folgt neu
    const march = { followers: at('2025-03-01', 'anna', 'carl'), following: at('2025-02-01', 'anna', 'ben', 'dora') };
    const jan = { followers: at('2025-01-10', 'anna', 'ben'), following: at('2025-01-05', 'anna', 'ben', 'dora') };

    const r1 = await importSnapshot(c, acc, march.followers, march.following);
    assert.equal(r1.status, 'new');
    assert.equal(r1.asOf?.toISOString(), '2025-03-01T12:00:00.000Z');

    // Danach den älteren Jänner-Export hochgeladen: wird einsortiert, März bleibt aktuell
    const r2 = await importSnapshot(c, acc, jan.followers, jan.following);
    assert.equal(r2.status, 'older');
    assert.equal(r2.currentAsOf?.toISOString(), '2025-03-01T12:00:00.000Z');
    assert.deepEqual((await openNonFollowers(c, acc)).map((n) => n.username), ['ben', 'dora'], 'Liste vom März');
    // Vergleich in der richtigen Richtung: Jänner -> März
    assert.deepEqual((await followerChanges(c, acc, 'lost'))?.usernames, ['ben']);
    assert.deepEqual((await followerChanges(c, acc, 'new'))?.usernames, ['carl']);

    // Denselben Export nochmal: nichts gespeichert
    const r3 = await importSnapshot(c, acc, [...march.followers].reverse(), march.following);
    assert.equal(r3.status, 'duplicate');
    const { rows } = await c.query('SELECT count(*)::int AS n FROM instagram.snapshots WHERE account_id = $1', [acc]);
    assert.equal(rows[0].n, 2);

    // Ein neuerer Export wird wieder der aktuelle
    const r4 = await importSnapshot(c, acc, at('2025-04-01', 'anna', 'carl', 'emil'), march.following);
    assert.equal(r4.status, 'new');
    assert.deepEqual((await followerChanges(c, acc, 'new'))?.usernames, ['emil']);
    assert.equal((await cleanupStats(c, acc)).asOf?.toISOString(), '2025-04-01T12:00:00.000Z');
  }));

test('bei gleichem Stand entscheidet das Dateidatum', { skip }, () =>
  withAccount(async (c, acc) => {
    const following = at('2025-02-01', 'anna', 'ben');
    await importSnapshot(c, acc, at('2025-01-01', 'anna'), following, { fileDate: new Date('2025-03-01') });
    // gleicher neuester Eintrag, aber Datei älter: ben ist ein Follower im älteren Export
    const r = await importSnapshot(c, acc, [...at('2025-01-01', 'anna'), ...at('2024-12-01', 'ben')], following, { fileDate: new Date('2025-02-10') });
    assert.equal(r.status, 'older');
    assert.deepEqual((await openNonFollowers(c, acc)).map((n) => n.username), ['ben']);
    // Dateidatum vor dem neuesten Eintrag ist unmöglich und zählt nicht: dann gilt die Upload-Zeit
    const bad = await importSnapshot(c, acc, at('2025-01-01', 'anna', 'carl'), following, { fileDate: new Date('2020-01-01') });
    assert.equal(bad.status, 'new');
    const { rows } = await c.query('SELECT file_date FROM instagram.snapshots WHERE account_id = $1 ORDER BY id DESC LIMIT 1', [acc]);
    assert.equal(rows[0].file_date, null);
  }));

test('🔒 Schutz übersteht neu abhaken, ✅ und 🛡 kommen zurück, Tageszähler bleibt', { skip }, () =>
  withAccount(async (c, acc) => {
    await importSnapshot(c, acc, list('a'), list('a', 'd', 'e', 'f'));
    await markCleanup(c, acc, 'd', 'unfollowed');
    await markCleanup(c, acc, 'e', 'keep');
    await markCleanup(c, acc, 'f', 'protect');
    assert.deepEqual(await openNonFollowers(c, acc), []);
    assert.equal(await restartableMarks(c, acc), 2, '✅ und 🛡, nicht 🔒');
    let s = await cleanupStats(c, acc);
    assert.deepEqual([s.unfollowed, s.kept, s.protected], [1, 1, 1]);

    // Neuer Export: d ist noch drin (Instagram hat das Entfolgen nicht übernommen), e und f auch
    await importSnapshot(c, acc, list('a', 'z'), list('a', 'd', 'e', 'f', 'g'));
    assert.deepEqual((await openNonFollowers(c, acc)).map((n) => n.username), ['g'], 'ohne Neubeginn gelten alle Häkchen');

    await restartCleanup(c, acc);
    assert.deepEqual((await openNonFollowers(c, acc)).map((n) => n.username), ['d', 'e', 'g'], 'f bleibt geschützt');
    assert.equal(await restartableMarks(c, acc), 0);
    assert.equal(await unfollowedToday(c, acc, 'Europe/Vienna'), 1, 'Tageszähler zählt weiter');
    s = await cleanupStats(c, acc);
    assert.deepEqual([s.unfollowed, s.kept, s.protected], [1, 0, 1]);
    assert.deepEqual((await activeMarks(c, acc)).map((m) => m.username), ['f']);

    // Nach dem Neubeginn neu abhaken gilt wieder
    await markCleanup(c, acc, 'e', 'keep');
    assert.deepEqual((await openNonFollowers(c, acc)).map((n) => n.username), ['d', 'g']);
    // Schutz aufheben
    assert.equal(await undoCleanup(c, acc, 'f'), 'f');
    assert.deepEqual((await openNonFollowers(c, acc)).map((n) => n.username), ['d', 'f', 'g']);
  }));
