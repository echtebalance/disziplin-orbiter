// Standardwerte der Planer-Erinnerungen (/erinnerung im Bot). Bot und Webseite nutzen dieselben.
import type { NotificationSetting } from './notifications.ts';

export type PlannerNotifyKind = 'event_reminder' | 'weekly_report' | 'monthly_report';

export const PLANNER_NOTIFY_DEFAULTS: Record<PlannerNotifyKind, NotificationSetting> = {
  event_reminder: { enabled: true, localTime: '21:00', options: { minutes_before: 15 } }, // Vortag und kurz vorher
  weekly_report: { enabled: true, localTime: '20:00', options: {} }, // samstags
  monthly_report: { enabled: true, localTime: '08:00', options: {} }, // am 1. für den Vormonat
};
