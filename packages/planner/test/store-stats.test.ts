// Gegen die lokale Datenbank, jeder Test wird zurückgerollt.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import {
  ensurePlanner, listHabits, findHabit, record, createHabit, updateHabit, deleteLogs, getHabit,
  saveWeekFree, updateSettings, workPaused, getSettings, VACATION_OPEN, pausedDays, addVacationDay,
} from '../src/store.ts';
import { nowIn, addDays } from '../src/time.ts';
import { computeStats } from '../src/stats.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';

async function withCustomer(fn: (c: pg.PoolClient, cid: number) => Promise<void>, tgId = 999100001) {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const r = await c.query('INSERT INTO core.customers (telegram_user_id) VALUES ($1) RETURNING id', [tgId]);
    await fn(c, Number(r.rows[0].id));
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

after(closePool);

test('erster Aufruf legt Vorlage an, zweiter nicht erneut', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    const first = await listHabits(c, cid);
    assert.deepEqual(first.map((h) => h.key), ['arbeit', 'sidehustle', 'training', 'lesen']);
    await c.query('DELETE FROM planner.habits WHERE customer_id = $1', [cid]);
    await ensurePlanner(c, cid);
    assert.equal((await listHabits(c, cid)).length, 0, 'gelöschte Vorlage kommt nicht zurück');
  }));

test('Aufgaben suchen per Schlüssel, Name und Anfang', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    assert.equal((await findHabit(c, cid, 'hus'))?.key, undefined); // "hus" ist kein Anfang von "sidehustle"
    assert.equal((await findHabit(c, cid, 'side'))?.key, 'sidehustle');
    assert.equal((await findHabit(c, cid, 'Arbeit (Beruf)'))?.key, 'arbeit');
  }));

test('fremde Aufgaben sind nicht erreichbar', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    const other = await c.query('INSERT INTO core.customers (telegram_user_id) VALUES (999100002) RETURNING id');
    const otherId = Number(other.rows[0].id);
    const mine = (await listHabits(c, cid))[0]!;
    assert.equal(await getHabit(c, otherId, mine.id), null);
    await updateHabit(c, otherId, mine.id, { label: 'gehackt' });
    assert.equal((await getHabit(c, cid, mine.id))?.label, mine.label);
  }));

test('Statistik: Quote nach Mindestzeit, Ausgleich zwischen Tagen, nicht eingetragene Tage', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    await c.query('DELETE FROM planner.habits WHERE customer_id = $1', [cid]);
    const h = await createHabit(c, cid, { key: 'hustle', label: 'Hustle', min: 60, max: 120, category: 'hustle' });
    // Mo 16.11. 90 min, Di 30 min, Mi nicht eingetragen, Do (heute) noch offen
    await record(c, h.id, '2026-11-16', 'done', 90);
    await record(c, h.id, '2026-11-17', 'done', 30);
    const r = await computeStats(c, cid, '2026-11-16', '2026-11-19', '2026-11-19');
    const row = r.rows[0]!;
    assert.equal(row.planned, 3); // Mo, Di, Mi (heute zählt erst mit Eintrag)
    assert.equal(row.missing, 1);
    assert.equal(row.minutes, 120);
    assert.equal(row.pct, Math.round((120 / 180) * 100)); // 67 %
    assert.equal(r.minutesByCategory.hustle, 120);
  }));

test('Statistik: Arbeit zählt nicht in die Quote, aber in den Zeitvergleich', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    const work = (await findHabit(c, cid, 'arbeit'))!;
    await record(c, work.id, '2026-11-16', 'done', 480);
    const r = await computeStats(c, cid, '2026-11-16', '2026-11-16', '2026-11-16');
    assert.equal(r.rows.some((x) => x.habit.id === work.id), false);
    assert.equal(r.timeOnly[0]?.minutes, 480);
    assert.equal(r.minutesByCategory.work, 480);
  }));

test('Arbeit pausiert an freien Tagen und im Urlaub', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    await updateSettings(c, cid, { free_days: [0, 6] });
    let s = await getSettings(c, cid);
    assert.equal(await workPaused(c, cid, s, '2026-11-21'), true); // Samstag
    assert.equal(await workPaused(c, cid, s, '2026-11-18'), false); // Mittwoch
    await saveWeekFree(c, cid, '2026-11-16', [3]); // nur diese Woche: Mittwoch frei, Samstag nicht
    assert.equal(await workPaused(c, cid, s, '2026-11-18'), true);
    assert.equal(await workPaused(c, cid, s, '2026-11-21'), false);
    await updateSettings(c, cid, { vacation_until: VACATION_OPEN });
    s = await getSettings(c, cid);
    assert.equal(await workPaused(c, cid, s, '2026-11-19'), true);
  }));

