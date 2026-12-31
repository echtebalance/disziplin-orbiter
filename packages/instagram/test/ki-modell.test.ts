// KI-Modell (docs/KI_STATISTIK_SATELLIT_ENTWURF.md, Teil 1) und „älteste zuerst“ bei den Antwortvorschlägen.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { getPool, closePool } from '@echte-balance/db';
import { chatModelIds, createAiClient, listAiKeys, reasoningFor, saveAiConfig } from '../src/ai.ts';
import { aiModels, changeAiModel } from '../src/connect.ts';
import { getOrCreateAccount } from '../src/snapshots.ts';
import { connectAccount, unansweredComments, wantsOldest } from '../src/comments.ts';
import { openComment } from '../src/suggest.ts';

const skip = !process.env.DATABASE_URL && 'DATABASE_URL fehlt';
const KEY = randomBytes(32);
after(closePool);

const GROQ_IDS = ['qwen/qwen3.8-27b', 'openai/gpt-oss-safeguard-20b', 'openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'whisper-large-v3', 'playai-tts', 'meta-llama/llama-guard-4-12b', 'groq/compound'];
const fakeModels = (ids: string[], ok = true) =>
  (async (url: string) => {
    if (!ok) return new Response(JSON.stringify({ error: { message: 'down' } }), { status: 503 });
    if (String(url).endsWith('/models')) return new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 });
    throw new Error('nur /models erwartet');
  }) as unknown as typeof fetch;

