// Tages-Statistik „📸 Instagram pro Tag“ (docs/KI_STATISTIK_SATELLIT_ENTWURF.md, Teil 2): ein Tagebuch der
// Aktionen (beantwortet, ignoriert, entfolgt, gemeldet, gelikt) und daraus Zahlen je Tag, Ziele, Quote, Serien.
// ref wird nur als md5-Hash gespeichert: gezählt wird, gelesen nie.
import type { Queryable } from '@echte-balance/db';
import { getNotification, setNotification } from '@echte-balance/core/notifications';

export const DAILY_KINDS = ['answered', 'ignored', 'unfollowed', 'reached_out', 'liked'] as const;
export type DailyKind = (typeof DAILY_KINDS)[number];
/** Arten mit Tagesziel (🙈 ignoriert hat keins) */
export const GOAL_KINDS = ['answered', 'unfollowed', 'reached_out', 'liked'] as const;
export type GoalKind = (typeof GOAL_KINDS)[number];

/** Vorgaben und Grenzen der neuen Ziele; Entfolgen (1–20) und Likes (1–100, siehe likeDayMax) haben ihre eigenen */
export const DAILY_GOALS = {
  answered: { def: 10, max: 100 },
  reached_out: { def: 3, max: 100 },
  unfollowed: { def: 20, max: 20 },
  liked: { def: 30, max: 200 },
} as const;

/** Likes am Tag: höchstes Ziel und Grenze. old = Instagram-Konto älter als 3 Monate (Haken in der Runde am Board) */
export const LIKE_DAY = { base: 100, old: 200 } as const;
export async function likeDayMax(_db: Queryable, _customerId: number): Promise<number> {
  return LIKE_DAY.base; // den Haken gibt es nur auf der Webseite
}

export const clampDailyGoal = (kind: GoalKind, v: unknown) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(DAILY_GOALS[kind].max, n) : DAILY_GOALS[kind].def;
};

/** Eine Aktion eintragen (am Tag von `at` in der Zeitzone des Kunden). Doppelt am selben Tag zählt einmal. */
export async function logAction(db: Queryable, accountId: number, kind: DailyKind, ref: string, at: Date | string | null = null) {
  await db.query(
    `INSERT INTO instagram.daily_actions (account_id, day, kind, ref, at)
     SELECT a.id, (COALESCE($4::timestamptz, now()) AT TIME ZONE cu.timezone)::date, $2, md5(lower($3)), COALESCE($4::timestamptz, now())
     FROM instagram.accounts a JOIN core.customers cu ON cu.id = a.customer_id WHERE a.id = $1
     ON CONFLICT DO NOTHING`,
    [accountId, kind, ref, at],
  );
}

/** Rückgängig: genau den Eintrag vom Tag der Aktion löschen (`at` = Zeit der Aktion, auch nach Mitternacht richtig) */
export async function unlogAction(db: Queryable, accountId: number, kind: DailyKind, ref: string, at: Date | string) {
  await db.query(
    `DELETE FROM instagram.daily_actions d USING instagram.accounts a, core.customers cu
     WHERE d.account_id = $1 AND a.id = d.account_id AND cu.id = a.customer_id
       AND d.kind = $2 AND d.ref = md5(lower($3)) AND d.day = ($4::timestamptz AT TIME ZONE cu.timezone)::date`,
    [accountId, kind, ref, at],
  );
}

/** Die gerade eingestellten Ziele eines Kunden */
export async function currentGoals(db: Queryable, customerId: number): Promise<Record<GoalKind, number>> {
  const t = await getNotification(db, customerId, 'today_tracker', { enabled: true, localTime: null, options: {} });
  const l = await getNotification(db, customerId, 'like_round', { enabled: true, localTime: null, options: {} });
  return {
    answered: clampDailyGoal('answered', t.options.answerGoal),
    unfollowed: clampDailyGoal('unfollowed', t.options.goal),
    reached_out: clampDailyGoal('reached_out', t.options.reachGoal),
    liked: Math.min(await likeDayMax(db, customerId), clampDailyGoal('liked', l.options.goal)),
  };
}

