-- Haken „L+R“ und Wahl der Training-Wertung (docs/TRAINING_UND_KALENDER_WUENSCHE_ENTWURF.md, Teil B).
-- Übung wird links und rechts gemacht (Seitbeugen, einarmiges Rudern): jeder Satz zählt fürs Volumen doppelt, bleibt aber ein Satz.
ALTER TABLE training.plan_exercises ADD COLUMN both_sides boolean NOT NULL DEFAULT false;
-- Nur beim Habit „training“: was 100 % ergibt. NULL = das Bessere aus Übungen und Zeit (mit eigenem Ziel die Zeit),
-- 'uebungen' = Anteil der Übungen (ohne Sätze die Zeit), 'zeit' = nur die Zeit (Trainingszeit oder Ausdauer).
ALTER TABLE planner.habits ADD COLUMN score_by text CHECK (score_by IN ('uebungen', 'zeit'));
