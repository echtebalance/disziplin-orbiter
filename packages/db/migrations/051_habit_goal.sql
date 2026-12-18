-- Zielzeit pro Habit (= 100 % am Tag), NULL = wie bisher die Mindestzeit (docs/HABIT_ZIEL_ENTWURF.md)
ALTER TABLE planner.habits ADD COLUMN goal_min integer CHECK (goal_min BETWEEN 1 AND 1440);
