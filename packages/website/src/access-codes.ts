// Platzhalter: die Webseite ist nicht Teil dieses Repos. Der Bot läuft ohne sie, die Webseiten-Funktionen sind dann aus.
import type { Queryable } from '@echte-balance/db';

export const showCode = (c: string) => `${c.slice(0, 4)}-${c.slice(4)}`;
export async function createAccessCode(_db: Queryable, _note: unknown, _telegramUserId: number | null = null): Promise<string> {
  throw new Error('Zugangscodes gibt es nur mit der Webseite.');
}
