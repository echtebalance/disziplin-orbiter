// Instagram auf der Webseite: dieselben Daten und Regeln wie /igstatus, /nichtfolger, /entfolgen,
// /igundo, /unfollower und /neuefollower im Bot. Entfolgt wird von Hand in der Instagram-App,
// hier wird nur abgehakt (höchstens 20 am Tag, damit das Konto nicht auffällt).
import type { Queryable } from '@echte-balance/db';
import { withTransaction } from '@echte-balance/db';
import { extractFromZip, mergeLists, parseListJson, kindOfFile, zipDate, dateFromName, ExportError } from './export-parser.ts';
import {
  activeMarks, cleanupStats, followerChanges, getOrCreateAccount, importSnapshot, listPending, markCleanup, openNonFollowers, restartCleanup,
  restartableMarks, savePending, takePending, undoCleanup, unfollowedToday, type CleanupStatus, type ImportResult,
} from './snapshots.ts';
import { getApiAccount, unansweredComments } from './comments.ts';

export const DAILY_LIMIT = 20;

/**
 * Für „Heute im Bot“ (🤖 auf der Seite, docs/WUNSCHLISTE_DEZ_2_ENTWURF.md, Nr. 5): heute entfolgt und noch offen
 * (nur mit importiertem Export), unbeantwortete Kommentare (nur mit verbundenem Tracker, aus der Datenbank, ohne Abruf).
 */
export async function trackerToday(db: Queryable, customerId: number, timezone: string, comments: boolean) {
  const id = await getOrCreateAccount(db, customerId);
  const s = await cleanupStats(db, id);
  const unfollow = s.importedAt ? { today: await unfollowedToday(db, id, timezone), open: s.candidates } : null;
  const unanswered = comments && (await getApiAccount(db, id)) ? (await unansweredComments(db, id, 50)).length : null;
  return { unfollow, unanswered };
}

export interface IgOverview {
  /** noch kein Export importiert */
  empty: boolean;
  importedAt: string | null;
  /** Stand des aktuellen Exports (neuester Eintrag in den Listen) */
  asOf: string | null;
  followers: number;
  following: number;
  nonFollowers: number;
  open: number;
  candidates: number;
  unfollowed: number;
  kept: number;
  /** 🔒 für immer geschützt */
  protected: number;
  /** so viele ✅/🛡 würde „neu abhaken“ zurücksetzen */
  restartable: number;
  today: number;
  dailyLimit: number;
  /** offene Nicht-Follower, älteste Follows zuerst (wie /nichtfolger) */
  list: { username: string; followedAt: string | null; commented: boolean }[];
  /** seit dem vorletzten Export (null = erst ein Export) */
  lost: { since: string; until: string; usernames: string[] } | null;
  gained: { since: string; until: string; usernames: string[] } | null;
}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

export async function igOverview(db: Queryable, customerId: number, timezone: string): Promise<IgOverview> {
  const id = await getOrCreateAccount(db, customerId);
  const s = await cleanupStats(db, id);
  const changes = async (which: 'lost' | 'new') => {
    const c = await followerChanges(db, id, which);
    return c ? { since: iso(c.since)!, until: iso(c.until)!, usernames: c.usernames } : null;
  };
  return {
    empty: !s.importedAt,
    importedAt: iso(s.importedAt),
    asOf: iso(s.asOf),
    followers: s.followers,
    following: s.following,
    nonFollowers: s.nonFollowers,
    open: s.open,
    candidates: s.candidates,
    unfollowed: s.unfollowed,
    kept: s.kept,
    protected: s.protected,
    restartable: await restartableMarks(db, id),
    today: await unfollowedToday(db, id, timezone),
    dailyLimit: DAILY_LIMIT,
    list: (await openNonFollowers(db, id)).map((n) => ({ username: n.username, followedAt: iso(n.followedAt), commented: n.commented })),
    lost: await changes('lost'),
    gained: await changes('new'),
  };
}

export type MarkResult = { ok: true } | { ok: false; reason: 'name' | 'limit' | 'unknown' };
const NAME = /^[a-z0-9._]{1,30}$/;

/**
 * Als entfolgt abhaken, behalten (🛡) oder für immer schützen (🔒). Entfolgt zählt ins Tageslimit.
 * Schützen geht auch für schon behaltene (aus „Zuletzt abgehakt“).
 */
export async function igMark(
  db: Queryable, customerId: number, timezone: string, username: unknown, status: unknown,
): Promise<MarkResult> {
  const name = String(username ?? '').toLowerCase().replace(/^@/, '');
  if (!NAME.test(name) || !['unfollowed', 'keep', 'protect'].includes(status as string)) return { ok: false, reason: 'name' };
  const id = await getOrCreateAccount(db, customerId);
  const open = (await openNonFollowers(db, id)).some((n) => n.username === name);
  const kept = status === 'protect' && (await activeMarks(db, id, { status: 'keep' })).some((m) => m.username === name);
  if (!open && !kept) return { ok: false, reason: 'unknown' };
  if (status === 'unfollowed' && (await unfollowedToday(db, id, timezone)) >= DAILY_LIMIT) return { ok: false, reason: 'limit' };
  await markCleanup(db, id, name, status as CleanupStatus);
  return { ok: true };
}

