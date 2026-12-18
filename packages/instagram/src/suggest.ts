// KI-Antwortvorschläge für unbeantwortete Kommentare: gemeinsam für Bot (/antworten), Webseite und Chat.
// Jeder Nutzer verwendet seinen eigenen KI-Schlüssel (eingerichtet im Bot mit /ki).
import type { Queryable } from '@echte-balance/db';
import {
  AiError, buildMessages, cachedSuggestions, createAiClient, getAiConfig, listAiKeys, parseSuggestions, storeSuggestions,
  takeUsage, updateAiConfig, DEFAULT_STYLE, PROVIDERS, type Provider,
} from './ai.ts';
import { getApiAccount, threadHistory, unansweredComments, type OpenComment } from './comments.ts';

export const AI_DAILY_LIMIT = 40; // KI-Anfragen pro Nutzer und Tag (schont die Gratis-Kontingente)

/** Zuletzt funktionierender Ersatz (anderes Modell oder anderer Anbieter), solange der aktive überlastet ist */
const tempModel = new Map<number, { provider: Provider; base: string; model: string; until: number }>();
const TEMP_MODEL_MS = 15 * 60_000;

/** Nach Schlüsselwechsel den gemerkten Ersatz vergessen */
export const forgetTempModel = (customerId: number) => tempModel.delete(customerId);

/**
 * KI fragen: zuerst den zuletzt funktionierenden Ersatz, sonst den aktiven Anbieter; ist er überlastet
 * (auch nach seinen eigenen Ersatzmodellen), die anderen gespeicherten Anbieter.
 */
export async function askAi(db: Queryable, tokenKey: Buffer, cid: number, messages: ReturnType<typeof buildMessages>) {
  const keys = await listAiKeys(db, cid, tokenKey);
  if (!keys.length) throw new AiError('Kein KI-Schlüssel hinterlegt. Einrichten im Bot mit /ki');
  const active = keys[0]!.provider;
  const t = tempModel.get(cid);
  const temp = t && t.until > Date.now() && keys.some((k) => k.provider === t.provider && k.model === t.base) ? t : null;
  const order = temp ? [...keys].sort((x, y) => Number(y.provider === temp.provider) - Number(x.provider === temp.provider)) : keys;
  let lastErr: unknown;
  for (const k of order) {
    const start = temp && temp.provider === k.provider ? temp.model : k.model;
    const client = createAiClient(k.provider, k.key, start);
    try {
      const raw = await client.chat(messages);
      // Anbieter hat das Modell abgeschaltet und den Nachfolger genannt → dauerhaft merken
      if (client.model && client.model !== start) await updateAiConfig(db, cid, { model: client.model, provider: k.provider });
      const used = client.usedModel ?? k.model;
      if (k.provider !== active || used !== k.model) tempModel.set(cid, { provider: k.provider, base: k.model, model: used, until: Date.now() + TEMP_MODEL_MS });
      else tempModel.delete(cid);
      return { raw, provider: k.provider, fallback: k.provider !== active };
    } catch (err) {
      if (!(err instanceof AiError) || !err.transient) throw err;
      lastErr = err;
    }
  }
  throw lastErr;
}

export interface Suggestions {
  list: string[];
  cached: boolean;
  /** Anbieter, der eingesprungen ist, weil der aktive überlastet war */
  via?: string;
}

/** Vorschläge für einen Kommentar: aus dem Cache oder neu (zählt gegen das Tageslimit). */
export async function suggestFor(
  db: Queryable, tokenKey: Buffer, cid: number, accountId: number, c: OpenComment, day: string, fresh = false,
): Promise<Suggestions> {
  if (!fresh) {
    const cached = await cachedSuggestions(db, accountId, c.commentId, c.text);
    if (cached?.length) return { list: cached, cached: true };
  }
  const cfg = await getAiConfig(db, cid, tokenKey);
  if (!cfg) throw new AiError('Kein KI-Schlüssel hinterlegt. Einrichten im Bot mit /ki');
  if (!(await takeUsage(db, cid, day, AI_DAILY_LIMIT))) throw new AiError(`Tageslimit von ${AI_DAILY_LIMIT} KI-Anfragen erreicht. Morgen geht's weiter.`, 429);
  const own = (await getApiAccount(db, accountId))?.username ?? '';
  const history = await threadHistory(db, accountId, c, own);
  const r = await askAi(db, tokenKey, cid, buildMessages({ ...c, history }, cfg.style));
  const list = parseSuggestions(r.raw);
  if (!list.length) throw new AiError('Die KI hat keine Vorschläge geliefert.');
  await storeSuggestions(db, accountId, c.commentId, c.text, list);
  return { list, cached: false, via: r.fallback ? PROVIDERS[r.provider].label : undefined };
}

/** Einen offenen Kommentar per ID finden */
export async function openComment(db: Queryable, accountId: number, commentId: string) {
  return (await unansweredComments(db, accountId, 500)).find((c) => c.commentId === commentId) ?? null;
}

/** Für die Webseite: ist eine KI eingerichtet, welcher Anbieter, welcher Stil */
export async function aiStatus(db: Queryable, tokenKey: Buffer, cid: number) {
  const keys = await listAiKeys(db, cid, tokenKey);
  const cfg = keys.length ? await getAiConfig(db, cid, tokenKey) : null;
  return {
    configured: keys.length > 0,
    providers: keys.map((k) => ({ provider: k.provider, label: PROVIDERS[k.provider].label, model: k.model, active: k.active })),
    style: cfg?.style ?? null,
    defaultStyle: DEFAULT_STYLE,
    dailyLimit: AI_DAILY_LIMIT,
  };
}
