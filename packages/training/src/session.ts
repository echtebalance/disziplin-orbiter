// Geführte Trainingseinheit (Satz für Satz), gemeinsam für Bot und Homepage (docs/TRAINING_WEB_ENTWURF.md).
// Die Einheit liegt als JSON in training.state.session; Bot und Seite arbeiten auf derselben.
import type { Queryable } from '@echte-balance/db';
import { findHabit, record } from '@echte-balance/planner/store';
import { fmtRows, type SetRow } from './parse.ts';
import { exerciseVolume, shareText } from './body-share.ts';
import { formatTargets, type TargetSet } from './plan-text.ts';
import {
  bodyKg, dayLabel, deleteSet, exercises, getPlan, getState, insertSets, lastSets, recentSets, saveSession, todayInfo, updateState,
  type LoggedSet, type Plan, type Session,
} from './store.ts';
import { findExercise } from './exercise-catalog.ts';
import type { OneSet, PastDay } from './suggest.ts';

/**
 * Vorgabe als eintragbare Sätze; null, wenn nicht eindeutig (kein Gewicht, Sekunden).
 * Wiederholungsbereich "8-12" → untere Grenze.
 */
export function targetRows(target: TargetSet[] | null | undefined, bodyweight = false): SetRow[] | null {
  if (!target?.length) return null;
  const rows: SetRow[] = [];
  for (const t of target) {
    const reps = parseInt(t.reps, 10);
    const weight = t.weight ?? (bodyweight ? 0 : null); // KG-Übung ohne Angabe = ohne Zusatzgewicht
    if (weight === null || /s$/.test(t.reps) || !Number.isFinite(reps)) return null;
    const last = rows.at(-1);
    if (last && last.weight === weight && last.reps === reps) last.sets++;
    else rows.push({ weight, reps, sets: 1 });
  }
  return rows;
}

/** Nächste nicht abgeschlossene Übung nach i, sonst null */
export function nextOpen(s: Session, i: number): number | null {
  for (let k = 1; k < s.ex.length; k++) {
    const j = (i + k) % s.ex.length;
    if (!s.done.includes(j)) return j;
  }
  return null;
}

/** Sätze einzeln aufgefaltet ("60 8 3" → drei Sätze 60×8) */
export function singleSets(rows: SetRow[] | null | undefined): OneSet[] {
  const out: OneSet[] = [];
  for (const r of rows ?? []) for (let k = 0; k < r.sets; k++) out.push({ weight: r.weight, reps: r.reps, ...(r.extra ? { extra: r.extra } : {}) });
  return out;
}

/** Sätze zum Neu-Eintragen („Alle wie letztes Mal“); der Teil ohne Gewicht nur bei Körpergewichtsübungen */
export const copyRows = (rows: SetRow[], bodyweight: boolean): SetRow[] =>
  rows.map((r) => ({ weight: r.weight, reps: r.reps, sets: r.sets, ...(bodyweight && r.extra ? { extra: r.extra } : {}) }));

export const setCount = (s: Session, k: number) => (s.log[k] ?? []).reduce((a, r) => a + r.sets, 0);

/** Power-Satz (docs/POWERSATZ_ENTWURF.md): alle mit i verbundenen Übungen der Reihe nach; allein = [i] */
export function groupOf(s: Session, i: number): number[] {
  let a = i, b = i;
  while (a > 0 && s.ex[a - 1]!.link) a--;
  while (b < s.ex.length - 1 && s.ex[b]!.link) b++;
  return Array.from({ length: b - a + 1 }, (_, k) => a + k);
}

/** Nächste offene Übung im selben Power-Satz nach i (reihum), sonst null */
export function nextInGroup(s: Session, i: number): number | null {
  const g = groupOf(s, i);
  const pos = g.indexOf(i);
  for (let k = 1; k < g.length; k++) {
    const j = g[(pos + k) % g.length]!;
    if (!s.done.includes(j)) return j;
  }
  return null;
}

/** Nach einem Satz: im Power-Satz zur nächsten Übung wechseln. true = gewechselt */
export async function powerNext(db: Queryable, customerId: number, s: Session): Promise<boolean> {
  const j = nextInGroup(s, s.i);
  if (j === null) return false;
  s.i = j;
  await saveSession(db, customerId, s);
  return true;
}

/** Nur für diese Einheit: aktuelle Übung mit der nächsten verbinden (on) oder den ganzen Power-Satz lösen */
export async function setLink(db: Queryable, customerId: number, s: Session, on: boolean): Promise<boolean> {
  if (on) {
    if (s.i >= s.ex.length - 1) return false;
    s.ex[s.i]!.link = true;
  } else {
    const g = groupOf(s, s.i);
    if (g.length < 2) return false;
    for (const k of g) s.ex[k]!.link = false;
  }
  await saveSession(db, customerId, s);
  return true;
}

