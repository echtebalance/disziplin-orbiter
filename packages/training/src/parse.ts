// Reine Funktionen fürs Training: Satz-Eingabe, Körpergewicht, Zyklus, Anzeige.
import { dayNum } from '@echte-balance/planner/time';

export interface SetRow {
  weight: number;
  reps: number;
  sets: number;
  /** Körpergewichtsübung: Wdh. ohne Zusatzgewicht direkt danach, zählt zum selben Satz */
  extra?: number;
}

/**
 * "75x8", "75x8, 80x8", "60 8 3" (Gewicht Wdh. Durchgänge), "0 12 3" (nur Körpergewicht).
 * "15x25+25" (auch "15x25+0x25"): 25 Wdh. mit 15 kg und direkt danach 25 ohne Gewicht = ein Satz (siehe extraError).
 * Durchgänge danach nur mit Leerzeichen ("15 25+25 3"): "15x25+10x25" meint wohl 10 kg und wird abgelehnt.
 * Trenner zwischen Sätzen: Komma+Leerzeichen, ; | oder Zeilenumbruch.
 */
export function parseSets(text: string): { rows: SetRow[] } | { error: string } | null {
  const parts = String(text).split(/\s*[;\n|]\s*|,\s+/).map((x) => x.trim()).filter(Boolean);
  if (!parts.length || parts.length > 15) return null;
  const rows: SetRow[] = [];
  for (const p of parts) {
    const m = p.match(/^(\d+(?:[.,]\d+)?)\s*(?:kg)?[\s,x×*]+(\d+)(?:\s*\+\s*(?:0\s*(?:kg)?\s*[x×*]\s*)?(\d+)(?:\s+(\d+))?|[\s,x×*]+(\d+))?$/i);
    if (!m || (m[3] && /^\d+,\d+\s*\+/.test(p))) return null; // "17,5+25": Wdh. vergessen, nicht 17 kg × 5
    const weight = parseFloat(m[1]!.replace(',', '.'));
    const reps = parseInt(m[2]!, 10);
    const extra = m[3] ? parseInt(m[3], 10) : null;
    const sets = parseInt(m[4] ?? m[5] ?? '1', 10);
    if (weight > 1000 || reps < 1 || reps > 200 || sets < 1 || sets > 30 || (extra !== null && (extra < 1 || extra > 200))) {
      return { error: 'Die Werte sehen unplausibel aus. Beispiel: 60 8 3' };
    }
    rows.push({ weight, reps, sets, ...(extra !== null ? { extra } : {}) });
  }
  return { rows };
}

/** „ohne Gewicht dranhängen“ geht nur bei Körpergewichtsübungen und nach einem Teil mit Gewicht. null = passt */
export function extraError(rows: SetRow[], bodyweight: boolean): string | null {
  const withExtra = rows.filter((r) => r.extra);
  if (!withExtra.length) return null;
  if (!bodyweight) return 'Mit + geht nur bei Körpergewichtsübungen. Im Plan bei der Übung KG anhaken.';
  if (withExtra.some((r) => !(r.weight > 0))) return 'Vor dem + bitte mit Zusatzgewicht, z. B. 15x25+25.';
  return null;
}

/** "82,5", "82.5 kg" → 82.5 (30-300 kg) */
export function parseKg(text: unknown): number | null {
  const m = String(text ?? '').trim().match(/^(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:kg)?$/i);
  if (!m) return null;
  const kg = parseFloat(m[1]!.replace(',', '.'));
  return kg >= 30 && kg <= 300 ? kg : null;
}

export interface CycleInfo {
  idx: number; // Position im Zyklus
  train: boolean;
  dayIdx: number | null; // Trainingstag des Plans (0-basiert) oder null an Pausentagen
}

/** Wo im Zyklus liegt `day`, wenn der Zyklus am `cycleStart` mit Tag 1 begonnen hat? */
export function cycleInfo(plan: { train_days: number; rest_days: number }, cycleStart: string, day: string): CycleInfo {
  const len = plan.train_days + plan.rest_days;
  const idx = (((dayNum(day) - dayNum(cycleStart)) % len) + len) % len;
  const train = idx < plan.train_days;
  return { idx, train, dayIdx: train ? idx : null };
}

export const fmtW = (w: number) => (w === 0 ? 'Körpergewicht' : `${String(w).replace('.', ',')} kg`);
export const fmtSet = (s: SetRow) => {
  const one = `${fmtW(s.weight)} × ${s.reps}${s.extra ? ` + ${s.extra} ohne` : ''}`;
  return s.sets > 1 ? `${s.extra ? `(${one})` : one} × ${s.sets}` : one;
};
export const fmtRows = (rows: SetRow[]) => rows.map(fmtSet).join(' · ');
export const fmtKg = (k: number) => String(k).replace('.', ',');
export const ddmm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.`;

/** Volumen in kg: (bodyKg + Zusatzgewicht) × Wdh. × Durchgänge; drangehängte Wdh. nur mit bodyKg. Für eine Übung: exerciseVolume (body-share.ts) */
export const volume = (rows: SetRow[], bodyKg = 0) =>
  rows.reduce((a, r) => a + ((bodyKg + r.weight) * r.reps + bodyKg * (r.extra ?? 0)) * r.sets, 0);
