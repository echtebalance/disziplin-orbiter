// Vorschlag „Satz N“ für Seite und Bot (docs/TRAINING_APP_BOT_ENTWURF.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bumpKg, bumpReps, suggestSet } from '../src/suggest.ts';

const last = [{ weight: 150, reps: 20 }, { weight: 160, reps: 15 }, { weight: 170, reps: 10 }];

test('Satz N: gleicher Satz letztes Mal, sonst Satz davor, Vorgabe, letzter Satz', () => {
  assert.deepEqual(suggestSet(last, [], []), { weight: 150, reps: 20 });
  assert.deepEqual(suggestSet(last, [{ weight: 152.5, reps: 20 }], []), { weight: 160, reps: 15 });
  // mehr Sätze als letztes Mal: der Satz davor von heute
  assert.deepEqual(suggestSet(last, [...last], []), { weight: 170, reps: 10 });
  // ohne letztes Mal: Vorgabe, dann der Satz davor
  const target = [{ weight: 60, reps: 8 }, { weight: 60, reps: 8 }];
  assert.deepEqual(suggestSet([], [], target), { weight: 60, reps: 8 });
  assert.deepEqual(suggestSet([], [{ weight: 62.5, reps: 8 }], target), { weight: 62.5, reps: 8 });
  assert.equal(suggestSet([], [], []), null);
});

test('± beim Gewicht und bei den Wiederholungen', () => {
  assert.equal(bumpKg(150, 2.5), 152.5);
  assert.equal(bumpKg(1.5, -2.5), 0);
  assert.equal(bumpKg(0.1 + 0.2, 2.5), 2.8);
  assert.equal(bumpReps(1, -1), 1);
  assert.equal(bumpReps(8, 1), 9);
});
