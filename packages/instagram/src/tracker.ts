// Instagram-Tracker (Meta-API, Freischaltung instagram_api): gemeinsame Logik für Bot und Webseite.
// /status, /unbeantwortet, /vergessen, /neu, /kommentierer, /snoozed, /benachrichtigung.
import type { Queryable } from '@echte-balance/db';
import { getNotification, setNotification, type NotificationSetting } from '@echte-balance/core/notifications';
import { createMetaClient, MetaApiError } from './meta-api.ts';
import {
  apiCallLogger, dismissComment, getApiAccount, listSnoozed, markTokenInvalid, neglectedCommenters, newCommenters,
  readToken, snooze, syncComments, topCommenters, unansweredComments, unansweredCount, unsnooze, NEGLECT_DEFAULTS, SNOOZE_DAYS,
  type ApiAccount, type NeglectRules,
} from './comments.ts';
import { getOrCreateAccount, openNonFollowers } from './snapshots.ts';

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

const running = new Set<number>();

export type SyncState =
  | { ok: true; acc: ApiAccount }
  | { ok: false; reason: 'none' | 'invalid' }
  | { ok: false; reason: 'error'; message: string };

/** Gleicht ab, wenn der letzte Abgleich älter als maxAgeMin ist. */
export async function syncIfStale(db: Queryable, accountId: number, tokenKey: Buffer, maxAgeMin = SYNC_MAX_AGE_MIN): Promise<SyncState> {
  const acc = await getApiAccount(db, accountId);
  if (!acc) return { ok: false, reason: 'none' };
  if (acc.status === 'token_invalid') return { ok: false, reason: 'invalid' };
  const fresh = acc.lastSyncAt && Date.now() - new Date(acc.lastSyncAt).getTime() < maxAgeMin * 60_000;
  if (fresh || running.has(accountId)) return { ok: true, acc };
  running.add(accountId);
  try {
    const token = await readToken(db, accountId, tokenKey);
    if (!token) return { ok: false, reason: 'none' };
    await syncComments(db, acc, createMetaClient(token, fetch, acc.tokenKind, apiCallLogger(db, accountId)));
    return { ok: true, acc: (await getApiAccount(db, accountId)) ?? acc };
  } catch (err) {
    if (err instanceof MetaApiError && err.tokenInvalid) {
      await markTokenInvalid(db, accountId);
      return { ok: false, reason: 'invalid' };
    }
    if (err instanceof MetaApiError) return { ok: false, reason: 'error', message: `Instagram meldet einen Fehler: ${err.message}` };
    throw err;
  } finally {
    running.delete(accountId);
  }
}

// ---------- Alles für die Webseite in einem Abruf ----------

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

export interface TrackerOptions {
  /** /status: so viele neueste Beiträge (1-25) */
  posts?: number;
  /** /neu: so viele Tage (1-90) */
  days?: number;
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
  if (!base.connected) return { ...base, top: [], snoozedCount: 0, snoozed: [], neglected: [], unanswered: [], unansweredTotal: 0, newcomers: [], commentedNonFollowers: [] };

  const { active, snoozedCount } = await topCommenters(db, id, posts);
  return {
    ...base,
    top: active.slice(0, 30).map((c) => ({ username: c.username, count: c.count, lastAt: iso(c.lastAt) })),
    snoozedCount,
    snoozed: (await listSnoozed(db, id)).map((s) => ({
      username: s.username, until: iso(s.snoozed_until),
      hoursLeft: Math.max(0, Math.round((new Date(s.snoozed_until).getTime() - Date.now()) / 3_600_000)),
    })),
    neglected: (await neglectedCommenters(db, id, rules)).slice(0, 30)
      .map((n) => ({ username: n.username, count: n.n, lastComment: iso(n.last_comment), markedAt: iso(n.marked_at) })),
    unanswered: (await unansweredComments(db, id, 30)).map((c) => ({
      commentId: c.commentId, reply: !!c.parentId, username: c.username, text: clip(c.text, 300),
      at: iso(c.commentedAt), permalink: c.permalink, mediaId: c.mediaId, imageText: c.imageText,
    })),
    // gezeigt werden die 30 neuesten, gezählt alle
    unansweredTotal: (await unansweredCount(db, id)).count,
    newcomers: (await newCommenters(db, id, days))
      .map((r) => ({ username: r.username, firstAt: iso(r.first_at), count: r.n, followsMe: r.follows_me, iFollow: r.i_follow })),
    commentedNonFollowers: (await openNonFollowers(db, id)).filter((r) => r.commented).map((r) => r.username),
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

export async function trackerUnsnooze(db: Queryable, customerId: number, username: unknown): Promise<boolean> {
  const n = userName(username);
  return !!n && unsnooze(db, await getOrCreateAccount(db, customerId), n);
}

/** 🙈 Kommentar nicht beantworten wollen */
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
