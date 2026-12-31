// Instagram-Tracker (Meta-API, Freischaltung instagram_api): gemeinsame Logik für Bot und Webseite.
// /status, /unbeantwortet, /vergessen, /neu, /kommentierer, /snoozed, /benachrichtigung.
import { trackerGoals } from './daily.ts';
import type { Queryable } from '@echte-balance/db';
import { getNotification, setNotification, type NotificationSetting } from '@echte-balance/core/notifications';
import { createMetaClient, MetaApiError } from './meta-api.ts';
import {
  apiCallLogger, commentedNonFollowers, dismissComment, getApiAccount, ignoreCommenter, listIgnored, listSnoozed, markTokenInvalid, neglectedCommenters, newCommenters,
  readToken, snooze, syncComments, topCommenters, unansweredComments, unansweredCount, undoSnooze, unignoreCommenter, unsnooze, NEGLECT_DEFAULTS, SNOOZE_DAYS,
  type ApiAccount, type NeglectRules,
} from './comments.ts';
import { getOrCreateAccount } from './snapshots.ts';

export const SYNC_MAX_AGE_MIN = 15; // auf Abruf höchstens alle 15 Minuten neu laden

export const UNANSWERED_DEFAULT: NotificationSetting = { enabled: true, localTime: '19:00', options: {} };
/** Aktive Kommentierer, bei denen man sich lange nicht gemeldet hat - kommt mit derselben täglichen Nachricht */
export const NEGLECTED_DEFAULT: NotificationSetting = {
  enabled: true,
  localTime: null,
  options: { min_comments: NEGLECT_DEFAULTS.minComments, window_days: NEGLECT_DEFAULTS.windowDays, after_days: NEGLECT_DEFAULTS.afterDays },
};

export async function neglectRules(db: Queryable, customerId: number): Promise<{ enabled: boolean; rules: NeglectRules }> {
  const s = await getNotification(db, customerId, 'ig_neglected', NEGLECTED_DEFAULT);
  return {
    enabled: s.enabled,
    rules: {
      minComments: Number(s.options.min_comments ?? NEGLECT_DEFAULTS.minComments),
      windowDays: Number(s.options.window_days ?? NEGLECT_DEFAULTS.windowDays),
      afterDays: Number(s.options.after_days ?? NEGLECT_DEFAULTS.afterDays),
    },
  };
}

// ---------- Abgleich mit Schutz vor parallelen Läufen ----------

const running = new Map<number, Promise<SyncState>>();
/** letzter Fehler je Konto: Beim Abgleich im Hintergrund wartet niemand auf die Antwort, die Seite holt ihn beim nächsten Abruf */
const failed = new Map<number, { message: string; at: number }>();
const RETRY_MS = 60_000; // nach einem Fehler im Hintergrund frühestens nach einer Minute wieder

export type SyncState =
  | { ok: true; acc: ApiAccount }
  | { ok: false; reason: 'none' | 'invalid' }
  | { ok: false; reason: 'error'; message: string };

/** Gleicht ab, wenn der letzte Abgleich älter als maxAgeMin ist. */
export async function syncIfStale(db: Queryable, accountId: number, tokenKey: Buffer, maxAgeMin = SYNC_MAX_AGE_MIN): Promise<SyncState> {
  const acc = await getApiAccount(db, accountId);
  if (!acc) return { ok: false, reason: 'none' };
  if (acc.status === 'token_invalid') return { ok: false, reason: 'invalid' };
  if (isFresh(acc, maxAgeMin) || running.has(accountId)) return { ok: true, acc };
  return startSync(db, acc, tokenKey);
}

const isFresh = (acc: ApiAccount, maxAgeMin: number) => !!acc.lastSyncAt && Date.now() - new Date(acc.lastSyncAt).getTime() < maxAgeMin * 60_000;

