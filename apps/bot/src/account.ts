// Anmeldung per Einladung, Zugangssperre und Konto-Befehle (/hilfe, /datenschutz, /loeschen, /unterstuetzen).
import { Composer, InlineKeyboard } from 'grammy';
import { getPool, withTransaction } from '@echte-balance/db';
import {
  touchCustomer, ensureCustomer, redeemInvite, createInvite, requestAccess, getAccessRequest, decideAccess, saveMessage, messageBlocked,
  recordVisit, recordGuide, activeModules, unlockStates, audit, requestSiteAccess, decideSiteAccess, hasCustomer,
} from '@echte-balance/core/customers';
import { config, linkFor, siteInMaintenance } from './config.ts';
import { createAccessCode, showCode } from '@echte-balance/website/access-codes';
import { bannedText, deleteAccount } from '@echte-balance/website/account';
import { texts } from './texts.ts';
import { identity, esc, type BotContext } from './context.ts';
import { setUserCommands } from './commands.ts';
import { messageDoneKb } from './admin.ts';
import { confirmLogin, createConfirmedLogin, createLoginCode, endEverywhere, loginCallback, loginPending, LOGIN_CALLBACK, parseStartPayload, rejectLogin, showLoginCode, CODE_MINUTES, type LoginFrom } from '@echte-balance/website/auth';

export const account = new Composer<BotContext>();

const LOGIN_EXPIRED = '⏳ Dieser Anmelde-Link ist abgelaufen oder schon benutzt. Tippe im Browser nochmal auf „Mit Telegram anmelden“.';

const isAdmin = (ctx: BotContext) => ctx.from?.id === config.adminId;

/** Seite zum Bot (aus der Chat-Adresse), leer ohne Chat */
export const siteUrl = (() => {
  try { return config.chatUrl ? new URL(config.chatUrl).origin : ''; } catch { return ''; }
})();

/** zuletzt gesetztes Menü je Telegram-ID (Freischaltungen als Text) */
const menuKey = new Map<number, string>();

// 1. Wer schreibt? Registrierte Kunden werden geladen (und Name/Username aktualisiert).
account.use(async (ctx, next) => {
  if (!ctx.from || ctx.from.is_bot) return;
  if (ctx.chat && ctx.chat.type !== 'private') return; // nur Einzelchats
  ctx.customer = isAdmin(ctx)
    ? await ensureCustomer(getPool(), identity(ctx))
    : ((await touchCustomer(getPool(), identity(ctx))) ?? undefined);
  // Menü passend zu den Freischaltungen halten: wer auf der Webseite oder im Chat freigeschaltet wurde,
  // bekommt sein Menü beim nächsten Tippen im Bot (eine kleine Abfrage pro Nachricht).
  if (ctx.customer) {
    const key = (await activeModules(getPool(), ctx.customer.id).catch(() => null))?.sort().join(',');
    if (key !== undefined && menuKey.get(ctx.from.id) !== key) {
      menuKey.set(ctx.from.id, key);
      await setUserCommands(ctx.api, ctx.customer.id, ctx.from.id).catch(() => {});
    }
  }
  // Für /besucher: wer den Bot benutzt (auch ohne Konto). Fehler hier dürfen den Bot nicht stören.
  if (!isAdmin(ctx)) {
    const start = ctx.message?.text?.match(/^\/start(?:@\w+)?\s+(\S+)/)?.[1] ?? null;
    await recordVisit(getPool(), identity(ctx), start).catch((err) => console.error('Besuch speichern:', (err as Error).message));
  }
  await next();
});

// 2. /start mit oder ohne Code. Funktioniert auch über den Link t.me/<bot>?start=CODE
/** Buttons unter der Willkommensnachricht: Schnellstart je Bereich, alle Befehle, Spenden */
function welcomeKb(userId?: number) {
  const kb = new InlineKeyboard()
    .text('🏋️ Training', 'wl:training').text('🚀 Planer', 'wl:planner').row()
    .text('📸 Instagram', 'wl:instagram').text('🧠 Statistik', 'wl:stats').row();
  if (siteUrl) kb.url('🌐 Homepage', siteUrl);
  kb.text('📖 Alle Befehle', 'wl:help').row();
  if (config.chatUrl) kb.webApp('💬 Chat betreten', linkFor(config.chatUrl, userId)).row();
  if (config.donationUrl) kb.url('💜 Unterstützen', config.donationUrl);
  return kb;
}

