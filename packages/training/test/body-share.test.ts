// Bewegter Anteil vom Körpergewicht (docs/VERLAUF_UND_KOERPERANTEIL_ENTWURF.md, Teil 2)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodyShare, exerciseVolume, shareText } from '../src/body-share.ts';
import { EXERCISES } from '../src/exercise-catalog.ts';

const NAMES: Record<string, string[]> = {
  '0.95': ['Klimmzüge', 'Klimmzug eng', 'Pull-Ups', 'chin ups', 'Dips', 'Ringdips', 'Dips am Barren', 'Muscle-Up', 'Handstand-Liegestütz', 'Handstand Push-Ups', 'HSPU', 'Wadenheben', 'Waden'],
  '0.9': ['Kniebeugen', 'Air Squats', 'Pistol Squat', 'Ausfallschritte', 'Bulgarian Split Squats', 'Lunges'],
  '0.65': ['Situps', 'Sit-ups', 'Sit Up', 'Situps schwer', 'Liegestütze', 'Liegestütz eng', 'Push-Up', 'Rückenstrecken', 'Hyperextensions'],
  '0.6': ['Hip Thrust', 'Beckenheben', 'Rudern am Reck', 'Australian Pull-Ups', 'Inverted Row', 'TRX Rudern', 'Bankdips', 'Dips an der Bank'],
  '0.5': ['Liegestütz auf Knien', 'Liegestütz (Knie)', 'Knee Push-Ups'],
  '0.45': ['Toes to Bar', 'Toes-to-Bar', 'toes to the bar', 'T2B', 'TTB', 'Toes 2 Bar'],
  '0.35': ['Beinheben', 'Beinheben hängend', 'Hanging Leg Raises', 'Knieheben', 'Knee Raises'],
  '0.3': ['Crunches', 'Bicycle Crunch', 'Bauchpresse'],
  '0.2': ['Dead Bug', 'Käfer'],
  '0': ['Plank', 'Side Plank', 'Unterarmstütz', 'Brett', 'Seitstütz', 'Wall Sit', 'Handstand', 'Handstand halten', 'Klimmzug halten', 'Hüftbeuger dehnen', 'Schulterkreisen', 'Offenes Buch'],
  '1': ['Burpees', 'Meine Übung', 'Brett Bauch Spezial', ''],
};

test('Anteil nach Name, auch mit anderen Schreibweisen', () => {
  for (const [share, names] of Object.entries(NAMES)) for (const n of names) {
    if (n === 'Brett Bauch Spezial') continue; // „Brett“ steht im Katalog als Plank
    assert.equal(bodyShare(n), Number(share), n);
  }
  assert.equal(bodyShare('Brett Bauch Spezial'), 0);
});

