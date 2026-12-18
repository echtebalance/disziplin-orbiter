// Admin-Befehle: Einladungen erzeugen, Nutzer ansehen, Funktionen freischalten oder sperren.
import { Composer, InlineKeyboard } from 'grammy';
import { getPool } from '@echte-balance/db';
import {
  createInvite,
  listOpenInvites,
  listCustomers,
  findCustomer,
  grantModule,
  revokeModule,
  openRequests,
  markMessageDone,
  visitorOverview,
  type Module,
} from '@echte-balance/core/customers';
import { decideSignup, listSignups } from '@echte-balance/core/signups';
import { addNews, cleanNews } from '@echte-balance/website/site';
import { addBroadcast, BROADCAST_MAX } from '@echte-balance/website/mail';
import { config } from './config.ts';
import { esc, type BotContext } from './context.ts';
import { setUserCommands } from './commands.ts';

export const admin = new Composer<BotContext>();
const only = admin.filter((ctx) => ctx.from?.id === config.adminId);

// Kurze Namen für die Eingabe im Chat
const MODULE_ALIASES: Record<string, Module> = {
  insta: 'instagram_api',
  instagram: 'instagram_api',
  instagram_api: 'instagram_api',
  plaene: 'training_plans',
  pläne: 'training_plans',
  training_plans: 'training_plans',
  ki: 'ai_replies',
  ai: 'ai_replies',
  ai_replies: 'ai_replies',
};
const MODULE_LABEL: Record<Module, string> = {
  instagram_api: 'Instagram (Meta-API)',
  training_plans: 'Trainingspläne',
  ai_replies: 'KI-Antwortvorschläge',
};
const fmtDate = (d: Date | null) => (d ? new Date(d).toLocaleDateString('de-AT') : 'unbefristet');

only.command('einladung', async (ctx) => {
  const invite = await createInvite(getPool(), { note: ctx.match.trim() || undefined });
  const link = `https://t.me/${ctx.me.username}?start=${invite.code}`;
  await ctx.reply(
    `🎟 Neue Einladung${invite.note ? ` für <b>${esc(invite.note)}</b>` : ''}\n\n` +
      `Code: <code>${invite.code}</code>\n` +
      `Link: ${link}\n\n` +
      `Einlösbar bis ${fmtDate(invite.expires_at)}, nur einmal.`,
    { parse_mode: 'HTML', link_preview_options: { is_disabled: true } },
  );
});

only.command('einladungen', async (ctx) => {
  const invites = await listOpenInvites(getPool());
  if (!invites.length) return ctx.reply('Keine offenen Einladungen.');
  const lines = invites.map(
    (i) => `<code>${i.code}</code> · bis ${fmtDate(i.expires_at)}${i.note ? ` · ${esc(i.note)}` : ''}`,
  );
  await ctx.reply(`🎟 Offene Einladungen: ${invites.length}\n\n${lines.join('\n')}`, { parse_mode: 'HTML' });
});

only.command('nutzer', async (ctx) => {
  const customers = await listCustomers(getPool());
  const lines = customers.map((c) => {
    const who = [c.display_name, c.telegram_username && '@' + c.telegram_username].filter(Boolean).join(' ');
    const mods = c.modules.map((m) => MODULE_LABEL[m as Module] ?? m).join(', ');
    return `<b>#${c.id}</b> ${esc(who)}${mods ? `\n    ✅ ${esc(mods)}` : ''}`;
  });
  await ctx.reply(`👥 Nutzer: ${customers.length}\n\n${lines.join('\n')}`, { parse_mode: 'HTML' });
});