test('Urlaub an: frühere Tage zählen nur, wenn sie eingetragen sind (nicht der ganze Monat)', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    await updateSettings(c, cid, { free_days: [], vacation_until: VACATION_OPEN });
    const s = await getSettings(c, cid);
    const today = nowIn('Europe/Vienna').day;
    await addVacationDay(c, cid, addDays(today, -1)); // gestern schon im Urlaub (trägt der Bot ein)
    const p = await pausedDays(c, cid, s, addDays(today, -5), addDays(today, 2));
    assert.equal(p.has(addDays(today, -5)), false, 'vor dem Urlaub kein Urlaub');
    assert.equal(p.has(addDays(today, -1)), true, 'eingetragen');
    assert.equal(p.has(today), true, 'heute laut Einstellung');
    assert.equal(p.has(addDays(today, 2)), true, 'später laut Einstellung');
  }));

test('Über 100 % wird angezeigt, zählt in der Gesamtquote aber nur bis 100 %', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    await c.query('DELETE FROM planner.habits WHERE customer_id = $1', [cid]);
    const a = await createHabit(c, cid, { key: 'a', label: 'A', min: 60, max: 120 });
    const b = await createHabit(c, cid, { key: 'b', label: 'B', min: 60, max: 120 });
    await record(c, a.id, '2026-11-16', 'done', 120); // 200 %
    await record(c, b.id, '2026-11-16', 'skipped', 0); // 0 %
    const r = await computeStats(c, cid, '2026-11-16', '2026-11-16', '2026-11-16');
    assert.deepEqual(r.rows.map((x) => x.pct), [200, 0]);
    assert.equal(r.pct, 50, '200 % gleicht 0 % nicht aus');
  }));

test('Zielzeit: eigenes 100 %, leer = Mindestzeit, Wochensoll hat Vorrang', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    await c.query('DELETE FROM planner.habits WHERE customer_id = $1', [cid]);
    const h = await createHabit(c, cid, { key: 'side', label: 'Side', min: 240, max: 480, category: 'hustle' });
    await record(c, h.id, '2026-11-16', 'done', 240); // 4 Std
    await record(c, h.id, '2026-11-17', 'done', 360); // 6 Std
    await record(c, h.id, '2026-11-18', 'done', 480); // 8 Std
    const pct = async (day: string) => (await computeStats(c, cid, day, day, day)).rows[0]!.pct;
    assert.equal(await pct('2026-11-16'), 100, 'ohne Ziel: Mindestzeit 4 Std = 100 %');
    await updateHabit(c, cid, h.id, { goal_min: 360 });
    assert.equal((await getHabit(c, cid, h.id))!.goal_min, 360);
    assert.equal(await pct('2026-11-16'), 67);
    assert.equal(await pct('2026-11-17'), 100);
    assert.equal(await pct('2026-11-18'), 133);
    const day = await computeStats(c, cid, '2026-11-18', '2026-11-18', '2026-11-18');
    assert.equal(day.pct, 100, 'in der Gesamtquote höchstens 100 %');
    assert.equal(day.rows[0]!.goalMin, 360);
    await updateHabit(c, cid, h.id, { weekly_goal_min: 7 * 480 });
    assert.equal(await pct('2026-11-18'), 100, 'Wochensoll 8 Std am Tag hat Vorrang');
    await updateHabit(c, cid, h.id, { weekly_goal_min: null, goal_min: null });
    assert.equal(await pct('2026-11-17'), 150, 'Ziel aus: wieder Mindestzeit');
  }));

test('Training mit Zielzeit: Zeit zählt vor Sätzen, nur Sätze wie bisher', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    const tr = (await findHabit(c, cid, 'training'))!;
    await updateHabit(c, cid, tr.id, { min_min: 60, max_min: 120, goal_min: 90, days: [1, 2, 3] });
    await record(c, tr.id, '2026-11-16', 'done', 60); // Mo 1 Std mit Sätzen
    await record(c, tr.id, '2026-11-17', 'done', 120); // Di 2 Std
    const exercisesByDay = new Map([['2026-11-16', { done: 5, planned: 5 }], ['2026-11-18', { done: 3, planned: 4 }]]); // Mi nur Sätze
    const opts = { exercisesByDay, cardioByDay: new Map<string, number>() };
    const trPct = async (day: string) => (await computeStats(c, cid, day, day, day, opts)).rows.find((x) => x.habit.id === tr.id)!.pct;
    assert.equal(await trPct('2026-11-16'), 67, '1 von 1,5 Std, obwohl alle Sätze geschafft');
    assert.equal(await trPct('2026-11-17'), 133);
    assert.equal(await trPct('2026-11-18'), 75, 'ohne Zeit: Anteil der Übungen');
  }));

