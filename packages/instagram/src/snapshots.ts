// Follower-/Following-Snapshots aus dem Instagram-Export, Vergleich zwischen zwei Exporten
// und die Entfolgen-Liste. Mandantenfähige Fassung von jarvis-satellite/ig-cleanup.js.
import type { Queryable } from '@echte-balance/db';
import { logAction, unlogAction } from './daily.ts';
import { ExportError, type ExportEntry, type ListKind } from './export-parser.ts';

export const KEEP_SNAPSHOTS = 10; // ältere Exporte werden gelöscht (Datensparsamkeit)

// ---------- Konto ----------

/** Nur nachsehen, nichts anlegen (für Abfragen, die oft laufen) */
export async function findAccount(db: Queryable, customerId: number): Promise<number | null> {
  const { rows } = await db.query('SELECT id FROM instagram.accounts WHERE customer_id = $1 ORDER BY id LIMIT 1', [customerId]);
  return rows[0] ? Number(rows[0].id) : null;
}

/** Das Instagram-Konto eines Kunden; wird beim ersten Upload angelegt. */
export async function getOrCreateAccount(db: Queryable, customerId: number): Promise<number> {
  const found = await db.query('SELECT id FROM instagram.accounts WHERE customer_id = $1 ORDER BY id LIMIT 1', [
    customerId,
  ]);
  if (found.rows[0]) return Number(found.rows[0].id);
  const created = await db.query('INSERT INTO instagram.accounts (customer_id) VALUES ($1) RETURNING id', [customerId]);
  return Number(created.rows[0].id);
}

// ---------- Einzeln hochgeladene Dateien ----------

export async function savePending(
  db: Queryable,
  accountId: number,
  filename: string,
  kind: ListKind,
  entries: ExportEntry[],
): Promise<void> {
  await db.query(
    `INSERT INTO instagram.pending_uploads (account_id, filename, kind, entries) VALUES ($1, $2, $3, $4)
     ON CONFLICT (account_id, filename) DO UPDATE SET kind = EXCLUDED.kind, entries = EXCLUDED.entries, uploaded_at = now()`,
    [accountId, filename, kind, JSON.stringify(entries)],
  );
}

export async function listPending(db: Queryable, accountId: number) {
  const { rows } = await db.query(
    `SELECT filename, kind, jsonb_array_length(entries) AS count FROM instagram.pending_uploads
     WHERE account_id = $1 ORDER BY filename`,
    [accountId],
  );
  return rows as { filename: string; kind: ListKind; count: number }[];
}

/** Liest alle wartenden Dateien und entfernt sie. Innerhalb einer Transaktion aufrufen. */
export async function takePending(db: Queryable, accountId: number) {
  const { rows } = await db.query(
    'DELETE FROM instagram.pending_uploads WHERE account_id = $1 RETURNING kind, entries',
    [accountId],
  );
  return rows.map((r) => ({
    kind: r.kind as ListKind,
    entries: (r.entries as { username: string; followedAt: string | null }[]).map((e) => ({
      username: e.username,
      followedAt: e.followedAt ? new Date(e.followedAt) : null,
    })),
  }));
}

// ---------- Import ----------

/**
 * Reihenfolge der Exporte: nach Stand (neuester Eintrag in den Listen), bei Gleichstand nach Dateidatum
 * bzw. Upload-Zeit. So wird ein später hochgeladener älterer Export richtig einsortiert.
 */
// Ohne Dateidatum zählt die Upload-Zeit (später als jedes echte Exportdatum).
export const SNAPSHOT_ORDER = 'coalesce(as_of, imported_at) DESC, coalesce(file_date, imported_at) DESC, id DESC';

/**
 * new = jetzt der aktuelle Export; older = älter als der aktuelle, nur in den Verlauf einsortiert;
 * duplicate = genau diese Listen sind schon da, nichts gespeichert; tooOld = älter als alle behaltenen, nicht gespeichert.
 */
export type ImportStatus = 'new' | 'older' | 'duplicate' | 'tooOld';

export interface ImportResult {
  status: ImportStatus;
  /** Stand dieses Exports und des aktuellen (neuester Eintrag bzw. Dateidatum) */
  asOf: Date | null;
  currentAsOf: Date | null;
  followers: number;
  following: number;
  hasPrevious: boolean;
  newFollowers: number;
  lostFollowers: number;
  /** Als entfolgt abgehakt, steht aber noch in der Following-Liste (Export älter als das Abhaken?). */
  stillFollowingMarked: number;
}