function startSync(db: Queryable, acc: ApiAccount, tokenKey: Buffer): Promise<SyncState> {
  const run = (async (): Promise<SyncState> => {
    try {
      const token = await readToken(db, acc.id, tokenKey);
      if (!token) return { ok: false, reason: 'none' };
      await syncComments(db, acc, createMetaClient(token, fetch, acc.tokenKind, apiCallLogger(db, acc.id)));
      failed.delete(acc.id);
      return { ok: true, acc: (await getApiAccount(db, acc.id)) ?? acc };
    } catch (err) {
      if (err instanceof MetaApiError && err.tokenInvalid) {
        await markTokenInvalid(db, acc.id);
        return { ok: false, reason: 'invalid' };
      }
      const message = err instanceof MetaApiError ? `Instagram meldet einen Fehler: ${err.message}` : 'Der Abgleich mit Instagram hat gerade nicht geklappt.';
      failed.set(acc.id, { message, at: Date.now() });
      if (err instanceof MetaApiError) return { ok: false, reason: 'error', message };
      throw err;
    } finally {
      running.delete(acc.id);
    }
  })();
  running.set(acc.id, run);
  return run;
}

/** Wartet, bis ein laufender Abgleich fertig ist (läuft keiner: sofort weiter) */
export async function syncDone(accountId: number): Promise<void> {
  await running.get(accountId)?.catch(() => {});
}

const POST_AGE_MIN = 2; // vor dem Entfolgen: so alt dürfen die eigenen Beiträge höchstens sein

/**
 * Vor dem Entfolgen warten, bis die neuesten eigenen Beiträge da sind: gerade gepostet heißt zwei Stunden Abstand (unfollow.ts).
 * Klappt es nicht oder dauert es länger als waitMs, gilt der letzte Stand (der Abgleich läuft weiter); nach einem Fehler frühestens nach einer Minute wieder. Ohne Verbindung passiert nichts.
 */
export async function freshPosts(db: Queryable, accountId: number, tokenKey: Buffer, waitMs = 4000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<void>((ok) => { timer = setTimeout(ok, waitMs); });
  await Promise.race([lookForPosts(db, accountId, tokenKey), late]).finally(() => clearTimeout(timer));
}

async function lookForPosts(db: Queryable, accountId: number, tokenKey: Buffer): Promise<void> {
  await syncDone(accountId);
  const bad = failed.get(accountId);
  if (bad && Date.now() - bad.at < RETRY_MS) return;
  try {
    await syncIfStale(db, accountId, tokenKey, POST_AGE_MIN);
  } catch (err) {
    console.error('Abgleich vor dem Entfolgen:', (err as Error).message);
  }
}

/**
 * Für die Webseite: nicht auf Instagram warten. Ist der Stand zu alt, startet der Abgleich im Hintergrund (syncing), die Seite zeigt
 * inzwischen den gespeicherten Stand. Nur beim allerersten Mal gibt es nichts zu zeigen, dann wird gewartet.
 */
export async function syncSoon(db: Queryable, accountId: number, tokenKey: Buffer): Promise<{ syncing: boolean; error: string | null }> {
  const acc = await getApiAccount(db, accountId);
  if (!acc || acc.status === 'token_invalid' || isFresh(acc, SYNC_MAX_AGE_MIN)) return { syncing: false, error: null };
  if (!running.has(accountId)) {
    const bad = failed.get(accountId);
    if (bad && Date.now() - bad.at < RETRY_MS) return { syncing: false, error: bad.message };
    startSync(db, acc, tokenKey).catch((err) => console.error('Instagram-Abgleich im Hintergrund:', (err as Error).message));
  }
  if (acc.lastSyncAt) return { syncing: true, error: null };
  await syncDone(accountId);
  return { syncing: false, error: failed.get(accountId)?.message ?? null };
}

// ---------- Alles für die Webseite in einem Abruf ----------

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

