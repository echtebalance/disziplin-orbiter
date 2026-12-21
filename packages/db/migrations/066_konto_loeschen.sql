-- Konto löschen: Einladung merkt sich, für wen sie war (geht beim Löschen mit).
-- Öffentliche Fassung: ohne die Zugangscodes der Webseite.
ALTER TABLE core.invites ADD COLUMN telegram_user_id bigint;
