// Platzhalter: die Webseite ist nicht Teil dieses Repos. Der Bot läuft ohne sie, die Webseiten-Funktionen sind dann aus.
import type { Queryable } from '@echte-balance/db';

/** Präfix im Start-Link der Webseiten-Anmeldung (t.me/<bot>?start=chat_<code>) */
export const START_PREFIX = 'chat_';
type Tg = { id: number; username?: string | null };
export async function loginPending(_db: Queryable, _token: string): Promise<boolean> { return false; }
export async function confirmLogin(_db: Queryable, _token: string, _tg: Tg): Promise<boolean> { return false; }
export async function rejectLogin(_db: Queryable, _token: string): Promise<void> {}
export async function createConfirmedLogin(_db: Queryable, _tg: Tg, _minutes = 1440): Promise<string> {
  throw new Error('Anmelden auf der Webseite gibt es nur mit der Webseite.');
}