async function insertEntries(db: Queryable, snapshotId: number, kind: ListKind, entries: ExportEntry[]) {
  if (!entries.length) return;
  await db.query(
    `INSERT INTO instagram.snapshot_entries (snapshot_id, kind, username, followed_at)
     SELECT $1, $2, u, t FROM unnest($3::text[], $4::timestamptz[]) AS x(u, t)
     ON CONFLICT DO NOTHING`,
    [snapshotId, kind, entries.map((e) => e.username), entries.map((e) => e.followedAt)],
  );
}

/** Speichert einen neuen Snapshot. Innerhalb einer Transaktion aufrufen. */
export async function importSnapshot(
  db: Queryable,
  accountId: number,
  followers: ExportEntry[],
  following: ExportEntry[],
  opts: { fileDate?: Date | null } = {},
): Promise<ImportResult> {
  if (!followers.length) throw new ExportError('Es fehlt die Follower-Liste (followers_1.json).');
  if (!following.length) throw new ExportError('Es fehlt die Following-Liste (following.json).');

  const times = [...followers, ...following].map((e) => e.followedAt?.getTime() ?? 0);
  const newest = Math.max(...times);
  const asOf = newest > 0 ? new Date(newest) : null;
  // Dateidatum nur, wenn es passt: nicht in der Zukunft und nicht vor dem neuesten Eintrag
  const fd = opts.fileDate;
  const fileDate =
    fd && !Number.isNaN(fd.getTime()) && fd.getTime() <= Date.now() + 86_400_000 && (!asOf || fd.getTime() >= newest - 86_400_000)
      ? fd
      : null;

  // Genau diese Listen schon einmal importiert? Dann nichts doppelt speichern.
  const all = (kind: ListKind, list: ExportEntry[]) => list.map(() => kind);
  const dup = await db.query(
    `SELECT s.id FROM instagram.snapshots s
     WHERE s.account_id = $1 AND s.follower_count = $2 AND s.following_count = $3
       AND NOT EXISTS (
         SELECT 1 FROM unnest($4::text[], $5::text[]) AS x(k, u)
         WHERE NOT EXISTS (SELECT 1 FROM instagram.snapshot_entries e WHERE e.snapshot_id = s.id AND e.kind = x.k AND e.username = x.u))
     LIMIT 1`,
    [
      accountId, followers.length, following.length,
      [...all('follower', followers), ...all('following', following)],
      [...followers, ...following].map((e) => e.username),
    ],
  );
  if (dup.rows[0]) {
    const [cur] = await latestSnapshots(db, accountId);
    return {
      status: 'duplicate', asOf, currentAsOf: cur?.asOf ?? null, followers: followers.length, following: following.length,
      hasPrevious: false, newFollowers: 0, lostFollowers: 0, stillFollowingMarked: 0,
    };
  }

  const snap = await db.query(
    `INSERT INTO instagram.snapshots (account_id, follower_count, following_count, as_of, file_date) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [accountId, followers.length, following.length, asOf, fileDate],
  );
  const snapshotId = Number(snap.rows[0].id);
  await insertEntries(db, snapshotId, 'follower', followers);
  await insertEntries(db, snapshotId, 'following', following);
  // Statistik sofort aktualisieren: Sonst schätzt PostgreSQL den frischen Snapshot auf 1 Zeile
  // und vergleicht 10.000 × 6.000 Namen einzeln (gemessen: 7-14 s statt Millisekunden).
  await db.query('ANALYZE instagram.snapshot_entries');

  // Alte Snapshots über KEEP_SNAPSHOTS hinaus löschen
  await db.query(
    `DELETE FROM instagram.snapshots WHERE account_id = $1 AND id NOT IN (
       SELECT id FROM instagram.snapshots WHERE account_id = $1 ORDER BY ${SNAPSHOT_ORDER} LIMIT $2)`,
    [accountId, KEEP_SNAPSHOTS],
  );

  const [cur] = await latestSnapshots(db, accountId);
  const kept = (await db.query('SELECT 1 FROM instagram.snapshots WHERE id = $1', [snapshotId])).rowCount;
  const status: ImportStatus = cur?.id === snapshotId ? 'new' : kept ? 'older' : 'tooOld';
  const diff = await followerDiffCounts(db, accountId);
  if (status !== 'new') {
    // Der aktuelle Export bleibt der aktuelle, Liste und Abhaken ändern sich nicht
    return {
      status, asOf, currentAsOf: cur?.asOf ?? null, followers: followers.length, following: following.length,
      hasPrevious: diff !== null, newFollowers: diff?.newFollowers ?? 0, lostFollowers: diff?.lostFollowers ?? 0, stillFollowingMarked: 0,
    };
  }
  const still = await db.query(
    `SELECT count(*)::int AS n FROM instagram.cleanup c
     JOIN instagram.snapshot_entries f ON f.snapshot_id = $2 AND f.kind = 'following' AND f.username = c.username
     WHERE c.account_id = $1 AND c.status = 'unfollowed'`,
    [accountId, snapshotId],
  );
  return {
    status,
    asOf,
    currentAsOf: asOf,
    followers: followers.length,
    following: following.length,
    hasPrevious: diff !== null,
    newFollowers: diff?.newFollowers ?? 0,
    lostFollowers: diff?.lostFollowers ?? 0,
    stillFollowingMarked: still.rows[0].n,
  };
}

// ---------- Snapshots lesen ----------

export interface SnapshotInfo {
  id: number;
  importedAt: Date;
  /** Stand: neuester Eintrag in den Listen (null = keine Zeitstempel) */
  asOf: Date | null;
}

/** Die zwei neuesten Snapshots nach Stand: [aktuell, vorher]. */
export async function latestSnapshots(db: Queryable, accountId: number): Promise<SnapshotInfo[]> {
  const { rows } = await db.query(
    `SELECT id, imported_at, as_of FROM instagram.snapshots WHERE account_id = $1 ORDER BY ${SNAPSHOT_ORDER} LIMIT 2`,
    [accountId],
  );
  return rows.map((r) => ({ id: Number(r.id), importedAt: r.imported_at, asOf: r.as_of }));
}

const followersOf = (param: string) =>
  `SELECT username FROM instagram.snapshot_entries WHERE snapshot_id = ${param} AND kind = 'follower'`;

async function followerDiffCounts(db: Queryable, accountId: number) {
  const [cur, prev] = await latestSnapshots(db, accountId);
  if (!cur || !prev) return null;
  const { rows } = await db.query(
    `SELECT
       (SELECT count(*)::int FROM (${followersOf('$1')} EXCEPT ${followersOf('$2')}) a) AS new_followers,
       (SELECT count(*)::int FROM (${followersOf('$2')} EXCEPT ${followersOf('$1')}) b) AS lost_followers`,
    [cur.id, prev.id],
  );
  return { newFollowers: rows[0].new_followers as number, lostFollowers: rows[0].lost_followers as number };
}

/** Wer seit dem vorletzten Export entfolgt hat ('lost') bzw. neu folgt ('new'). null = nur ein Export. */
export async function followerChanges(db: Queryable, accountId: number, which: 'lost' | 'new') {
  const [cur, prev] = await latestSnapshots(db, accountId);
  if (!cur || !prev) return null;
  const [a, b] = which === 'lost' ? [prev.id, cur.id] : [cur.id, prev.id];
  const { rows } = await db.query(`${followersOf('$1')} EXCEPT ${followersOf('$2')} ORDER BY username`, [a, b]);
  return { since: prev.asOf ?? prev.importedAt, until: cur.asOf ?? cur.importedAt, usernames: rows.map((r) => r.username as string) };
}

// ---------- Nicht-Follower und Entfolgen-Liste ----------

export interface NonFollower {
  username: string;
  followedAt: Date | null;
  /** Hat unter eigenen Beiträgen kommentiert (nur mit Meta-API-Freischaltung bekannt). */
  commented: boolean;
}

/**
 * Gilt ein Häkchen noch? 🔒 (protect) immer. Alle anderen nur, wenn sie nach dem letzten „neu abhaken“
 * (accounts.cleanup_since) gesetzt wurden. x = Zeile aus instagram.cleanup.
 */
const ACTIVE_MARK = `(x.status = 'protect' OR x.updated_at >= COALESCE(
  (SELECT a.cleanup_since FROM instagram.accounts a WHERE a.id = x.account_id), '-infinity'::timestamptz))`;

export type CleanupStatus = 'unfollowed' | 'keep' | 'protect';

/** Du folgst ihnen, sie dir nicht, und du hast noch nicht entschieden (entfolgt/behalten/geschützt). */
export async function openNonFollowers(db: Queryable, accountId: number): Promise<NonFollower[]> {
  const [cur] = await latestSnapshots(db, accountId);
  if (!cur) return [];
  const { rows } = await db.query(
    `SELECT f.username, f.followed_at,
       -- IN statt EXISTS: die Kommentare werden nur einmal gelesen (am Pi 80 statt 190 ms bei 10.000 Leuten)
       f.username IN (SELECT lower(c.username) FROM instagram.comments c WHERE c.account_id = $1) AS commented
     FROM instagram.snapshot_entries f
     WHERE f.snapshot_id = $2 AND f.kind = 'following'
       AND NOT EXISTS (SELECT 1 FROM instagram.snapshot_entries r
                       WHERE r.snapshot_id = $2 AND r.kind = 'follower' AND r.username = f.username)
       AND NOT EXISTS (SELECT 1 FROM instagram.cleanup x WHERE x.account_id = $1 AND x.username = f.username AND ${ACTIVE_MARK})
     ORDER BY f.followed_at ASC NULLS FIRST, f.username`,
    [accountId, cur.id],
  );
  return rows.map((r) => ({ username: r.username, followedAt: r.followed_at, commented: r.commented }));
}

/** Kandidaten zum Entfolgen: offene Nicht-Follower, die nie kommentiert haben. */
export async function unfollowCandidates(db: Queryable, accountId: number): Promise<NonFollower[]> {
  return (await openNonFollowers(db, accountId)).filter((n) => !n.commented);
}

export async function markCleanup(
  db: Queryable,
  accountId: number,
  username: string,
  status: CleanupStatus,
): Promise<void> {
  // das alte Häkchen nur beachten, wenn es noch gilt (nach „neu abhaken“ zählt ein altes ✅ nicht mehr)
  const prev = (await db.query(`SELECT x.status, x.updated_at, ${ACTIVE_MARK} AS active FROM instagram.cleanup x WHERE x.account_id = $1 AND x.username = $2`, [accountId, username])).rows[0];
  const wasUnfollowed = !!prev?.active && prev.status === 'unfollowed';
  await db.query(
    // clock_timestamp statt now(): genaue Reihenfolge zu „neu abhaken“, auch innerhalb einer Transaktion
    `INSERT INTO instagram.cleanup (account_id, username, status, updated_at) VALUES ($1, $2, $3, clock_timestamp())
     ON CONFLICT (account_id, username) DO UPDATE SET status = EXCLUDED.status, updated_at = clock_timestamp()`,
    [accountId, username, status],
  );
  // Tages-Statistik „entfolgt“: nur beim ersten Mal; wird aus ✅ doch „behalten“, zählt es nicht mehr
  if (status === 'unfollowed' && !wasUnfollowed) await logAction(db, accountId, 'unfollowed', username);
  if (status !== 'unfollowed' && wasUnfollowed) await unlogAction(db, accountId, 'unfollowed', username, prev.updated_at);
}

/**
 * Neu abhaken (nach einem neuen Export): alle ✅ und 🛡 von bisher gelten nicht mehr, 🔒 bleibt.
 * Die Zeilen bleiben gespeichert (Tageszähler, Rückgängig).
 */
export async function restartCleanup(db: Queryable, accountId: number): Promise<void> {
  await db.query('UPDATE instagram.accounts SET cleanup_since = clock_timestamp() WHERE id = $1', [accountId]);
}

/** Gibt es Häkchen (✅ oder 🛡), die ein Neubeginn zurücksetzen würde? */
export async function restartableMarks(db: Queryable, accountId: number): Promise<number> {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM instagram.cleanup x WHERE x.account_id = $1 AND x.status <> 'protect' AND ${ACTIVE_MARK}`,
    [accountId],
  );
  return rows[0].n;
}

