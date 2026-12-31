// Instagram auf der Webseite: dieselben Daten und Regeln wie /igstatus, /nichtfolger, /entfolgen,
// /igundo, /unfollower und /neuefollower im Bot. Entfolgt wird von Hand in der Instagram-App,
// hier wird nur abgehakt (höchstens 5 in Folge und 20 am Tag, damit das Konto nicht auffällt: unfollow.ts).
import type { Queryable } from '@echte-balance/db';
import { withTransaction } from '@echte-balance/db';
import { extractFromZip, mergeLists, parseListJson, kindOfFile, activityKindOfFile, zipDate, dateFromName, ExportError } from './export-parser.ts';
import { importActivity, parseActivityFiles, type ActivityResult } from './activity.ts';
import {
  activeMarks, cleanupStats, findAccount, followerChanges, getOrCreateAccount, importSnapshot, listPending, markCleanup, openNonFollowers, restartCleanup,
  restartableMarks, savePending, takePending, undoCleanup, unfollowedToday, type CleanupStatus, type ImportResult,
} from './snapshots.ts';
import { getApiAccount, neglectedCommenters, topCommenters, unansweredCount } from './comments.ts';
import { neglectRules } from './tracker.ts';
import { UNFOLLOW, unfollowReminderView, unfollowState, type UnfollowState, type WaitReason } from './unfollow.ts';

export const DAILY_LIMIT = UNFOLLOW.daily;

/** Was der 🤖-Kasten und „Dein Tag“ auf der Startseite zeigen können (docs/DEIN_TAG_ENTWURF.md) */
export const TODAY_FIELDS = ['habits', 'comments', 'people', 'unfollow'] as const;
export type TodayField = (typeof TODAY_FIELDS)[number];

export interface TrackerToday {
  /** was dieses Konto hat: Kommentare und Melden mit verbundenem Tracker, Entfolgen mit importiertem Export */
  available: TodayField[];
  /** Instagram ist abgelaufen: die Zahlen stehen still, bis neu verbunden wird */
  tokenInvalid: boolean;
  unfollow: { today: number; open: number } | null;
  comments: { count: number; oldest: string | null } | null;
  /** wer bei dir kommentiert (wie /status), waiting: wartet schon lange (wie /vergessen) */
  people: { count: number; waiting: number; top: { username: string; count: number; waiting: boolean }[] } | null;
}

/** Für den 🤖-Kasten und „Dein Tag“. Alles aus der Datenbank, ohne Abruf bei Meta; berechnet nur, was gezeigt wird (show). */
export async function trackerToday(db: Queryable, customerId: number, timezone: string, tracker: boolean, show: readonly string[]): Promise<TrackerToday> {
  const out: TrackerToday = { available: ['habits'], tokenInvalid: false, unfollow: null, comments: null, people: null };
  const id = await findAccount(db, customerId);
  if (id === null) return out;
  const acc = tracker ? await getApiAccount(db, id) : null;
  if (acc) {
    out.tokenInvalid = acc.status === 'token_invalid';
    out.available.push('comments', 'people');
    if (show.includes('comments')) {
      const c = await unansweredCount(db, id);
      out.comments = { count: c.count, oldest: iso(c.oldest) };
    }
    if (show.includes('people')) {
      const { active } = await topCommenters(db, id, 10);
      const neglected = await neglectedCommenters(db, id, (await neglectRules(db, customerId)).rules);
      const waiting = new Set(neglected.map((n) => n.username));
      // wer lange wartet, kann bei älteren Beiträgen kommentiert haben: gehört auch zu „alle“
      const known = new Set(active.map((a) => a.username));
      const all = [...active, ...neglected.filter((n) => !known.has(n.username)).map((n) => ({ username: n.username, count: n.n }))];
      out.people = {
        count: all.length, waiting: waiting.size,
        top: all.slice(0, 5).map((a) => ({ username: a.username, count: a.count, waiting: waiting.has(a.username) })),
      };
    }
  }
  const { rowCount } = await db.query('SELECT 1 FROM instagram.snapshots WHERE account_id = $1 LIMIT 1', [id]);
  if (rowCount) {
    out.available.push('unfollow');
    if (show.includes('unfollow')) out.unfollow = { today: await unfollowedToday(db, id, timezone), open: (await cleanupStats(db, id)).candidates };
  }
  return out;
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
  /** so viele in Folge, dann Pause */
  block: number;
  /** wie viele gerade noch gehen und worauf man sonst wartet */
  unfollow: UnfollowState;
  /** 🔔 Erinnerungen zum Entfolgen */
  reminder: Awaited<ReturnType<typeof unfollowReminderView>>;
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
  const unfollow = await unfollowState(db, id, timezone);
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
    today: unfollow.today,
    dailyLimit: DAILY_LIMIT,
    block: UNFOLLOW.block,
    unfollow,
    reminder: await unfollowReminderView(db, customerId, timezone),
    list: (await openNonFollowers(db, id)).map((n) => ({ username: n.username, followedAt: iso(n.followedAt), commented: n.commented })),
    lost: await changes('lost'),
    gained: await changes('new'),
  };
}

