// Platzhalter: die Webseite ist nicht Teil dieses Repos. Der Bot läuft ohne sie, die Webseiten-Funktionen sind dann aus.
import type { Queryable } from '@echte-balance/db';

/** Präfix im Start-Link der Webseiten-Anmeldung (t.me/<bot>?start=chat_<code>) */
export const START_PREFIX = 'chat_';
type Tg = { id: number; username?: string | null };
/** Herkunft der Anmeldung: i = Browser in einer App, a = App vom Homebildschirm, b = normaler Browser */
export type LoginFrom = 'i' | 'a' | 'b';
const asFrom = (v: unknown): LoginFrom | null => (v === 'i' || v === 'a' || v === 'b' ? v : null);
const LOGIN_TOKEN = /^[A-Za-z0-9_-]{32}$/;
export function parseStartPayload(payload: string): { token: string; from: LoginFrom | null } | null {
  const m = /^chat([iab]?)_(.*)$/s.exec(payload);
  if (!m) return null;
  return { token: LOGIN_TOKEN.test(m[2]!) ? m[2]! : '', from: asFrom(m[1]) };
}
export const LOGIN_CALLBACK = /^lg:(ok|no):(?:([iab]):)?([A-Za-z0-9_-]{32})$/;
export const loginCallback = (choice: 'ok' | 'no', token: string, from: LoginFrom | null) => `lg:${choice}:${from ? `${from}:` : ''}${token}`;
export const CODE_MINUTES = 5;
export const showLoginCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;
export async function createLoginCode(_db: Queryable, _tg: Tg): Promise<string> {
  throw new Error('Anmelde-Codes gibt es nur mit der Webseite.');
}
export async function endEverywhere(_db: Queryable, _telegramUserId: number): Promise<{ passwordReset: boolean }> {
  throw new Error('Abmelden auf der Webseite gibt es nur mit der Webseite.');
}
export async function loginPending(_db: Queryable, _token: string): Promise<boolean> { return false; }
export async function confirmLogin(_db: Queryable, _token: string, _tg: Tg): Promise<boolean> { return false; }
export async function rejectLogin(_db: Queryable, _token: string): Promise<void> {}
export async function createConfirmedLogin(_db: Queryable, _tg: Tg, _minutes = 1440): Promise<string> {
  throw new Error('Anmelden auf der Webseite gibt es nur mit der Webseite.');
}