/** Ziele für einen Tag merken. overwrite = beim Speichern der Einstellungen (sonst nur, wenn noch keins da ist). */
export async function recordGoals(db: Queryable, accountId: number, day: string, goals: Partial<Record<GoalKind, number>>, overwrite: boolean) {
  const kinds = GOAL_KINDS.filter((k) => goals[k] !== undefined);
  if (!kinds.length) return;
  await db.query(
    `INSERT INTO instagram.daily_goals (account_id, kind, day, goal)
     SELECT $1, k, $2::date, g FROM unnest($3::text[], $4::int[]) AS t(k, g)
     ON CONFLICT (account_id, kind, day) DO ${overwrite ? 'UPDATE SET goal = EXCLUDED.goal' : 'NOTHING'}`,
    [accountId, day, kinds, kinds.map((k) => goals[k]!)],
  );
}

/** Heute und Ziel für die Listen aus dem Tracker: 📬 beantwortet, 👋 bei anderen gemeldet */
export async function trackerGoals(db: Queryable, customerId: number, accountId: number) {
  const cur = await currentGoals(db, customerId);
  const { rows } = await db.query(
    `SELECT d.kind, count(*)::int AS n FROM instagram.daily_actions d JOIN core.customers cu ON cu.id = $2
     WHERE d.account_id = $1 AND d.day = (now() AT TIME ZONE cu.timezone)::date AND d.kind IN ('answered', 'reached_out') GROUP BY 1`,
    [accountId, customerId],
  );
  const of = (k: 'answered' | 'reached_out') => ({ today: Number(rows.find((r) => r.kind === k)?.n ?? 0), goal: cur[k], max: DAILY_GOALS[k].max });
  return { answered: of('answered'), reached_out: of('reached_out') };
}

/** Eines dieser Ziele ändern; die anderen Einstellungen von „Dein Tag“ bleiben, alte Tage behalten ihr Ziel */
export async function saveTrackerGoal(db: Queryable, customerId: number, accountId: number, today: string, kind: unknown, goal: unknown): Promise<boolean> {
  if ((kind !== 'answered' && kind !== 'reached_out') || !(Number(goal) >= 1)) return false;
  const n = clampDailyGoal(kind, goal);
  await keepOldGoals(db, customerId, accountId, today);
  const old = await getNotification(db, customerId, 'today_tracker', { enabled: true, localTime: null, options: {} });
  await setNotification(db, customerId, 'today_tracker', { ...old, options: { ...old.options, [kind === 'answered' ? 'answerGoal' : 'reachGoal']: n } });
  await recordGoals(db, accountId, today, { [kind]: n }, true);
  return true;
}

/**
 * Vor jeder Änderung eines Ziels: Für Arten, deren Ziel noch nie gemerkt wurde, das bisherige ab dem ersten Eintrag merken.
 * Sonst würden alle Tage davor am neuen Ziel gemessen.
 */
export async function keepOldGoals(db: Queryable, customerId: number, accountId: number, today: string) {
  const cur = await currentGoals(db, customerId);
  await db.query(
    `INSERT INTO instagram.daily_goals (account_id, kind, day, goal)
     SELECT $1, d.kind, min(d.day), g.goal FROM instagram.daily_actions d JOIN unnest($3::text[], $4::int[]) AS g(kind, goal) ON g.kind = d.kind
     WHERE d.account_id = $1 AND d.day < $2::date
       AND NOT EXISTS (SELECT 1 FROM instagram.daily_goals x WHERE x.account_id = $1 AND x.kind = d.kind AND x.day < $2::date)
     GROUP BY d.kind, g.goal ON CONFLICT DO NOTHING`,
    [accountId, today, [...GOAL_KINDS], GOAL_KINDS.map((k) => cur[k])],
  );
}

