// KI-Antwortvorschläge für unbeantwortete Kommentare - eigenes Freischalt-Modul (ai_replies),
// zusätzlich muss Instagram über die Meta-API verbunden sein. Jeder Nutzer nutzt seinen eigenen,
// kostenlosen KI-Schlüssel (GroqCloud oder Google Gemini).
import { Composer, InlineKeyboard } from 'grammy';
import { getPool } from '@echte-balance/db';
import { hasModule } from '@echte-balance/core/customers';
import { nowIn } from '@echte-balance/planner/time';
import {
  AiError, buildMessages, cachedSuggestions, deleteAiConfig, detectProvider, getAiConfig, listAiKeys, parseSuggestions,
  saveAiConfig, setActiveProvider, storeSuggestions, takeUsage, updateAiConfig, DEFAULT_STYLE, PROVIDERS, type Provider,
} from '@echte-balance/instagram/ai';
import { aiModels, changeAiModel, saveAiKey } from '@echte-balance/instagram/connect';
import {
  askAi as sharedAskAi, forgetTempModel, openComment as sharedOpenComment, suggestFor as sharedSuggestFor,
} from '@echte-balance/instagram/suggest';
import {
  getApiAccount, setImageText, threadHistory, unansweredComments, wantsOldest, type OpenComment,
} from '@echte-balance/instagram/comments';
import { getOrCreateAccount } from '@echte-balance/instagram/snapshots';
import { config } from './config.ts';
import { unlockKb } from './unlock.ts';
import { esc, type BotContext } from './context.ts';
import { ensureSynced, unlocked as instaUnlocked } from './instagram-api.ts';
import { texts } from './texts.ts';

export const aiReplies = new Composer<BotContext>();

const html = { parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true } };
const PER_RUN = 5; // so viele Kommentare pro /antworten

/** Freigeschaltet? Die KI-Antwortvorschläge gehören zum Instagram-Tracker (Admin immer). */
async function aiUnlocked(customerId: number, telegramUserId: number) {
  return instaUnlocked(customerId, telegramUserId);
}

async function requireAi(ctx: BotContext) {
  if (await aiUnlocked(ctx.customer!.id, ctx.from!.id)) return true;
  await ctx.reply(texts.aiLocked, { ...html, reply_markup: unlockKb('instagram_api') });
  return false;
}

const running = new Set<number>();

/** KI fragen (gemeinsam mit Webseite und Chat) */
export const askAi = (cid: number, messages: Parameters<typeof sharedAskAi>[3]) => sharedAskAi(getPool(), config.tokenKey, cid, messages);
const suggestFor = (cid: number, accountId: number, c: OpenComment, day: string, fresh = false) =>
  sharedSuggestFor(getPool(), config.tokenKey, cid, accountId, c, day, fresh);
const tempModel = { delete: forgetTempModel };

function suggestionMessage(c: OpenComment, list: string[], cached: boolean, via?: string) {
  const post = c.permalink ? `<a href="${esc(c.permalink)}">Beitrag</a>` : 'Beitrag';
  return (
    `${c.parentId ? '↪️ <b>Antwort in Diskussion</b> von' : '💬'} <b>@${esc(c.username)}</b> · ${post}\n„${esc(c.text.slice(0, 500))}“\n` +
    `<i>🖼 Bildtext: ${c.imageText ? `„${esc(c.imageText.slice(0, 60))}${c.imageText.length > 60 ? '…' : ''}“` : 'noch nicht eingegeben'}</i>\n\n` +
    list.map((s, i) => `${i + 1}. <code>${esc(s)}</code>`).join('\n') +
    `\n\n<i>Antippen kopiert den Text${cached ? ' · ♻️ gespeichert' : ''}${via ? ` · über ${via}, der andere Anbieter war überlastet` : ''}</i>`
  );
}

const suggestionKb = (c: OpenComment) =>
  new InlineKeyboard()
    .text(c.imageText ? '🖼 Bildtext ändern' : '🖼 Bildtext eingeben', `ai:img:${c.mediaId}:${c.commentId}`)
    .text('🔄 Neu erzeugen', `ai:re:${c.commentId}`);

/** Einen offenen Kommentar per ID finden (für Buttons) */
const openComment = (accountId: number, commentId: string) => sharedOpenComment(getPool(), accountId, commentId);

// ---------- Einrichten ----------

