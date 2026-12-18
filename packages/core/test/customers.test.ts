// Läuft gegen die lokale Datenbank, aber jeder Test in einer Transaktion, die am Ende
// zurückgerollt wird. Es bleiben keine Testdaten zurück. Ohne DATABASE_URL werden die Tests übersprungen.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import {
  createInvite,
  redeemInvite,
  grantModule,
  revokeModule,
  activeModules,
  findCustomer,
  touchCustomer,
  deleteCustomer,
  listOpenInvites,
  generateInviteCode,
  requestAccess,
  getAccessRequest,
  decideAccess,
  requestUnlock,
  decideUnlock,
  hasModule,
  saveMessage,
  markMessageDone,
  openRequests,
  recordVisit,
  recordGuide,
  pruneVisitors,
  visitorOverview,
  unlockStates,
  ensureCustomer,
  requestSiteAccess,
  decideSiteAccess,
  hasCustomer,
  SITE_REQUEST_NOTE,
} from '../src/customers.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';
const tg = (id: number, username = `user${id}`) => ({ id: 900_000_000 + id, username, name: `Test ${id}` });

async function inRollback(fn: (c: pg.PoolClient) => Promise<void>) {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    await fn(c);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

after(closePool);

test('Einladungscodes sind eindeutig lesbar', () => {
  const code = generateInviteCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{10}$/);
});

test('Einladung einlösen legt Kunden an und schaltet Module frei', { skip }, () =>
  inRollback(async (c) => {
    const invite = await createInvite(c, { note: 'Max', modules: ['instagram_api'], validDays: 30 });
    const r = await redeemInvite(c, invite.code.toLowerCase(), tg(1));
    assert.ok(r.ok);
    assert.deepEqual(await activeModules(c, r.customer.id), ['instagram_api']);
    assert.equal((await listOpenInvites(c)).some((i) => i.code === invite.code), false);
  }));

test('Code ist nur einmal einlösbar, auch nachdem der Kunde gelöscht wurde', { skip }, () =>
  inRollback(async (c) => {
    const invite = await createInvite(c);
    const first = await redeemInvite(c, invite.code, tg(2));
    assert.ok(first.ok);
    assert.deepEqual(await redeemInvite(c, invite.code, tg(3)), { ok: false, reason: 'used' });
    await deleteCustomer(c, first.customer.id);
    assert.deepEqual(await redeemInvite(c, invite.code, tg(3)), { ok: false, reason: 'used' });
  }));

test('unbekannter und abgelaufener Code werden abgelehnt', { skip }, () =>
  inRollback(async (c) => {
    assert.deepEqual(await redeemInvite(c, 'GIBTSNICHT', tg(4)), { ok: false, reason: 'invalid' });
    const old = await createInvite(c, { expiresInDays: -1 });
    assert.deepEqual(await redeemInvite(c, old.code, tg(4)), { ok: false, reason: 'expired' });
  }));

test('bereits registrierter Nutzer kann keinen zweiten Code verbrauchen', { skip }, () =>
  inRollback(async (c) => {
    assert.ok((await redeemInvite(c, (await createInvite(c)).code, tg(5))).ok);
    const second = await createInvite(c);
    assert.deepEqual(await redeemInvite(c, second.code, tg(5)), { ok: false, reason: 'already_registered' });
    assert.equal((await listOpenInvites(c)).some((i) => i.code === second.code), true);
  }));

test('Freischalten, Ablauf und Sperren', { skip }, () =>
  inRollback(async (c) => {
    const r = await redeemInvite(c, (await createInvite(c)).code, tg(6));
    assert.ok(r.ok);
    const id = r.customer.id;
    assert.deepEqual(await activeModules(c, id), []);

    assert.equal(await grantModule(c, id, 'training_plans', null), null); // unbefristet
    await grantModule(c, id, 'instagram_api', 0); // läuft sofort ab
    assert.deepEqual(await activeModules(c, id), ['training_plans']);

    assert.equal(await revokeModule(c, id, 'training_plans'), 1);
    assert.deepEqual(await activeModules(c, id), []);
  }));