export interface DailyRow {
  kind: DailyKind;
  /** je Tag im Zeitraum: Anzahl, Ziel (null bei 🙈), pausiert (frei/Urlaub), zählt (nach Beginn, nicht in der Zukunft) */
  days: { day: string; n: number; goal: number | null; paused: boolean }[];
  total: number;
  /** Schnitt pro gezähltem Tag */
  avg: number;
  /** Ziel erreicht an `hit` von `counted` Tagen (heute nur, wenn schon erreicht; freie Tage nie) */
  hit: number;
  counted: number;
  pct: number | null;
  /** Serie: Tage in Folge mit erreichtem Ziel bis heute (heute zählt mit, wenn erreicht), freie Tage überspringen */
  streak: number;
  best: number;
  /** Ab hier wird gezählt (erster Eintrag) */
  since: string | null;
  /** Ziel heute */
  goal: number | null;
}

const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

/** Wie viele Tage zurück für Serien geschaut wird */
export const STREAK_DAYS = 400;

/**
 * Für welche Tage dailyView die freien Tage braucht: vom Beginn der Serien-Rückschau bis heute bzw. Ende des Zeitraums.
 * Die Aufrufer laden damit pausedDays, sonst bräche ein freier Tag vor dem Zeitraum die Serie.
 */
export function dailyRange(from: string, to: string, today: string) {
  const back = addDays(today, -STREAK_DAYS);
  return { start: back < from ? back : from, end: to > today ? to : today };
}

/**
 * Zahlen je Tag für den Zeitraum. Welche Arten jemand sieht, wird hier entschieden:
 * 💬/🙈/👋 nur mit Tracker, ❤️ nur für den Admin, 🧹 für alle mit Instagram-Konto.
 */