account.command('start', async (ctx) => {
  // Chat-Anmeldung im Browser: t.me/<bot>?start=chat_<code>. Geht für alle, auch ohne Einladung.
  const payload = String(ctx.match ?? '').trim();
  const login = parseStartPayload(payload); // chat_<code>, mit Herkunft chati_/chata_/chatb_<code>
  if (login) {
    // Nicht sofort bestätigen: Wer einen fremden Anmelde-Link zugeschickt bekommt und nur auf Start tippt,
    // würde sonst den Browser einer anderen Person mit dem eigenen Konto anmelden. Darum erst nachfragen.
    const { token, from } = login;
    if (!token || !(await loginPending(getPool(), token))) return ctx.reply(LOGIN_EXPIRED);
    const kb = new InlineKeyboard().text('✅ Ja, das bin ich', loginCallback('ok', token, from)).row().text('❌ Nein, abbrechen', loginCallback('no', token, from));
    return ctx.reply(
      '🔐 <b>Im Browser anmelden?</b>\n' +
        'Ein Browser möchte sich mit deinem Telegram-Konto bei echte BΛLΛNCΣ anmelden. Er bekommt Zugriff auf deinen Chat, dein Bot-Konto, Pläne und Instagram-Daten.\n\n' +
        '⚠️ Tippe nur auf „Ja“, wenn <b>du selbst</b> gerade im Browser auf „Mit Telegram anmelden“ getippt hast. ' +
        'Hat dir jemand diesen Link geschickt, tippe auf „Nein“.' +
        (isAdmin(ctx) ? '\n\n🛠 Achtung: Das ist dein Admin-Konto.' : ''),
      { parse_mode: 'HTML', reply_markup: kb },
    );
  }
  const name = esc(ctx.from!.first_name);
  // Vom Wartungsschild: „In Telegram anfragen“ (t.me/<bot>?start=zugang)
  if (payload === 'zugang') return askSiteAccess(ctx);
  if (ctx.customer) {
    return ctx.reply(texts.welcome(name) + '\n\n' + (await featuresLine(ctx.customer.id, isAdmin(ctx))), {
      parse_mode: 'HTML', reply_markup: welcomeKb(ctx.from?.id), link_preview_options: { is_disabled: true },
    });
  }

  const code = ctx.match.trim();
  if (!code) return ctx.reply(texts.noInvite, { parse_mode: 'HTML', reply_markup: requestKb });

  const result = await withTransaction((c) => redeemInvite(c, code, identity(ctx)));
  if (!result.ok) return ctx.reply(texts.inviteErrors[result.reason]);

  ctx.customer = result.customer;
  await setUserCommands(ctx.api, result.customer.id, ctx.from!.id).catch(() => {}); // Menü passend zur Einladung
  await ctx.reply(texts.welcome(name), { parse_mode: 'HTML', reply_markup: welcomeKb(ctx.from?.id) });
  await ctx.api
    .sendMessage(config.adminId, `🆕 Neuer Nutzer: ${esc(name)} ${ctx.from!.username ? '@' + ctx.from!.username : ''}`)
    .catch(() => {});
});

// 3. Zugang anfragen (für Leute ohne Einladung): Button oder /anfrage Text → Admin entscheidet per Button.
const requestKb = new InlineKeyboard().text('✨ Konto aktivieren', 'acc:act').row();
if (siteUrl) requestKb.url('🌐 Homepage ansehen', siteUrl);
if (config.chatUrl) requestKb.row().webApp('💬 Chat betreten', config.chatUrl);

