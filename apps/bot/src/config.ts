function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} fehlt in der .env (siehe .env.example)`);
  return value;
}

import { parseKey } from '@echte-balance/core/crypto';
import { getPool } from '@echte-balance/db';
import { siteSetting } from '@echte-balance/website/site';

export const config = {
  botToken: required('CUSTOMER_BOT_TOKEN'),
  adminId: Number(required('ADMIN_TELEGRAM_ID')),
  /** Spendenlink für /unterstuetzen und die Willkommensnachricht; per .env überschreibbar */
  donationUrl: process.env.DONATION_URL || 'https://paypal.me/counting',
  /** HTTPS-Adresse des Chats (Telegram Mini App). Ohne Adresse gibt es keinen Chat-Button und kein /chat. */
  chatUrl: process.env.CHAT_URL || '',
  /** Verschlüsselt die Meta-Tokens der Nutzer */
  tokenKey: parseKey(process.env.TOKEN_ENCRYPTION_KEY),
};

if (!Number.isSafeInteger(config.adminId)) throw new Error('ADMIN_TELEGRAM_ID muss eine Zahl sein');

/** Schlüssel des Baustellen-Schilds (mind. 16 Zeichen), sonst leer */
const signKey = (): string => {
  const key = process.env.WARTUNG_KEY ?? '';
  return key.length >= 16 ? key : '';
};

/**
 * Wartungsschild auf der Seite (docs/WARTUNGSMODUS_ENTWURF.md): Der Admin bekommt Chat- und App-Links mit ?zugang=…;
 * danach merkt sich Telegram den Zugang (Cookie) auch für die anderen Knöpfe. Immer, sobald es einen Schlüssel gibt,
 * damit der Admin auch reinkommt, wenn das Schild später im Admin-Menü eingeschaltet wird (ohne Schild stört es nicht).
 */
/** Seite der Homepage als Telegram-App (gleiche Adresse wie der Chat). Telegram verlangt https, sonst leer. */
export function appUrl(path: string): string {
  try {
    const u = new URL(path, config.chatUrl);
    return u.protocol === 'https:' ? u.toString() : '';
  } catch { return ''; }
}

export function linkFor(url: string, telegramUserId: number | undefined): string {
  const key = signKey();
  if (!url || key.length < 16 || telegramUserId !== config.adminId) return url;
  try {
    const u = new URL(url);
    u.searchParams.set('zugang', key);
    return u.toString();
  } catch { return url; }
}

/**
 * Zugangscodes (docs/ALLES_AUF_ANFRAGE_ENTWURF.md): Adresse der Webseite, solange das Wartungsschild an ist,
 * sonst null (dann braucht niemand einen Code). Folgt dem Schalter im Admin-Menü (site.settings schild), wie der
 * Chat-Server; nur wenn der noch nie gesetzt wurde, gilt WARTUNG aus der .env.
 */
export async function siteInMaintenance(): Promise<string | null> {
  if (!signKey()) return null;
  const state = await siteSetting(getPool(), 'schild').catch(() => null);
  if ((state ?? (process.env.WARTUNG === '1' ? 'an' : 'aus')) !== 'an') return null;
  try {
    return new URL(process.env.CHAT_PUBLIC_URL || config.chatUrl).origin;
  } catch { return null; }
}
