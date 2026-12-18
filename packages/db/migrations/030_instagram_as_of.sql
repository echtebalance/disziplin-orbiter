-- Stand eines Exports, damit ein älterer Export nicht den neueren überspielt.
-- as_of = neuester Zeitstempel in den Listen (wer zuletzt gefolgt ist bzw. dem man zuletzt gefolgt ist).
-- file_date = Datum der Dateien (ZIP-Eintrag, Dateiname oder Änderungsdatum), nur zum Entscheiden bei Gleichstand.
ALTER TABLE instagram.snapshots ADD COLUMN as_of timestamptz;
ALTER TABLE instagram.snapshots ADD COLUMN file_date timestamptz;
UPDATE instagram.snapshots s SET as_of = (SELECT max(followed_at) FROM instagram.snapshot_entries e WHERE e.snapshot_id = s.id);