async function handleAccessRequest(ctx: BotContext, message: string | null) {
  const from = ctx.from!;
  const result = await requestAccess(getPool(), identity(ctx), message ? message.slice(0, 1000) : null);
  if (result === 'declined') return ctx.reply('Deine Anfrage wurde leider abgelehnt. Du kannst es in ein paar Wochen nochmal versuchen.');
  if (result === 'too_soon') return ctx.reply('⏳ Deine Anfrage liegt schon vor. Du bekommst Bescheid, sobald sie bearbeitet ist.');
  if (result === 'updated') {
    await ctx.api.sendMessage(config.adminId, `📝 Nachtrag zur Zugangsanfrage von ${esc(from.first_name)}:\n\n${esc(message!)}`, { parse_mode: 'HTML' }).catch(() => {});
    return ctx.reply('📝 Danke, deine Nachricht ist bei der Anfrage gespeichert.');
  }
  const who = `${esc([from.first_name, from.last_name].filter(Boolean).join(' '))}${from.username ? ` @${esc(from.username)}` : ' (ohne Benutzernamen)'}`;
  await ctx.api.sendMessage(
    config.adminId,
    `🙋 <b>Zugangsanfrage</b> von ${who}` + (message ? `:\n\n${esc(message)}` : '') +
      (from.username ? `\n\n<i>Profil: t.me/${esc(from.username)}</i>` : ''),
    {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: new InlineKeyboard().text('✅ Freischalten', `acc:ok:${from.id}`).text('❌ Ablehnen', `acc:no:${from.id}`),
    },
  );
  await ctx.reply(
    '🙋 Deine Anfrage ist angekommen! Du bekommst hier Bescheid, sobald du freigeschaltet bist.' +
      (message ? '' : '\n\nMagst du kurz sagen, wer du bist oder wie du auf echte BΛLΛNCΣ gekommen bist? Schreib einfach /anfrage und deinen Text.'),
  );
}

/** Eine Zeile: was hast du, was ist gesperrt oder angefragt (für /start, /hilfe) */
export async function featuresLine(customerId: number, admin: boolean): Promise<string> {
  const u = (await unlockStates(getPool(), customerId).catch(() => []))[0];
  const tracker = admin || u?.on ? '✅' : u?.pendingSince ? '⏳' : '🔒';
  return `🔓 <b>Deine Funktionen:</b> ✅ Habits, Kalender, Training, Statistik, Export · ${tracker} Instagram-Tracker mit KI` +
    (tracker === '🔒' ? ' (anfragen: /freischaltung)' : tracker === '⏳' ? ' (angefragt)' : '') +
    (siteUrl ? `\n🌐 Alles auch auf der Seite: ${siteUrl}/kalender` : '');
}

/** Nach „Ja“: wie es zurückgeht, je nach Herkunft (docs/SYSTEM_ENTWURF.md, Etappe 2) */
function loginDoneText(from: LoginFrom | null): string {
  if (from === 'i') return '✅ <b>Du bist angemeldet.</b>\nWechsle zurück in die App, in der du die Seite geöffnet hast (z. B. oben links „◀ Instagram“). Die Seite geht dort von selbst weiter.';
  if (from === 'a') return '✅ <b>Du bist angemeldet.</b>\nÖffne wieder die App echte BΛLΛNCΣ, dort geht es von selbst weiter.';
  return '✅ <b>Du bist im Browser angemeldet.</b>\nGeh zurück in deinen Browser, es geht dort von selbst weiter.';
}

/** Text zum Code zum Abtippen (docs/SYSTEM_ENTWURF.md, Weg B), mit Warnung gegen Betrug */
function codeHint(code: string, fallback: boolean): string {
  return (fallback ? 'Geht es dort nicht weiter? Tippe auf der Seite auf „Code aus Telegram“ und gib ein:\n' : '🔢 <b>Dein Anmelde-Code</b>\nTippe auf der Seite unter Anmelden auf „Code aus Telegram“ und gib ein:\n') +
    `<code>${showLoginCode(code)}</code>  (${CODE_MINUTES} Minuten gültig, nur einmal)\n\n` +
    '⚠️ Gib diesen Code niemandem. Wir fragen nie danach.';
}

