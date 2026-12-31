// Entfolgen in kleinen Schritten (docs/ENTFOLGEN_PAUSEN_ENTWURF.md): höchstens 5 in Folge, dann Pause, höchstens 20 am Tag
// und Abstand zum eigenen Beitrag. Bot, Chat und Webseite fragen alle hier. Dazu die Erinnerungen, die man einschalten kann.
import type { Queryable } from '@echte-balance/db';
import { getNotification, setNotification, claimNotification, wasNotified } from '@echte-balance/core/notifications';
import { currentGoals } from './daily.ts';
import { unfollowCandidates, unfollowedToday } from './snapshots.ts';

export const UNFOLLOW = {
  daily: 20,
  /** so viele in Folge, dann Pause */
  block: 5,
  pauseMin: 120,
  /** Abstand zum eigenen Beitrag */
  postGapMin: 120,
  /** Erinnerungen am Tag */
  reminders: 4,
} as const;

const MIN = 60_000;
/** Uhrzeit in der Zeitzone des Kunden, aufgerundet: Um diese Uhrzeit geht es wirklich wieder */
const clock = (d: Date, timezone: string) =>
  new Date(Math.ceil(d.getTime() / MIN) * MIN).toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timezone });
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// ---------- Darf man gerade? ----------

export type WaitReason = 'day' | 'block' | 'post';
export interface UnfollowWait {
  reason: WaitReason;
  /** ab wann es weitergeht (null = morgen) */
  until: string | null;
  text: string;
}
export interface UnfollowState {
  today: number;
  /** so viele gehen gerade noch, bis zur Pause oder bis 20 am Tag */
  left: number;
  /** so viele sind es in der laufenden Folge (0 = letzte Pause ist um) */
  run: number;
  wait: UnfollowWait | null;
}

/**
 * Wie viele der letzten Häkchen (neueste zuerst) zusammen eine Folge sind. Nach einer Lücke von pauseMin beginnt eine neue.
 */
export function runLength(times: Date[], now: Date): number {
  let n = 0;
  let next = now.getTime();
  for (const t of times) {
    if (next - t.getTime() >= UNFOLLOW.pauseMin * MIN) break;
    n++;
    next = t.getTime();
  }
  return n;
}

export async function unfollowState(db: Queryable, accountId: number, timezone: string, now = new Date()): Promise<UnfollowState> {
  const today = await unfollowedToday(db, accountId, timezone);
  if (today >= UNFOLLOW.daily) {
    return { today, left: 0, run: 0, wait: { reason: 'day', until: null, text: `Für heute genug (${UNFOLLOW.daily} am Tag). Morgen geht es weiter.` } };
  }
  const marks = (await db.query(
    `SELECT updated_at FROM instagram.cleanup WHERE account_id = $1 AND status = 'unfollowed' ORDER BY updated_at DESC LIMIT $2`,
    [accountId, UNFOLLOW.block],
  )).rows.map((r) => new Date(r.updated_at));
  const run = runLength(marks, now);
  const pause = run >= UNFOLLOW.block ? new Date(marks[0]!.getTime() + UNFOLLOW.pauseMin * MIN) : null;
  // Eigene Beiträge kennt nur, wer Instagram verbunden hat (Storys sind nicht dabei)
  const post = (await db.query('SELECT max(posted_at) AS at FROM instagram.posts WHERE account_id = $1 AND posted_at <= $2', [accountId, now])).rows[0].at as Date | null;
  const gap = post ? new Date(new Date(post).getTime() + UNFOLLOW.postGapMin * MIN) : null;
  if (gap && gap > now && (!pause || gap >= pause)) {
    return { today, left: 0, run, wait: { reason: 'post', until: gap.toISOString(), text: `Du hast gerade etwas gepostet. Mit zwei Stunden Abstand geht es ab ${clock(gap, timezone)} Uhr weiter.` } };
  }
  if (pause) {
    return { today, left: 0, run, wait: { reason: 'block', until: pause.toISOString(), text: `${UNFOLLOW.block} in Folge sind genug. Pause bis ${clock(pause, timezone)} Uhr.` } };
  }
  return { today, left: Math.min(UNFOLLOW.daily - today, UNFOLLOW.block - run), run, wait: null };
}

