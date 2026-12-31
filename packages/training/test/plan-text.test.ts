import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePlanText, parseTargets, formatPlanText, formatTargets, PLAN_TEMPLATE, PlanTextError } from '../src/plan-text.ts';

const t = (spec: string) => parseTargets(spec)?.targets.map((x) => `${x.weight ?? '-'}x${x.reps}`).join(' ');

test('Satz-Vorgaben in allen Schreibweisen', () => {
  assert.equal(t('60kg x 10, 70kg x 8, 80kg x 6'), '60x10 70x8 80x6');
  assert.equal(t('3x10 @ 24kg'), '24x10 24x10 24x10');
  assert.equal(t('3x10@22,5'), '22.5x10 22.5x10 22.5x10');
  assert.equal(t('3x10'), '-x10 -x10 -x10', 'Sätze x Wdh. ohne Gewicht');
  assert.equal(t('100x5x5'), '100x5 100x5 100x5 100x5 100x5', 'Gewicht x Wdh. x Sätze');
  assert.equal(t('60 x 10'), '60x10', 'erste Zahl > 10 → Gewicht');
  assert.equal(t('3x12-15 @ 8kg'), '8x12-15 8x12-15 8x12-15');
  assert.equal(t('3x60s'), '-x60s -x60s -x60s');
  assert.equal(t('3×12 @ KG'), '0x12 0x12 0x12');
  assert.equal(parseTargets('3x12 @ KG')?.bodyweight, true);
  assert.equal(t(''), '');
  assert.equal(parseTargets('schwer und viel'), null);
  assert.equal(t('20x10'), '20x10', 'über 10 → Gewicht x Wdh.');
  assert.equal(parseTargets('16x10 @ 5kg'), null, 'mehr als 15 Sätze');
});

test('Vorlage wird vollständig verstanden', () => {
  const p = parsePlanText(PLAN_TEMPLATE);
  assert.equal(p.name, '3er-Split');
  assert.deepEqual([p.trainDays, p.restDays], [3, 1]);
  assert.deepEqual(p.days.map((d) => [d.name, d.exercises.length]), [['Beine/Rücken/Bauch', 5], ['Oberkörper/Schultern/oberer Rücken', 4], ['Bizeps/Trizeps/Bauch', 4]]);
  assert.deepEqual(p.warnings, []);
  const kg = p.days[0]!.exercises[3]!;
  assert.deepEqual([kg.name, kg.bodyweight, kg.targets.length], ['Beinheben', true, 4]);
  assert.deepEqual(p.days[1]!.exercises[3], { name: 'Face Pulls', bodyweight: false, targets: [] });
});

test('Freie Schreibweise: Aufzählungen, ohne Plan-Kopf, unbekannte Vorgabe', () => {
  const p = parsePlanText('- Bankdrücken: 3x10 @ 60kg\n• Butterfly: irgendwas\n2. Liegestütze (KG): 3x20', 'Mein Plan');
  assert.equal(p.name, 'Mein Plan');
  assert.deepEqual(p.days.map((d) => d.exercises.map((e) => e.name)), [['Bankdrücken', 'Butterfly', 'Liegestütze']]);
  assert.equal(p.warnings.length, 1);
  assert.match(p.warnings[0]!, /Zeile 2/);
  assert.deepEqual([p.trainDays, p.restDays], [1, 1]);
});

test('Zyklus passt nicht zur Anzahl der Tage → Hinweis', () => {
  const p = parsePlanText('Zyklus: 4 2\nTag 1: A\nX: 3x10\nTag 2: B\nY: 3x10');
  assert.deepEqual([p.trainDays, p.restDays], [2, 2]);
  assert.match(p.warnings.join(), /es gilt 2/);
});

test('Fehler bei leerer oder zu großer Datei', () => {
  assert.throws(() => parsePlanText('# nur Kommentar\n\n'), PlanTextError);
  const from = Date.now();
  assert.throws(() => parsePlanText(`Tag 1\n${' '.repeat(60_000)}x`), /Zeile 2 ist zu lang/);
  assert.ok(Date.now() - from < 500);
  const many = Array.from({ length: 8 }, (_, i) => `Tag ${i + 1}\nX: 3x10`).join('\n');
  assert.throws(() => parsePlanText(many), /Maximal 7 Trainingstage/);
});

test('Export und erneuter Import ergeben denselben Plan', () => {
  const p = parsePlanText(PLAN_TEMPLATE);
  const again = parsePlanText(formatPlanText(p));
  assert.deepEqual(again.days, p.days);
  assert.deepEqual([again.name, again.trainDays, again.restDays], [p.name, p.trainDays, p.restDays]);
  assert.equal(formatTargets(p.days[0]!.exercises[1]!.targets), '10x10 @ 150kg');
  assert.equal(formatTargets(p.days[0]!.exercises[0]!.targets), '100kg x 10, 120kg x 8, 140kg x 6');
});

test('Power-Satz: + verbindet mit der Übung davor, hin und zurück gleich', () => {
  const p = parsePlanText('Tag 1: Push\nBankdrücken: 3x10 @ 60kg\n+ Rudern: 3x10 @ 50kg\n+ Dips (KG): 3x12\nSeitheben: 3x15\n+   \n');
  const ex = p.days[0]!.exercises;
  assert.deepEqual(ex.map((e) => [e.name, !!e.linkNext]), [['Bankdrücken', true], ['Rudern', true], ['Dips', false], ['Seitheben', false]]);
  const txt = formatPlanText(p);
  assert.match(txt, /\n\+ Rudern: 3x10 @ 50kg\n\+ Dips \(KG\): 3x12\nSeitheben/);
  assert.deepEqual(parsePlanText(txt).days, p.days);
  // + in der ersten Zeile eines Tages hat keine Übung davor
  assert.equal(parsePlanText('Tag 1\n+ Bankdrücken').days[0]!.exercises[0]!.linkNext, undefined);
});

test('L+R: (LR) und Schreibweisen, hin und zurück gleich', () => {
  const p = parsePlanText('Plan: X\nTag 1: A\nSeitbeugen (LR): 3x15 @ 16kg\nAusfallschritte (KG) (L+R): 3x10\nRudern einarmig (je Seite): 3x12 @ 30kg\nKniebeugen: 3x10 @ 80kg\n', 'x');
  const ex = p.days[0]!.exercises;
  assert.deepEqual(ex.map((e) => [e.name, e.bodyweight, !!e.bothSides]), [
    ['Seitbeugen', false, true], ['Ausfallschritte', true, true], ['Rudern einarmig', false, true], ['Kniebeugen', false, false],
  ]);
  assert.match(formatPlanText(p), /^Seitbeugen \(LR\): 3x15 @ 16kg$/m);
  assert.match(formatPlanText(p), /^Ausfallschritte \(KG\) \(LR\): 3x10$/m);
  assert.deepEqual(parsePlanText(formatPlanText(p), 'x').days, p.days);
  // eigener Name mit Klammer bleibt beim Export und Import erhalten
  const own = { name: 'X', trainDays: 1, restDays: 1, days: [{ name: 'A', exercises: [{ name: 'Rudern einarmig (je Seite)', bodyweight: false, targets: [], bothSides: true }] }] };
  assert.deepEqual(parsePlanText(formatPlanText(own), 'x').days, own.days);
});
