// Vorschlag für den nächsten Satz (Seite und Bot gleich, docs/TRAINING_APP_BOT_ENTWURF.md).
// Ohne Datenbank, damit auch die Seite die Funktion nutzen kann.

export interface OneSet {
  weight: number;
  reps: number;
  /** direkt danach ohne Gewicht (Körpergewichtsübungen), gehört zum selben Satz */
  extra?: number;
}

/**
 * Satz N (N = heute schon gemachte Sätze + 1): gleicher Satz letztes Mal, sonst der Satz davor heute,
 * sonst Satz N der Vorgabe, sonst der letzte Satz von letztem Mal; null, wenn es nichts gibt.
 */
export function suggestSet(lastSets: OneSet[], todaySets: OneSet[], targetSets: OneSet[]): OneSet | null {
  const k = todaySets.length;
  return lastSets[k] ?? todaySets[k - 1] ?? targetSets[k] ?? lastSets.at(-1) ?? null;
}

/** Gewicht anpassen (z. B. ± 2,5 kg), nie unter 0, auf zwei Stellen gerundet */
export const bumpKg = (w: number, d: number) => Math.max(0, Math.round((w + d) * 100) / 100);
/** Wiederholungen anpassen, mindestens 1 */
export const bumpReps = (r: number, d: number) => Math.max(1, Math.round(r + d));

/** Ein früherer Trainingstag dieser Übung, Sätze einzeln aufgefaltet */
export interface PastDay {
  day: string;
  sets: OneSet[];
}
/** „Satz N bisher“: derselbe Satz (k = Nummer − 1) an den letzten Trainingstagen; Tage mit weniger Sätzen fehlen */
export const sameSet = (recent: PastDay[], k: number): { day: string; set: OneSet }[] =>
  recent.flatMap((d) => (d.sets[k] ? [{ day: d.day, set: d.sets[k]! }] : []));