test('Kunden finden per @name, Nummer und Telegram-ID; Username wird aktualisiert', { skip }, () =>
  inRollback(async (c) => {
    const r = await redeemInvite(c, (await createInvite(c)).code, tg(7, 'alt'));
    assert.ok(r.ok);
    await touchCustomer(c, tg(7, 'NeuName'));
    assert.equal((await findCustomer(c, '@neuname'))?.id, r.customer.id);
    assert.equal((await findCustomer(c, String(r.customer.id)))?.id, r.customer.id);
    assert.equal((await findCustomer(c, String(tg(7).id)))?.id, r.customer.id);
    assert.equal(await findCustomer(c, 'quatsch'), null);
  }));

test('Webseiten-Anfrage (Baustelle): gespeichert, im Admin sichtbar, Entscheidung nur einmal, nach Ablehnung neu', { skip }, () =>
  inRollback(async (c) => {
    const who = tg(30, 'webseite');
    await ensureCustomer(c, who);
    assert.equal(await hasCustomer(c, who.id), true);
    assert.equal(await hasCustomer(c, tg(31).id), false);
    assert.equal(await requestSiteAccess(c, who), 'created');
    assert.equal(await requestSiteAccess(c, who), 'open', 'liegt schon vor');
    const open = (await openRequests(c)).access.find((a) => a.telegramUserId === who.id);
    assert.equal(open?.message, SITE_REQUEST_NOTE, 'steht im Admin-Menü');
    assert.equal(await decideSiteAccess(c, who.id, true), true);
    assert.equal(await decideSiteAccess(c, who.id, false), false, 'schon entschieden');
    assert.equal(await requestSiteAccess(c, who), 'approved');
    // alte Bot-Nachricht ohne gespeicherte Anfrage: Entscheidung wird trotzdem gespeichert
    const old = tg(32);
    assert.equal(await decideSiteAccess(c, old.id, true), true);
    assert.equal((await getAccessRequest(c, old.id))?.status, 'approved');
    // nach einer Ablehnung darf man neu anfragen
    const no = tg(33);
    await requestSiteAccess(c, no);
    await decideSiteAccess(c, no.id, false);
    assert.equal(await requestSiteAccess(c, no), 'created');
  }));

test('Zugangsanfragen: eine pro Tag, Nachtrag, Entscheidung nur einmal, Ablehnung sperrt', { skip }, () =>
  inRollback(async (c) => {
    const who = tg(20, 'neugierig');
    assert.equal(await requestAccess(c, who, null), 'created');
    assert.equal(await requestAccess(c, who, null), 'too_soon');
    assert.equal(await requestAccess(c, who, 'Hi, ich trainiere 4x die Woche'), 'updated');
    assert.equal(await requestAccess(c, who, 'noch was'), 'too_soon', 'nur ein Nachtrag');
    assert.equal((await getAccessRequest(c, who.id))?.message, 'Hi, ich trainiere 4x die Woche');
    assert.equal(await decideAccess(c, who.id, true), true);
    assert.equal(await decideAccess(c, who.id, false), false, 'schon entschieden');

    const other = tg(21);
    await requestAccess(c, other, null);
    await decideAccess(c, other.id, false);
    assert.equal(await requestAccess(c, other, 'bitte'), 'declined');
    // Nach über einem Tag darf eine offene, unbeantwortete Anfrage erneuert werden
    const third = tg(22);
    await requestAccess(c, third, null);
    await c.query(`UPDATE core.access_requests SET created_at = now() - interval '2 days' WHERE telegram_user_id = $1`, [third.id]);
    assert.equal(await requestAccess(c, third, null), 'created');
  }));