// /besucher - wer den Bot geöffnet hat, wer angefragt hat, wer welchen Code eingelöst hat, wer zuletzt aktiv war
const when = (d: Date | null) =>
  d ? new Date(d).toLocaleString('de-AT', { timeZone: 'Europe/Vienna', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-';
const person = (name: string | null, username: string | null) =>
  esc([name, username && '@' + username].filter(Boolean).join(' ') || 'ohne Namen');
const REQ_ICON: Record<string, string> = { open: '⏳', approved: '✅', declined: '❌' };

only.command('besucher', async (ctx) => {
  const o = await visitorOverview(getPool(), config.adminId);
  const r = o.totals.requests;
  const parts = [
    `👀 <b>Besucher</b>\n` +
      `Nur geschaut: ${o.totals.lookers} · Anfragen: ${(r.open ?? 0) + (r.approved ?? 0) + (r.declined ?? 0)} ` +
      `(⏳ ${r.open ?? 0} ✅ ${r.approved ?? 0} ❌ ${r.declined ?? 0})\n` +
      `Codes eingelöst: ${o.totals.redeemed} · Nutzer: ${o.totals.customers} · 📘 Anleitung angefordert: ${o.totals.guide}\n` +
      `<i>Erfasst seit Einführung von /besucher. Ob jemand die Anleitung wirklich liest, kann Telegram nicht melden.</i>`,
    `👀 <b>Nur geschaut</b> (ohne Konto, ohne Anfrage)\n` +
      (o.lookers.length
        ? o.lookers
            .map((v) =>
              `• ${person(v.name, v.username)} · zuletzt ${when(v.lastSeenAt)}` +
              (v.visits > 1 ? ` · ${v.visits}× da` : '') +
              (v.guideCount ? ' · 📘' : '') +
              (v.startCode ? ` · Code <code>${esc(v.startCode)}</code>` : ''),
            )
            .join('\n')
        : 'Noch niemand.'),
    `🙋 <b>Zugangsanfragen</b>\n` +
      (o.requests.length
        ? o.requests.map((q) => `• ${REQ_ICON[q.status] ?? ''} ${person(q.name, q.username)} · ${when(q.createdAt)}${q.guideCount ? ' · 📘' : ''}`).join('\n')
        : 'Keine.'),
    `🎟 <b>Eingelöste Codes</b>\n` +
      (o.redeemed.length
        ? o.redeemed.map((i) => `• <code>${esc(i.code)}</code>${i.note ? ` (${esc(i.note)})` : ''} → ${esc(i.who)} · ${when(i.redeemedAt)}`).join('\n')
        : 'Noch keiner.'),
    `👥 <b>Nutzer, zuletzt aktiv</b>\n` +
      (o.customers.length
        ? o.customers.map((c) => `• #${c.id} ${esc(c.who.trim() || 'ohne Namen')} · ${c.lastSeenAt ? when(c.lastSeenAt) : 'noch nicht erfasst'}${c.guideCount ? ' · 📘' : ''}`).join('\n')
        : 'Keine.'),
  ];
  // Telegram erlaubt 4096 Zeichen pro Nachricht: Abschnitte zusammenfassen, solange sie passen
  let msg = '';
  for (const p of parts) {
    if (msg && msg.length + p.length + 2 > 4000) {
      await ctx.reply(msg, { parse_mode: 'HTML' });
      msg = '';
    }
    msg += (msg ? '\n\n' : '') + p;
  }
  if (msg) await ctx.reply(msg, { parse_mode: 'HTML' });
});

async function parseTarget(ctx: BotContext, usage: string) {
  const [ref, mod, daysArg] = String(ctx.match ?? '').trim().split(/\s+/);
  const module = MODULE_ALIASES[(mod ?? '').toLowerCase()];
  if (!ref || !module) {
    await ctx.reply(usage);
    return null;
  }
  const customer = await findCustomer(getPool(), ref.startsWith('#') ? ref.slice(1) : ref);
  if (!customer) {
    await ctx.reply(`Nutzer ${ref} nicht gefunden. /nutzer zeigt alle.`);
    return null;
  }
  return { customer, module, daysArg };
}

only.command('freischalten', async (ctx) => {
  const t = await parseTarget(ctx, 'Nutzung: /freischalten <@name|Nr> <insta|plaene|ki> [Tage]\nOhne Tage = unbefristet.');
  if (!t) return;
  const days = t.daysArg && /^\d+$/.test(t.daysArg) ? Number(t.daysArg) : null;
  const until = await grantModule(getPool(), t.customer.id, t.module, days);
  const name = t.customer.display_name ?? `#${t.customer.id}`;
  await ctx.reply(`✅ ${MODULE_LABEL[t.module]} für ${name} freigeschaltet (${fmtDate(until)}).`);
  await setUserCommands(ctx.api, t.customer.id, t.customer.telegram_user_id).catch(() => {}); // Menü erweitern
  await ctx.api
    .sendMessage(t.customer.telegram_user_id, `🎉 Für dich freigeschaltet: ${MODULE_LABEL[t.module]}\nDie neuen Befehle findest du im Menü und unter /hilfe.`)
    .catch(() => {});
});

only.command('sperren', async (ctx) => {
  const t = await parseTarget(ctx, 'Nutzung: /sperren <@name|Nr> <insta|plaene|ki>');
  if (!t) return;
  const n = await revokeModule(getPool(), t.customer.id, t.module);
  await setUserCommands(ctx.api, t.customer.id, t.customer.telegram_user_id).catch(() => {}); // Menü verkleinern
  await ctx.reply(n ? `🔒 ${MODULE_LABEL[t.module]} gesperrt.` : 'War nicht freigeschaltet.');
});

// ---------- /anfragen: alle offenen Anfragen auf einen Blick ----------

const SHOW_MAX = 10; // pro Art höchstens so viele Einzelnachrichten
const ago = (d: Date) => {
  const h = Math.floor((Date.now() - new Date(d).getTime()) / 3_600_000);
  return h < 1 ? 'gerade eben' : h < 24 ? `vor ${h} h` : `vor ${Math.floor(h / 24)} T`;
};

only.command('anfragen', async (ctx) => {
  const r = await openRequests(getPool());
  const signups = await listSignups(getPool(), true);
  const total = r.access.length + r.unlock.length + r.messages.length + signups.length;
  if (!total) return ctx.reply('✅ Keine offenen Anfragen.');
  await ctx.reply(
    `📬 <b>Offene Anfragen: ${total}</b>\n` +
      `🙋 Zugang: ${r.access.length} · 🔓 Freischaltung: ${r.unlock.length} · 📧 E-Mail: ${signups.length} · 📩 Nachrichten: ${r.messages.length}` +
      (Math.max(r.access.length, r.unlock.length, r.messages.length, signups.length) > SHOW_MAX ? `\n<i>Je Art die ${SHOW_MAX} ältesten. Nach dem Bearbeiten wieder /anfragen.</i>` : ''),
    { parse_mode: 'HTML' },
  );
  const opts = (kb: InlineKeyboard) => ({ parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true }, reply_markup: kb });
  for (const a of r.access.slice(0, SHOW_MAX)) {
    const name = esc(a.name ?? 'ohne Namen') + (a.username ? ` @${esc(a.username)}` : '');
    await ctx.reply(
      `🙋 <b>Zugang</b> · ${name} · ${ago(a.createdAt)}` + (a.message ? `\n\n${esc(a.message.slice(0, 600))}` : ''),
      opts(new InlineKeyboard().text('✅ Freischalten', `acc:ok:${a.telegramUserId}`).text('❌ Ablehnen', `acc:no:${a.telegramUserId}`)),
    );
  }
  for (const x of signups.slice(0, SHOW_MAX)) {
    await ctx.reply(
      `📧 <b>E-Mail eingetragen</b> · ${esc(x.nick ?? x.email)} · ${ago(new Date(x.createdAt))}\n` +
        `${x.customerId ? 'Hat ein Bot-Konto: wird sofort freigeschaltet.' : 'Noch kein Bot-Konto: bekommt eine Einladung.'}` +
        (x.wish ? `\n\n${esc(x.wish)}` : ''),
      opts(new InlineKeyboard().text('✅ Extras gratis freischalten', `sig:ok:${x.id}`).text('❌ Nein', `sig:no:${x.id}`)),
    );
  }
  for (const u of r.unlock.slice(0, SHOW_MAX)) {
    await ctx.reply(
      `🔓 <b>${esc(MODULE_LABEL[u.module])}</b> · ${esc(u.who)} · ${ago(u.createdAt)}`,
      opts(new InlineKeyboard().text('✅ Freischalten', `unl:ok:${u.customerId}:${u.module}`).text('❌ Ablehnen', `unl:no:${u.customerId}:${u.module}`)),
    );
  }
  for (const m of r.messages.slice(0, SHOW_MAX)) {
    const ref = m.username ? '@' + m.username : '#' + m.customerId;
    await ctx.reply(
      `📩 <b>Nachricht</b> · ${esc(m.who)} · ${ago(m.createdAt)}\n\n${esc(m.text.slice(0, 1200))}\n\n` +
        `<i>Plan geben: /plan geben ${esc(ref)} Planname</i>` + (m.username ? `\n<i>Antworten: t.me/${esc(m.username)}</i>` : ''),
      opts(messageDoneKb(m.id)),
    );
  }
});

/** Button "Erledigt" für eine /anfrage-Nachricht */
export const messageDoneKb = (id: number) => new InlineKeyboard().text('✅ Erledigt', `msg:done:${id}`);

only.callbackQuery(/^msg:done:(\d{1,15})$/, async (ctx) => {
  const ok = await markMessageDone(getPool(), Number(ctx.match[1]));
  await ctx.answerCallbackQuery({ text: ok ? '✅ Erledigt' : 'War schon erledigt.' });
  await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [[{ text: '✅ Erledigt', callback_data: 'msg:x' }]] } }).catch(() => {});
});
only.callbackQuery('msg:x', (ctx) => ctx.answerCallbackQuery());

