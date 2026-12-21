-- Ein Satz mit und direkt danach ohne Gewicht (docs/SATZ_MIT_UND_OHNE_GEWICHT_ENTWURF.md), nur Körpergewichtsübungen.
-- extra_reps = Wiederholungen ohne Zusatzgewicht, direkt an reps drangehängt; leer = normaler Satz.
ALTER TABLE training.sets ADD COLUMN extra_reps integer CHECK (extra_reps BETWEEN 1 AND 200);
