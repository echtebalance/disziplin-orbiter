// Platzhalter: die Webseite ist nicht Teil dieses Repos. Der Bot läuft ohne sie, die Webseiten-Funktionen sind dann aus.
import type { Queryable } from '@echte-balance/db';

export const BROADCAST_MAX = 2000;
/** HTML aus Bot-Nachrichten in schlichten Text */
export function htmlToMail(html: string): string {
  return html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
}
/** Ohne Webseite gibt es kein Postfach: niemand hat ein Mitgliedskonto */
export async function memberOfCustomer(_db: Queryable, _customerId: number): Promise<number | null> { return null; }
export async function sendSystemMail(_db: Queryable, _memberId: number, _subject: string, _text: string): Promise<void> {}
export async function addBroadcast(_db: Queryable, _text: string): Promise<number | null> { return null; }
