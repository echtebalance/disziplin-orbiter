-- 🙈 Ignorierte Kommentierer (docs/CHAT_UNIVERSUM_ENTWURF.md, 2 + 3): Alle Kommentare dieser Leute sind ausgeblendet, auch in
-- /status, /vergessen und /neu und in allen Zahlen, bis man sie wieder anzeigt. Meistens sind es Bots.
-- Eigene Tabelle, weil commenter_snooze.marked_at „zurückkommentiert am“ bedeutet. An den Kommentaren selbst ändert sich nichts:
-- nach „wieder anzeigen“ sind die offenen wieder da.
CREATE TABLE instagram.commenter_ignored (
  account_id bigint NOT NULL REFERENCES instagram.accounts(id) ON DELETE CASCADE,
  username   text NOT NULL CHECK (username = lower(username)),
  ignored_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, username)
);
