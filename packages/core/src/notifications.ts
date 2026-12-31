// Benachrichtigungs-Einstellungen pro Nutzer und Schutz vor doppeltem Versand.
import type { Queryable } from '@echte-balance/db';

export interface NotificationSetting {
  enabled: boolean;
  localTime: string | null; // HH:MM in der Zeitzone des Nutzers
  options: Record<string, unknown>;
}

/** Liest eine Einstellung; ohne Eintrag gelten die übergebenen Standardwerte. */
export async function getNotification(
  db: Queryable,
  customerId: number,
  kind: string,
  defaults: NotificationSetting,
): Promise<NotificationSetting> {
  const { rows } = await db.query(
    `SELECT enabled, to_char(local_time, 'HH24:MI') AS local_time, options
     FROM core.notification_settings WHERE customer_id = $1 AND kind = $2`,
    [customerId, kind],
  );
  if (!rows[0]) return defaults;
  return {
    enabled: rows[0].enabled,
    localTime: rows[0].local_time,
    options: { ...defaults.options, ...rows[0].options },
  };
}

export async function setNotification(db: Queryable, customerId: number, kind: string, value: NotificationSetting) {
  await db.query(
    `INSERT INTO core.notification_settings (customer_id, kind, enabled, local_time, options) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (customer_id, kind) DO UPDATE
       SET enabled = EXCLUDED.enabled, local_time = EXCLUDED.local_time, options = EXCLUDED.options`,
    [customerId, kind, value.enabled, value.localTime, JSON.stringify(value.options)],
  );
}

/** true, wenn diese Benachrichtigung noch nicht verschickt wurde (und merkt sie sich). */
export async function claimNotification(db: Queryable, customerId: number, kind: string, ref: string): Promise<boolean> {
  const r = await db.query(
    'INSERT INTO core.notification_log (customer_id, kind, ref) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
    [customerId, kind, ref],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Wurde das schon verschickt? (ohne es zu merken) */
export async function wasNotified(db: Queryable, customerId: number, kind: string, ref: string): Promise<boolean> {
  const r = await db.query('SELECT 1 FROM core.notification_log WHERE customer_id = $1 AND kind = $2 AND ref = $3', [customerId, kind, ref]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * Wohin Berichte (Woche, Monat, Jahr, Instagram-Tagesnachricht) gehen (docs/WUNSCHLISTE_DEZ_ENTWURF.md 2.4):
 * bot = Telegram (Standard), beides = Telegram und Postfach, postfach = nur Postfach (im Chat sofort sichtbar).
 * Ohne Chatnamen gibt es kein Postfach, dann immer Telegram.
 */
export const REPORT_TARGETS = ['bot', 'beides', 'postfach'] as const;
export type ReportTarget = (typeof REPORT_TARGETS)[number];
const REPORT_DEFAULT: NotificationSetting = { enabled: true, localTime: null, options: { target: 'bot' } };

export async function reportTarget(db: Queryable, customerId: number): Promise<ReportTarget> {
  const t = (await getNotification(db, customerId, 'report_target', REPORT_DEFAULT)).options.target;
  return REPORT_TARGETS.includes(t as ReportTarget) ? (t as ReportTarget) : 'bot';
}

export async function setReportTarget(db: Queryable, customerId: number, target: ReportTarget): Promise<void> {
  await setNotification(db, customerId, 'report_target', { ...REPORT_DEFAULT, options: { target } });
}
