// Geführte Einheit (Bot und Homepage): gegen die lokale Datenbank, jeder Test wird zurückgerollt.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import { ensurePlanner } from '@echte-balance/planner/store';
import { addExercise, ensureTraining, exercises, findPlan, getState, insertSets, saveBodyWeight, toggleBodyweight, toggleBothSides, toggleLinkNext, updateState } from '../src/store.ts';
import {
  addRows, advance, beginSession, copyRows, durationChoices, finish, goTo, groupOf, lastFor, nextOpen, powerNext, saveDuration, sessionView, setLink,
  setPowerAuto, singleSets, targetRows, undoLast,
} from '../src/session.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';
const DAY = '2026-12-16';

async function withCustomer(fn: (c: pg.PoolClient, cid: number) => Promise<void>) {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const ids = await c.query('INSERT INTO core.customers (telegram_user_id) VALUES (999300011) RETURNING id');
    await fn(c, Number(ids.rows[0].id));
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

/** Split mit drei Übungen an Tag 1, aktiv ab heute */
async function setup(c: pg.PoolClient, cid: number) {
  await ensurePlanner(c, cid);
  await ensureTraining(c, cid);
  const plan = (await findPlan(c, cid, 'split'))!;
  for (const n of ['Bankdrücken', 'Schrägbank', 'Dips']) await addExercise(c, cid, plan.id, 0, n);
  await updateState(c, cid, { active_plan_id: plan.id, cycle_start: DAY });
  return plan;
}

after(closePool);

test('singleSets faltet Sätze auf', () => {
  assert.deepEqual(singleSets([{ weight: 60, reps: 8, sets: 2 }, { weight: 70, reps: 6, sets: 1 }]),
    [{ weight: 60, reps: 8 }, { weight: 60, reps: 8 }, { weight: 70, reps: 6 }]);
  assert.deepEqual(singleSets(null), []);
});

test('targetRows und nextOpen', () => {
  assert.deepEqual(targetRows([{ weight: 60, reps: '8' }, { weight: 60, reps: '8' }, { weight: 70, reps: '6-8' }] as any), [
    { weight: 60, reps: 8, sets: 2 }, { weight: 70, reps: 6, sets: 1 },
  ]);
  assert.equal(targetRows([{ weight: null, reps: '8' }] as any), null);
  assert.deepEqual(targetRows([{ weight: null, reps: '12' }] as any, true), [{ weight: 0, reps: 12, sets: 1 }]);
  assert.equal(targetRows([{ weight: 0, reps: '30s' }] as any, true), null);
  const s = { ex: [{}, {}, {}], done: [1] } as any;
  assert.equal(nextOpen(s, 0), 2);
  assert.equal(nextOpen({ ...s, done: [1, 2] }, 0), null);
});

test('Einheit: starten, Sätze, rückgängig, wechseln, fertig, Dauer im Habit', { skip }, () =>
  withCustomer(async (c, cid) => {
    const plan = await setup(c, cid);
    assert.equal(await beginSession(c, cid, plan, 1, DAY), null, 'Tag 2 hat keine Übungen');
    const s = (await beginSession(c, cid, plan, 0, DAY))!;
    assert.deepEqual(s.ex.map((e) => e.name), ['Bankdrücken', 'Schrägbank', 'Dips']);

    await addRows(c, cid, s, [{ weight: 80, reps: 8, sets: 2 }]);
    assert.equal(s.vol, 1280);
    let v = await sessionView(c, cid, DAY);
    assert.equal(v.today?.label, 'Tag 1');
    assert.equal(v.session?.current.name, 'Bankdrücken');
    assert.equal(v.session?.current.sets, 2);
    assert.match(v.session!.current.today!, /80 kg × 8 × 2/);

    await addRows(c, cid, s, [{ weight: 85, reps: 6, sets: 1 }]);
    const undone = await undoLast(c, cid, s, 0);
    assert.equal(undone?.weight, 85);
    assert.equal(s.vol, 1280);

    assert.equal(await advance(c, cid, s), false);
    assert.equal(s.i, 1);
    assert.equal(await goTo(c, cid, s, 2), true);
    assert.equal(await goTo(c, cid, s, 9), false);
    assert.equal(await advance(c, cid, s), false, 'Schrägbank ist noch offen');
    assert.equal(s.i, 1);
    assert.equal(await advance(c, cid, s), true, 'alles durch');
    assert.equal((await getState(c, cid)).session?.finished, true);

    v = await sessionView(c, cid, DAY);
    assert.equal(v.session?.finished, true);
    assert.deepEqual(await durationChoices(c, cid), [60, 90, 120]);
    assert.equal(await saveDuration(c, cid, s, 75, DAY), true);
    assert.equal((await getState(c, cid)).session, null);
    const log = await c.query(
      `SELECT l.status, l.minutes FROM planner.habit_log l JOIN planner.habits h ON h.id = l.habit_id
       WHERE h.customer_id = $1 AND h.key = 'training' AND l.day = $2`, [cid, DAY]);
    assert.deepEqual(log.rows.map((r) => [r.status, Number(r.minutes)]), [['done', 75]]);
  }));

test('Wie letztes Mal: Sätze der letzten Einheit im selben Plan', { skip }, () =>
  withCustomer(async (c, cid) => {
    const plan = await setup(c, cid);
    await insertSets(c, cid, { day: '2026-12-12', planId: plan.id, dayIdx: 0 }, 'Bankdrücken', [{ weight: 75, reps: 8, sets: 3 }]);
    const s = (await beginSession(c, cid, plan, 0, DAY))!;
    const last = await lastFor(c, cid, s);
    assert.deepEqual(last.map((r) => [r.weight, r.reps, r.sets]), [[75, 8, 3]]);
    const v = await sessionView(c, cid, DAY);
    assert.deepEqual(v.session?.current.last, { day: '2026-12-12', text: '75 kg × 8 × 3' });
    // für den Vorschlag „Satz N“ einzeln aufgefaltet; heute zählt mit
    assert.deepEqual(v.session?.current.lastSets, [{ weight: 75, reps: 8 }, { weight: 75, reps: 8 }, { weight: 75, reps: 8 }]);
    assert.deepEqual(v.session?.current.todaySets, []);
    assert.deepEqual(v.session?.current.recent, [{ day: '2026-12-12', sets: v.session?.current.lastSets }]);
    await addRows(c, cid, s, [{ weight: 77.5, reps: 8, sets: 1 }]);
    const v2 = await sessionView(c, cid, DAY);
    assert.deepEqual(v2.session?.current.todaySets, [{ weight: 77.5, reps: 8 }]);
    await finish(c, cid, s);
    assert.equal((await getState(c, cid)).session?.finished, true);
  }));

test('Ohne aktiven Plan: keine Tagesangabe, keine Einheit', { skip }, () =>
  withCustomer(async (c, cid) => {
    const v = await sessionView(c, cid, DAY);
    assert.deepEqual(v, { today: null, session: null });
  }));

test('Power-Satz aus dem Plan: Wechsel A → B → A, Gruppe fertig, dann weiter', { skip }, () =>
  withCustomer(async (c, cid) => {
    const plan = await setup(c, cid);
    const [bank] = await exercises(c, plan.id, 0);
    assert.equal(await toggleLinkNext(c, cid, bank!.id), true); // Bankdrücken + Schrägbank
    const s = (await beginSession(c, cid, plan, 0, DAY))!;
    assert.deepEqual(groupOf(s, 0), [0, 1]);
    assert.deepEqual(groupOf(s, 2), [2]);

    await addRows(c, cid, s, [{ weight: 80, reps: 8, sets: 1 }]);
    assert.equal(await powerNext(c, cid, s), true);
    assert.equal(s.i, 1);
    let v = await sessionView(c, cid, DAY);
    assert.equal(v.session?.powerAuto, true);
    assert.deepEqual(v.session?.current.group?.map((x) => [x.name, x.sets]), [['Bankdrücken', 1], ['Schrägbank', 0]]);
    assert.deepEqual(v.session?.exercises.map((e) => e.link), [true, false, false]);
    await addRows(c, cid, s, [{ weight: 30, reps: 10, sets: 1 }]);
    assert.equal(await powerNext(c, cid, s), true);
    assert.equal(s.i, 0);

    // Nur Bankdrücken fertig: weiter zu Schrägbank (selber Power-Satz), kein Wechsel mehr zurück
    assert.equal(await advance(c, cid, s), false);
    assert.equal(s.i, 1);
    assert.equal(await powerNext(c, cid, s), false);
    // Power-Satz fertig: weiter zu Dips
    assert.equal(await advance(c, cid, s, true), false);
    assert.equal(s.i, 2);
    assert.deepEqual(s.done.sort(), [0, 1]);

    await setPowerAuto(c, cid, false);
    assert.equal((await getState(c, cid)).power_auto, false);
  }));

test('Power-Satz spontan nur für diese Einheit verbinden und lösen', { skip }, () =>
  withCustomer(async (c, cid) => {
    const plan = await setup(c, cid);
    const s = (await beginSession(c, cid, plan, 0, DAY))!;
    assert.equal(await goTo(c, cid, s, 1), true);
    assert.equal(await setLink(c, cid, s, true), true);
    assert.deepEqual(groupOf(s, 2), [1, 2]);
    assert.equal(await goTo(c, cid, s, 2), true);
    assert.equal(await setLink(c, cid, s, true), false, 'letzte Übung hat keine nächste');
    assert.equal(await setLink(c, cid, s, false), true);
    assert.deepEqual(groupOf(s, 2), [2]);
    assert.equal((await exercises(c, plan.id, 0)).some((e) => e.link_next), false, 'Plan bleibt unverändert');
  }));

test('Ein Satz mit und direkt danach ohne Gewicht: zählt als ein Satz, Volumen, Löschen, letztes Mal', { skip }, () =>
  withCustomer(async (c, cid) => {
    const plan = await setup(c, cid);
    const dips = (await exercises(c, plan.id, 0))[2]!;
    assert.equal(await toggleBodyweight(c, cid, dips.id), true);
    await saveBodyWeight(c, cid, '2026-12-01', 80);
    const row = { weight: 15, reps: 25, sets: 1, extra: 25 };
    await insertSets(c, cid, { day: '2026-12-12', planId: plan.id, dayIdx: 0 }, 'Dips', [row, { weight: 0, reps: 20, sets: 1 }]);
    const s = (await beginSession(c, cid, plan, 0, DAY))!;
    await goTo(c, cid, s, 2);
    let cur = (await sessionView(c, cid, DAY)).session!.current;
    assert.equal(cur.last?.text, '15 kg × 25 + 25 ohne · Körpergewicht × 20');
    assert.deepEqual(cur.lastSets, [{ weight: 15, reps: 25, extra: 25 }, { weight: 0, reps: 20 }]);

    await addRows(c, cid, s, [row]);
    assert.equal(s.vol, 4175); // Dips: 95 % von 80 kg = 76 → (76 + 15) × 25 + 76 × 25
    cur = (await sessionView(c, cid, DAY)).session!.current; // aus der gespeicherten Einheit
    assert.equal(cur.sets, 1);
    assert.equal(cur.bodyPart, 'Volumen rechnet mit 95 % vom Körpergewicht (76 kg)');
    assert.equal(cur.today, '15 kg × 25 + 25 ohne');
    assert.deepEqual(cur.todaySets, [{ weight: 15, reps: 25, extra: 25 }]);
    const db = await c.query('SELECT weight, reps, sets, extra_reps FROM training.sets WHERE customer_id = $1 AND day = $2', [cid, DAY]);
    assert.deepEqual(db.rows, [{ weight: 15, reps: 25, sets: 1, extra_reps: 25 }]);

    assert.equal((await undoLast(c, cid, s, 2))?.extra, 25);
    assert.equal(s.vol, 0);
    assert.equal((await c.query('SELECT 1 FROM training.sets WHERE customer_id = $1 AND day = $2', [cid, DAY])).rowCount, 0);

    const last = await lastFor(c, cid, s);
    assert.deepEqual(copyRows(last, true), [row, { weight: 0, reps: 20, sets: 1 }]);
    assert.deepEqual(copyRows(last, false)[0], { weight: 15, reps: 25, sets: 1 }, 'KG-Haken inzwischen weg: ohne den Teil');
  }));

test('Volumen: Körpergewicht erst während der Einheit eingetragen, Löschen und Beenden rechnen richtig', { skip }, () =>
  withCustomer(async (c, cid) => {
    const plan = await setup(c, cid);
    await toggleBodyweight(c, cid, (await exercises(c, plan.id, 0))[2]!.id);
    const s = (await beginSession(c, cid, plan, 0, DAY))!;
    await addRows(c, cid, s, [{ weight: 80, reps: 8, sets: 1 }]); // Bankdrücken
    await goTo(c, cid, s, 2);
    await addRows(c, cid, s, [{ weight: 0, reps: 10, sets: 1 }]); // Dips, Körpergewicht noch unbekannt
    assert.equal(s.vol, 640);
    await saveBodyWeight(c, cid, DAY, 80);
    await addRows(c, cid, s, [{ weight: 0, reps: 10, sets: 1 }]);
    assert.equal(s.vol, 640 + 2 * 760); // der Satz davor zählt jetzt mit
    await undoLast(c, cid, s, 2);
    assert.equal(s.vol, 640 + 760);
    await undoLast(c, cid, s, 2);
    assert.equal(s.vol, 640);
    await addRows(c, cid, s, [{ weight: 0, reps: 10, sets: 1 }]);
    await saveBodyWeight(c, cid, DAY, 100);
    await finish(c, cid, s);
    assert.equal(s.vol, 640 + 950);
    assert.equal((await sessionView(c, cid, DAY)).session?.vol, 1590);
  }));

test('L+R: ein Satz bleibt ein Satz, Volumen zählt doppelt, Anzeige je Seite', { skip }, () =>
  withCustomer(async (c, cid) => {
    const plan = await setup(c, cid);
    await addExercise(c, cid, plan.id, 0, 'Seitbeugen');
    const list = await exercises(c, plan.id, 0);
    const s = (await beginSession(c, cid, plan, 0, DAY))!;
    await addRows(c, cid, s, [{ weight: 80, reps: 8, sets: 1 }]); // Bankdrücken: normal
    await goTo(c, cid, s, list.length - 1);
    await addRows(c, cid, s, [{ weight: 16, reps: 15, sets: 1 }]);
    assert.equal(s.vol, 640 + 2 * 16 * 15);
    const cur = (await sessionView(c, cid, DAY)).session!.current;
    assert.deepEqual([cur.name, cur.bothSides, cur.sets], ['Seitbeugen', true, 1]);
    assert.equal((await sessionView(c, cid, DAY)).session!.vol, 1120);
    await toggleBothSides(c, cid, list.at(-1)!.id);
    assert.equal(s.ex.at(-1)!.lr, true, 'laufende Einheit behält den Stand vom Start');
  }));
