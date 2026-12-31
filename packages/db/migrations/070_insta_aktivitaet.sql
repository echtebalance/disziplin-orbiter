-- Aus dem Instagram-Export (nur Benutzernamen, Zeit und Anzahl, keine Texte und keine Links), für die Like-Runde:
-- liked_post / liked_story = da hast du schon gelikt (wird aussortiert), liked_comment = deren Kommentar hast du gelikt,
-- suggested = von Instagram vorgeschlagen und angesehen, searched = von dir gesucht,
-- blocked / restricted / not_interested / dismissed = nie vorschlagen.
CREATE TABLE instagram.activity_entries (
  account_id bigint NOT NULL REFERENCES instagram.accounts(id) ON DELETE CASCADE,
  source     text NOT NULL CHECK (source IN ('liked_post', 'liked_story', 'liked_comment', 'suggested', 'searched',
                                             'blocked', 'restricted', 'not_interested', 'dismissed')),
  username   text NOT NULL,
  last_at    timestamptz,
  n          integer NOT NULL DEFAULT 1,
  PRIMARY KEY (account_id, source, username)
);

-- Stand je Quelle: ein älterer Export ersetzt eine Quelle nicht, ein Export ohne diese Quelle lässt sie stehen.
CREATE TABLE instagram.activity_sources (
  account_id  bigint NOT NULL REFERENCES instagram.accounts(id) ON DELETE CASCADE,
  source      text NOT NULL,
  as_of       timestamptz,
  count       integer NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, source)
);
