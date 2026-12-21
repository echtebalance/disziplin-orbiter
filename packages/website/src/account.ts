// Platzhalter: die Webseite ist nicht Teil dieses Repos. Der Bot läuft ohne sie, die Webseiten-Funktionen sind dann aus.
// Konto löschen ohne Webseite: es gibt nur das Bot-Konto (core.customers), keinen Chat und keine Sperren dort.
import { withLock, LOCK, type Queryable } from '@echte-balance/db';
import { audit, deleteCustomer } from '@echte-balance/core/customers';

export interface AccountTarget { memberId?: number | null; customerId?: number | null; telegramUserId?: number | null }
export type DeleteResult =
  | { ok: true; memberId: number | null; nick: string | null; customerId: number | null; botAccountLeft: boolean }
  | { ok: false; reason: 'missing' | 'admin' }
  | { ok: false; reason: 'banned'; until: Date };
export interface DeleteOptions { by: 'customer' | 'admin'; adminId?: number | null; scope?: 'all' | 'chat' }

/** Sperren gibt es nur im Chat der Webseite */
export const bannedText = (_until: Date) => 'Dein Konto ist gerade gesperrt und lässt sich nicht selbst löschen.';

export async function deleteAccount(db: Queryable, target: AccountTarget, opts: DeleteOptions): Promise<DeleteResult> {
  const key = target.customerId ?? target.telegramUserId;
  if (!key) return { ok: false, reason: 'missing' };
  return withLock(db, LOCK.account, [key], async (c): Promise<DeleteResult> => {
    const { rows } = await c.query(
      'SELECT id, telegram_user_id FROM core.customers WHERE id = $1 OR telegram_user_id = $2 ORDER BY id LIMIT 1 FOR UPDATE',
      [target.customerId ?? null, target.telegramUserId ?? null]);
    const tgId = rows[0] ? Number(rows[0].telegram_user_id) : target.telegramUserId ?? null;
    const customerId = rows[0] ? Number(rows[0].id) : null;
    if (opts.adminId && tgId === opts.adminId) return { ok: false, reason: 'admin' };
    if (!customerId && !tgId) return { ok: false, reason: 'missing' };
    const tg = tgId ? [tgId] : [];
    // Einladungen für diese Person oder von ihr eingelöst
    await c.query('DELETE FROM core.invites WHERE telegram_user_id = ANY($1::bigint[]) OR (redeemed_by = $2 AND telegram_user_id IS NULL)', [tg, customerId]);
    // Eine Ablehnung gilt 30 Tage: wer selbst löscht, behält sie ohne Name und Text (pruneVisitors räumt sie danach weg)
    if (opts.by === 'customer') {
      await c.query(
        `UPDATE core.access_requests SET username = NULL, name = NULL, message = NULL
         WHERE telegram_user_id = ANY($1::bigint[]) AND status = 'declined' AND decided_at > now() - interval '30 days'`, [tg]);
    }
    await c.query(
      `DELETE FROM core.access_requests WHERE telegram_user_id = ANY($1::bigint[])
         AND ($2 OR status <> 'declined' OR decided_at IS NULL OR decided_at <= now() - interval '30 days')`, [tg, opts.by === 'admin']);
    await c.query('DELETE FROM core.visitors WHERE telegram_user_id = ANY($1::bigint[])', [tg]);
    if (customerId) await deleteCustomer(c, customerId);
    await audit(c, null, opts.by, 'account_deleted', { member_id: null, customer_id: customerId });
    return { ok: true, memberId: null, nick: null, customerId, botAccountLeft: false };
  });
}