// ---------- Erinnerungen ----------

const KIND = 'ig_unfollow';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const TIMES = ['09:00', '12:30', '16:00', '19:30'];
/** verschoben kommt eine Erinnerung höchstens so viele Minuten später und nie nach LATEST */
const MOST_LATE = 250;
const LATEST = 22 * 60;

export interface UnfollowReminder {
  on: boolean;
  times: string[];
  /** feste Uhrzeit für den eigenen Post, falls man eine hat */
  post: string | null;
}

export async function unfollowReminder(db: Queryable, customerId: number): Promise<UnfollowReminder> {
  const n = await getNotification(db, customerId, KIND, { enabled: false, localTime: null, options: { times: TIMES, post: null } });
  const times = Array.isArray(n.options.times) ? n.options.times.filter((t): t is string => typeof t === 'string' && TIME.test(t)) : [];
  return {
    on: n.enabled,
    times: (times.length ? times : [...TIMES]).slice(0, UNFOLLOW.reminders).sort(),
    post: typeof n.options.post === 'string' && TIME.test(n.options.post) ? n.options.post : null,
  };
}

/** Weniger als zwei Stunden vor oder nach der Post-Zeit (auch über Mitternacht) */
export function nearPost(minute: number, post: string | null): boolean {
  if (!post) return false;
  const d = ((((minute - toMin(post) + 720) % 1440) + 1440) % 1440) - 720;
  return Math.abs(d) < UNFOLLOW.postGapMin;
}

/** Welche Erinnerung in dieser Minute kommen darf. Zu nah am Post wartet sie, bis die nächste dran ist. */
export function dueReminder(r: Pick<UnfollowReminder, 'times' | 'post'>, minute: number): string | null {
  const time = r.times.filter((t) => toMin(t) <= minute).sort().at(-1);
  if (!time) return null;
  const at = toMin(time);
  // eine späte Uhrzeit hat man selbst gewählt: die kommt, wird aber nicht weiter in die Nacht geschoben
  if (minute >= Math.max(at + 10, Math.min(at + MOST_LATE, LATEST))) return null;
  return nearPost(minute, r.post) ? null : time;
}

/** Wann jede Erinnerung wirklich kommt, mit Abstand zur Post-Zeit und zur Erinnerung davor (null = entfällt) */
export function reminderPlan(r: Pick<UnfollowReminder, 'times' | 'post'>): { time: string; at: string | null }[] {
  const at = new Map<string, number>();
  let last = -UNFOLLOW.pauseMin;
  for (let m = 0; m < 1440; m++) {
    const time = dueReminder(r, m);
    if (!time || at.has(time) || m - last < UNFOLLOW.pauseMin) continue;
    at.set(time, m);
    last = m;
  }
  return r.times.map((time) => ({ time, at: at.has(time) ? fromMin(at.get(time)!) : null }));
}

const localNow = (timezone: string, now = new Date()) => {
  const [day, time] = now.toLocaleString('sv', { timeZone: timezone }).split(' ');
  return { day: day!, minute: toMin(time!) };
};

/** „09:00, 12:30 und 20:00“: wann sie wirklich kommen, leer wenn alle entfallen */
export const reminderTimes = (r: Pick<UnfollowReminder, 'times' | 'post'>) =>
  reminderPlan(r).flatMap((p) => p.at ?? []).join(', ').replace(/, (?=[^,]*$)/, ' und ');

export async function unfollowReminderView(db: Queryable, customerId: number, timezone: string) {
  const r = await unfollowReminder(db, customerId);
  // Hinweis auf der Liste: gleich kommt der eigene Post oder er war gerade (gesperrt wird nur nach einem echten Beitrag)
  const near = nearPost(localNow(timezone).minute, r.post);
  return { ...r, plan: reminderPlan(r), comes: reminderTimes(r), most: UNFOLLOW.reminders, near, after: r.post ? fromMin((toMin(r.post) + UNFOLLOW.postGapMin) % 1440) : null };
}

