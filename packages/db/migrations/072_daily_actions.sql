-- Tages-Statistik „📸 Instagram pro Tag“ (docs/KI_STATISTIK_SATELLIT_ENTWURF.md, Teil 2).
-- Ein Tagebuch der Aktionen: je Konto, Art, Person bzw. Kommentar und Tag höchstens eine Zeile.
-- ref ist ein Hash (md5 vom kleingeschriebenen Namen bzw. der Kommentar-ID): die Tabelle braucht keine
-- Namen, sie zählt nur. So bleibt beim Trennen von Instagram nichts Lesbares stehen.

CREATE TABLE instagram.daily_actions (
  account_id bigint NOT NULL REFERENCES instagram.accounts(id) ON DELETE CASCADE,
  day        date NOT NULL,                      -- Tag in der Zeitzone des Kunden
  kind       text NOT NULL CHECK (kind IN ('answered', 'ignored', 'unfollowed', 'reached_out', 'liked')),
  ref        text NOT NULL,
  at         timestamptz NOT NULL,
  PRIMARY KEY (account_id, kind, ref, day)
);
CREATE INDEX daily_actions_day ON instagram.daily_actions (account_id, day);

-- Ziel je Tag: ändert man es, gilt es ab dem Tag; ein Tag ohne Eintrag nimmt das letzte Ziel davor
CREATE TABLE instagram.daily_goals (
  account_id bigint NOT NULL REFERENCES instagram.accounts(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('answered', 'unfollowed', 'reached_out', 'liked')),
  day        date NOT NULL,
  goal       integer NOT NULL CHECK (goal > 0),
  PRIMARY KEY (account_id, kind, day)
);

-- Nachtrag aus den vorhandenen Daten. Melden nicht: dort steht nur das letzte Mal je Person, und alte
-- Zeilen tragen die Zeit von Migration 010 statt der echten.

-- Beantwortet: eigene Antworten (echte Instagram-Zeit), je Diskussion und Tag einmal
INSERT INTO instagram.daily_actions (account_id, day, kind, ref, at)
SELECT c.account_id, (COALESCE(c.commented_at, c.first_seen_at) AT TIME ZONE cu.timezone)::date, 'answered',
       md5(lower(c.parent_id)), min(COALESCE(c.commented_at, c.first_seen_at))
FROM instagram.comments c
JOIN instagram.accounts a ON a.id = c.account_id
JOIN core.customers cu ON cu.id = a.customer_id
WHERE c.parent_id IS NOT NULL AND a.username IS NOT NULL AND lower(c.username) = lower(a.username)
GROUP BY 1, 2, 4
ON CONFLICT DO NOTHING;

-- Entfolgt
INSERT INTO instagram.daily_actions (account_id, day, kind, ref, at)
SELECT x.account_id, (x.updated_at AT TIME ZONE cu.timezone)::date, 'unfollowed', md5(lower(x.username)), x.updated_at
FROM instagram.cleanup x
JOIN instagram.accounts a ON a.id = x.account_id
JOIN core.customers cu ON cu.id = a.customer_id
WHERE x.status = 'unfollowed'
ON CONFLICT DO NOTHING;