/** Abhaken rückgängig machen (wie /igundo name). Liefert den Namen oder null. */
export async function igUndo(db: Queryable, customerId: number, username: unknown): Promise<string | null> {
  const name = String(username ?? '').toLowerCase().replace(/^@/, '');
  if (!NAME.test(name)) return null;
  return undoCleanup(db, await getOrCreateAccount(db, customerId), name);
}

/** Zuletzt abgehakte (für "rückgängig"), nur gültige Häkchen. Geschützte stehen extra in igProtected. */
export async function igRecentMarks(db: Queryable, customerId: number, limit = 30) {
  const id = await getOrCreateAccount(db, customerId);
  const rows = (await activeMarks(db, id, { limit: limit + 200 })).filter((m) => m.status !== 'protect').slice(0, limit);
  return rows.map((r) => ({ username: r.username, status: r.status, at: iso(r.updatedAt) }));
}

/** 🔒 Für immer geschützt, neueste zuerst */
export async function igProtected(db: Queryable, customerId: number) {
  const id = await getOrCreateAccount(db, customerId);
  return (await activeMarks(db, id, { status: 'protect' })).map((r) => ({ username: r.username, at: iso(r.updatedAt) }));
}

/** Neu abhaken: alle ✅ und 🛡 gelten nicht mehr, 🔒 bleibt (wie der Knopf im Bot nach dem Import) */
export async function igRestart(db: Queryable, customerId: number): Promise<void> {
  await restartCleanup(db, await getOrCreateAccount(db, customerId));
}

/** Datenexport als ZIP hochladen (wie im Bot): Follower und Following einlesen und vergleichen. */
export async function igImportZip(customerId: number, zip: Uint8Array, filename = '', restart = false): Promise<{ ok: true; result: ImportResult } | { ok: false; error: string }> {
  let files;
  try {
    const x = extractFromZip(zip);
    if (!x.files.length) {
      return {
        ok: false,
        error: x.hasHtml
          ? 'Der Export ist im HTML-Format. Bitte fordere ihn erneut im Format JSON an.'
          : 'In der ZIP-Datei sind keine following.json und followers_1.json.',
      };
    }
    files = x.files;
  } catch (err) {
    if (err instanceof ExportError) return { ok: false, error: err.message };
    return { ok: false, error: 'Die Datei ist keine gültige ZIP-Datei.' };
  }
  try {
    const result = await withTransaction(async (c) => {
      const id = await getOrCreateAccount(c, customerId);
      await takePending(c, id); // vorher einzeln hochgeladene Dateien verwerfen, die ZIP enthält alles
      const { followers, following } = mergeLists(files.map((f) => ({ kind: f.kind, entries: parseListJson(f.text, f.kind) })));
      const r = await importSnapshot(c, id, followers, following, { fileDate: zipDate(zip) ?? dateFromName(filename) });
      if (restart && r.status === 'new') await restartCleanup(c, id);
      return r;
    });
    return { ok: true, result };
  } catch (err) {
    if (err instanceof ExportError) return { ok: false, error: err.message };
    throw err;
  }
}

/**
 * Einzelne JSON-Datei aus dem Export (following.json, followers_1.json, followers_2.json …).
 * Wird gemerkt, bis alle da sind; dann igImportPending (wie /import im Bot).
 */
export async function igSaveJson(
  db: Queryable, customerId: number, filename: unknown, bytes: Uint8Array,
): Promise<{ ok: true; name: string; count: number } | { ok: false; error: string }> {
  const name = String(filename ?? '').split(/[\\/]/).pop()!.slice(0, 60);
  const kind = kindOfFile(name);
  if (!kind) return { ok: false, error: `${name || 'Diese Datei'} passt nicht. Gebraucht werden following.json und followers_1.json.` };
  try {
    const entries = parseListJson(new TextDecoder().decode(bytes), kind);
    await savePending(db, await getOrCreateAccount(db, customerId), name, kind, entries);
    return { ok: true, name, count: entries.length };
  } catch (err) {
    if (err instanceof ExportError) return { ok: false, error: `${name}: ${err.message}` };
    throw err;
  }
}

/** Gemerkte JSON-Dateien einlesen. Fehlt noch eine Liste, kommt missing zurück und nichts wird verworfen. */
export async function igImportPending(
  customerId: number,
  /** Änderungsdatum der hochgeladenen Dateien, falls bekannt */
  fileDate: Date | null = null,
  /** bei einem neueren Export: Häkchen neu beginnen (🔒 bleibt) */
  restart = false,
): Promise<{ ok: true; result: ImportResult } | { ok: false; missing: string[] }> {
  return withTransaction(async (c) => {
    const id = await getOrCreateAccount(c, customerId);
    const pending = await listPending(c, id);
    const missing = [
      ...(pending.some((p) => p.kind === 'following') ? [] : ['following.json']),
      ...(pending.some((p) => p.kind === 'follower') ? [] : ['followers_1.json']),
    ];
    if (missing.length) return { ok: false as const, missing };
    const { followers, following } = mergeLists(await takePending(c, id));
    const result = await importSnapshot(c, id, followers, following, { fileDate });
    if (restart && result.status === 'new') await restartCleanup(c, id);
    return { ok: true as const, result };
  });
}