/** Ein Reiter der Seite fragt nur seine Listen ab, der Rest bleibt leer; ohne Angabe alles (Bot-Befehle im Chat) */
export const TRACKER_PARTS = ['comments', 'people', 'settings'] as const;
export type TrackerPart = (typeof TRACKER_PARTS)[number];

export interface TrackerOptions {
  part?: TrackerPart;
  /** /status: so viele neueste Beiträge (1-25) */
  posts?: number;
  /** /neu: so viele Tage (1-90) */
  days?: number;
  /** Unbeantwortet: 'old' = älteste zuerst */
  order?: 'new' | 'old';
}

export async function trackerView(db: Queryable, customerId: number, opts: TrackerOptions = {}) {
  const id = await getOrCreateAccount(db, customerId);
  const acc = await getApiAccount(db, id);
  const posts = Math.min(Math.max(Math.round(opts.posts ?? 10), 1), 25);
  const days = Math.min(Math.max(Math.round(opts.days ?? 7), 1), 90);
  const { enabled: neglectOn, rules } = await neglectRules(db, customerId);
  const un = await getNotification(db, customerId, 'ig_unanswered', UNANSWERED_DEFAULT);
  const notify = { time: un.localTime, comments: un.enabled, active: neglectOn, rules };
  const base = {
    connected: !!acc,
    username: acc?.username ?? null,
    tokenInvalid: acc?.status === 'token_invalid',
    lastSyncAt: iso(acc?.lastSyncAt),
    tokenExpiresAt: iso(acc?.tokenExpiresAt),
    snoozeDays: SNOOZE_DAYS,
    posts,
    days,
    notify,
  };
  if (!base.connected) return { ...base, top: [], snoozedCount: 0, snoozed: [], ignored: [], neglected: [], unanswered: [], unansweredTotal: 0, newcomers: [], commentedNonFollowers: [] };

  const comments = !opts.part || opts.part === 'comments';
  const people = !opts.part || opts.part === 'people';
  const { active, snoozedCount } = comments ? await topCommenters(db, id, posts) : { active: [], snoozedCount: 0 };
  return {
    ...base,
    goals: comments ? await trackerGoals(db, customerId, id) : undefined,
    top: active.slice(0, 30).map((c) => ({ username: c.username, count: c.count, lastAt: iso(c.lastAt) })),
    snoozedCount,
    snoozed: (comments ? await listSnoozed(db, id) : []).map((s) => ({
      username: s.username, until: iso(s.snoozed_until),
      hoursLeft: Math.max(0, Math.round((new Date(s.snoozed_until).getTime() - Date.now()) / 3_600_000)),
    })),
    ignored: (comments ? await listIgnored(db, id) : []).map((i) => ({ username: i.username, at: iso(i.ignored_at), open: i.open })),
    neglected: (comments ? await neglectedCommenters(db, id, rules) : []).slice(0, 30)
      .map((n) => ({ username: n.username, count: n.n, lastComment: iso(n.last_comment), markedAt: iso(n.marked_at) })),
    order: opts.order === 'old' ? 'old' : 'new',
    unanswered: (comments ? await unansweredComments(db, id, 30, opts.order === 'old' ? 'old' : 'new') : []).map((c) => ({
      commentId: c.commentId, reply: !!c.parentId, username: c.username, text: clip(c.text, 300),
      at: iso(c.commentedAt), permalink: c.permalink, mediaId: c.mediaId, imageText: c.imageText,
    })),
    // gezeigt werden die 30 neuesten, gezählt alle
    unansweredTotal: comments ? (await unansweredCount(db, id)).count : 0,
    newcomers: (people ? await newCommenters(db, id, days) : [])
      .map((r) => ({ username: r.username, firstAt: iso(r.first_at), count: r.n, followsMe: r.follows_me, iFollow: r.i_follow })),
    commentedNonFollowers: people ? await commentedNonFollowers(db, id) : [],
  };
}

export type TrackerView = Awaited<ReturnType<typeof trackerView>>;

// ---------- Aktionen ----------