test('Gerät, kurze Pause oder Dehnung im Namen ändern den Anteil nicht', () => {
  const same: [string, string[]][] = [
    ['Beinheben', ['Beinheben an der Klimmzugstange', 'Leg Raises Pull-up Bar', 'Beinheben an der Dip-Station', 'Beinheben im Barrenstütz', 'Beinheben im Unterarmstütz', 'Beinheben 15 Wiederholungen', 'Knieheben im Hang', 'Beinheben an den Klimmzugstangen', 'Beine heben', 'Beine anheben liegend']],
    ['Klimmzüge', ['Klimmzüge 3 Sek halten', 'Klimmzüge oben 2s halten', 'Dead Hang Pull-ups', 'Klimmzüge mit Knieheben', 'Klimmzüge an der Klimmzugstange', 'Klimmzüge mit Dehnband', 'Muscle-Ups aus dem Hang', 'Drücken im Handstand']],
    ['Dips', ['Dips an der Dip-Station', 'Dips mit Stretch', 'Trizeps-Dips']],
    ['Kniebeugen', ['Kniebeugen 3 Sek. halten', 'Air Squats 3 sec hold', 'Kniebeugen mit Festhalten', 'Kniebeugen Gewicht vor der Brust halten', 'Statische Ausfallschritte']],
    ['Liegestütz', ['Liegestütz unten 2s halten', 'Plank to Push-Up', 'Liegestütz mit Knieheben', 'Liegestütz Knie zur Brust', 'Push-Up to Side Plank', 'Liegestütz mit Seitstütz', 'Liegestütz'.normalize('NFD')]],
    ['Liegestütz auf Knien', ['Liegestütze knieend', 'Liegestütze weit (Knie)', 'Liegestütze mit Knien am Boden', 'Push Ups von den Knien']],
    ['Toes to Bar', ['T2B im Hang', 'Toes to Pull-up Bar']],
    ['Situps', ['Wall Sit-ups', 'Situps 20 Wiederholungen']],
    ['Crunches', ['Crunches 20 Wiederholungen', 'Crunches Beine 90 Grad halten', 'Crunches (oben kurz halten)']],
    ['Rudern am Reck', ['Australische Klimmzüge', 'Schräge Klimmzüge', 'Schräger Klimmzug', 'Waagerechte Klimmzüge', 'Klimmzüge schräg', 'TRX Row', 'Ring Rows', 'Schlingentrainer Rudern']],
    ['Bankdips', ['Dips auf der Bank', 'Dips (Bank)', 'Dips zwischen zwei Bänken', 'Dips am Stuhl', 'Bench Dips', 'Dips an der Hantelbank', 'Dips an der Stuhlkante']],
    ['Plank', ['Plank 60 Sek halten', 'Klimmzug halten', 'Klimmzug 20 Sek halten', 'Klimmzughalten', 'Hängen an der Klimmzugstange', 'Pull-Up Bar Hang', 'Isometrische Kniebeuge', 'Dead Hang', 'Wadendehnung', 'Kniebeuge 90 Grad halten', 'Hängen an der Stange', 'Hängen 60 Sek', 'Dead Hangs 30s', 'Push-up Plank', 'Brett Beine halten']],
    ['Meine Übung', ['Burpees mit Liegestütz', 'Burpees 20 Wiederholungen', 'Hip Dips', 'Step-Ups mit Knieheben', 'Rudern mit gestreckten Beinen']],
  ];
  for (const [base, names] of same) for (const n of names) assert.equal(bodyShare(n), bodyShare(base), `${n} wie ${base}`);
});

test('Jede Körpergewichtsübung im Katalog hat einen eigenen Anteil, auch unter ihren anderen Namen', () => {
  for (const e of EXERCISES.filter((x) => x.bodyweight)) {
    const share = bodyShare(e.name);
    assert.notEqual(share, 1, e.name);
    for (const a of e.aliases) assert.equal(bodyShare(a), share, `${e.name}: ${a}`);
  }
});

test('Volumen: nur mit KG-Haken anteilig, Zusatzgewicht ganz, Halten zählt nicht', () => {
  const r = [{ weight: 15, reps: 25, sets: 1, extra: 25 }];
  assert.equal(exerciseVolume(r, 'Situps', true, 80), 2975); // (52 + 15) × 25 + 52 × 25
  assert.equal(exerciseVolume(r, 'Situps', true, 0), 375);
  assert.equal(exerciseVolume([{ weight: 100, reps: 5, sets: 2 }], 'Kniebeugen', false, 80), 1000);
  assert.equal(exerciseVolume([{ weight: 10, reps: 60, sets: 3 }], 'Plank', true, 80), 0);
  assert.equal(exerciseVolume([{ weight: 0, reps: 10, sets: 1 }], 'Meine Übung', true, 80), 800);
});

test('Hinweis für Seite und Bot', () => {
  assert.equal(shareText('Situps', 80), 'Volumen rechnet mit 65 % vom Körpergewicht (52 kg)');
  assert.equal(shareText('Toes to Bar', 0), 'Volumen rechnet mit 45 % vom Körpergewicht');
  assert.equal(shareText('Plank', 80), 'wird gehalten, zählt nicht ins Volumen');
});

test('L+R: Volumen doppelt, mit und ohne Körpergewicht', () => {
  const rows = [{ weight: 16, reps: 15, sets: 3 }];
  assert.equal(exerciseVolume(rows, 'Seitbeugen', false, 80, 2), 2 * 16 * 15 * 3);
  assert.equal(exerciseVolume(rows, 'Seitbeugen', false, 80), 16 * 15 * 3);
  assert.equal(exerciseVolume([{ weight: 0, reps: 10, sets: 1 }], 'Ausfallschritte', true, 80, 2), 2 * 72 * 10);
  assert.equal(exerciseVolume([{ weight: 0, reps: 60, sets: 1 }], 'Seitstütz', true, 80, 2), 0, 'Halten bleibt 0');
});
