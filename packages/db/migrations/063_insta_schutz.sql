-- Aufräumen: für immer schützen und nach einem neuen Export neu abhaken (docs/INSTA_AUFRAEUMEN_2_ENTWURF.md).
-- protect = 🔒 für immer, kommt nie wieder in die Liste. keep = 🛡 diesmal behalten.
ALTER TABLE instagram.cleanup DROP CONSTRAINT cleanup_status_check;
ALTER TABLE instagram.cleanup ADD CONSTRAINT cleanup_status_check CHECK (status IN ('unfollowed', 'keep', 'protect'));

-- Neu abhaken: Häkchen (außer protect) von vor diesem Zeitpunkt gelten nicht mehr. Sie bleiben gespeichert,
-- damit der Tageszähler stimmt und Rückgängig weiter geht. null = alle Häkchen gelten.
ALTER TABLE instagram.accounts ADD COLUMN cleanup_since timestamptz;