export type MarkResult = { ok: true } | { ok: false; reason: 'name' | 'unknown' } | { ok: false; reason: WaitReason; text: string };
const NAME = /^[a-z0-9._]{1,30}$/;

/**
 * Als entfolgt abhaken, behalten (🛡) oder für immer schützen (🔒). Entfolgt geht nur, wenn gerade keine Pause ist.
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
  if (status === 'unfollowed') {
    const { wait } = await unfollowState(db, id, timezone);
    if (wait) return { ok: false, reason: wait.reason, text: wait.text };
  }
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

/** Zusatz für die Like-Runde: was aus Likes, Vorschlägen usw. übernommen wurde (null = nicht gelesen) */
export type ZipImportResult =
  | (ImportResult & { activity: ActivityResult | null; activitySkipped: boolean })
  /** ZIP nur mit Aktivität (ohne Follower-Listen): nur diese übernommen */
  | { status: 'activity'; activity: ActivityResult; activitySkipped: false };

/**
 * Datenexport als ZIP hochladen (wie im Bot): Follower und Following einlesen und vergleichen.
 * activity: auch Likes, Vorschläge, Suchen und Sperrlisten für die Like-Runde (vorerst nur der Admin).
 */
export async function igImportZip(
  customerId: number, zip: Uint8Array, filename = '', restart = false, opts: { activity?: boolean } = {},
): Promise<{ ok: true; result: ZipImportResult } | { ok: false; error: string }> {
  let x;
  try {
    x = extractFromZip(zip, { activity: !!opts.activity });
    if (!x.files.length && !x.activity.length) {
      return {
        ok: false,
        error: x.hasHtml
          ? 'Der Export ist im HTML-Format. Bitte fordere ihn erneut im Format JSON an.'
          : x.activitySkipped
            ? 'Die Dateien für die Like-Runde sind zusammen zu groß. Wähle beim Export nur die Bereiche aus der Anleitung, ohne Medien.'
            : 'In der ZIP-Datei sind keine following.json und followers_1.json.',
      };
    }
  } catch (err) {
    if (err instanceof ExportError) return { ok: false, error: err.message };
    return { ok: false, error: 'Die Datei ist keine gültige ZIP-Datei.' };
  }
  const { files, activitySkipped } = x;
  // Aktivität vorher lesen: eine kaputte Datei überspringt nur diese, nicht den ganzen Import
  const act = x.activity.length ? parseActivityFiles(x.activity) : null;
  const actDate = zipDate(zip, activityKindOfFile) ?? dateFromName(filename);
  try {
    const result = await withTransaction(async (c): Promise<ZipImportResult> => {
      const id = await getOrCreateAccount(c, customerId);
      const activity = act ? await importActivity(c, id, act.parts, actDate, act.failed) : null;
      if (!files.length) return { status: 'activity', activity: activity!, activitySkipped: false };
      await takePending(c, id); // vorher einzeln hochgeladene Dateien verwerfen, die ZIP enthält alles
      const { followers, following } = mergeLists(files.map((f) => ({ kind: f.kind, entries: parseListJson(f.text, f.kind) })));
      const r = await importSnapshot(c, id, followers, following, { fileDate: zipDate(zip) ?? dateFromName(filename) });
      if (restart && r.status === 'new') await restartCleanup(c, id);
      return { ...r, activity, activitySkipped };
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
