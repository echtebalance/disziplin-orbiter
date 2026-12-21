// Trainingsplan-Editor der Webseite: Eingaben prüfen, Pläne auflisten, anlegen, ersetzen, aktivieren.
// Gespeichert wird immer der ganze Plan über importPlan (gleiche Plan-ID: Verlauf bleibt verknüpft).
import type { Queryable } from '@echte-balance/db';
import type { PlanText, TargetSet } from './plan-text.ts';
import { deletePlan, ensureTraining, getPlan, getState, importPlan, listPlans, planAsText, updateState } from './store.ts';

export const EDIT_LIMITS = { days: 7, rest: 7, exercisesPerDay: 25, sets: 15, name: 40, dayName: 40, exercise: 60 };
const REPS = /^\d{1,3}(?:-\d{1,3})?s?$/;

export type PlanInputResult = { ok: true; plan: PlanText } | { ok: false; error: string };

const str = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Plan aus dem Editor prüfen und säubern. Trainingstage = Anzahl der Tage. */
export function validatePlanInput(raw: any): PlanInputResult {
  const name = str(raw?.name, EDIT_LIMITS.name);
  if (!name) return { ok: false, error: 'Gib dem Plan einen Namen.' };
  const days = Array.isArray(raw?.days) ? raw.days : [];
  if (days.length < 1 || days.length > EDIT_LIMITS.days) return { ok: false, error: 'Ein Plan hat 1 bis 7 Trainingstage.' };
  const rest = Number(raw?.restDays ?? 0);
  if (!Number.isInteger(rest) || rest < 0 || rest > EDIT_LIMITS.rest) return { ok: false, error: 'Pausentage: 0 bis 7.' };

  const out: PlanText['days'] = [];
  for (const [i, d] of days.entries()) {
    const dayName = str(d?.name, EDIT_LIMITS.dayName) || `Tag ${i + 1}`;
    const ex = Array.isArray(d?.exercises) ? d.exercises : [];
    if (ex.length > EDIT_LIMITS.exercisesPerDay) return { ok: false, error: `${dayName}: höchstens 25 Übungen.` };
    const exercises = [];
    for (const e of ex) {
      const exName = str(e?.name, EDIT_LIMITS.exercise);
      if (!exName) continue; // leere Zeilen einfach weglassen
      const t = Array.isArray(e?.targets) ? e.targets : [];
      if (t.length > EDIT_LIMITS.sets) return { ok: false, error: `${exName}: höchstens 15 Sätze.` };
      const targets: TargetSet[] = [];
      for (const s of t) {
        const reps = String(s?.reps ?? '').replace(/\s+/g, '');
        const weight = s?.weight === null || s?.weight === undefined ? null : Number(s.weight);
        if (!REPS.test(reps)) return { ok: false, error: `${exName}: Wiederholungen wie 10, 8-12 oder 60s.` };
        if (weight !== null && (!Number.isFinite(weight) || weight < 0 || weight > 1000)) {
          return { ok: false, error: `${exName}: Gewicht zwischen 0 und 1000 kg.` };
        }
        targets.push({ weight: weight === null ? null : Math.round(weight * 100) / 100, reps });
      }
      exercises.push({
        name: exName, bodyweight: !!e?.bodyweight, targets, ...(e?.linkNext === true ? { linkNext: true } : {}), ...(e?.bothSides === true ? { bothSides: true } : {}),
      });
    }
    const last = exercises[exercises.length - 1];
    if (last) delete last.linkNext; // die letzte Übung hat keine nächste
    out.push({ name: dayName, exercises });
  }
  return { ok: true, plan: { name, trainDays: out.length, restDays: rest, days: out, warnings: [] } };
}

export interface PlanSummary {
  id: number;
  name: string;
  trainDays: number;
  restDays: number;
  exercises: number;
  active: boolean;
}

export async function planSummaries(db: Queryable, customerId: number): Promise<PlanSummary[]> {
  const st = await getState(db, customerId);
  const plans = await listPlans(db, customerId);
  const { rows } = await db.query(
    `SELECT e.plan_id, count(*)::int AS n FROM training.plan_exercises e JOIN training.plans p ON p.id = e.plan_id
     WHERE p.customer_id = $1 GROUP BY e.plan_id`,
    [customerId],
  );
  const counts = new Map(rows.map((r) => [Number(r.plan_id), r.n as number]));
  return plans.map((p) => ({
    id: p.id, name: p.name, trainDays: p.train_days, restDays: p.rest_days,
    exercises: counts.get(p.id) ?? 0, active: st.active_plan_id === p.id,
  }));
}

/** Ganzer Plan für den Editor */
export async function planForEdit(db: Queryable, customerId: number, planId: number) {
  const p = await planAsText(db, customerId, planId);
  if (!p) return null;
  const st = await getState(db, customerId);
  return { id: planId, name: p.name, trainDays: p.trainDays, restDays: p.restDays, days: p.days, active: st.active_plan_id === planId };
}

/** Neu anlegen (planId fehlt) oder ganz ersetzen. Innerhalb einer Transaktion aufrufen. */
export async function savePlan(db: Queryable, customerId: number, plan: PlanText, planId?: number): Promise<number | null> {
  await ensureTraining(db, customerId);
  if (planId && !(await getPlan(db, customerId, planId))) return null;
  const saved = await importPlan(db, customerId, plan, planId);
  return saved.id;
}

/** Löschen; war es der aktive Plan, ist danach keiner aktiv (wie im Bot). */
export async function removePlan(db: Queryable, customerId: number, planId: number): Promise<boolean> {
  if (!(await getPlan(db, customerId, planId))) return false;
  const st = await getState(db, customerId);
  if (st.active_plan_id === planId) await updateState(db, customerId, { active_plan_id: null, cycle_start: null, session: null });
  await deletePlan(db, customerId, planId);
  return true;
}

/** Plan aktivieren: Der Zyklus beginnt heute mit Tag 1 (wie /modus im Bot). */
export async function activatePlan(db: Queryable, customerId: number, planId: number, today: string): Promise<boolean> {
  if (!(await getPlan(db, customerId, planId))) return false;
  await ensureTraining(db, customerId);
  await updateState(db, customerId, { active_plan_id: planId, cycle_start: today, session: null });
  return true;
}