aiReplies.command('ki', async (ctx) => {
  if (!(await requireAi(ctx))) return;
  const cid = ctx.customer!.id;
  const [sub, ...rest] = String(ctx.match ?? '').trim().split(/\s+/).filter(Boolean);
  const cfg = await getAiConfig(getPool(), cid, config.tokenKey);

  if (sub === 'stil') {
    if (!cfg) return ctx.reply('Zuerst einen KI-Schlüssel verbinden: /ki');
    const style = rest.join(' ').trim();
    if (!style) return ctx.reply(`Dein Stil:\n<i>${esc(cfg.style ?? DEFAULT_STYLE)}</i>\n\nÄndern: /ki stil Locker, mit Humor, kurze Sätze …\nZurücksetzen: /ki stil standard`, html);
    await updateAiConfig(getPool(), cid, { style: style.toLowerCase() === 'standard' ? null : style.slice(0, 500) });
    return ctx.reply('✅ Stil gespeichert. Gilt für neue Vorschläge.');
  }
  if (sub === 'modell') {
    if (!cfg) return ctx.reply('Zuerst einen KI-Schlüssel verbinden: /ki');
    const label = PROVIDERS[cfg.provider].label;
    if (!rest[0]) {
      const l = await aiModels(getPool(), cid, cfg.provider, config.tokenKey);
      const list = l.ok ? l.models.slice(0, 25).map((i) => `<code>${esc(i)}</code>`).join('\n') : esc(l.message);
      return ctx.reply(`Aktuelles Modell (${esc(label)}): <code>${esc(cfg.model)}</code>\n\nVerfügbar:\n${list}\n\nWechseln: /ki modell NAME`, html);
    }
    const r = await changeAiModel(getPool(), cid, cfg.provider, rest[0], config.tokenKey);
    if (!r.ok) {
      const more = 'models' in r && r.models?.length ? `\n\nVerfügbar:\n${r.models.slice(0, 25).map((i) => `<code>${esc(i)}</code>`).join('\n')}` : '';
      return ctx.reply(esc(r.message) + more, html);
    }
    return ctx.reply(`✅ Modell bei ${label}: ${r.model}. Neue Vorschläge kommen ab jetzt davon.`);
  }
  if (sub === 'trennen') {
    const which = rest[0] ? providerByName(rest[0]) : undefined;
    if (rest[0] && !which) return ctx.reply('Anbieter nicht erkannt. Beispiele: /ki trennen groq · /ki trennen gemini · /ki trennen (alle)');
    const now = await deleteAiConfig(getPool(), cid, which);
    tempModel.delete(cid);
    return ctx.reply(
      (which ? `🔌 ${PROVIDERS[which].label}-Schlüssel gelöscht.` : '🔌 Alle KI-Schlüssel gelöscht.') +
        (now ? ` Aktiv ist jetzt ${PROVIDERS[now].label}.` : '') +
        '\nTipp: Beim Anbieter kannst du den Schlüssel zusätzlich löschen.',
    );
  }
  const target = sub ? providerByName(sub) : undefined;
  if (target) {
    if (!(await setActiveProvider(getPool(), cid, target))) {
      return ctx.reply(`Für ${PROVIDERS[target].label} ist noch kein Schlüssel gespeichert. Schick ihn einfach als Nachricht. Anleitung: /ki`);
    }
    tempModel.delete(cid);
    return ctx.reply(`✅ Aktiv: ${PROVIDERS[target].label}. Ist er überlastet, springt ein anderer gespeicherter Anbieter ein.`);
  }
  if (cfg) return ctx.reply(await kiOverview(cid), { ...html, reply_markup: await kiKb(cid) });
  await ctx.reply(texts.aiGuide, html);
});

/** "groq", "groqcloud", "gemini", "google" … → Anbieter */
function providerByName(name: string): Provider | undefined {
  const n = name.toLowerCase().replace(/[^a-z]/g, '');
  if (n.startsWith('groq')) return 'groq';
  if (n === 'gemini' || n === 'google') return 'gemini';
  if (n === 'openrouter') return 'openrouter';
  if (n === 'openai' || n === 'chatgpt') return 'openai';
  return undefined;
}