test('Wochensoll: auf Arbeitstage verteilt, freie Tage zählen nicht', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    const work = (await findHabit(c, cid, 'arbeit'))!;
    await updateHabit(c, cid, work.id, { weekly_goal_min: 40 * 60 });
    const paused = new Set(['2026-11-21', '2026-11-22']); // Sa, So frei → 5 Arbeitstage, 8 h/Tag
    await record(c, work.id, '2026-11-16', 'done', 600); // Mo 10 h
    await record(c, work.id, '2026-11-17', 'done', 360); // Di 6 h
    const day = await computeStats(c, cid, '2026-11-16', '2026-11-16', '2026-11-16', { pausedDay: (d) => paused.has(d) });
    assert.equal(day.timeOnly[0]?.goalMin, 480);
    assert.equal(day.timeOnly[0]?.pct, 125);
    const week = await computeStats(c, cid, '2026-11-16', '2026-11-17', '2026-11-17', { pausedDay: (d) => paused.has(d) });
    assert.equal(week.timeOnly[0]?.goalMin, 960);
    assert.equal(week.timeOnly[0]?.pct, 100);
    assert.equal(week.rows.some((x) => x.habit.id === work.id), false, 'Arbeit bleibt außerhalb der Quote');
  }));

test('Training: nach Übungen, an reinen Ausdauertagen nach Zeit', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    const tr = (await findHabit(c, cid, 'training'))!;
    await updateHabit(c, cid, tr.id, { min_min: 90, max_min: 120, days: [1, 2, 3] }); // Mo, Di, Mi
    const exercisesByDay = new Map([['2026-11-16', { done: 4, planned: 5 }]]); // Mo 4/5 Übungen
    const cardioByDay = new Map([['2026-11-17', 45]]); // Di nur 45 min Laufen, Mi nichts
    const opts = { exercisesByDay, cardioByDay };
    const trRow = (r: Awaited<ReturnType<typeof computeStats>>) => r.rows.find((x) => x.habit.id === tr.id)!;
    const mo = await computeStats(c, cid, '2026-11-16', '2026-11-16', '2026-11-16', opts);
    assert.equal(trRow(mo).mode, 'exercises');
    assert.equal(trRow(mo).pct, 80);
    const di = await computeStats(c, cid, '2026-11-17', '2026-11-17', '2026-11-17', opts);
    assert.equal(trRow(di).pct, 50); // 45 von 90 min
    // "heute" = Donnerstag, damit der Mittwoch ohne Eintrag als offen zählt
    const week = await computeStats(c, cid, '2026-11-16', '2026-11-18', '2026-11-19', { ...opts });
    const row = trRow(week);
    assert.equal(row.planned, 3);
    assert.equal(row.missing, 1); // Mittwoch
    assert.equal(row.pct, Math.round(((0.8 + 0.5 + 0) / 3) * 100)); // 43 %
    assert.equal(row.exDone, 4);
  }));

test('Training ohne Ziel: das Bessere aus Übungen und Zeit', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    const tr = (await findHabit(c, cid, 'training'))!;
    await updateHabit(c, cid, tr.id, { min_min: 60, max_min: 120, days: [1, 2, 3, 4] });
    await record(c, tr.id, '2026-11-16', 'done', 60); // Mo 3/5 Übungen, volle Zeit
    await record(c, tr.id, '2026-11-17', 'done', 30); // Di alle Übungen, halbe Zeit
    await record(c, tr.id, '2026-11-18', 'done', 20); // Mi 2/5 Übungen, ein Drittel der Zeit
    const exercisesByDay = new Map([
      ['2026-11-16', { done: 3, planned: 5 }], ['2026-11-17', { done: 5, planned: 5 }], ['2026-11-18', { done: 2, planned: 5 }], ['2026-11-19', { done: 3, planned: 5 }],
    ]);
    const opts = { exercisesByDay, cardioByDay: new Map<string, number>() };
    const row = async (from: string, to = from) => (await computeStats(c, cid, from, to, to, opts)).rows.find((x) => x.habit.id === tr.id)!;
    assert.deepEqual([(await row('2026-11-16')).pct, (await row('2026-11-16')).mode], [100, 'time']);
    assert.deepEqual([(await row('2026-11-17')).pct, (await row('2026-11-17')).mode], [100, 'exercises']);
    assert.equal((await row('2026-11-18')).pct, 40);
    assert.equal((await row('2026-11-19')).pct, 60, 'nur Sätze, keine Zeit');
    const week = await row('2026-11-16', '2026-11-19');
    assert.equal(week.pct, 75); // (100 + 100 + 40 + 60) / 4
    assert.equal(week.minutes, 110);
    assert.equal(week.done, 4);
    assert.deepEqual([week.mode, week.exDone, week.exPlanned], ['exercises', 13, 20], 'auch der Montag, an dem die Zeit zählt');
    // Laufen am selben Tag: zählt für die Quote, steht im Zeitvergleich aber nur unter Ausdauer
    const run = await computeStats(c, cid, '2026-11-19', '2026-11-19', '2026-11-19', { exercisesByDay, cardioByDay: new Map([['2026-11-19', 60]]) });
    assert.equal(run.rows.find((x) => x.habit.id === tr.id)!.pct, 100);
    assert.equal(run.minutesByCategory.habit, 0);
  }));