test('Groq wählt gpt-oss-120b vor Qwen; nur Chat-Modelle in der Liste', async () => {
  assert.equal(await createAiClient('groq', 'gsk_x', null, fakeModels(GROQ_IDS)).pickModel(), 'openai/gpt-oss-120b');
  assert.equal(await createAiClient('groq', 'gsk_x', null, fakeModels(['qwen/qwen3.8-27b', 'whisper-large-v3'])).pickModel(), 'qwen/qwen3.8-27b');
  assert.deepEqual(chatModelIds(GROQ_IDS), ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b']);
  assert.deepEqual(chatModelIds(['models/gemini-2.5-flash', 'models/text-embedding-004', 'models/gemini-2.5-flash']), ['gemini-2.5-flash']);
});

test('reasoning_effort nur bei Groq und gpt-oss', async () => {
  assert.deepEqual(reasoningFor('groq', 'openai/gpt-oss-120b'), { reasoning_effort: 'low' });
  assert.deepEqual(reasoningFor('groq', 'gpt-oss-20b'), { reasoning_effort: 'low' });
  assert.deepEqual(reasoningFor('groq', 'qwen/qwen3.8-27b'), {});
  assert.deepEqual(reasoningFor('openrouter', 'openai/gpt-oss-120b:free'), {});
  assert.deepEqual(reasoningFor('openai', 'gpt-4.1-mini'), {});
  // und es kommt wirklich in der Anfrage an
  let body: any = null;
  const f = (async (_u: string, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
  }) as unknown as typeof fetch;
  await createAiClient('groq', 'gsk_x', 'openai/gpt-oss-120b', f).chat([{ role: 'user', content: 'hi' }]);
  assert.equal(body.reasoning_effort, 'low');
  await createAiClient('groq', 'gsk_x', 'qwen/qwen3.8-27b', f).chat([{ role: 'user', content: 'hi' }]);
  assert.equal('reasoning_effort' in body, false);
});

async function withCustomers(fn: (db: pg.PoolClient, a: { cid: number; acc: number }, b: { cid: number; acc: number }) => Promise<void>) {
  const db = await getPool().connect();
  try {
    await db.query('BEGIN');
    const mk = async (tg: number) => {
      const cid = Number((await db.query('INSERT INTO core.customers (telegram_user_id) VALUES ($1) RETURNING id', [tg])).rows[0].id);
      return { cid, acc: await getOrCreateAccount(db, cid) };
    };
    // zwei Konten vorweg, damit Kunden- und Konto-Nummern sicher verschieden sind
    await mk(999000094);
    const a = await mk(999000095);
    const b = await mk(999000096);
    await fn(db, a, b);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
}
const suggestion = (db: pg.PoolClient, acc: number, id: string) =>
  db.query(`INSERT INTO instagram.reply_suggestions (account_id, comment_id, comment_text, suggestions) VALUES ($1, $2, 'x', '["a"]')`, [acc, id]);

test('Modell wechseln: nur Namen aus der Liste, löscht nur die eigenen Vorschläge', { skip }, () =>
  withCustomers(async (db, a, b) => {
    await saveAiConfig(db, a.cid, { provider: 'groq', model: 'qwen/qwen3.8-27b', key: 'gsk_a', style: null }, KEY);
    await suggestion(db, a.acc, 'c1');
    await suggestion(db, b.acc, 'c2');
    const bad = await changeAiModel(db, a.cid, 'groq', 'whisper-large-v3', KEY, fakeModels(GROQ_IDS));
    assert.equal(bad.ok, false);
    assert.equal((await aiModels(db, a.cid, 'groq', KEY, fakeModels([], false))).ok, false, 'Liste nicht abrufbar');
    assert.equal((await changeAiModel(db, a.cid, 'gemini', 'x', KEY, fakeModels(GROQ_IDS))).ok, false, 'kein Gemini-Schlüssel');
    const r = await changeAiModel(db, a.cid, 'groq', 'openai/gpt-oss-120b', KEY, fakeModels(GROQ_IDS));
    assert.deepEqual(r, { ok: true, model: 'openai/gpt-oss-120b', label: 'GroqCloud' });
    assert.equal((await listAiKeys(db, a.cid, KEY))[0]!.model, 'openai/gpt-oss-120b');
    const left = await db.query('SELECT account_id FROM instagram.reply_suggestions WHERE account_id = ANY($1)', [[a.acc, b.acc]]);
    assert.deepEqual(left.rows.map((x) => Number(x.account_id)), [b.acc]);
  }));

test('Migration 071: nur Groq-Qwen umstellen, nur deren Vorschläge löschen', { skip }, () =>
  withCustomers(async (db, a, b) => {
    await saveAiConfig(db, a.cid, { provider: 'groq', model: 'qwen/qwen3.8-27b', key: 'gsk_a', style: null }, KEY);
    await saveAiConfig(db, a.cid, { provider: 'gemini', model: 'gemini-2.5-flash', key: 'AIza_a', style: null }, KEY);
    await saveAiConfig(db, b.cid, { provider: 'groq', model: 'openai/gpt-oss-20b', key: 'gsk_b', style: null }, KEY);
    await suggestion(db, a.acc, 'c1');
    await suggestion(db, b.acc, 'c2');
    const sql = readFileSync(new URL('../../db/migrations/071_groq_gpt_oss.sql', import.meta.url), 'utf8');
    await db.query(sql);
    const k = await db.query('SELECT customer_id, provider, model FROM instagram.ai_keys WHERE customer_id = ANY($1) ORDER BY 1, 2', [[a.cid, b.cid]]);
    assert.deepEqual(k.rows.map((x) => `${x.provider}:${x.model}`), ['gemini:gemini-2.5-flash', 'groq:openai/gpt-oss-120b', 'groq:openai/gpt-oss-20b']);
    const left = await db.query('SELECT account_id FROM instagram.reply_suggestions WHERE account_id = ANY($1)', [[a.acc, b.acc]]);
    assert.deepEqual(left.rows.map((x) => Number(x.account_id)), [b.acc]);
  }));

test('älteste zuerst', { skip }, () =>
  withCustomers(async (db, a) => {
    await connectAccount(db, a.acc, { userId: '1', username: 'ich', accountType: 'BUSINESS' }, 'IGAAx', KEY, 'instagram', null);
    await db.query(`INSERT INTO instagram.posts (account_id, media_id) VALUES ($1, 'm1')`, [a.acc]);
    for (const [id, at] of [['c1', '2026-12-20'], ['c2', '2026-12-22'], ['c3', null]] as const) {
      await db.query(
        `INSERT INTO instagram.comments (account_id, comment_id, media_id, username, text, commented_at, first_seen_at) VALUES ($1, $2, 'm1', 'anna', 'hi', $3, '2026-12-21')`,
        [a.acc, id, at],
      );
    }
    assert.deepEqual((await unansweredComments(db, a.acc)).map((c) => c.commentId), ['c2', 'c1', 'c3']);
    assert.deepEqual((await unansweredComments(db, a.acc, 50, 'old')).map((c) => c.commentId), ['c1', 'c3', 'c2']);
    assert.ok(wantsOldest('alt') && wantsOldest(' Älteste ') && wantsOldest('old'));
    assert.ok(!wantsOldest('') && !wantsOldest('neu') && !wantsOldest(undefined));
    // älteste zuerst nur aus Beiträgen, die noch abgeglichen werden (die 25 neuesten)
    for (let i = 0; i < 25; i++) {
      await db.query(`INSERT INTO instagram.posts (account_id, media_id, posted_at) VALUES ($1, $2, now() - make_interval(days => $3))`, [a.acc, `n${i}`, i]);
    }
    await db.query(`UPDATE instagram.posts SET posted_at = now() - interval '400 days' WHERE account_id = $1 AND media_id = 'm1'`, [a.acc]);
    await db.query(
      `INSERT INTO instagram.comments (account_id, comment_id, media_id, username, text, commented_at) VALUES ($1, 'c9', 'n3', 'bob', 'yo', '2026-12-23')`,
      [a.acc],
    );
    assert.deepEqual((await unansweredComments(db, a.acc, 50, 'old')).map((c) => c.commentId), ['c9']);
    // ein Kommentar ist direkt auffindbar, egal wie viele offen sind
    assert.equal((await openComment(db, a.acc, 'c1'))?.commentId, 'c1');
    assert.equal(await openComment(db, a.acc, 'gibtsnicht'), null);
  }));
