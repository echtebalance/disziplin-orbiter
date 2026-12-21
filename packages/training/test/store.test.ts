// Gegen die lokale Datenbank, jeder Test wird zurückgerollt.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import {
  ensureTraining, listPlans, findPlan, addExercise, exercises, moveExercise, getExercise, toggleBodyweight,
  deleteExercise, insertSets, lastSets, history, bodyKg, saveBodyWeight, addCardio, cardioSummary, deleteCardio,
  updateState, getState, todayInfo, importPlan, planAsText, copyPlan, exerciseHistory, exerciseOverview, recentSets, toggleBothSides, type Session,
} from '../src/store.ts';
import { parsePlanText, formatPlanText, PLAN_TEMPLATE } from '../src/plan-text.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';

async function withCustomers(fn: (c: pg.PoolClient, cid: number, other: number) => Promise<void>) {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const ids = await c.query('INSERT INTO core.customers (telegram_user_id) VALUES (999300001), (999300002) RETURNING id');
    await fn(c, Number(ids.rows[0].id), Number(ids.rows[1].id));
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

after(closePool);

test('Vorlage: zwei leere Pläne, nur einmal angelegt', { skip }, () =>
  withCustomers(async (c, cid) => {
    await ensureTraining(c, cid);
    await ensureTraining(c, cid);
    const plans = await listPlans(c, cid);
    assert.deepEqual(plans.map((p) => [p.name, p.train_days, p.rest_days]), [['3er Split', 3, 1], ['Recovery (Ganzkörper)', 1, 1]]);
    assert.equal((await findPlan(c, cid, 'split'))?.name, '3er Split');
    assert.equal((await findPlan(c, cid, 'recovery'))?.name, 'Recovery (Ganzkörper)');
  }));

test('Übungen anlegen, sortieren, KG umschalten, löschen', { skip }, () =>
  withCustomers(async (c, cid) => {
    await ensureTraining(c, cid);
    const plan = (await findPlan(c, cid, 'split'))!;
    for (const n of ['Bankdrücken', 'Schrägbank', 'Dips']) await addExercise(c, cid, plan.id, 0, n);
    let list = await exercises(c, plan.id, 0);
    assert.deepEqual(list.map((e) => e.name), ['Bankdrücken', 'Schrägbank', 'Dips']);
    assert.equal(await moveExercise(c, cid, list[2]!.id, -1), 1);
    assert.equal(await moveExercise(c, cid, list[0]!.id, -1), null); // schon oben
    list = await exercises(c, plan.id, 0);
    assert.deepEqual(list.map((e) => e.name), ['Bankdrücken', 'Dips', 'Schrägbank']);
    assert.equal(await toggleBodyweight(c, cid, list[1]!.id), true);
    await deleteExercise(c, cid, list[0]!.id);
    assert.equal((await exercises(c, plan.id, 0)).length, 2);
  }));

test('fremde Pläne und Übungen sind nicht erreichbar', { skip }, () =>
  withCustomers(async (c, cid, other) => {
    await ensureTraining(c, cid);
    await ensureTraining(c, other);
    const plan = (await findPlan(c, cid, 'split'))!;
    await addExercise(c, cid, plan.id, 0, 'Kniebeuge');
    const ex = (await exercises(c, plan.id, 0))[0]!;
    assert.equal(await getExercise(c, other, ex.id), null);
    assert.equal(await toggleBodyweight(c, other, ex.id), null);
    await deleteExercise(c, other, ex.id);
    assert.equal(await addExercise(c, other, plan.id, 0, 'Hack'), undefined);
    assert.equal((await exercises(c, plan.id, 0)).length, 1);
  }));

test('Sätze: letzte Einheit, Verlauf, Körpergewicht', { skip }, () =>
  withCustomers(async (c, cid) => {
    await ensureTraining(c, cid);
    const plan = (await findPlan(c, cid, 'split'))!;
    const s = { planId: plan.id, dayIdx: 0 };
    await insertSets(c, cid, { ...s, day: '2026-11-10' }, 'Bankdrücken', [{ weight: 80, reps: 8, sets: 1 }]);
    await insertSets(c, cid, { ...s, day: '2026-11-14' }, 'Bankdrücken', [{ weight: 82.5, reps: 8, sets: 1 }, { weight: 85, reps: 6, sets: 1 }]);
    const last = await lastSets(c, cid, 'bankdrücken', '2026-11-18', plan.id);
    assert.deepEqual(last.map((x) => x.weight), [82.5, 85]);
    assert.equal((await lastSets(c, cid, 'Bankdrücken', '2026-11-14', plan.id))[0]?.weight, 80);
    assert.equal((await history(c, cid, 'bank')).length, 3);
    assert.equal((await history(c, cid, '%')).length, 0, 'Platzhalter werden nicht als Wildcard behandelt');

    assert.equal(await bodyKg(c, cid, '2026-11-18'), 0);
    await saveBodyWeight(c, cid, '2026-11-15', 81.4);
    assert.equal(await bodyKg(c, cid, '2026-11-18'), 81.4);
    assert.equal(await bodyKg(c, cid, '2026-11-14'), 0);
  }));

test('Ausdauer: Zusammenfassung und Rückgängig', { skip }, () =>
  withCustomers(async (c, cid) => {
    await addCardio(c, cid, '2026-11-16', 'Laufen', 30);
    await addCardio(c, cid, '2026-11-17', 'laufen', 45);
    const id = await addCardio(c, cid, '2026-11-17', 'Radfahren', 60);
    let sum = await cardioSummary(c, cid, '2026-11-16', '2026-11-22');
    assert.equal(sum.minutes, 135);
    assert.equal(sum.days, 2);
    assert.deepEqual(sum.byName.map((x) => x.minutes), [75, 60]);
    assert.equal((await deleteCardio(c, cid, id))?.name, 'Radfahren');
    assert.equal((await deleteCardio(c, cid))?.minutes, 45); // letzter Eintrag
    sum = await cardioSummary(c, cid, '2026-11-16', '2026-11-22');
    assert.equal(sum.minutes, 30);
  }));

test('Plan aus Textdatei: anlegen, ersetzen (gleiche ID), exportieren', { skip }, () =>
  withCustomers(async (c, cid) => {
    await ensureTraining(c, cid);
    const p = parsePlanText(PLAN_TEMPLATE);
    const plan = await importPlan(c, cid, p);
    const day1 = await exercises(c, plan.id, 0);
    assert.deepEqual(day1.map((e) => e.name), ['Kniebeugen', 'Beinpresse', 'Rudern Langhantel', 'Beinheben', 'Wadenheben']);
    assert.deepEqual(day1[0]!.target, [{ weight: 100, reps: '10' }, { weight: 120, reps: '8' }, { weight: 140, reps: '6' }]);
    assert.equal(day1[3]!.bodyweight, true);

    await insertSets(c, cid, { day: '2026-11-18', planId: plan.id, dayIdx: 0 }, 'Kniebeugen', [{ weight: 100, reps: 6, sets: 1 }]);
    const v2 = parsePlanText(PLAN_TEMPLATE.replace('140kg x 6', '145kg x 5'));
    const replaced = await importPlan(c, cid, v2, plan.id);
    assert.equal(replaced.id, plan.id, 'gleiche Plan-ID');
    assert.equal((await exercises(c, plan.id, 0))[0]!.target?.[2]?.weight, 145);
    assert.equal((await lastSets(c, cid, 'Kniebeugen', '2026-11-19', plan.id)).length, 1, 'Verlauf bleibt verknüpft');

    const text = formatPlanText((await planAsText(c, cid, plan.id))!);
    assert.deepEqual(parsePlanText(text).days, v2.days);
  }));

test('Plan weitergeben: Kopie mit Herkunft, Original bleibt unverändert', { skip }, () =>
  withCustomers(async (c, admin, friend) => {
    await ensureTraining(c, admin);
    const original = await importPlan(c, admin, parsePlanText(PLAN_TEMPLATE));
    const copy = await copyPlan(c, admin, original.id, friend);
    assert.notEqual(copy.id, original.id);
    assert.equal(copy.origin_plan_id, original.id);
    assert.equal((await listPlans(c, friend)).some((p) => p.name === '3er-Split'), true, 'Freund hat den Plan');
    // Freund ändert seine Kopie → Original unverändert
    const ex = (await exercises(c, copy.id, 0))[0]!;
    await deleteExercise(c, friend, ex.id);
    assert.equal((await exercises(c, original.id, 0)).length, 5);
    assert.equal((await exercises(c, copy.id, 0)).length, 4);
    assert.deepEqual((await exercises(c, copy.id, 2))[0]!.target, (await exercises(c, original.id, 2))[0]!.target, 'Vorgaben kopiert');
  }));

test('Zyklus und laufende Einheit im Zustand', { skip }, () =>
  withCustomers(async (c, cid) => {
    await ensureTraining(c, cid);
    const plan = (await findPlan(c, cid, 'split'))!;
    await updateState(c, cid, { active_plan_id: plan.id, cycle_start: '2026-11-16' });
    let st = await getState(c, cid);
    assert.equal((await todayInfo(c, cid, st, '2026-11-18'))?.dayIdx, 2);
    assert.equal((await todayInfo(c, cid, st, '2026-11-19'))?.train, false);

    const session: Session = {
      day: '2026-11-18', planId: plan.id, dayIdx: 2, ex: [{ name: 'Kniebeuge', bw: false }],
      i: 0, vol: 0, done: [], log: {}, ts: Math.floor(Date.now() / 1000), finished: false,
    };
    await updateState(c, cid, { session });
    st = await getState(c, cid);
    assert.equal(st.session?.ex[0]?.name, 'Kniebeuge');
    await updateState(c, cid, { session: { ...session, ts: session.ts - 11 * 3600 } });
    assert.equal((await getState(c, cid)).session, null, 'Einheit nach 10 Stunden abgelaufen');
  }));

test('Fortschritt pro Übung: letzter und bester Satz, bestes Gewicht je Woche', { skip }, () =>
  withCustomers(async (c, cid) => {
    const ins = (day: string, exercise: string, weight: number, reps: number) =>
      c.query('INSERT INTO training.sets (customer_id, day, exercise, weight, reps, sets) VALUES ($1, $2, $3, $4, $5, 1)', [cid, day, exercise, weight, reps]);
    await ins('2026-11-16', 'Bankdrücken', 60, 10);
    await ins('2026-11-16', 'Bankdrücken', 70, 8);
    await ins('2026-11-23', 'bankdrücken', 72.5, 6);
    await ins('2026-11-23', 'Bankdrücken', 65, 10);
    await ins('2026-11-20', 'Plank', 0, 45);
    await ins('2026-10-01', 'Kniebeugen', 80, 8); // vor dem Zeitraum
    const o = await exerciseOverview(c, cid, '2026-11-01');
    assert.deepEqual(o.map((x) => x.name), ['Bankdrücken', 'Plank']);
    const b = o[0]!;
    assert.equal(b.lastDay, '2026-11-23');
    assert.deepEqual(b.last, { weight: 65, reps: 10, sets: 1 });
    assert.deepEqual(b.best, { weight: 72.5, reps: 6, day: '2026-11-23' });
    assert.equal(b.days, 2);
    assert.deepEqual(b.weeks, [{ week: '2026-11-16', weight: 70, reps: 8 }, { week: '2026-11-23', weight: 72.5, reps: 6 }]);
  }));

test('Satz mit Teil ohne Gewicht: Verlauf, Fortschritt, Gleichstand beim besten Satz; alte Sätze unverändert', { skip }, () =>
  withCustomers(async (c, cid) => {
    const ins = (day: string, reps: number, extra: number | null) =>
      c.query("INSERT INTO training.sets (customer_id, day, exercise, weight, reps, sets, extra_reps) VALUES ($1, $2, 'Situps', 15, $3, 1, $4)", [cid, day, reps, extra]);
    await ins('2026-11-16', 25, 10);
    await ins('2026-11-17', 25, 25);
    await ins('2026-11-18', 25, null); // alter Satz: gleich schwer, gleich viele Wdh.
    await ins('2026-11-19', 20, 100); // mehr drangehängt, aber weniger mit Gewicht
    const h = await history(c, cid, 'situps');
    assert.deepEqual(h.map((r) => r.extra), [100, undefined, 25, 10]);
    assert.ok(!('extra' in h[1]!), 'alter Satz sieht aus wie bisher');
    const o = (await exerciseOverview(c, cid, '2026-11-01'))[0]!;
    assert.deepEqual(o.last, { weight: 15, reps: 20, sets: 1, extra: 100 });
    assert.deepEqual(o.best, { weight: 15, reps: 25, day: '2026-11-17', extra: 25 });
    assert.deepEqual(o.weeks, [{ week: '2026-11-16', weight: 15, reps: 25, extra: 25 }]);
  }));

test('Letzte Male: höchstens 4 Tage, nur dieser Plan, nur eigene, neuester zuerst', { skip }, () =>
  withCustomers(async (c, cid, other) => {
    await ensureTraining(c, cid);
    await ensureTraining(c, other);
    const plan = (await findPlan(c, cid, 'split'))!, second = (await findPlan(c, cid, 'recovery'))!;
    const add = (who: number, planId: number, day: string, weight: number) =>
      insertSets(c, who, { day, planId, dayIdx: 0 }, 'Situps', [{ weight, reps: 20, sets: 2 }, { weight: 0, reps: 30, sets: 1 }]);
    for (const [i, day] of ['2026-12-01', '2026-12-04', '2026-12-07', '2026-12-10', '2026-12-13'].entries()) await add(cid, plan.id, day, 5 + i);
    await add(cid, second.id, '2026-12-14', 50);
    await add(other, (await findPlan(c, other, 'split'))!.id, '2026-12-14', 99);
    await add(cid, plan.id, '2026-12-16', 10); // heute zählt nicht mit
    const r = await recentSets(c, cid, 'situps', '2026-12-16', plan.id);
    assert.deepEqual(r.map((d) => [d.day, d.rows.map((x) => [x.weight, x.reps, x.sets])]), [
      ['2026-12-13', [[9, 20, 2], [0, 30, 1]]], ['2026-12-10', [[8, 20, 2], [0, 30, 1]]],
      ['2026-12-07', [[7, 20, 2], [0, 30, 1]]], ['2026-12-04', [[6, 20, 2], [0, 30, 1]]],
    ]);
  }));

test('Entwicklung einer Übung: bester Satz und Volumen je Tag, mit und ohne KG, nur eigene Daten', { skip }, () =>
  withCustomers(async (c, cid, other) => {
    await ensureTraining(c, cid);
    const plan = (await findPlan(c, cid, 'split'))!;
    for (const n of ['Situps', 'Bankdrücken']) await addExercise(c, cid, plan.id, 0, n);
    await toggleBodyweight(c, cid, (await exercises(c, plan.id, 0))[0]!.id);
    const at = (day: string) => ({ day, planId: plan.id, dayIdx: 0 });
    await insertSets(c, cid, at('2025-01-01'), 'Bankdrücken', [{ weight: 40, reps: 8, sets: 1 }]); // vor dem Zeitraum
    await insertSets(c, cid, at('2026-12-01'), 'Bankdrücken', [{ weight: 60, reps: 8, sets: 3 }, { weight: 70, reps: 5, sets: 1 }, { weight: 70, reps: 4, sets: 1 }]);
    await insertSets(c, cid, at('2026-12-05'), 'bankdrücken', [{ weight: 72.5, reps: 5, sets: 1 }]);
    await insertSets(c, other, { ...at('2026-12-06'), planId: plan.id }, 'Bankdrücken', [{ weight: 200, reps: 5, sets: 1 }]);
    assert.deepEqual(await exerciseHistory(c, cid, 'Bankdrücken', '2026-01-01'), [
      { day: '2026-12-01', weight: 70, reps: 5, sets: 5, volume: 60 * 8 * 3 + 70 * 5 + 70 * 4 },
      { day: '2026-12-05', weight: 72.5, reps: 5, sets: 1, volume: 362.5 },
    ]);
    // Körpergewichtsübung: ohne bekanntes Körpergewicht kein Volumen
    await insertSets(c, cid, at('2026-12-01'), 'Situps', [{ weight: 0, reps: 40, sets: 1 }, { weight: 15, reps: 25, sets: 1, extra: 25 }, { weight: 15, reps: 25, sets: 1 }]);
    const one = { day: '2026-12-01', weight: 15, reps: 25, extra: 25, sets: 3 };
    assert.deepEqual(await exerciseHistory(c, cid, 'Situps', '2026-01-01'), [{ ...one, volume: null }]);
    // erstes Körpergewicht erst später eingetragen: gilt auch für die Tage davor
    await saveBodyWeight(c, cid, '2026-12-03', 80);
    assert.deepEqual(await exerciseHistory(c, cid, 'Situps', '2026-01-01'), [{ ...one, volume: 52 * 40 + 2975 + 67 * 25 }]);
    assert.deepEqual(await exerciseHistory(c, cid, 'Gibt es nicht', '2026-01-01'), []);
    // Plan gelöscht: der KG-Haken kommt aus einem anderen eigenen Plan, sonst ist das Volumen bei Körpergewichtsübungen unbekannt
    await insertSets(c, cid, at('2026-12-07'), 'Klimmzüge', [{ weight: 0, reps: 10, sets: 1 }]);
    await c.query('DELETE FROM training.plans WHERE id = $1', [plan.id]);
    assert.equal((await exerciseHistory(c, cid, 'Klimmzüge', '2026-01-01'))[0]!.volume, null);
    const second = (await findPlan(c, cid, 'recovery'))!;
    await addExercise(c, cid, second.id, 0, 'Klimmzüge');
    await toggleBodyweight(c, cid, (await exercises(c, second.id, 0))[0]!.id);
    assert.equal((await exerciseHistory(c, cid, 'Klimmzüge', '2026-01-01'))[0]!.volume, 760);
    assert.equal((await exerciseHistory(c, cid, 'Bankdrücken', '2026-01-01'))[1]!.volume, 362.5);
    // KG-Haken gilt für den Trainingstag: Kniebeugen ohne Hantel an Tag 1, mit Hantel an Tag 2
    await addExercise(c, cid, second.id, 0, 'Kniebeugen');
    await toggleBodyweight(c, cid, (await exercises(c, second.id, 0)).find((e) => e.name === 'Kniebeugen')!.id);
    await addExercise(c, cid, second.id, 1, 'Kniebeugen');
    await insertSets(c, cid, { day: '2026-12-07', planId: second.id, dayIdx: 0 }, 'Kniebeugen', [{ weight: 0, reps: 10, sets: 1 }]);
    await insertSets(c, cid, { day: '2026-12-08', planId: second.id, dayIdx: 1 }, 'Kniebeugen', [{ weight: 100, reps: 5, sets: 5 }]);
    assert.deepEqual((await exerciseHistory(c, cid, 'Kniebeugen', '2026-01-01')).map((p) => p.volume), [720, 2500]);
    // Halteübung: kein Volumen
    await addExercise(c, cid, second.id, 0, 'Plank');
    await toggleBodyweight(c, cid, (await exercises(c, second.id, 0)).find((e) => e.name === 'Plank')!.id);
    await insertSets(c, cid, { day: '2026-12-07', planId: second.id, dayIdx: 0 }, 'Plank', [{ weight: 0, reps: 60, sets: 3 }]);
    assert.equal((await exerciseHistory(c, cid, 'Plank', '2026-01-01'))[0]!.volume, null);
  }));

test('L+R: Haken umschalten, Vorschlag beim Hinzufügen, Export, Kopie und Volumen im Verlauf', { skip }, () =>
  withCustomers(async (c, cid, other) => {
    await ensureTraining(c, cid);
    const plan = (await findPlan(c, cid, 'split'))!;
    for (const n of ['Seitbeugen', 'Seitheben']) await addExercise(c, cid, plan.id, 0, n);
    const [side, raise] = (await exercises(c, plan.id, 0)).slice(-2);
    assert.deepEqual([side!.both_sides, raise!.both_sides], [true, false], 'Vorschlag nach Namen');
    assert.equal(await toggleBothSides(c, cid, raise!.id), true);
    assert.equal(await toggleBothSides(c, cid, raise!.id), false);
    assert.equal(await toggleBothSides(c, other, side!.id), null, 'fremde Übung');
    const text = (await planAsText(c, cid, plan.id))!;
    assert.equal(text.days[0]!.exercises.find((e) => e.name === 'Seitbeugen')?.bothSides, true);
    assert.equal(text.days[0]!.exercises.find((e) => e.name === 'Seitheben')?.bothSides, undefined);
    const copy = await copyPlan(c, cid, plan.id, other);
    assert.equal((await exercises(c, copy.id, 0)).find((e) => e.name === 'Seitbeugen')?.both_sides, true);

    await insertSets(c, cid, { day: '2026-12-01', planId: plan.id, dayIdx: 0 }, 'Seitbeugen', [{ weight: 16, reps: 15, sets: 3 }]);
    assert.equal((await exerciseHistory(c, cid, 'Seitbeugen', '2026-01-01'))[0]!.volume, 2 * 16 * 15 * 3);
    await toggleBothSides(c, cid, side!.id);
    assert.equal((await exerciseHistory(c, cid, 'Seitbeugen', '2026-01-01'))[0]!.volume, 16 * 15 * 3, 'rechnet mit dem heutigen Haken');
  }));