// ---------- E-Mail-Anmeldung von der Webseite: Extras gratis freischalten ----------
only.callbackQuery(/^sig:(ok|no):(\d{1,15})$/, async (ctx) => {
  const approve = ctx.match[1] === 'ok';
  const r = await decideSignup(getPool(), Number(ctx.match[2]), approve);
  if (!r.ok) return ctx.answerCallbackQuery({ text: r.reason === 'decided' ? 'Schon entschieden.' : 'Gibt es nicht mehr.', show_alert: true });
  const who = r.nick ?? r.email;
  await ctx.answerCallbackQuery({ text: approve ? '✅ Freigeschaltet' : '❌ Abgelehnt' });
  await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [[{ text: approve ? `✅ ${who}: Extras gratis` : `❌ ${who} abgelehnt`, callback_data: 'msg:x' }]] } }).catch(() => {});
  if (!approve) return;
  const link = r.inviteCode ? `https://t.me/${ctx.me.username}?start=${r.inviteCode}` : null;
  if (r.granted === 'customer' && r.telegramUserId) {
    const { rows } = await getPool().query('SELECT id FROM core.customers WHERE telegram_user_id = $1 AND deleted_at IS NULL', [r.telegramUserId]);
    if (rows[0]) await setUserCommands(ctx.api, Number(rows[0].id), r.telegramUserId).catch(() => {});
    await ctx.api.sendMessage(r.telegramUserId, '🎉 <b>Danke fürs Eintragen!</b>\nFür dich gratis freigeschaltet: Instagram-Tracker mit KI-Antworten.\nDie neuen Befehle findest du im Menü und unter /hilfe.\nIm Chat bekommst du mit /shop auch einen Trainingsplan und deinen eigenen Gruß gratis.', { parse_mode: 'HTML' }).catch(() => {});
  } else if (link && r.telegramUserId) {
    await ctx.api.sendMessage(r.telegramUserId, '🎉 <b>Danke fürs Eintragen!</b>\nDu bekommst die Extras gratis. Tippe auf den Button, um loszulegen.\nIm Chat bekommst du mit /shop auch einen Trainingsplan und deinen eigenen Gruß gratis.', {
      parse_mode: 'HTML', reply_markup: new InlineKeyboard().url('🚀 Jetzt starten', link),
    }).catch(() => {});
  } else if (link) {
    await ctx.reply(`Die Einladung steht bei ${esc(who)} auf der Webseite unter Mein Bot.\nLink: ${link}`, { link_preview_options: { is_disabled: true } });
  }
});

// ---------- /rundschreiben: an alle (Hinweise im Postfach, Chat, Bot) ----------
only.command('rundschreiben', async (ctx) => {
  const text = String(ctx.match ?? '').trim();
  if (!text) return ctx.reply(`So geht es: /rundschreiben Text an alle (höchstens ${BROADCAST_MAX} Zeichen)\nEs landet unter Hinweise im Postfach, im Chat und hier im Bot bei allen.`);
  const id = await addBroadcast(getPool(), text);
  if (!id) return ctx.reply(`Zu lang oder leer (höchstens ${BROADCAST_MAX} Zeichen).`);
  await ctx.reply('📢 Rundschreiben gespeichert. Es steht sofort unter Hinweise; Chat und Bot bekommen es in der nächsten Minute.');
});

// ---------- /news: Zeile in die News der Webseite ----------
only.command('news', async (ctx) => {
  const text = cleanNews(ctx.match);
  if (!text) return ctx.reply('So geht es: /news Neue Funktion im Chat\nDie Zeile steht dann sofort bei den News auf der Webseite.');
  await addNews(getPool(), text);
  await ctx.reply(`📰 Eingetragen: ${text}`);
});