// Code zum Abtippen jederzeit: geht in jedem Browser und in der App vom Homebildschirm
account.command('code', async (ctx) => {
  const code = await createLoginCode(getPool(), { id: ctx.from!.id, username: ctx.from!.username }).catch(() => null);
  if (!code) return ctx.reply('Anmelde-Codes gibt es nur mit der Webseite.');
  return ctx.reply(codeHint(code, false), { parse_mode: 'HTML' });
});

// Nach dem Einlösen eines Codes schickt der Chat-Server eine Meldung mit diesem Knopf
account.callbackQuery('ses:end', async (ctx) => {
  const done = await endEverywhere(getPool(), ctx.from.id).catch(() => null);
  if (!done) return ctx.answerCallbackQuery({ text: 'Hat nicht geklappt. Bitte nochmal tippen.', show_alert: true });
  const { passwordReset } = done;
  await ctx.answerCallbackQuery({ text: '✅ Alle Geräte abgemeldet' });
  await ctx.editMessageText(
    '🚪 <b>Alle Geräte sind abgemeldet.</b>\nMelde dich auf deinen eigenen Geräten neu mit Telegram an. Mitteilungen dort bitte neu einschalten.' +
      (passwordReset ? '\n\n🔑 Dein Passwort für den Chatnamen ist gelöscht. Ein neues setzt du nach der Anmeldung im Konto.' : ''),
    { parse_mode: 'HTML' },
  ).catch(() => {});
});

// Rückfrage zur Browser-Anmeldung (aus /start chat_<code>): erst hier wird der Code bestätigt.
// Alte Knöpfe lg:ok:<code> gehen weiter, neue tragen die Herkunft mit (lg:ok:i:<code>).
account.callbackQuery(LOGIN_CALLBACK, async (ctx) => {
  const [, choice, fromRaw, token] = ctx.match;
  const from = (fromRaw || null) as LoginFrom | null;
  await ctx.answerCallbackQuery();
  if (choice === 'no') {
    await rejectLogin(getPool(), token!);
    return ctx.editMessageText('❌ Abgebrochen. Der Browser wurde nicht angemeldet.').catch(() => ctx.reply('❌ Abgebrochen.'));
  }
  const tg = { id: ctx.from.id, username: ctx.from.username };
  const ok = await confirmLogin(getPool(), token!, tg);
  // Dazu gleich ein Code zum Abtippen: falls die Seite nicht von selbst weitergeht (anderer Speicher, App neu gestartet)
  const code = ok ? await createLoginCode(getPool(), tg).catch(() => null) : null;
  const text = ok ? loginDoneText(from) + (code ? '\n\n' + codeHint(code, true) : '') : LOGIN_EXPIRED;
  await ctx.editMessageText(text, { parse_mode: 'HTML' }).catch(() => ctx.reply(text, { parse_mode: 'HTML' }));
});

// Konto ohne Einladung: Telegram ist der Spam-Schutz, der Admin bekommt nur Bescheid.
account.callbackQuery('acc:act', async (ctx) => {
  await ctx.answerCallbackQuery();
  if (ctx.customer) return ctx.reply('Du hast schon ein Konto. 🙂 /hilfe');
  ctx.customer = await ensureCustomer(getPool(), identity(ctx));
  await audit(getPool(), ctx.customer.id, 'customer', 'activated_bot', {});
  await setUserCommands(ctx.api, ctx.customer.id, ctx.from.id).catch(() => {});
  const name = esc(ctx.from.first_name);
  await ctx.reply(texts.welcome(name) + '\n\n' + (await featuresLine(ctx.customer.id, isAdmin(ctx))), { parse_mode: 'HTML', reply_markup: welcomeKb(ctx.from?.id), link_preview_options: { is_disabled: true } });
  await sendGuide(ctx).catch(() => {});
  await ctx.api.sendMessage(config.adminId, `🆕 Neuer Nutzer (selbst aktiviert): ${name} ${ctx.from.username ? '@' + ctx.from.username : ''}`).catch(() => {});
});