test('Freischaltungs-Anfragen: eine pro Tag, Freigabe schaltet frei, Ablehnung sperrt', { skip }, () =>
  inRollback(async (c) => {
    const r = await redeemInvite(c, (await createInvite(c)).code, tg(30));
    assert.ok(r.ok);
    const id = r.customer.id;
    assert.equal(await requestUnlock(c, id, 'instagram_api'), 'created');
    assert.equal(await requestUnlock(c, id, 'instagram_api'), 'too_soon');
    assert.equal(await requestUnlock(c, id, 'ai_replies'), 'created', 'pro Modul getrennt');
    assert.equal(await decideUnlock(c, id, 'instagram_api', true), true);
    assert.equal(await decideUnlock(c, id, 'instagram_api', true), false, 'schon entschieden');
    assert.equal(await hasModule(c, id, 'instagram_api'), true);
    assert.equal(await requestUnlock(c, id, 'instagram_api'), 'already');

    assert.equal(await decideUnlock(c, id, 'ai_replies', false), true);
    assert.equal(await hasModule(c, id, 'ai_replies'), false);
    assert.equal(await requestUnlock(c, id, 'ai_replies'), 'declined');
    await c.query(`UPDATE core.unlock_requests SET decided_at = now() - interval '8 days' WHERE customer_id = $1`, [id]);
    assert.equal(await requestUnlock(c, id, 'ai_replies'), 'created', 'nach einer Woche wieder möglich');
  }));

test('Unregistrierte bekommen von touchCustomer null', { skip }, () =>
  inRollback(async (c) => {
    assert.equal(await touchCustomer(c, tg(8)), null);
  }));

test('/anfragen: offene Zugangs-, Freischaltungs-Anfragen und Nachrichten; erledigte verschwinden', { skip }, () =>
  inRollback(async (c) => {
    const base = await openRequests(c); // vorhandene echte Anfragen der lokalen DB nicht mitzählen
    await requestAccess(c, tg(40), 'Hi, ich bin Anna');
    const r = await redeemInvite(c, (await createInvite(c)).code, tg(41));
    assert.ok(r.ok);
    const cid = r.customer.id;
    await requestUnlock(c, cid, 'ai_replies');
    const mid = await saveMessage(c, cid, 'Ich hätte gern einen Recovery-Plan');

    let o = await openRequests(c);
    assert.equal(o.access.length, base.access.length + 1);
    assert.equal(o.access.at(-1)!.message, 'Hi, ich bin Anna');
    assert.deepEqual(o.unlock.filter((u) => u.customerId === cid).map((u) => [u.module, u.who]), [['ai_replies', 'Test 41']]);
    assert.deepEqual(o.messages.filter((m) => m.customerId === cid).map((m) => [m.text, m.username]), [['Ich hätte gern einen Recovery-Plan', 'user41']]);

    assert.equal(await markMessageDone(c, mid), true);
    assert.equal(await markMessageDone(c, mid), false, 'zweimal erledigt');
    await decideAccess(c, tg(40).id, true);
    await decideUnlock(c, cid, 'ai_replies', false);
    o = await openRequests(c);
    assert.equal(o.access.length, base.access.length);
    assert.equal(o.unlock.length, base.unlock.length);
    assert.equal(o.messages.length, base.messages.length);
  }));