/** Schalter „Nach jedem Satz automatisch wechseln“ (gilt für Bot und Seite) */
export const setPowerAuto = (db: Queryable, customerId: number, on: boolean) => updateState(db, customerId, { power_auto: on });

/** Neue Einheit für einen Trainingstag. null = im Plan stehen für diesen Tag keine Übungen. */
export async function beginSession(db: Queryable, customerId: number, plan: Plan, dayIdx: number, day: string): Promise<Session | null> {
  const ex = await exercises(db, plan.id, dayIdx);
  if (!ex.length) return null;
  const s: Session = {
    day, planId: plan.id, dayIdx, ex: ex.map((e) => ({ name: e.name, bw: e.bodyweight, target: e.target, ...(e.link_next ? { link: true } : {}), ...(e.both_sides ? { lr: true } : {}) })),
    i: 0, vol: 0, done: [], log: {}, ts: Math.floor(Date.now() / 1000), finished: false,
  };
  await saveSession(db, customerId, s);
  return s;
}

/**
 * Volumen der Einheit immer neu aus allen Sätzen: so stimmt es auch, wenn das Körpergewicht erst zwischendurch
 * eingetragen wird. Bei Körpergewichtsübungen zählt nur der bewegte Teil des Körpers.
 */
async function updateVolume(db: Queryable, customerId: number, s: Session) {
  const logged = s.ex.map((ex, k) => ({ ex, rows: s.log[k] ?? [] })).filter((x) => x.rows.length);
  const kg = logged.some((x) => x.ex.bw) ? await bodyKg(db, customerId, s.day) : 0;
  s.vol = Math.round(logged.reduce((sum, { ex, rows }) => sum + exerciseVolume(rows, ex.name, ex.bw, kg, ex.lr ? 2 : 1), 0) * 100) / 100;
}

/** Sätze zur aktuellen Übung speichern (die Übung gilt danach wieder als offen, bis „fertig“) */
export async function addRows(db: Queryable, customerId: number, s: Session, rows: SetRow[]): Promise<LoggedSet[]> {
  const ex = s.ex[s.i]!;
  const saved = await insertSets(db, customerId, s, ex.name, rows);
  (s.log[s.i] ??= []).push(...saved);
  await updateVolume(db, customerId, s);
  s.done = s.done.filter((k) => k !== s.i);
  await saveSession(db, customerId, s);
  return saved;
}

/** Sätze vom letzten Mal (im selben Plan), leer = keine */
export const lastFor = (db: Queryable, customerId: number, s: Session) => lastSets(db, customerId, s.ex[s.i]!.name, s.day, s.planId);

/** Übung i an den letzten 4 Trainingstagen in diesem Plan, neuester zuerst (für „Satz N bisher“) */
export const recentFor = async (db: Queryable, customerId: number, s: Session, i = s.i): Promise<PastDay[]> =>
  (await recentSets(db, customerId, s.ex[i]!.name, s.day, s.planId)).map((d) => ({ day: d.day, sets: singleSets(d.rows) }));

/**
 * Aktuelle Übung abschließen (group = den ganzen Power-Satz) und weiter: erst offene Übungen
 * desselben Power-Satzes, dann die nächste offene danach. true = alles fertig (Einheit beendet).
 */
export async function advance(db: Queryable, customerId: number, s: Session, group = false): Promise<boolean> {
  const g = groupOf(s, s.i);
  for (const k of group ? g : [s.i]) if (!s.done.includes(k)) s.done.push(k);
  const nxt = nextInGroup(s, s.i) ?? nextOpen(s, g[g.length - 1]!);
  if (nxt === null) {
    await finish(db, customerId, s);
    return true;
  }
  s.i = nxt;
  await saveSession(db, customerId, s);
  return false;
}

/** Einheit beenden (danach wird nur noch die Dauer gefragt) */
export async function finish(db: Queryable, customerId: number, s: Session) {
  s.finished = true;
  await updateVolume(db, customerId, s);
  await saveSession(db, customerId, s);
}

/** Zu Übung k wechseln (Power-Sätze); false = gibt es nicht */
export async function goTo(db: Queryable, customerId: number, s: Session, k: number): Promise<boolean> {
  if (!Number.isInteger(k) || !s.ex[k]) return false;
  s.i = k;
  s.done = s.done.filter((x) => x !== k);
  s.finished = false;
  await saveSession(db, customerId, s);
  return true;
}

/** Letzten Satz der Übung k löschen; null = nichts da */
export async function undoLast(db: Queryable, customerId: number, s: Session, k: number): Promise<LoggedSet | null> {
  const r = (s.log[k] ?? []).pop();
  if (!r) return null;
  await deleteSet(db, customerId, r.id);
  if (!s.log[k]!.length) delete s.log[k];
  await updateVolume(db, customerId, s);
  s.finished = false;
  s.i = k;
  s.done = s.done.filter((x) => x !== k);
  await saveSession(db, customerId, s);
  return r;
}