account.callbackQuery('acc:req', async (ctx) => {
  await ctx.answerCallbackQuery();
  if (ctx.customer) return ctx.reply('Du bist schon freigeschaltet. 🙂 /hilfe');
  await handleAccessRequest(ctx, null);
});

account.command('anfrage', async (ctx, next) => {
  if (ctx.customer) return next(); // Registrierte: normale Anfrage (weiter unten)
  await handleAccessRequest(ctx, String(ctx.match ?? '').trim() || null);
});

// Admin entscheidet: Freischalten schickt automatisch einen persönlichen Einladungslink
account.callbackQuery(/^acc:(ok|no):(\d{1,15})$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCallbackQuery();
  const tgId = Number(ctx.match[2]);
  const approve = ctx.match[1] === 'ok';
  const req = await getAccessRequest(getPool(), tgId);
  if (!req || !(await decideAccess(getPool(), tgId, approve))) {
    return ctx.answerCallbackQuery({ text: 'Schon entschieden.', show_alert: true });
  }
  const name = req.name ?? (req.username ? '@' + req.username : String(tgId));
  await ctx.answerCallbackQuery({ text: approve ? '✅ Freigeschaltet' : '❌ Abgelehnt' });
  await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [[{ text: approve ? `✅ ${name} freigeschaltet` : `❌ ${name} abgelehnt`, callback_data: 'acc:done' }]] } }).catch(() => {});
  if (!approve) {
    await ctx.api.sendMessage(tgId, 'Danke für dein Interesse an echte BΛLΛNCΣ! Gerade kann ich dich leider nicht freischalten. 💜').catch(() => {});
    return;
  }
  // Wartungsschild an: dazu ein persönlicher Zugangscode für die Webseite
  const site = await sendSiteCode(ctx, tgId, name);
  const invite = await createInvite(getPool(), { note: `Anfrage: ${name}`, expiresInDays: 14, telegramUserId: tgId });
  const link = `https://t.me/${ctx.me.username}?start=${invite.code}`;
  const sent = await ctx.api
    .sendMessage(tgId, `🎉 <b>Du bist freigeschaltet!</b>\nTippe auf den Button, um loszulegen.`, {
      parse_mode: 'HTML',
      reply_markup: new InlineKeyboard().url('🚀 Jetzt starten', link),
    })
    .then(() => true)
    .catch(() => false);
  if (!sent) await ctx.reply(`⚠️ Konnte ${esc(name)} nicht erreichen. Schick den Link selbst: ${link}` + (site ? `\nWebseite: ${site}` : ''), { parse_mode: 'HTML' });
});
account.callbackQuery('acc:done', (ctx) => ctx.answerCallbackQuery());

// ---------- Zugang zur Webseite während der Wartung (docs/ALLES_AUF_ANFRAGE_ENTWURF.md) ----------

/**
 * Reingelassen: Nachricht mit Knopf, der gleich anmeldet (docs/REINKOMMEN_ENTWURF.md). Wer die Seite noch offen hat,
 * kommt dort von selbst rein (die Warte-Seite fragt nach). Der Code ist nur noch für einen anderen Browser.
 * Gibt den Link zurück (null = keine Baustelle).
 */
async function sendSiteCode(ctx: BotContext, tgId: number, name: string): Promise<string | null> {
  const origin = await siteInMaintenance();
  if (!origin) return null;
  const code = showCode(await createAccessCode(getPool(), `Telegram: ${name}`.slice(0, 100), tgId));
  const link = `${origin}/?zugang=${code}`;
  // Der Knopf meldet beim ersten Öffnen (24 Stunden) gleich mit Telegram an (docs/CODE_ANGEMELDET_ENTWURF.md)
  const login = await createConfirmedLogin(getPool(), { id: tgId }).catch(() => null);
  const button = login ? `${link}&anmelden=${login}` : link;
  await ctx.api
    .sendMessage(tgId, `🎟 <b>Du bist reingelassen!</b>
Hast du die Webseite noch offen, geht sie in ein paar Sekunden von selbst auf.
Sonst tipp auf „Jetzt reinkommen“, dann bist du gleich drin und angemeldet.

<i>Für einen anderen Browser: Code <code>${code}</code> (30 Tage gültig)</i>`, {
      parse_mode: 'HTML',
      reply_markup: new InlineKeyboard().url('🌐 Jetzt reinkommen', button),
    })
    .catch(() => {});
  return link;
}