/** Speichert nur, was übergeben wird. false bei ungültigen Uhrzeiten. */
export async function saveUnfollowReminder(
  db: Queryable, customerId: number, timezone: string, input: { on?: unknown; times?: unknown; post?: unknown },
): Promise<boolean> {
  const old = await unfollowReminder(db, customerId);
  const next = { ...old };
  if (input.on !== undefined) next.on = input.on === true;
  if (input.times !== undefined) {
    if (!Array.isArray(input.times)) return false;
    const times = [...new Set(input.times)];
    if (!times.length || times.length > UNFOLLOW.reminders || !times.every((t) => typeof t === 'string' && TIME.test(t))) return false;
    next.times = (times as string[]).sort();
  }
  if (input.post !== undefined) {
    if (input.post !== null && !(typeof input.post === 'string' && TIME.test(input.post))) return false;
    next.post = input.post as string | null;
  }
  // Neue Uhrzeiten, die heute schon vorbei sind, fangen erst morgen an: Beim Einschalten kommt nicht gleich eine Nachricht
  const { day, minute } = localNow(timezone);
  if (next.on) {
    for (const t of next.times) {
      if (toMin(t) > minute || (old.on && old.times.includes(t))) continue;
      // Zeit von gestern: Es wurde ja nichts verschickt, die nächste Erinnerung soll davon keinen Abstand halten
      await db.query(
        `INSERT INTO core.notification_log (customer_id, kind, ref, sent_at) VALUES ($1, $2, $3, now() - interval '1 day') ON CONFLICT DO NOTHING`,
        [customerId, KIND, `${day}:${t}`],
      );
    }
  }
  await setNotification(db, customerId, KIND, { enabled: next.on, localTime: null, options: { times: next.times, post: next.post } });
  return true;
}

/** Alle, die erinnert werden wollen */
export async function unfollowReminderCustomers(db: Queryable) {
  const { rows } = await db.query(
    `SELECT c.id, c.telegram_user_id, c.timezone, (SELECT min(a.id) FROM instagram.accounts a WHERE a.customer_id = c.id) AS account_id
     FROM core.notification_settings n JOIN core.customers c ON c.id = n.customer_id
     WHERE n.kind = $1 AND n.enabled AND c.deleted_at IS NULL`,
    [KIND],
  );
  return rows.filter((r) => r.account_id !== null).map((r) => ({
    customerId: Number(r.id), accountId: Number(r.account_id), telegramUserId: Number(r.telegram_user_id), timezone: r.timezone as string,
  }));
}

/**
 * Ist jetzt eine Erinnerung dran? Nur wenn man gerade darf und nicht eben erst entfolgt hat, das eigene Tagesziel offen ist und noch jemand auf der Liste steht;
 * sonst wartet sie, auch nach der letzten Erinnerung (verschobene kommen sonst knapp vor der nächsten). refresh: vorher die neuesten eigenen Beiträge holen (nur mit verbundenem Instagram). Merkt sich den Versand.
 */
export async function takeUnfollowReminder(
  db: Queryable, c: { customerId: number; accountId: number; timezone: string }, now: { day: string; minutes: number }, refresh?: () => Promise<unknown>,
): Promise<{ count: number; today: number; goal: number; open: number } | null> {
  const time = dueReminder(await unfollowReminder(db, c.customerId), now.minutes);
  if (!time) return null;
  const ref = `${now.day}:${time}`;
  if (await wasNotified(db, c.customerId, KIND, ref)) return null;
  const { rows: [last] } = await db.query(
    `SELECT max(sent_at) > now() - make_interval(mins => $3) AS near FROM core.notification_log WHERE customer_id = $1 AND kind = $2`,
    [c.customerId, KIND, UNFOLLOW.pauseMin - 1],
  );
  if (last.near) return null;
  const goal = Math.min(UNFOLLOW.daily, (await currentGoals(db, c.customerId)).unfollowed);
  const can = async () => {
    const s = await unfollowState(db, c.accountId, c.timezone);
    return { today: s.today, count: s.run ? 0 : Math.min(s.left, goal - s.today) };
  };
  if ((await can()).count <= 0) return null;
  const open = (await unfollowCandidates(db, c.accountId)).length;
  if (!open) return null;
  if (refresh) await refresh();
  const s = await can(); // vielleicht gerade gepostet
  if (s.count <= 0 || !(await claimNotification(db, c.customerId, KIND, ref))) return null;
  return { count: Math.min(s.count, open), today: s.today, goal, open };
}