export async function dailyView(
  db: Queryable, customerId: number, today: string, from: string, to: string,
  opts: { tracker: boolean; admin: boolean; paused: Set<string> },
): Promise<{ rows: DailyRow[] } | null> {
  // nur wer Instagram hier benutzt (verbunden, Export oder schon etwas abgehakt): Das Konto entsteht schon beim Öffnen des Trackers
  const acc = await db.query(
    `SELECT id FROM (SELECT id, token_ciphertext FROM instagram.accounts WHERE customer_id = $1 ORDER BY id LIMIT 1) a
     WHERE a.token_ciphertext IS NOT NULL OR EXISTS (SELECT 1 FROM instagram.snapshots s WHERE s.account_id = a.id)
       OR EXISTS (SELECT 1 FROM instagram.daily_actions x WHERE x.account_id = a.id)`,
    [customerId],
  );
  if (!acc.rows[0]) return null;
  const accountId = Number(acc.rows[0].id);
  const kinds = DAILY_KINDS.filter((k) => (k === 'liked' ? opts.admin : k === 'unfollowed' ? true : opts.tracker));
  // die heutigen Ziele merken, falls noch keins für heute da ist (so behalten alte Tage ihr Ziel); nur sichtbare Arten
  const cur = await currentGoals(db, customerId);
  await recordGoals(db, accountId, today, Object.fromEntries(GOAL_KINDS.filter((k) => kinds.includes(k)).map((k) => [k, cur[k]])), false);

  const end = to > today ? today : to;
  const range = dailyRange(from, to, today);
  const start = range.start;
  // bis heute laden, auch bei „Vorwoche“: die Serie läuft bis heute
  const counts = await db.query(
    `SELECT kind, to_char(day, 'YYYY-MM-DD') AS day, count(*)::int AS n FROM instagram.daily_actions
     WHERE account_id = $1 AND day BETWEEN $2 AND $3 AND kind = ANY($4) GROUP BY 1, 2`,
    [accountId, start, range.end, kinds],
  );
  const firsts = await db.query(
    `SELECT kind, to_char(min(day), 'YYYY-MM-DD') AS day FROM instagram.daily_actions WHERE account_id = $1 GROUP BY 1`,
    [accountId],
  );
  const goalRows = await db.query(
    `SELECT kind, to_char(day, 'YYYY-MM-DD') AS day, goal FROM instagram.daily_goals WHERE account_id = $1 ORDER BY day`,
    [accountId],
  );
  const n = new Map<string, number>(counts.rows.map((r) => [`${r.kind}|${r.day}`, r.n]));
  const first = new Map<string, string>(firsts.rows.map((r) => [r.kind, r.day]));
  const goalsOf = (k: string) => goalRows.rows.filter((r) => r.kind === k) as { day: string; goal: number }[];

  const rows: DailyRow[] = [];
  for (const kind of kinds) {
    const g = goalsOf(kind);
    const goalOn = (d: string) => {
      if (kind === 'ignored') return null;
      let v: number | null = g[0]?.goal ?? null; // vor dem ersten gemerkten Ziel: das vom Bautag
      for (const x of g) if (x.day <= d) v = x.goal; else break;
      return v;
    };
    // ab dem ersten Eintrag (Melden hat keinen Nachtrag, beginnt also mit dem ersten ✅ nach dem Bau)
    const since = first.get(kind) ?? null;
    const reached = (d: string) => {
      const goal = goalOn(d);
      return goal !== null && (n.get(`${kind}|${d}`) ?? 0) >= goal;
    };
    // Tage, die in Quote und Serie zählen: ab Beginn, nicht frei, heute nur wenn erreicht, nie Zukunft
    const counts = (d: string) => !!since && d >= since && d <= today && !opts.paused.has(d) && (d < today || reached(d));

    const days: DailyRow['days'] = [];
    let total = 0, hit = 0, counted = 0, active = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const v = n.get(`${kind}|${d}`) ?? 0;
      // Ziel nur für Tage, die zählen können (nicht vor dem Beginn, nicht in der Zukunft)
      days.push({ day: d, n: v, goal: d > today || (since && d < since) ? null : goalOn(d), paused: opts.paused.has(d) });
      total += v;
      if (d <= end && since && d >= since && !opts.paused.has(d)) active++;
      if (counts(d)) {
        counted++;
        if (reached(d)) hit++;
      }
    }
    // Serien über die letzten STREAK_DAYS Tage (freie Tage überspringen, brechen nichts)
    let streak = 0, best = 0, run = 0;
    if (kind !== 'ignored') {
      for (let d = start; d <= today; d = addDays(d, 1)) {
        if (!counts(d)) continue;
        run = reached(d) ? run + 1 : 0;
        best = Math.max(best, run);
      }
      streak = run;
    }
    rows.push({
      kind, days, total,
      avg: active ? Math.round((total / active) * 10) / 10 : 0,
      hit, counted, pct: kind === 'ignored' || !counted ? null : Math.round((hit / counted) * 100),
      streak, best, since, goal: goalOn(today),
    });
  }
  return { rows };
}

const ICON: Record<DailyKind, string> = { answered: '💬', ignored: '🙈', unfollowed: '🧹', reached_out: '👋', liked: '❤️' };

/**
 * Eine Zeile für /stats im Bot und im Chat. Ein Tag: „💬 4/10 · 🧹 12/20 · 👋 1/3“,
 * länger: „💬 48 (Ziel an 5/7 Tagen) · …“. null, wenn es nichts zu zeigen gibt.
 */
export function dailyLine(v: { rows: DailyRow[] } | null, oneDay: boolean): string | null {
  const rows = (v?.rows ?? []).filter((r) => r.kind !== 'ignored' && (r.total > 0 || r.since));
  if (!rows.length) return null;
  const parts = rows.map((r) => {
    if (oneDay) return `${ICON[r.kind]} ${r.total}/${r.days[0]?.goal ?? r.goal ?? '-'}`;
    return `${ICON[r.kind]} ${r.total}${r.counted ? ` (Ziel an ${r.hit}/${r.counted} Tagen)` : ''}`;
  });
  const fire = Math.max(...rows.map((r) => r.streak));
  return `📸 Instagram: ${parts.join(' · ')}${fire > 1 ? ` · 🔥 ${fire}` : ''}`;
}