/** Dauer-Vorschläge am Ende: Mindestzeit, Mitte, Höchstzeit des Habits „training“ */
export async function durationChoices(db: Queryable, customerId: number): Promise<number[]> {
  const h = await findHabit(db, customerId, 'training');
  const min = h?.min_min ?? 45, max = h?.max_min ?? 120;
  const mid = Math.round((min + max) / 2 / 5) * 5;
  return [...new Set([min, mid, max])];
}

/** Dauer eintragen (Habit „training“) und Einheit schließen. false = es gibt kein Habit „training“ */
export async function saveDuration(db: Queryable, customerId: number, s: Session | null, minutes: number, today: string): Promise<boolean> {
  const h = await findHabit(db, customerId, 'training');
  if (h) await record(db, h.id, s?.day ?? today, 'done', Math.max(0, Math.min(Math.round(minutes), 1440)));
  await saveSession(db, customerId, null);
  return !!h;
}

// ---------- Ansicht für die Homepage ----------

export interface SessionView {
  /** heutiger Stand im aktiven Plan; null = kein Plan aktiv */
  today: { plan: string; train: boolean; dayIdx: number | null; label: string | null; days: { idx: number; label: string }[] } | null;
  session: null | {
    day: string;
    label: string;
    finished: boolean;
    i: number;
    vol: number;
    /** link = mit der nächsten verbunden (Power-Satz) */
    exercises: { name: string; sets: number; done: boolean; link: boolean }[];
    /** Schalter: nach jedem Satz im Power-Satz automatisch wechseln */
    powerAuto: boolean;
    current: {
      name: string;
      bodyweight: boolean;
      /** links und rechts: Wiederholungen je Seite, Volumen doppelt */
      bothSides: boolean;
      target: string | null;
      canTarget: boolean;
      last: { day: string; text: string } | null;
      today: string | null;
      /** einzelne Sätze für den Vorschlag „Satz N“ (letztes Mal, heute, Vorgabe) */
      lastSets: OneSet[];
      todaySets: OneSet[];
      targetSets: OneSet[];
      /** die letzten 4 Trainingstage mit dieser Übung in diesem Plan, neuester zuerst */
      recent: PastDay[];
      sets: number;
      howKey: string | null;
      noBodyKg: boolean;
      /** Körpergewichtsübung: wie viel vom Körpergewicht ins Volumen zählt, als Text; sonst null */
      bodyPart: string | null;
      /** Power-Satz der aktuellen Übung (null = allein) */
      group: { i: number; name: string; sets: number; done: boolean }[] | null;
    };
    durations: number[];
  };
}

export async function sessionView(db: Queryable, customerId: number, today: string): Promise<SessionView> {
  const st = await getState(db, customerId);
  const info = await todayInfo(db, customerId, st, today);
  const out: SessionView = { today: null, session: null };
  if (info) {
    const days = [];
    for (let d = 0; d < info.plan.train_days; d++) days.push({ idx: d, label: await dayLabel(db, info.plan, d) });
    out.today = {
      plan: info.plan.name, train: info.train, dayIdx: info.dayIdx,
      label: info.dayIdx !== null ? await dayLabel(db, info.plan, info.dayIdx) : null, days,
    };
  }
  const s = st.session;
  if (s) {
    const plan = await getPlan(db, customerId, s.planId);
    const ex = s.ex[s.i]!;
    const last = await lastFor(db, customerId, s);
    const cur = s.log[s.i] ?? [];
    const group = groupOf(s, s.i);
    const kg = ex.bw ? await bodyKg(db, customerId, s.day) : 0;
    out.session = {
      day: s.day,
      label: plan ? await dayLabel(db, plan, s.dayIdx) : 'Training',
      finished: s.finished,
      i: s.i,
      vol: Math.round(s.vol),
      exercises: s.ex.map((e, k) => ({ name: e.name, sets: setCount(s, k), done: s.done.includes(k), link: !!e.link && k < s.ex.length - 1 })),
      powerAuto: st.power_auto,
      current: {
        name: ex.name,
        bodyweight: ex.bw,
        bothSides: !!ex.lr,
        target: ex.target?.length ? formatTargets(ex.target, ex.bw) : null,
        canTarget: !cur.length && !!targetRows(ex.target, ex.bw),
        last: last.length ? { day: last[0]!.day, text: fmtRows(last) } : null,
        today: cur.length ? fmtRows(cur) : null,
        lastSets: singleSets(last),
        todaySets: singleSets(cur),
        targetSets: singleSets(targetRows(ex.target, ex.bw)),
        recent: await recentFor(db, customerId, s),
        sets: setCount(s, s.i),
        howKey: findExercise(ex.name)?.key ?? null,
        noBodyKg: ex.bw && !kg,
        bodyPart: ex.bw ? shareText(ex.name, kg) : null,
        group: group.length > 1 ? group.map((k) => ({ i: k, name: s.ex[k]!.name, sets: setCount(s, k), done: s.done.includes(k) })) : null,
      },
      durations: await durationChoices(db, customerId),
    };
  }
  return out;
}