/** Vom Wartungsschild gekommen: ohne Konto die normale Zugangsanfrage, mit Konto eine Anfrage nur für die Webseite */
async function askSiteAccess(ctx: BotContext) {
  if (!(await siteInMaintenance())) {
    return ctx.reply('🌐 Die Webseite ist offen, du brauchst keinen Code.' + (ctx.customer ? '' : ' Für den Bot: /anfrage'));
  }
  if (!ctx.customer) {
    await ctx.reply('👋 Schön, dass du da bist! Ich gebe deine Anfrage weiter. Sobald du freigeschaltet bist, bekommst du hier deinen Zugang für Bot und Webseite.');
    return handleAccessRequest(ctx, null);
  }
  const from = ctx.from!;
  const who = `${esc([from.first_name, from.last_name].filter(Boolean).join(' '))}${from.username ? ` @${esc(from.username)}` : ''}`;
  // Gespeichert, damit die Anfrage auch im Admin-Menü steht (docs/REINKOMMEN_ENTWURF.md)
  const state = await requestSiteAccess(getPool(), identity(ctx));
  if (state === 'approved') {
    await sendSiteCode(ctx, from.id, who);
    return;
  }
  if (state === 'open') return ctx.reply('⏳ Deine Anfrage für die Webseite liegt schon vor. Du bekommst hier Bescheid, sobald sie freigegeben ist.');
  await ctx.api.sendMessage(config.adminId, `🌐 <b>Webseiten-Zugang angefragt</b> von ${who} (hat schon ein Bot-Konto)`, {
    parse_mode: 'HTML',
    reply_markup: new InlineKeyboard().text('🎟 Code schicken', `web:ok:${from.id}`).text('❌ Nein', `web:no:${from.id}`),
  }).catch(() => {});
  await ctx.reply('🙋 Deine Anfrage für die Webseite ist angekommen. Sobald sie freigegeben ist, bekommst du hier Bescheid. Hast du die Webseite offen, geht sie dann von selbst auf.');
}

account.callbackQuery(/^web:(ok|no):(\d{1,15})$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCallbackQuery();
  const tgId = Number(ctx.match[2]);
  const label = ctx.callbackQuery.message?.text?.match(/von (.+?) \(/)?.[1] ?? String(tgId);
  // Knopf gibt es nur für Leute mit Bot-Konto. Inzwischen gelöscht: nicht wieder speichern und nicht anschreiben
  if (!(await hasCustomer(getPool(), tgId))) {
    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [[{ text: 'Konto gibt es nicht mehr', callback_data: 'acc:done' }]] } }).catch(() => {});
    return ctx.answerCallbackQuery({ text: 'Dieses Konto gibt es nicht mehr.', show_alert: true });
  }
  // gespeichert (auch für alte Nachrichten ohne gespeicherte Anfrage); schon im Admin-Menü entschieden = nichts mehr tun
  if (!(await decideSiteAccess(getPool(), tgId, ctx.match[1] === 'ok'))) {
    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [[{ text: `${label}: schon entschieden`, callback_data: 'acc:done' }]] } }).catch(() => {});
    return ctx.answerCallbackQuery({ text: 'Schon entschieden.', show_alert: true });
  }
  if (ctx.match[1] === 'no') {
    await ctx.answerCallbackQuery({ text: '❌ Abgelehnt' });
    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [[{ text: `❌ ${label} abgelehnt`, callback_data: 'acc:done' }]] } }).catch(() => {});
    await ctx.api.sendMessage(tgId, 'Danke für dein Interesse! Die Webseite ist gerade noch zu. Du bekommst Bescheid, sobald sie offen ist. 💜').catch(() => {});
    return;
  }
  const link = await sendSiteCode(ctx, tgId, label);
  await ctx.answerCallbackQuery({ text: link ? '🎟 Code geschickt' : 'Die Wartung ist aus, kein Code nötig.' });
  await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [[{ text: link ? `🎟 ${label}: Code geschickt` : 'Wartung aus', callback_data: 'acc:done' }]] } }).catch(() => {});
});