test('Besucher: nur geschaut, Anleitung, Code eingelöst, Löschfrist', { skip }, () =>
  inRollback(async (c) => {
    const admin = tg(50).id;
    await recordVisit(c, tg(50)); // Admin wird ausgeblendet
    await recordVisit(c, tg(51), 'FALSCH');
    await recordVisit(c, tg(51)); // innerhalb von 10 Minuten: kein neuer Besuch
    await recordGuide(c, tg(51));
    let o = await visitorOverview(c, admin, 1000);
    const v = o.lookers.find((x) => x.telegramUserId === tg(51).id)!;
    assert.equal(v.visits, 1);
    assert.equal(v.guideCount, 1);
    assert.equal(v.startCode, 'FALSCH');
    assert.equal(o.lookers.some((x) => x.telegramUserId === admin), false);

    // Code einlösen: aus "nur geschaut" wird ein Nutzer
    const invite = await createInvite(c, { note: 'Lisa' });
    const r = await redeemInvite(c, invite.code, tg(51));
    assert.ok(r.ok);
    o = await visitorOverview(c, admin, 1000);
    assert.equal(o.lookers.some((x) => x.telegramUserId === tg(51).id), false);
    assert.equal(o.redeemed.find((i) => i.code === invite.code)?.who, 'Test 51 @user51');
    assert.ok(o.customers.find((x) => x.id === r.customer.id)?.lastSeenAt);

    // Alte Besucher ohne Konto werden gelöscht, Nutzer nicht
    await recordVisit(c, tg(52));
    await c.query(`UPDATE core.visitors SET last_seen_at = now() - interval '100 days' WHERE telegram_user_id = ANY($1)`, [[tg(51).id, tg(52).id]]);
    await pruneVisitors(c);
    const left = await c.query('SELECT telegram_user_id FROM core.visitors WHERE telegram_user_id = ANY($1)', [[tg(51).id, tg(52).id]]);
    assert.deepEqual(left.rows.map((x) => Number(x.telegram_user_id)), [tg(51).id]);

    // Konto löschen entfernt auch den Besuchereintrag
    await deleteCustomer(c, r.customer.id);
    assert.equal((await c.query('SELECT 1 FROM core.visitors WHERE telegram_user_id = $1', [tg(51).id])).rowCount, 0);
  }));

test('Konto ohne Einladung (Telegram = Spam-Schutz) und Stand der Extras', { skip }, () =>
  inRollback(async (c) => {
    const cust = await ensureCustomer(c, tg(77));
    assert.equal((await ensureCustomer(c, tg(77))).id, cust.id, 'zweimal aktivieren = dasselbe Konto');
    let [u] = await unlockStates(c, cust.id);
    assert.deepEqual([u!.on, u!.pendingSince, u!.retryAt], [false, null, null]);
    assert.equal(await requestUnlock(c, cust.id, 'instagram_api'), 'created');
    [u] = await unlockStates(c, cust.id);
    assert.ok(u!.pendingSince, 'angefragt');
    await decideUnlock(c, cust.id, 'instagram_api', false);
    [u] = await unlockStates(c, cust.id);
    assert.equal(u!.pendingSince, null);
    assert.ok(u!.retryAt && u!.retryAt > new Date(), 'nach Ablehnung 7 Tage Pause');
    await c.query(`UPDATE core.unlock_requests SET decided_at = now() - interval '8 days' WHERE customer_id = $1`, [cust.id]);
    assert.equal(await requestUnlock(c, cust.id, 'instagram_api'), 'created');
    await decideUnlock(c, cust.id, 'instagram_api', true);
    [u] = await unlockStates(c, cust.id);
    assert.deepEqual([u!.on, u!.pendingSince], [true, null]);
  }));

test('Bot-Nachricht schreibt den Kunden nur bei geändertem Namen', { skip }, () =>
  inRollback(async (c) => {
    const cust = await ensureCustomer(c, tg(78));
    // ctid = Ort der Zeile; jedes UPDATE legt eine neue Version an einem neuen Ort an
    const xmin = async () => (await c.query('SELECT ctid::text AS x FROM core.customers WHERE id = $1', [cust.id])).rows[0].x;
    const before = await xmin();
    assert.equal((await touchCustomer(c, tg(78)))?.id, cust.id);
    assert.equal(await xmin(), before, 'gleicher Name: nichts geschrieben');
    assert.equal((await touchCustomer(c, tg(78, 'neu78')))?.telegram_username, 'neu78');
    assert.notEqual(await xmin(), before);
  }));