/** Häkchen, die gerade gelten, neueste zuerst (für „Zuletzt abgehakt“ und „Geschützt“). */
export async function activeMarks(
  db: Queryable, accountId: number, opts: { status?: CleanupStatus; limit?: number } = {},
): Promise<{ username: string; status: CleanupStatus; updatedAt: Date }[]> {
  const { rows } = await db.query(
    `SELECT x.username, x.status, x.updated_at FROM instagram.cleanup x
     WHERE x.account_id = $1 AND ${ACTIVE_MARK} AND ($2::text IS NULL OR x.status = $2)
     ORDER BY x.updated_at DESC LIMIT $3`,
    [accountId, opts.status ?? null, opts.limit ?? 1000],
  );
  return rows.map((r) => ({ username: r.username, status: r.status, updatedAt: r.updated_at }));
}

/** Ohne Namen: hebt den zuletzt behaltenen oder geschützten Account auf. Liefert den Namen oder null. */
export async function undoCleanup(db: Queryable, accountId: number, username?: string): Promise<string | null> {
  const { rows } = username
    ? await db.query('DELETE FROM instagram.cleanup WHERE account_id = $1 AND username = $2 RETURNING username, status, updated_at', [
        accountId,
        username.toLowerCase().replace(/^@/, ''),
      ])
    : await db.query(
        `DELETE FROM instagram.cleanup WHERE account_id = $1 AND username = (
           SELECT username FROM instagram.cleanup WHERE account_id = $1 AND status IN ('keep', 'protect')
           ORDER BY updated_at DESC LIMIT 1) RETURNING username, status, updated_at`,
        [accountId],
      );
  // Tages-Statistik: ein zurückgenommenes „entfolgt“ zählt nicht (am Tag, an dem es abgehakt wurde)
  if (rows[0]?.status === 'unfollowed') await unlogAction(db, accountId, 'unfollowed', rows[0].username, rows[0].updated_at);
  return rows[0]?.username ?? null;
}

