-- Wer den Bot geöffnet hat (auch ohne Konto), wann zuletzt und ob die Anleitung angefordert wurde.
-- Für den Admin-Befehl /besucher. Einträge ohne Konto werden nach 90 Tagen gelöscht (pruneVisitors).
CREATE TABLE core.visitors (
  telegram_user_id bigint PRIMARY KEY,
  username         text,
  name             text,
  start_code       text,                          -- zuletzt mitgegebener /start-Code (auch ungültige)
  visits           integer NOT NULL DEFAULT 1,    -- Besuche, gezählt mit 10 Minuten Pause dazwischen
  guide_count      integer NOT NULL DEFAULT 0,
  guide_at         timestamptz,                   -- zuletzt Anleitung angefordert
  first_seen_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX visitors_last_seen_idx ON core.visitors (last_seen_at);
