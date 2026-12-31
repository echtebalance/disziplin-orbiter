// Bot: 🙈 Person ignorieren, ✓ nur diesen, /snoozed und /unsnooze (apps/bot/src/instagram-api.ts). Telegram ist nachgebaut, es geht
// nichts hinaus. Der Bot nimmt immer getPool(): dessen query läuft hier in einer Transaktion, die zurückgerollt wird.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Bot } from 'grammy';
import { getPool, closePool } from '@echte-balance/db';
import { ensureCustomer, grantModule } from '@echte-balance/core/customers';
import { connectAccount, getApiAccount, syncComments } from '../src/comments.ts';
import { getOrCreateAccount } from '../src/snapshots.ts';
import type { IgComment, MetaClient } from '../src/meta-api.ts';
import type { BotContext } from '../../../apps/bot/src/context.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';
after(closePool);

test('/unbeantwortet: ein 🙈 je Person, ✓ je Kommentar; /snoozed und /unsnooze holen zurück', { skip }, async () => {
  // nur damit config.ts lädt, falls die .env keinen Bot kennt
  process.env.CUSTOMER_BOT_TOKEN ||= '1:test';
  process.env.ADMIN_TELEGRAM_ID ||= '1';
  process.env.TOKEN_ENCRYPTION_KEY ||= randomBytes(32).toString('base64');
  const { instagramApi, unansweredKb } = await import('../../../apps/bot/src/instagram-api.ts');

  const pool = getPool();
  const db = await pool.connect();
  const real = pool.query;
  try {
    await db.query('BEGIN');
    pool.query = db.query.bind(db) as never;
    const user = { id: 999_500_003, is_bot: false, first_name: 'x' };
    const customer = await ensureCustomer(db, { id: user.id, name: 'x' });
    await grantModule(db, customer.id, 'instagram_api', null);
    const acc = await getOrCreateAccount(db, customer.id);
    await connectAccount(db, acc, { userId: '1784', username: 'echte_balance', accountType: 'BUSINESS' }, 'IGAAgeheim', randomBytes(32), 'instagram', null);
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const long = 'a'.repeat(30); // längster Name bei Instagram
    const comments: IgComment[] = [['1', 'anna', 1], ['2', long, 2], ['3', 'anna', 3]].map(([id, username, min]) => (
      { id: String(id), username: String(username), text: 'Frage?', timestamp: at(Number(min)), fromId: null, replies: [] }));
    const client = { media: async () => [{ id: 'm1', caption: 'x', timestamp: at(9), permalink: 'https://instagram.com/p/m1', commentsCount: 3 }], comments: async () => comments } as unknown as MetaClient;
    await syncComments(db, (await getApiAccount(db, acc))!, client); // gerade abgeglichen: der Bot fragt nicht bei Instagram nach

    const sent: { method: string; payload: any }[] = [];
    const bot = new Bot<BotContext>('1:test', { botInfo: { id: 1, is_bot: true, first_name: 'b', username: 'b_bot' } as never });
    bot.api.config.use(async (_prev, method, payload) => { sent.push({ method, payload }); return { ok: true, result: true } as never; });
    bot.use((ctx, next) => { ctx.customer = customer; return next(); });
    bot.use(instagramApi);
    const chat = { id: user.id, type: 'private', first_name: 'x' };
    let n = 0;
    const say = async (text: string) => {
      sent.length = 0;
      await bot.handleUpdate({ update_id: ++n, message: { message_id: n, date: 1, chat, from: user, text, entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0]!.length }] } } as never);
      const p = sent.find((x) => x.method === 'sendMessage')!.payload;
      // grammy lässt nach dem letzten .row() eine leere Zeile stehen
      return { text: p.text as string, keys: ((p.reply_markup?.inline_keyboard ?? []) as { text: string; callback_data: string }[][]).filter((r) => r.length) };
    };
    const tap = async (data: string, keys: unknown[] = []) => {
      sent.length = 0;
      await bot.handleUpdate({ update_id: ++n, callback_query: { id: String(n), from: user, chat_instance: '1', data, message: { message_id: 1, date: 1, chat, text: 'x', reply_markup: { inline_keyboard: keys } } } } as never);
      return { answer: sent.find((x) => x.method === 'answerCallbackQuery')?.payload.text as string, keys: sent.find((x) => x.method === 'editMessageReplyMarkup')?.payload.reply_markup.inline_keyboard };
    };
    const data = (keys: { callback_data: string }[][]) => keys.map((r) => r.map((b) => b.callback_data));

    const list = await say('/unbeantwortet');
    assert.deepEqual(data(list.keys), [['ia:i:anna', 'ia:d:1'], [`ia:i:${long}`, 'ia:d:2'], ['ia:d:3']]);
    assert.deepEqual(list.keys[0]!.map((b) => b.text), ['🙈 1. anna ignorieren', '✓ nur diesen']);
    assert.equal(list.keys[2]![0]!.text, '✓ 3. anna, nur diesen');
    assert.ok(list.keys.flat().every((b) => Buffer.byteLength(b.callback_data) <= 64), 'Telegram erlaubt 64 Bytes');
    assert.equal(unansweredKb([]).inline_keyboard.flat().length, 0);

    // ✓ nur diesen (so auch der alte Knopf ia:d:): anna bleibt mit dem anderen Kommentar
    assert.match((await tap('ia:d:1')).answer, /Dieser Kommentar/);
    assert.deepEqual(data((await say('/unbeantwortet')).keys), [[`ia:i:${long}`, 'ia:d:2'], ['ia:i:anna', 'ia:d:3']]);

    const ign = await tap('ia:i:anna', list.keys);
    assert.match(ign.answer, /anna ignoriert/);
    assert.deepEqual(ign.keys[0], [{ text: '🙈 anna ignoriert', callback_data: 'ia:noop' }, { text: '✓ nur diesen', callback_data: 'ia:d:1' }]);
    assert.deepEqual(data((await say('/unbeantwortet')).keys), [[`ia:i:${long}`, 'ia:d:2']]);
    assert.deepEqual(data((await say('/status')).keys), [[`ia:c:${long}`]]);

    await tap(`ia:c:${long}`);
    const hidden = await say('/snoozed');
    assert.match(hidden.text, /Zurückkommentiert.*\n.*noch 72 h ausgeblendet[^]*Ignoriert.*\n.*anna.*1 offener Kommentar/);
    assert.deepEqual(data(hidden.keys), [[`ia:u:${long}`], ['ia:v:anna']]);
    assert.match((await tap('ia:v:anna')).answer, /anna wird wieder angezeigt/);
    assert.deepEqual(data((await say('/unbeantwortet')).keys), [[`ia:i:${long}`, 'ia:d:2'], ['ia:i:anna', 'ia:d:3']]);

    await tap('ia:i:anna');
    assert.match((await say('/unsnooze @Anna')).text, /wieder sichtbar/);
    assert.match((await say('/unsnooze anna')).text, /war nicht ausgeblendet/);
    await tap(`ia:u:${long}`);
    assert.match((await say('/snoozed')).text, /niemand/);

    // alter ↩️-Knopf, die Person wurde inzwischen ignoriert: „wieder sichtbar“ muss dann auch stimmen
    await tap('ia:c:anna');
    await tap('ia:i:anna');
    assert.match((await tap('ia:u:anna')).answer, /anna wieder sichtbar/);
    assert.match((await say('/snoozed')).text, /niemand/);
    // erst zurückkommentiert, dann ignoriert: 👁 zeigt sie wirklich wieder
    await tap('ia:c:anna');
    await tap('ia:i:anna');
    assert.match((await tap('ia:v:anna')).answer, /anna wird wieder angezeigt/);
    assert.ok(data((await say('/status')).keys).flat().includes('ia:c:anna'));
    assert.match((await say('/snoozed')).text, /niemand/);

    // viele Ignorierte: die Nachricht bleibt unter den Grenzen von Telegram
    await db.query(`INSERT INTO instagram.commenter_ignored (account_id, username) SELECT $1, 'bot' || g FROM generate_series(1, 150) g`, [acc]);
    const many = await say('/snoozed');
    assert.equal(many.keys.length, 30);
    assert.match(many.text, /und 120 weitere/);
  } finally {
    pool.query = real;
    await db.query('ROLLBACK');
    db.release();
  }
});