// Registriert während der Wartung: Admin lässt das Mitglied auf die Webseite (docs/REGISTRIEREN_IN_WARTUNG_ENTWURF.md).
// Der Chat-Server lädt die Liste jede Minute neu.
account.callbackQuery(/^site:ok:(\d{1,12})$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCallbackQuery();
  const { rows } = await getPool().query(
    'UPDATE chat.members SET site_access = true WHERE id = $1 RETURNING nick, telegram_user_id', [Number(ctx.match[1])]);
  const m = rows[0];
  await ctx.answerCallbackQuery({ text: m ? `🎟 ${m.nick} ist drin (in spätestens einer Minute)` : 'Dieses Mitglied gibt es nicht mehr.' });
  await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [[{ text: m ? `🎟 ${m.nick} reingelassen` : 'gelöscht', callback_data: 'acc:done' }]] } }).catch(() => {});
  const site = await siteInMaintenance();
  if (m?.telegram_user_id && site) {
    const login = await createConfirmedLogin(getPool(), { id: Number(m.telegram_user_id) }).catch(() => null);
    await ctx.api.sendMessage(Number(m.telegram_user_id), '🎟 Du bist reingelassen! Hast du die Webseite noch offen, geht sie in ein paar Sekunden von selbst auf. Sonst tipp auf „Jetzt reinkommen“, dann bist du gleich angemeldet.',
      { reply_markup: new InlineKeyboard().url('🌐 Jetzt reinkommen', login ? `${site}/login?anmelden=${login}&next=/` : `${site}/login`) }).catch(() => {});
  }
});

// /anleitung - zeigt auf die Homepage: dort steht mit Bildern, was der Orbiter kann (vorher eine HTML-Datei als Anhang).
// Steht vor der Zugangssperre, damit auch Leute ohne Einladung sie sehen. /besucher zählt weiter mit (📘).
async function sendGuide(ctx: BotContext) {
  if (!isAdmin(ctx)) await recordGuide(getPool(), identity(ctx)).catch(() => {});
  if (!siteUrl) return ctx.reply(texts.help(isAdmin(ctx)), { parse_mode: 'HTML' });
  return ctx.reply(
    `🌐 <b>Alles über den Orbiter, mit Bildern</b>\nAuf ${esc(new URL(siteUrl).host)} siehst du, was dir Habits, Training mit Fortschritt und der Instagram-Tracker bringen. ` +
      'Ein Konto für Orbiter, Chat und Webseite.',
    { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: new InlineKeyboard().url(`🌐 ${new URL(siteUrl).host} öffnen`, siteUrl).row().text('📖 Alle Befehle', 'wl:help') },
  );
}
account.command(['anleitung', 'guide'], sendGuide);
account.callbackQuery('wl:guide', async (ctx) => {
  await ctx.answerCallbackQuery();
  await sendGuide(ctx);
});

// /chat - öffnet den Chat (Mini App). Steht vor der Zugangssperre: Der Chat ist für alle mit Telegram.
account.command('chat', (ctx) => {
  if (!config.chatUrl) return ctx.reply('Der Chat ist noch nicht freigeschaltet. Bald! 💬');
  return ctx.reply('💬 <b>echte BΛLΛNCΣ Chat</b>\nFür alle offen, auch ohne Einladung. Tippe auf den Button:', {
    parse_mode: 'HTML',
    reply_markup: new InlineKeyboard().webApp('💬 Chat betreten', linkFor(config.chatUrl, ctx.from?.id)),
  });
});

// 4. Ab hier nur noch registrierte Nutzer.
account.use(async (ctx, next) => {
  if (!ctx.customer) {
    if (ctx.callbackQuery) return ctx.answerCallbackQuery();
    return ctx.reply(texts.noInvite, { parse_mode: 'HTML', reply_markup: requestKb });
  }
  await next();
});

