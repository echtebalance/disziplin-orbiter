// Trainingsplan-Editor: Prüfung der Eingaben und Speichern gegen die lokale Datenbank (zurückgerollt).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import { validatePlanInput, planSummaries, planForEdit, savePlan, removePlan, activatePlan } from '../src/plan-edit.ts';
import { getState } from '../src/store.ts';
import { parsePlanText, formatPlanText } from '../src/plan-text.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';
after(closePool);

async function withCustomer(fn: (c: pg.PoolClient, cid: number) => Promise<void>) {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const r = await c.query('INSERT INTO core.customers (telegram_user_id) VALUES (999300001) RETURNING id');
    await fn(c, Number(r.rows[0].id));
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

const input = {
  name: '  3er-Split ',
  restDays: 1,
  days: [
    { name: 'Beine/Rücken/Bauch', exercises: [
      { name: 'Kniebeugen', bodyweight: false, targets: [{ weight: 60, reps: '10' }, { weight: 80, reps: '8' }] },
      { name: '', targets: [] }, // leere Zeile fällt weg
      { name: 'Plank', bodyweight: true, targets: [{ weight: 0, reps: '60s' }] },
    ] },
    { name: '', exercises: [{ name: 'Bankdrücken', targets: [{ weight: null, reps: '8-12' }] }] },
  ],
};

test('Eingaben werden geprüft und gesäubert', () => {
  const r = validatePlanInput(input);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.plan.name, '3er-Split');
  assert.equal(r.plan.trainDays, 2, 'Trainingstage = Anzahl der Tage');
  assert.equal(r.plan.days[0]!.exercises.length, 2);
  assert.equal(r.plan.days[1]!.name, 'Tag 2', 'leerer Tagesname bekommt eine Nummer');
  assert.deepEqual(r.plan.days[1]!.exercises[0]!.targets, [{ weight: null, reps: '8-12' }]);

  assert.deepEqual(validatePlanInput({ ...input, name: ' ' }), { ok: false, error: 'Gib dem Plan einen Namen.' });
  assert.equal(validatePlanInput({ ...input, days: [] }).ok, false);
  assert.equal(validatePlanInput({ ...input, restDays: 9 }).ok, false);
  const bad = structuredClone(input);
  bad.days[0]!.exercises[0]!.targets = [{ weight: 60, reps: 'zehn' }];
  assert.equal(validatePlanInput(bad).ok, false);
  bad.days[0]!.exercises[0]!.targets = [{ weight: -5, reps: '10' }];
  assert.equal(validatePlanInput(bad).ok, false);
});

test('Export und Import ergeben wieder denselben Plan', () => {
  const r = validatePlanInput(input);
  assert.ok(r.ok);
  if (!r.ok) return;
  const back = parsePlanText(formatPlanText(r.plan));
  assert.equal(back.name, r.plan.name);
  assert.equal(back.restDays, 1);
  assert.deepEqual(back.days.map((d) => d.exercises.map((e) => [e.name, e.bodyweight, e.targets])), r.plan.days.map((d) => d.exercises.map((e) => [e.name, e.bodyweight, e.targets])));
});

test('Speichern, ersetzen mit gleicher ID, aktivieren und löschen', { skip }, () =>
  withCustomer(async (c, cid) => {
    const r = validatePlanInput(input);
    assert.ok(r.ok);
    if (!r.ok) return;
    const id = (await savePlan(c, cid, r.plan))!;
    // Der Bot legt beim ersten Mal Vorlagen an; unser Plan kommt dazu
    let list = await planSummaries(c, cid);
    const mine = list.find((x) => x.id === id)!;
    assert.deepEqual([mine.name, mine.trainDays, mine.restDays, mine.exercises, mine.active], ['3er-Split', 2, 1, 3, false]);
    const before = list.length;

    // Ersetzen: Übung umbenennen, ID bleibt gleich
    const edited = structuredClone(r.plan);
    edited.days[0]!.exercises[0]!.name = 'Kniebeuge tief';
    assert.equal(await savePlan(c, cid, edited, id), id);
    const p = await planForEdit(c, cid, id);
    assert.equal(p!.days[0]!.exercises[0]!.name, 'Kniebeuge tief');
    assert.deepEqual(p!.days[0]!.exercises[0]!.targets, [{ weight: 60, reps: '10' }, { weight: 80, reps: '8' }]);

    assert.equal(await activatePlan(c, cid, id, '2026-12-02'), true);
    const st = await getState(c, cid);
    assert.deepEqual([st.active_plan_id, st.cycle_start], [id, '2026-12-02']);
    assert.equal((await planSummaries(c, cid)).find((x) => x.id === id)!.active, true);

    // Fremde Pläne: weder ersetzen noch löschen noch aktivieren
    const other = Number((await c.query('INSERT INTO core.customers (telegram_user_id) VALUES (999300002) RETURNING id')).rows[0].id);
    assert.equal(await savePlan(c, other, edited, id), null);
    assert.equal(await removePlan(c, other, id), false);
    assert.equal(await activatePlan(c, other, id, '2026-12-02'), false);

    assert.equal(await removePlan(c, cid, id), true);
    list = await planSummaries(c, cid);
    assert.equal(list.length, before - 1);
    assert.equal((await getState(c, cid)).active_plan_id, null, 'aktiver Plan ist danach keiner');
  }));

test('Power-Satz: Verbindung bleibt beim Speichern, die letzte Übung eines Tages ist nie verbunden', { skip }, () =>
  withCustomer(async (c, cid) => {
    const r = validatePlanInput({
      name: 'Power', restDays: 1,
      days: [{ name: 'Tag 1', exercises: [
        { name: 'Bankdrücken', linkNext: true, targets: [] },
        { name: 'Rudern', linkNext: true, targets: [] },
        { name: 'Dips', linkNext: 'ja', targets: [] },
        { name: 'Curls', linkNext: true, targets: [] },
      ] }],
    });
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.deepEqual(r.plan.days[0]!.exercises.map((e) => !!e.linkNext), [true, true, false, false]);
    const id = (await savePlan(c, cid, r.plan))!;
    const p = await planForEdit(c, cid, id);
    assert.deepEqual(p!.days[0]!.exercises.map((e) => !!e.linkNext), [true, true, false, false]);
    assert.match(formatPlanText(p!), /Bankdrücken\n\+ Rudern\n\+ Dips\nCurls/);
  }));
