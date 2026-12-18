-- Läuft ein Habit an freien Tagen und im Urlaub? NULL = Vorgabe: Arbeit Pause, sonst läuft (docs/FREIE_TAGE_ENTWURF.md)
ALTER TABLE planner.habits ADD COLUMN on_free_days boolean;
