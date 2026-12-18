-- Power-Sätze (docs/POWERSATZ_ENTWURF.md): Übungen im Plan verbinden und im Training automatisch wechseln.
-- link_next = mit der nächsten Übung desselben Tages verbunden (bei der letzten Übung eines Tages ohne Wirkung).
ALTER TABLE training.plan_exercises ADD COLUMN link_next boolean NOT NULL DEFAULT false;
-- Nach jedem Satz automatisch zur nächsten Übung des Power-Satzes wechseln (Bot und Seite)
ALTER TABLE training.state ADD COLUMN power_auto boolean NOT NULL DEFAULT true;