async function kiOverview(cid: number) {
  const keys = await listAiKeys(getPool(), cid, config.tokenKey);
  return (
    `🤖 <b>KI-Antwortvorschläge</b>\n\n<b>Gespeicherte Schlüssel</b>\n` +
    keys.map((k) => `${k.active ? '✅' : '▫️'} ${PROVIDERS[k.provider].label} · <code>${esc(k.model)}</code>${k.active ? ' (aktiv)' : ''}`).join('\n') +
    (keys.length > 1 ? '\n<i>Ist der aktive überlastet, springt der andere automatisch ein.</i>' : '\n<i>Tipp: Speicher einen zweiten Anbieter als Ersatz, falls einer überlastet ist.</i>') +
    '\n\n/antworten - Vorschläge für deine neuesten unbeantworteten Kommentare (/antworten alt: älteste zuerst)\n' +
    '/ki stil … - deinen Schreibstil festlegen\n/ki modell - Modell des aktiven Anbieters ansehen oder wechseln\n' +
    '/ki trennen [anbieter] - einen oder alle Schlüssel löschen\n\n' +
    'Neuen Schlüssel einfach als Nachricht schicken. Er ersetzt nur den Schlüssel desselben Anbieters.'
  );
}

/** Buttons zum Umschalten, wenn mehrere Anbieter gespeichert sind */
async function kiKb(cid: number) {
  const keys = await listAiKeys(getPool(), cid, config.tokenKey);
  const kb = new InlineKeyboard();
  for (const k of keys.filter((k) => !k.active)) kb.text(`↔️ ${PROVIDERS[k.provider].label} aktiv machen`, `ai:use:${k.provider}`).row();
  return kb;
}

aiReplies.callbackQuery(/^ai:use:(gemini|groq|openrouter|openai)$/, async (ctx) => {
  const cid = ctx.customer!.id;
  const p = ctx.match[1] as Provider;
  const ok = await setActiveProvider(getPool(), cid, p);
  tempModel.delete(cid);
  await ctx.answerCallbackQuery(ok ? `${PROVIDERS[p].label} ist jetzt aktiv` : 'Kein Schlüssel gespeichert');
  await ctx.editMessageText(await kiOverview(cid), { ...html, reply_markup: await kiKb(cid) }).catch(() => {});
});

/** Wer gerade einen Bildtext eintippen will: Beitrag und Kommentar, 10 Minuten gültig */
const awaitingImageText = new Map<number, { mediaId: string; commentId: string; until: number }>();

// Freitext: Bildtext (wenn angefragt) oder KI-Schlüssel
aiReplies.on('message:text', async (ctx, next) => {
  const text = ctx.message.text.trim();
  const cid = ctx.customer!.id;
  const pending = awaitingImageText.get(cid);
  if (pending && pending.until > Date.now() && !text.startsWith('/')) {
    awaitingImageText.delete(cid);
    const accountId = await getOrCreateAccount(getPool(), cid);
    const value = text === '-' ? null : text.slice(0, 600);
    await setImageText(getPool(), accountId, pending.mediaId, value);
    return ctx.reply(value ? '✅ Bildtext gespeichert. Gilt für alle Kommentare unter diesem Beitrag.' : '🗑 Bildtext entfernt.', {
      reply_markup: new InlineKeyboard().text('🔄 Neue Vorschläge', `ai:re:${pending.commentId}`),
    });
  }
  const provider = detectProvider(text);
  if (!provider) return next();
  await ctx.deleteMessage().catch(() => {});
  if (!(await aiUnlocked(ctx.customer!.id, ctx.from.id))) return ctx.reply(texts.aiLocked, { ...html, reply_markup: unlockKb('instagram_api') });
  const wait = await ctx.reply(`🔐 Schlüssel erhalten und aus dem Chat gelöscht. Ich prüfe ihn bei ${PROVIDERS[provider].label} …`);
  const r = await saveAiKey(getPool(), cid, text, config.tokenKey);
  if (!r.ok) {
    await ctx.api.editMessageText(ctx.chat.id, wait.message_id, `❌ ${esc(r.message)}\n\nAnleitung: /ki`, html);
    return;
  }
  tempModel.delete(cid);
  await ctx.api.editMessageText(
    ctx.chat.id, wait.message_id,
    `✅ Verbunden mit <b>${r.label}</b> · Modell <code>${esc(r.model)}</code> (jetzt aktiv)\n` +
      (r.free ? 'Kostenlos im Rahmen der Tageslimits des Anbieters.\n' : '⚠️ Bei diesem Anbieter fallen Kosten an.\n') +
      (r.others.length ? `\nAuch gespeichert: ${r.others.join(', ')}. Ist ${r.label} überlastet, springt er ein. Umschalten: /ki\n` : '') +
      '\nJetzt ausprobieren: /antworten\nAlle Schlüssel und Einstellungen: /ki',
    html,
  );
});

// ---------- Vorschläge ----------