/** Heute als entfolgt abgehakt, "heute" in der Zeitzone des Kunden. */
export async function unfollowedToday(db: Queryable, accountId: number, timezone: string): Promise<number> {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM instagram.cleanup
     WHERE account_id = $1 AND status = 'unfollowed'
       AND updated_at >= (date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2)`,
    [accountId, timezone],
  );
  return rows[0].n;
}

export interface CleanupStats {
  following: number;
  followers: number;
  nonFollowers: number;
  open: number;
  candidates: number;
  /** ✅ entfolgt, insgesamt (auch vor einem Neubeginn) */
  unfollowed: number;
  /** 🛡 diesmal behalten (nur gültige) */
  kept: number;
  /** 🔒 für immer geschützt */
  protected: number;
  importedAt: Date | null;
  /** Stand des aktuellen Exports (neuester Eintrag) */
  asOf: Date | null;
}

export async function cleanupStats(db: Queryable, accountId: number): Promise<CleanupStats> {
  const [cur] = await latestSnapshots(db, accountId);
  const counts = await db.query(
    `SELECT
       count(*) FILTER (WHERE x.status = 'unfollowed')::int AS unfollowed,
       count(*) FILTER (WHERE x.status = 'keep' AND ${ACTIVE_MARK})::int AS kept,
       count(*) FILTER (WHERE x.status = 'protect')::int AS protected
     FROM instagram.cleanup x WHERE x.account_id = $1`,
    [accountId],
  );
  if (!cur) {
    return { following: 0, followers: 0, nonFollowers: 0, open: 0, candidates: 0, importedAt: null, asOf: null, ...counts.rows[0] };
  }
  const snap = await db.query(
    `SELECT follower_count, following_count,
       (SELECT count(*)::int FROM instagram.snapshot_entries f
        WHERE f.snapshot_id = $1 AND f.kind = 'following' AND NOT EXISTS (
          SELECT 1 FROM instagram.snapshot_entries r WHERE r.snapshot_id = $1 AND r.kind = 'follower' AND r.username = f.username)
       ) AS non_followers
     FROM instagram.snapshots WHERE id = $1`,
    [cur.id],
  );
  const open = await openNonFollowers(db, accountId);
  return {
    following: snap.rows[0].following_count,
    followers: snap.rows[0].follower_count,
    nonFollowers: snap.rows[0].non_followers,
    open: open.length,
    candidates: open.filter((n) => !n.commented).length,
    importedAt: cur.importedAt,
    asOf: cur.asOf,
    ...counts.rows[0],
  };
}
