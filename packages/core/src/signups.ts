// Platzhalter: Anmeldungen per E-Mail laufen über die Webseite (nicht Teil dieses Repos).
import type { Queryable } from '@echte-balance/db';

export interface SignupRow {
  id: number; email: string; wish: string | null; status: string; createdAt: string;
  nick: string | null; telegramUserId: number | null; memberId: number | null; customerId: number | null;
}
export type DecideResult =
  | { ok: false; reason: 'unknown' | 'decided' }
  | { ok: true; approved: boolean; nick: string | null; email: string; telegramUserId: number | null; granted: 'customer' | 'invite' | null; inviteCode: string | null };

export async function listSignups(_db: Queryable, _onlyOpen = false): Promise<SignupRow[]> { return []; }
export async function decideSignup(_db: Queryable, _id: number, _approve: boolean): Promise<DecideResult> { return { ok: false, reason: 'unknown' }; }
export async function openSignupCount(_db: Queryable): Promise<number> { return 0; }