aiReplies.command(['antworten', 'replies'], async (ctx, next) => {
  // Ohne KI-Freischaltung: /replies wie bisher als Liste der unbeantworteten Kommentare
  if (!(await aiUnlocked(ctx.customer!.id, ctx.from!.id))) {
    if (ctx.message?.text?.startsWith('/replies')) return next();
    return ctx.reply(texts.aiLocked, { ...html, reply_markup: unlockKb('instagram_api') });
  }
  const cid = ctx.customer!.id;
  if (!(await getAiConfig(getPool(), cid, config.tokenKey))) return ctx.reply(texts.aiGuide, html);
  if (running.has(cid)) return ctx.reply('⏳ Läuft schon, einen Moment …');
  running.add(cid);
  try {
    const accountId = await getOrCreateAccount(getPool(), cid);
    const sync = await ensureSynced(accountId);
    if (!sync.ok) return ctx.reply(sync.message, html);
    // /antworten alt: älteste zuerst
    const old = wantsOldest(ctx.match);
    const all = await unansweredComments(getPool(), accountId, 1000, old ? 'old' : 'new');
    if (!all.length) return ctx.reply('✅ Keine unbeantworteten Kommentare - nichts zu tun.');
    const page = all.slice(0, PER_RUN);
    await ctx.reply(
      all.length === 1
        ? '🤖 1 unbeantworteter Kommentar. Ich erstelle Vorschläge …'
        : `🤖 ${all.length} unbeantwortete Kommentare. Ich erstelle Vorschläge für die ${page.length} ${old ? 'ältesten' : 'neuesten'} …` +
          (old ? '' : '\nÄlteste zuerst: /antworten alt'),
    );
    const day = nowIn(ctx.customer!.timezone).day;
    for (const c of page) {
      try {
        const { list, cached, via } = await suggestFor(cid, accountId, c, day);
        await ctx.reply(suggestionMessage(c, list, cached, via), { ...html, reply_markup: suggestionKb(c) });
      } catch (err) {
        await ctx.reply(`⚠️ @${esc(c.username)}: ${esc((err as Error).message)}`, html);
        if (err instanceof AiError && (err.rateLimited || err.badKey)) break;
      }
    }
    if (all.length > page.length) {
      await ctx.reply(
        `Noch ${all.length - page.length} weitere offen. Nach dem Antworten auf Instagram einfach nochmal /antworten${old ? ' alt' : ''}.\n` +
          'Nicht antworten wollen? In /unbeantwortet blendet 🙈 die ganze Person aus und ✓ nur diesen Kommentar.',
      );
    }
  } finally {
    running.delete(cid);
  }
});

// ---------- Buttons an den Vorschlägen ----------

aiReplies.callbackQuery(/^ai:img:(\d{1,25}):([0-9_]{1,30})$/, async (ctx) => {
  if (!(await aiUnlocked(ctx.customer!.id, ctx.from.id))) return ctx.answerCallbackQuery();
  awaitingImageText.set(ctx.customer!.id, { mediaId: ctx.match[1]!, commentId: ctx.match[2]!, until: Date.now() + 10 * 60_000 });
  await ctx.answerCallbackQuery();
  await ctx.reply(
    '🖼 Schick mir jetzt den <b>Text auf dem Bild</b> (Spruch) dieses Beitrags als Nachricht.\n' +
      'Er wird für alle Kommentare unter dem Beitrag verwendet. Löschen: einfach <code>-</code> schicken.',
    html,
  );
});

aiReplies.callbackQuery(/^ai:re:([0-9_]{1,30})$/, async (ctx) => {
  const cid = ctx.customer!.id;
  if (!(await aiUnlocked(cid, ctx.from.id))) return ctx.answerCallbackQuery();
  if (running.has(cid)) return ctx.answerCallbackQuery({ text: '⏳ Läuft schon …' });
  const accountId = await getOrCreateAccount(getPool(), cid);
  const c = await openComment(accountId, ctx.match[1]!);
  if (!c) return ctx.answerCallbackQuery({ text: 'Kommentar ist schon beantwortet oder ausgeblendet.', show_alert: true });
  await ctx.answerCallbackQuery({ text: '🔄 Erzeuge neue Vorschläge …' });
  running.add(cid);
  try {
    const { list, via } = await suggestFor(cid, accountId, c, nowIn(ctx.customer!.timezone).day, true);
    await ctx.reply(suggestionMessage(c, list, false, via), { ...html, reply_markup: suggestionKb(c) });
  } catch (err) {
    await ctx.reply(`⚠️ ${esc((err as Error).message)}`, html);
  } finally {
    running.delete(cid);
  }
});