const NAME = /^[a-z0-9._]{1,30}$/;
const userName = (u: unknown) => {
  const n = String(u ?? '').toLowerCase().replace(/^@/, '');
  return NAME.test(n) ? n : null;
};

/** ✅ zurückkommentiert: für SNOOZE_DAYS ausblenden */
export async function trackerSnooze(db: Queryable, customerId: number, username: unknown): Promise<boolean> {
  const n = userName(username);
  if (!n) return false;
  await snooze(db, await getOrCreateAccount(db, customerId), n);
  return true;
}

/** undo = ↶ direkt nach ✅: zählt dann auch in der Tages-Statistik nicht (zurückholen schon) */
export async function trackerUnsnooze(db: Queryable, customerId: number, username: unknown, undo = false): Promise<boolean> {
  const n = userName(username);
  if (!n) return false;
  const acc = await getOrCreateAccount(db, customerId);
  return undo ? undoSnooze(db, acc, n) : unsnooze(db, acc, n);
}

/** 🙈 Person ignorieren: alle ihre Kommentare ausblenden, bis man sie wieder anzeigt */
export async function trackerIgnore(db: Queryable, customerId: number, username: unknown): Promise<boolean> {
  const n = userName(username);
  if (!n) return false;
  await ignoreCommenter(db, await getOrCreateAccount(db, customerId), n);
  return true;
}

/** 👁 Ignorierte Person wieder anzeigen, auch wenn sie davor zurückkommentiert war (wie /einblenden und /unsnooze) */
export async function trackerUnignore(db: Queryable, customerId: number, username: unknown): Promise<boolean> {
  const n = userName(username);
  if (!n) return false;
  const accountId = await getOrCreateAccount(db, customerId);
  if (!(await unignoreCommenter(db, accountId, n))) return false;
  await unsnooze(db, accountId, n);
  return true;
}

/** ✓ nur diesen einen Kommentar nicht beantworten wollen */
export async function trackerDismiss(db: Queryable, customerId: number, commentId: unknown): Promise<boolean> {
  const id = String(commentId ?? '');
  if (!/^[0-9_]{1,40}$/.test(id)) return false;
  await dismissComment(db, await getOrCreateAccount(db, customerId), id);
  return true;
}

export interface NotifyInput {
  time?: unknown;
  comments?: unknown;
  active?: unknown;
  rules?: { minComments?: unknown; windowDays?: unknown; afterDays?: unknown };
}

/** Tägliche Instagram-Nachricht wie /benachrichtigung. Liefert false bei ungültigen Werten. */
export async function setTrackerNotify(db: Queryable, customerId: number, input: NotifyInput): Promise<boolean> {
  const un = await getNotification(db, customerId, 'ig_unanswered', UNANSWERED_DEFAULT);
  const ne = await getNotification(db, customerId, 'ig_neglected', NEGLECTED_DEFAULT);
  if (input.time !== undefined) {
    const t = String(input.time);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) return false;
    un.localTime = t;
  }
  if (input.comments !== undefined) un.enabled = input.comments === true;
  if (input.active !== undefined) ne.enabled = input.active === true;
  if (input.rules) {
    const { rules } = await neglectRules(db, customerId);
    const pick = (v: unknown, cur: number, max: number) => {
      if (v === undefined) return cur;
      const n = Number(v);
      return Number.isInteger(n) && n >= 1 && n <= max ? n : NaN;
    };
    const min = pick(input.rules.minComments, rules.minComments, 100);
    const win = pick(input.rules.windowDays, rules.windowDays, 365);
    const after = pick(input.rules.afterDays, rules.afterDays, 365);
    if ([min, win, after].some(Number.isNaN)) return false;
    ne.options = { min_comments: min, window_days: win, after_days: after };
  }
  await setNotification(db, customerId, 'ig_unanswered', un);
  await setNotification(db, customerId, 'ig_neglected', ne);
  return true;
}
