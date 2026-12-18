// Platzhalter: die Webseite ist nicht Teil dieses Repos. Der Bot läuft ohne sie, die Webseiten-Funktionen sind dann aus.
import type { Queryable } from '@echte-balance/db';

export function cleanNews(raw: unknown): string | null {
  const s = String(raw ?? '').replace(/\s*[\r\n]+\s*/g, ' - ').replace(/[\t ]+/g, ' ').trim();
  return s ? s.slice(0, 300) : null;
}
export async function addNews(_db: Queryable, _text: string): Promise<void> {
  throw new Error('News gibt es nur mit der Webseite.');
}
export async function siteSetting(_db: Queryable, _key: string): Promise<string | null> { return null; }
