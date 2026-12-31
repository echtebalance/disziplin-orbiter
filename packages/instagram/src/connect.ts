// Meta-Token und KI-Schlüssel annehmen, prüfen und verschlüsselt speichern.
// Gemeinsam für den Bot (Nachricht) und die Webseite (Feld unter Tracker).
// Token und Schlüssel werden nie zurückgegeben und nie protokolliert.
import type { Queryable } from '@echte-balance/db';
import { createMetaClient, MetaApiError, tokenKind, type FetchFn, type TokenKind } from './meta-api.ts';
import { apiCallLogger, connectAccount } from './comments.ts';
import { AiError, chatModelIds, createAiClient, detectProvider, listAiKeys, saveAiConfig, updateAiConfig, PROVIDERS, type Provider } from './ai.ts';
import { forgetTempModel } from './suggest.ts';

export type ConnectResult =
  | { ok: true; username: string; kind: TokenKind; expiresAt: Date | null }
  | { ok: false; reason: 'format' | 'id' | 'meta'; message: string };

/** Satz zur Gültigkeit des Tokens (Bot und Seite) */
export const tokenValidity = (expiresAt: Date | null, kind: string) =>
  expiresAt
    ? `Gültig bis ${new Date(expiresAt).toLocaleDateString('de-AT')}` +
      (kind === 'instagram' ? ', ich versuche ihn automatisch zu verlängern.' : '. Ich erinnere dich eine Woche vorher, einen neuen zu erzeugen.')
    : 'Der Token läuft nicht ab.';

/** Konto-ID aus der Meta-App: nur Ziffern */
export const isIgUserId = (s: string) => /^\d{8,25}$/.test(s);

/** Token bei Meta prüfen und am Konto speichern (wie /verbinden im Bot). */
export async function connectWithToken(
  db: Queryable,
  accountId: number,
  rawToken: string,
  encKey: Buffer,
  opts: { igUserId?: string; fetchFn?: FetchFn } = {},
): Promise<ConnectResult> {
  const token = rawToken.trim();
  const kind = tokenKind(token);
  if (!kind) return { ok: false, reason: 'format', message: 'Das sieht nicht wie ein Meta-Token aus (er beginnt meist mit „EAA…“ oder „IG…“).' };
  if (opts.igUserId && !isIgUserId(opts.igUserId)) return { ok: false, reason: 'id', message: 'Die Konto-ID besteht nur aus Ziffern (beginnt meist mit 1784…).' };
  const fetchFn = opts.fetchFn ?? fetch;
  try {
    const logCall = apiCallLogger(db, accountId);
    const probe = createMetaClient(token, fetchFn, kind, logCall);
    const me = opts.igUserId ? await probe.account(opts.igUserId) : await probe.me();
    // Manche EAA-Tokens (Login über Instagram) gelten am Instagram-Server → dann diesen verwenden
    const effective = me.kind ?? kind;
    const client = createMetaClient(token, fetchFn, effective, logCall);
    const expiresAt = effective === kind ? await client.expiresAt() : new Date(Date.now() + 60 * 86_400_000);
    await connectAccount(db, accountId, me, token, encKey, effective, expiresAt);
    return { ok: true, username: me.username, kind: effective, expiresAt };
  } catch (err) {
    return { ok: false, reason: 'meta', message: err instanceof MetaApiError ? err.message : 'Unbekannter Fehler bei Instagram.' };
  }
}

export type AiKeyResult =
  | { ok: true; provider: Provider; label: string; model: string; free: boolean; others: string[] }
  | { ok: false; message: string };

/** KI-Schlüssel erkennen, Modell suchen und verschlüsselt speichern (wie im Bot). Der neue wird aktiv. */
export async function saveAiKey(db: Queryable, customerId: number, rawKey: string, encKey: Buffer, fetchFn?: FetchFn): Promise<AiKeyResult> {
  const key = rawKey.trim();
  const provider = detectProvider(key);
  if (!provider) return { ok: false, message: 'Den Schlüssel erkenne ich nicht. GroqCloud beginnt mit „gsk_“, Google Gemini mit „AQ.“ oder „AIza“.' };
  try {
    const model = await createAiClient(provider, key, null, fetchFn).pickModel();
    await saveAiConfig(db, customerId, { provider, model, key, style: null }, encKey);
    const others = (await listAiKeys(db, customerId, encKey)).filter((k) => k.provider !== provider).map((k) => PROVIDERS[k.provider].label);
    return { ok: true, provider, label: PROVIDERS[provider].label, model, free: !!PROVIDERS[provider].free, others };
  } catch (err) {
    return { ok: false, message: err instanceof AiError && err.badKey ? `${PROVIDERS[provider].label} hat den Schlüssel abgelehnt.` : (err as Error).message };
  }
}

/** Chat-Modelle, die ein gespeicherter Schlüssel gerade nutzen kann (Liste vom Anbieter) */
export async function aiModels(db: Queryable, customerId: number, provider: Provider, encKey: Buffer, fetchFn?: FetchFn) {
  const k = (await listAiKeys(db, customerId, encKey)).find((x) => x.provider === provider);
  if (!k) return { ok: false as const, message: `Für ${PROVIDERS[provider].label} ist kein Schlüssel gespeichert.` };
  try {
    const ids = chatModelIds(await createAiClient(provider, k.key, null, fetchFn).models());
    return { ok: true as const, current: k.model, models: ids };
  } catch (err) {
    return { ok: false as const, message: `Die Liste von ${PROVIDERS[provider].label} ist gerade nicht abrufbar (${(err as Error).message}).` };
  }
}

/**
 * Modell eines gespeicherten Anbieters wechseln (Seite und /ki modell). Nur Namen aus der Liste des Anbieters.
 * Danach die gemerkten Vorschläge löschen, damit die nächsten vom neuen Modell kommen.
 */
export async function changeAiModel(db: Queryable, customerId: number, provider: Provider, name: string, encKey: Buffer, fetchFn?: FetchFn) {
  const want = String(name ?? '').trim().replace(/^models\//, '');
  const list = await aiModels(db, customerId, provider, encKey, fetchFn);
  if (!list.ok) return list;
  if (!list.models.includes(want)) return { ok: false as const, message: `Das Modell „${want.slice(0, 80)}“ bietet ${PROVIDERS[provider].label} gerade nicht an.`, models: list.models };
  await updateAiConfig(db, customerId, { model: want, provider });
  await db.query(
    `DELETE FROM instagram.reply_suggestions s USING instagram.accounts a WHERE s.account_id = a.id AND a.customer_id = $1`,
    [customerId],
  );
  forgetTempModel(customerId);
  return { ok: true as const, model: want, label: PROVIDERS[provider].label };
}