test('Training-Wertung wählbar: nur Übungen, nur Zeit, das Bessere', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    const tr = (await findHabit(c, cid, 'training'))!;
    await updateHabit(c, cid, tr.id, { min_min: 60, max_min: 120, days: [1, 2, 3, 4] });
    await record(c, tr.id, '2026-11-16', 'done', 60); // Mo 3/5 Übungen, volle Zeit
    await record(c, tr.id, '2026-11-17', 'done', 30); // Di 5/5, halbe Zeit
    const exercisesByDay = new Map([['2026-11-16', { done: 3, planned: 5 }], ['2026-11-17', { done: 5, planned: 5 }], ['2026-11-18', { done: 2, planned: 5 }]]);
    const cardioByDay = new Map([['2026-11-19', 45]]); // Do nur Laufen
    const opts = { exercisesByDay, cardioByDay };
    const pcts = async () => {
      const out: (number | null)[] = [];
      for (const d of ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19']) {
        out.push((await computeStats(c, cid, d, d, d, opts)).rows.find((x) => x.habit.id === tr.id)!.pct);
      }
      return out;
    };
    assert.deepEqual(await pcts(), [100, 100, 40, 75], 'das Bessere');
    await updateHabit(c, cid, tr.id, { score_by: 'uebungen' });
    assert.deepEqual(await pcts(), [60, 100, 40, 75], 'nur Übungen, ohne Sätze die Zeit');
    await updateHabit(c, cid, tr.id, { score_by: 'zeit' });
    assert.deepEqual(await pcts(), [100, 50, 0, 75], 'nur Zeit');
    const mi = (await computeStats(c, cid, '2026-11-18', '2026-11-18', '2026-11-18', opts)).rows.find((x) => x.habit.id === tr.id)!;
    assert.deepEqual([mi.entered, mi.missing, mi.done], [1, 0, 0], 'Sätze ohne Zeit: eingetragen, aber 0 %');
    const sa = await computeStats(c, cid, '2026-11-21', '2026-11-21', '2026-11-21', { ...opts, exercisesByDay: new Map([['2026-11-21', { done: 2, planned: 5 }]]) });
    assert.equal(sa.rows.find((x) => x.habit.id === tr.id), undefined, 'Sätze am Ruhetag drücken die Quote nicht');
    await updateHabit(c, cid, tr.id, { score_by: 'uebungen', goal_min: 90 });
    assert.equal((await computeStats(c, cid, '2026-11-16', '2026-11-16', '2026-11-16', opts)).rows.find((x) => x.habit.id === tr.id)!.pct, 60, 'auch mit Ziel nach Übungen');
  }));

test('Zurücksetzen löscht nur eigene Einträge des Tages', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    const [a, b] = await listHabits(c, cid);
    await record(c, a!.id, '2026-11-18', 'done', 30);
    await record(c, b!.id, '2026-11-18', 'skipped', 0);
    await record(c, b!.id, '2026-11-17', 'done', 60);
    assert.equal(await deleteLogs(c, cid, '2026-11-18', a!.id), 1);
    assert.equal(await deleteLogs(c, cid, '2026-11-18'), 1);
    assert.equal(await deleteLogs(c, cid, '2026-11-17'), 1);
  }));

test('Statistik: Habit mit Pause an freien Tagen zählt dort nicht, mit „läuft“ schon', { skip }, () =>
  withCustomer(async (c, cid) => {
    await ensurePlanner(c, cid);
    const hustle = (await findHabit(c, cid, 'sidehustle'))!;
    const lesen = (await findHabit(c, cid, 'lesen'))!;
    await record(c, lesen.id, '2026-11-14', 'done', 15); // Startpunkt der Wertung
    const opts = { pausedDay: (d: string) => d === '2026-11-15' };
    const planned = async (id: number) =>
      (await computeStats(c, cid, '2026-11-15', '2026-11-15', '2026-11-16', opts)).rows.find((x) => x.habit.id === id)?.planned ?? 0;
    assert.equal(await planned(hustle.id), 1, 'Vorgabe: läuft');
    await updateHabit(c, cid, hustle.id, { on_free_days: false });
    assert.equal(await planned(hustle.id), 0, 'Pause am freien Tag');
    assert.equal(await planned(lesen.id), 1);
  }));
