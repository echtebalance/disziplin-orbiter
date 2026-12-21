import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXERCISES, findExercise, normName, exerciseText, getExercise, guessBothSides } from '../src/exercise-catalog.ts';
import { parseTargets } from '../src/plan-text.ts';

test('Bibliothek: eindeutige Schlüssel und Namen, Vorgaben im Plan-Format', () => {
  assert.ok(EXERCISES.length >= 28);
  const names = new Map<string, string>();
  for (const e of EXERCISES) {
    for (const n of [e.key, e.name, ...e.aliases]) {
      const k = normName(n);
      assert.ok(!names.has(k) || names.get(k) === e.key, `doppelt: ${n}`);
      names.set(k, e.key);
    }
    assert.ok(parseTargets(e.spec), `Vorgabe nicht verstanden: ${e.key} ${e.spec}`);
    assert.ok(e.steps.length >= 2 && e.cues.length >= 1, e.key);
  }
  assert.equal(new Set(EXERCISES.map((e) => e.key)).size, EXERCISES.length);
});

test('Übung zu Namen aus Plänen finden', () => {
  assert.equal(findExercise('Bankdrücken')?.key, 'bankdruecken');
  assert.equal(findExercise('Leg Press')?.key, 'beinpresse');
  assert.equal(findExercise('Beinpresse')?.key, 'beinpresse');
  assert.equal(findExercise('bankdruecken')?.key, 'bankdruecken');
  assert.equal(findExercise('Rumänisches Kreuzheben')?.key, 'rumaenisches-kreuzheben');
  assert.equal(findExercise('Kniebeugen (schwer)')?.key, 'kniebeugen');
  assert.equal(findExercise('Kniebeugen schwer')?.key, 'kniebeugen');
  assert.equal(findExercise('Klimmzüge')?.key, 'klimmzuege');
  assert.equal(findExercise('Push Ups')?.key, 'liegestuetz');
  assert.equal(findExercise('Seitbeuge')?.key, 'seitbeugen');
  assert.equal(findExercise('Seitlicher Bauch Crunch'), null);
  assert.equal(findExercise('Seitheben')?.key, 'seitheben');
  // so sucht /uebung im Bot nach Wortteilen
  assert.equal(EXERCISES.find((x) => [x.name, ...x.aliases].some((a) => normName(a).includes('bauch')))?.key, 'crunches');
  assert.equal(findExercise('Seilspringen'), null);
  assert.equal(findExercise(''), null);
});

test('Erklärung für den Bot', () => {
  const t = exerciseText(getExercise('plank')!);
  assert.match(t, /<b>Plank<\/b>/);
  assert.match(t, /So geht's/);
  assert.match(t, /Empfehlung: 3x60s/);
});

test('Vorschlag L+R beim Hinzufügen', () => {
  for (const n of ['Seitbeugen', 'side bends', 'Rudern einarmig', 'Einbeiniges Kreuzheben', 'Bulgarian Split Squats', 'Ausfallschritte je Seite', 'Curls links und rechts']) {
    assert.equal(guessBothSides(n), true, n);
  }
  for (const n of ['Seitheben', 'Seitstütz', 'Kniebeugen', 'Rudern', 'Crunches', 'Bankdrücken', '']) assert.equal(guessBothSides(n), false, n);
});