account.command(['hilfe', 'help'], async (ctx) =>
  ctx.reply((ctx.customer ? (await featuresLine(ctx.customer.id, isAdmin(ctx))) + '\n\n' : '') + texts.help(isAdmin(ctx)), {
    parse_mode: 'HTML', link_preview_options: { is_disabled: true },
  }));

account.callbackQuery(/^wl:(training|planner|instagram|stats|help)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  const key = ctx.match[1] as keyof typeof texts.quickstart | 'help';
  await ctx.reply(key === 'help' ? texts.help(isAdmin(ctx)) : texts.quickstart[key], { parse_mode: 'HTML' });
});

// /anfrage Text - Nachricht an den Betreiber (z. B. Trainingsplan anfragen), höchstens 3 in 24 Stunden (wie auf der Seite)
account.command('anfrage', async (ctx) => {
  const text = String(ctx.match ?? '').trim();
  if (!text) return ctx.reply(texts.requestHelp, { parse_mode: 'HTML' });
  await sendRequest(ctx, text);
});

/** Anfrage an den Betreiber schicken und speichern (für /anfrage und den Plan-Button in /freischaltung). */
export async function sendRequest(ctx: BotContext, text: string) {
  const blocked = await messageBlocked(getPool(), ctx.customer!.id);
  if (blocked) return ctx.reply(blocked);
  const from = ctx.from!;
  const who = `${esc([from.first_name, from.last_name].filter(Boolean).join(' '))}${from.username ? ` @${esc(from.username)}` : ''} (#${ctx.customer!.id})`;
  const ref = from.username ? '@' + from.username : '#' + ctx.customer!.id;
  // speichern, damit /anfragen sie zeigt, bis sie erledigt ist
  const id = await saveMessage(getPool(), ctx.customer!.id, text.slice(0, 1500));
  await ctx.api.sendMessage(
    config.adminId,
    `📩 <b>Anfrage</b> von ${who}:\n\n${esc(text.slice(0, 1500))}\n\n` +
      `<i>Plan geben: /plan geben ${esc(ref)} Planname</i>` +
      (from.username ? `\n<i>Antworten: t.me/${esc(from.username)}</i>` : '') +
      `\n<i>Alle offenen: /anfragen</i>`,
    { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: messageDoneKb(id) },
  );
  await ctx.reply('📩 Danke! Deine Anfrage ist angekommen. Du hörst bald von mir. 💜');
}

account.command('datenschutz',(ctx) => ctx.reply(texts.privacy, { parse_mode: 'HTML' }));

account.command('unterstuetzen', (ctx) => {
  const kb = config.donationUrl ? new InlineKeyboard().url('💜 Jetzt unterstützen', config.donationUrl) : undefined;
  return ctx.reply(texts.donation, { reply_markup: kb });
});

account.command('loeschen', (ctx) =>
  ctx.reply(texts.deleteConfirm, {
    parse_mode: 'HTML',
    reply_markup: new InlineKeyboard().text('🗑 Ja, alles löschen', 'account:delete').text('Abbrechen', 'account:keep'),
  }),
);

account.callbackQuery('account:delete', async (ctx) => {
  await ctx.answerCallbackQuery();
  // dieselbe Löschung wie auf der Webseite; ist die Person gerade im Chat, merkt es der Chat-Server innerhalb einer Minute
  const r = await deleteAccount(getPool(), { customerId: ctx.customer!.id }, { by: 'customer', adminId: config.adminId });
  if (!r.ok && r.reason === 'admin') return ctx.editMessageText('Das Admin-Konto lässt sich nicht löschen.');
  if (!r.ok && r.reason === 'banned') return ctx.editMessageText(bannedText(r.until));
  await ctx.editMessageText(texts.deleted);
});

account.callbackQuery('account:keep', async (ctx) => {
  await ctx.answerCallbackQuery();
  await ctx.editMessageText(texts.deleteCancelled);
});
