// Übungs-Bibliothek (docs/UEBUNGEN_ENTWURF.md): eigene, kurze Erklärungen in einfachen Worten.
// Liegt bewusst als Datei im Code (keine Datenbank). Wird auf der Seite „Übungen“ und im Bot (/uebung) genutzt.
// spec ist eine Vorgabe im Plan-Format (wie im Editor und bei /plan vorlage): 3x10, 3x8-12, 3x45s.

export type Group = 'beine' | 'brust' | 'ruecken' | 'schultern' | 'arme' | 'rumpf' | 'beweglichkeit';
export type Equipment = 'ohne' | 'kurzhantel' | 'langhantel' | 'geraet' | 'stange';
export type Level = 1 | 2 | 3;

export interface CatalogExercise {
  key: string;
  name: string;
  /** andere Namen, unter denen die Übung in Plänen steht */
  aliases: string[];
  group: Group;
  /** was vor allem arbeitet */
  muscles: string;
  equipment: Equipment;
  level: Level;
  /** Körpergewichtsübung (im Plan „KG“) */
  bodyweight: boolean;
  /** links und rechts nacheinander (im Plan „L+R“): jeder Satz zählt fürs Volumen doppelt */
  bothSides?: boolean;
  steps: string[];
  cues: string[];
  easier: string;
  harder: string;
  spec: string;
}

export const GROUP_LABEL: Record<Group, string> = {
  beine: 'Beine & Po', brust: 'Brust', ruecken: 'Rücken', schultern: 'Schultern', arme: 'Arme', rumpf: 'Rumpf', beweglichkeit: 'Beweglichkeit',
};
export const EQUIPMENT_LABEL: Record<Equipment, string> = {
  ohne: 'ohne Geräte', kurzhantel: 'Kurzhantel', langhantel: 'Langhantel', geraet: 'Gerät / Kabel', stange: 'Stange / Ringe',
};
export const LEVEL_LABEL: Record<Level, string> = { 1: 'leicht', 2: 'mittel', 3: 'schwer' };

const ex = (e: CatalogExercise) => e;

/**
 * Vorschlag für den Haken „L+R“ beim Hinzufügen einer Übung. „Seitheben“ nicht: das ist meist die Schulterübung mit beiden Armen.
 * Nur ein Vorschlag, im Plan lässt er sich ändern.
 */
export function guessBothSides(name: string): boolean {
  const n = normName(name);
  if (/\b(einarmig\w*|einbeinig\w*|single ?(arm|leg)|bulgar\w*|seitbeug\w*|side ?bends?)\b|je seite|pro seite|links (und|\+) rechts/.test(n)) return true;
  const e = findExercise(name);
  return !!e?.bothSides && [e.name, ...e.aliases].some((a) => normName(a) === n);
}

export const EXERCISES: CatalogExercise[] = [
  // ---------- Beine & Po ----------
  ex({
    key: 'kniebeugen', name: 'Kniebeugen', aliases: ['kniebeuge', 'squat', 'squats', 'air squat'], group: 'beine',
    muscles: 'Oberschenkel vorne, Po', equipment: 'ohne', level: 1, bodyweight: true,
    steps: ['Füße etwa schulterbreit, Zehen leicht nach außen.', 'Hüfte nach hinten und unten schieben, als würdest du dich setzen.', 'So tief gehen, wie der Rücken gerade bleibt, Oberschenkel etwa waagrecht.', 'Über die ganze Fußsohle kräftig hochdrücken.'],
    cues: ['Knie zeigen in Richtung Zehen, nicht nach innen.', 'Fersen bleiben am Boden.', 'Brust bleibt oben, Blick nach vorne.'],
    easier: 'Auf eine Bank setzen und wieder aufstehen.', harder: 'Mit Kurzhanteln oder Langhantel auf dem Rücken.', spec: '4x15-20',
  }),
  ex({
    key: 'langhantel-kniebeugen', name: 'Kniebeugen mit Langhantel', aliases: ['back squat', 'kniebeugen langhantel', 'langhantel kniebeuge'], group: 'beine',
    muscles: 'Oberschenkel vorne, Po, unterer Rücken', equipment: 'langhantel', level: 3, bodyweight: false,
    steps: ['Stange im Ständer auf den oberen Rücken legen, nicht auf den Nacken.', 'Rausgehen, Füße schulterbreit, Bauch fest anspannen.', 'Kontrolliert tief gehen wie bei der normalen Kniebeuge.', 'Kräftig hochdrücken, oben ausatmen.'],
    cues: ['Rücken bleibt die ganze Zeit gerade.', 'Erst Technik, dann Gewicht.', 'Sicherheitsablage im Ständer einstellen.'],
    easier: 'Kniebeugen mit Kurzhantel vor der Brust (Goblet).', harder: 'Langsam runter zählen (3 Sekunden).', spec: '5x8 @ 100kg',
  }),
  ex({
    key: 'ausfallschritte', name: 'Ausfallschritte', aliases: ['ausfallschritt', 'lunges', 'lunge'], group: 'beine',
    muscles: 'Oberschenkel, Po, Gleichgewicht', equipment: 'ohne', level: 1, bodyweight: true,
    steps: ['Aufrecht stehen, einen großen Schritt nach vorne.', 'Hinteres Knie Richtung Boden senken, bis beide Knie etwa im rechten Winkel sind.', 'Über die vordere Ferse zurückdrücken.', 'Seite wechseln.'],
    cues: ['Vorderes Knie bleibt über dem Fuß.', 'Oberkörper aufrecht.'],
    easier: 'Kleinerer Schritt, an einer Wand festhalten.', harder: 'Mit Kurzhanteln in den Händen oder gehend.', spec: '4x12',
  }),
  ex({
    key: 'rumaenisches-kreuzheben', name: 'Rumänisches Kreuzheben', aliases: ['rumänisches kreuzheben', 'romanian deadlift', 'rdl', 'kreuzheben gestreckt'], group: 'beine',
    muscles: 'Oberschenkel hinten, Po, unterer Rücken', equipment: 'langhantel', level: 2, bodyweight: false,
    steps: ['Stange oder Kurzhanteln vor den Oberschenkeln halten, Knie leicht gebeugt.', 'Hüfte weit nach hinten schieben, Gewicht nah an den Beinen nach unten führen.', 'Bis knapp unter die Knie, dann spannt es hinten im Oberschenkel.', 'Hüfte nach vorne schieben und aufrichten.'],
    cues: ['Rücken bleibt gerade, kein Rundrücken.', 'Bewegung kommt aus der Hüfte, nicht aus den Knien.'],
    easier: 'Mit leichten Kurzhanteln.', harder: 'Auf einem Bein.', spec: '4x10 @ 80kg',
  }),
  ex({
    key: 'kreuzheben', name: 'Kreuzheben', aliases: ['deadlift', 'kreuzheben klassisch'], group: 'ruecken',
    muscles: 'ganzer Rücken, Po, Oberschenkel hinten', equipment: 'langhantel', level: 3, bodyweight: false,
    steps: ['Füße hüftbreit, Stange über der Fußmitte.', 'Runter zur Stange, Hände außen neben den Knien, Rücken gerade.', 'Bauch fest, Stange nah am Körper hochziehen, Beine drücken.', 'Oben aufrecht stehen, kontrolliert wieder absetzen.'],
    cues: ['Nie mit rundem Rücken ziehen.', 'Stange bleibt nah an den Schienbeinen.', 'Leicht anfangen und Technik lernen.'],
    easier: 'Rumänisches Kreuzheben mit Kurzhanteln.', harder: 'Mehr Gewicht, weniger Wiederholungen.', spec: '5x5 @ 120kg',
  }),
  ex({
    key: 'hip-thrust', name: 'Hip Thrust', aliases: ['hip thrusts', 'hüftheben', 'glute bridge', 'beckenheben'], group: 'beine',
    muscles: 'Po, Oberschenkel hinten', equipment: 'ohne', level: 1, bodyweight: true,
    steps: ['Oberer Rücken an eine Bank oder rücklings auf den Boden, Füße aufgestellt.', 'Po fest anspannen und Hüfte hochdrücken, bis Oberkörper und Oberschenkel eine Linie sind.', 'Oben kurz halten.', 'Langsam absenken.'],
    cues: ['Kein Hohlkreuz oben, Rippen unten lassen.', 'Druck über die Fersen.'],
    easier: 'Auf dem Boden (Beckenheben).', harder: 'Mit Gewicht auf der Hüfte oder einbeinig.', spec: '4x15',
  }),
  ex({
    key: 'wadenheben', name: 'Wadenheben', aliases: ['calf raises', 'waden'], group: 'beine',
    muscles: 'Waden', equipment: 'ohne', level: 1, bodyweight: true,
    steps: ['Mit den Fußballen auf eine Stufe stellen, Fersen hängen frei.', 'Ganz hoch auf die Zehenspitzen drücken.', 'Oben kurz halten, langsam ganz tief absenken.'],
    cues: ['Volle Bewegung, nicht wippen.'],
    easier: 'Auf flachem Boden, an der Wand halten.', harder: 'Einbeinig oder mit Kurzhantel.', spec: '4x20',
  }),
  ex({
    key: 'beinpresse', name: 'Beinpresse', aliases: ['leg press', 'beinpresse maschine', 'beinpressen'], group: 'beine',
    muscles: 'Oberschenkel vorne, Po', equipment: 'geraet', level: 2, bodyweight: false,
    steps: ['Hinsetzen, Rücken und Po fest an die Lehne, Füße schulterbreit mittig auf die Platte.', 'Sicherung lösen, Platte kontrolliert zu dir kommen lassen, bis die Knie etwa im rechten Winkel sind.', 'Über die ganze Fußsohle kraftvoll wegdrücken.', 'Oben die Knie nicht ganz durchstrecken, dann die nächste Wiederholung.'],
    cues: ['Po bleibt unten an der Lehne, sonst rundet der untere Rücken.', 'Knie zeigen in Richtung Zehen.', 'Volle Bewegung, nicht nur halb.'],
    easier: 'Weniger Gewicht, dafür sauber und tief.', harder: 'Langsam runter (3 Sekunden) oder einbeinig.', spec: '10x10 @ 150kg',
  }),

  // ---------- Brust ----------
  ex({
    key: 'liegestuetz', name: 'Liegestütz', aliases: ['liegestütze', 'liegestütz', 'push ups', 'pushups', 'push-up'], group: 'brust',
    muscles: 'Brust, Trizeps, vordere Schulter, Rumpf', equipment: 'ohne', level: 1, bodyweight: true,
    steps: ['Hände etwas weiter als schulterbreit, Körper gerade wie ein Brett.', 'Brust kontrolliert Richtung Boden senken, Ellbogen etwa schräg nach hinten.', 'Kräftig wieder hochdrücken.'],
    cues: ['Bauch und Po fest, kein Durchhängen.', 'Kopf in Verlängerung der Wirbelsäule.'],
    easier: 'Hände erhöht auf eine Bank oder auf den Knien.', harder: 'Füße erhöht oder langsamer runter.', spec: '4x15-20',
  }),
  ex({
    key: 'bankdruecken', name: 'Bankdrücken', aliases: ['bankdrücken', 'bench press', 'bankdrücken langhantel'], group: 'brust',
    muscles: 'Brust, Trizeps, vordere Schulter', equipment: 'langhantel', level: 2, bodyweight: false,
    steps: ['Auf die Bank legen, Augen unter der Stange, Füße fest am Boden.', 'Schulterblätter zusammen und nach unten ziehen.', 'Stange kontrolliert zur unteren Brust senken.', 'Nach oben drücken, bis die Arme fast gestreckt sind.'],
    cues: ['Bei schwerem Gewicht mit Partner oder Sicherung.', 'Po bleibt auf der Bank.'],
    easier: 'Mit Kurzhanteln oder weniger Gewicht.', harder: 'Langsam runter, kurz unten halten.', spec: '4x8 @ 80kg',
  }),
  ex({
    key: 'kurzhantel-bankdruecken', name: 'Kurzhantel-Bankdrücken', aliases: ['kurzhantel bankdrücken', 'dumbbell press', 'kh bankdrücken'], group: 'brust',
    muscles: 'Brust, Trizeps, vordere Schulter', equipment: 'kurzhantel', level: 1, bodyweight: false,
    steps: ['Auf der Bank liegen, Kurzhanteln über der Brust.', 'Langsam seitlich neben die Brust senken.', 'Wieder nach oben zusammendrücken.'],
    cues: ['Handgelenke gerade.', 'Ellbogen nicht ganz zur Seite, eher schräg.'],
    easier: 'Leichtere Hanteln.', harder: 'Auf der Schrägbank.', spec: '4x10 @ 30kg',
  }),
  ex({
    key: 'dips', name: 'Dips', aliases: ['dip', 'barrenstütz'], group: 'brust',
    muscles: 'Trizeps, untere Brust, Schultern', equipment: 'stange', level: 2, bodyweight: true,
    steps: ['Am Barren mit gestreckten Armen stützen.', 'Oberkörper leicht nach vorne, Ellbogen beugen und absenken.', 'Bis die Oberarme etwa waagrecht sind.', 'Wieder hochdrücken.'],
    cues: ['Schultern weg von den Ohren.', 'Nicht zu tief, wenn es in der Schulter zieht.'],
    easier: 'An einer Bank (Füße am Boden).', harder: 'Mit Zusatzgewicht.', spec: '4x10-15',
  }),

  // ---------- Rücken ----------
  ex({
    key: 'klimmzuege', name: 'Klimmzüge', aliases: ['klimmzug', 'pull ups', 'pullups', 'chin ups'], group: 'ruecken',
    muscles: 'breiter Rücken, Bizeps', equipment: 'stange', level: 3, bodyweight: true,
    steps: ['An die Stange hängen, Hände etwas weiter als schulterbreit.', 'Schulterblätter nach unten ziehen.', 'Brust zur Stange ziehen, bis das Kinn darüber ist.', 'Kontrolliert wieder ganz runter.'],
    cues: ['Nicht schwingen.', 'Ganz unten die Arme fast strecken.'],
    easier: 'Mit Gummiband oder nur langsam ablassen.', harder: 'Mit Zusatzgewicht.', spec: '4x8-10',
  }),
  ex({
    key: 'rudern-kurzhantel', name: 'Rudern mit Kurzhantel', aliases: ['kurzhantelrudern', 'einarmiges rudern', 'dumbbell row', 'rudern'], group: 'ruecken',
    muscles: 'mittlerer Rücken, hintere Schulter, Bizeps', equipment: 'kurzhantel', level: 1, bodyweight: false,
    steps: ['Eine Hand und ein Knie auf die Bank, Rücken gerade.', 'Hantel hängt unter der Schulter.', 'Ellbogen nah am Körper nach hinten oben ziehen.', 'Langsam ablassen.'],
    cues: ['Nicht aufdrehen, Oberkörper bleibt ruhig.', 'Schulterblatt zur Wirbelsäule ziehen.'],
    easier: 'Leichtere Hantel.', harder: 'Oben kurz halten.', spec: '4x10 @ 30kg',
  }),
  ex({
    key: 'langhantel-rudern', name: 'Langhantel-Rudern', aliases: ['vorgebeugtes rudern', 'barbell row', 'langhantel rudern'], group: 'ruecken',
    muscles: 'ganzer Rücken, Bizeps', equipment: 'langhantel', level: 2, bodyweight: false,
    steps: ['Stange halten, Oberkörper aus der Hüfte nach vorne beugen, Rücken gerade.', 'Stange zum Bauchnabel ziehen.', 'Kontrolliert ablassen.'],
    cues: ['Kein Schwung aus dem Rücken.', 'Knie leicht gebeugt.'],
    easier: 'Rudern mit Kurzhantel.', harder: 'Oben 2 Sekunden halten.', spec: '4x10 @ 70kg',
  }),
  ex({
    key: 'latzug', name: 'Latzug', aliases: ['lat pulldown', 'latziehen'], group: 'ruecken',
    muscles: 'breiter Rücken, Bizeps', equipment: 'geraet', level: 1, bodyweight: false,
    steps: ['Am Gerät sitzen, Stange breit greifen.', 'Brust raus, Stange zur oberen Brust ziehen.', 'Langsam wieder nach oben lassen.'],
    cues: ['Nicht nach hinten lehnen und reißen.', 'Ellbogen zeigen nach unten.'],
    easier: 'Weniger Gewicht.', harder: 'Klimmzüge.', spec: '4x10 @ 70kg',
  }),
  ex({
    key: 'rudern-kabel', name: 'Rudern am Kabel', aliases: ['kabelrudern', 'seated row', 'rudern sitzend'], group: 'ruecken',
    muscles: 'mittlerer Rücken, Bizeps', equipment: 'geraet', level: 1, bodyweight: false,
    steps: ['Aufrecht sitzen, Füße gegen die Platte.', 'Griff zum Bauch ziehen, Schulterblätter zusammen.', 'Langsam nach vorne lassen.'],
    cues: ['Oberkörper bleibt fast ruhig.'],
    easier: 'Weniger Gewicht.', harder: 'Oben kurz halten.', spec: '4x12 @ 60kg',
  }),

  // ---------- Schultern ----------
  ex({
    key: 'schulterdruecken', name: 'Schulterdrücken', aliases: ['schulterdrücken', 'overhead press', 'military press', 'shoulder press'], group: 'schultern',
    muscles: 'Schultern, Trizeps', equipment: 'kurzhantel', level: 2, bodyweight: false,
    steps: ['Stehend oder sitzend, Hanteln auf Schulterhöhe.', 'Bauch und Po fest.', 'Nach oben drücken, bis die Arme fast gestreckt sind.', 'Kontrolliert zurück auf Schulterhöhe.'],
    cues: ['Kein Hohlkreuz.', 'Kopf bleibt ruhig.'],
    easier: 'Sitzend mit Lehne.', harder: 'Mit Langhantel stehend.', spec: '4x10 @ 24kg',
  }),
  ex({
    key: 'seitheben', name: 'Seitheben', aliases: ['lateral raises', 'seitheben kurzhantel'], group: 'schultern',
    muscles: 'seitliche Schulter', equipment: 'kurzhantel', level: 1, bodyweight: false,
    steps: ['Aufrecht stehen, Hanteln neben dem Körper.', 'Arme leicht gebeugt seitlich bis Schulterhöhe heben.', 'Langsam senken.'],
    cues: ['Leichtes Gewicht, kein Schwung.', 'Schultern nicht hochziehen.'],
    easier: 'Mit Wasserflaschen.', harder: 'Oben kurz halten.', spec: '4x12-15 @ 10kg',
  }),
  ex({
    key: 'face-pulls', name: 'Face Pulls', aliases: ['face pull'], group: 'schultern',
    muscles: 'hintere Schulter, oberer Rücken', equipment: 'geraet', level: 1, bodyweight: false,
    steps: ['Seil am Kabel auf Kopfhöhe greifen.', 'Zum Gesicht ziehen, Hände dabei auseinander.', 'Langsam zurück.'],
    cues: ['Ellbogen hoch.', 'Gut für eine gesunde Haltung.'],
    easier: 'Mit Gummiband.', harder: 'Oben kurz halten.', spec: '4x15 @ 25kg',
  }),

  // ---------- Arme ----------
  ex({
    key: 'bizeps-curls', name: 'Bizeps-Curls', aliases: ['bizepscurls', 'curls', 'bizeps curl', 'hammer curls'], group: 'arme',
    muscles: 'Bizeps', equipment: 'kurzhantel', level: 1, bodyweight: false,
    steps: ['Aufrecht stehen, Hanteln neben dem Körper.', 'Unterarme hochbeugen, Ellbogen bleiben am Körper.', 'Langsam ganz ablassen.'],
    cues: ['Kein Schwung aus dem Rücken.'],
    easier: 'Leichtere Hanteln.', harder: 'Langsam runter (3 Sekunden).', spec: '4x10-12 @ 16kg',
  }),
  ex({
    key: 'trizeps-druecken', name: 'Trizeps-Drücken', aliases: ['trizepsdrücken', 'trizeps drücken', 'pushdown', 'trizeps am kabel'], group: 'arme',
    muscles: 'Trizeps', equipment: 'geraet', level: 1, bodyweight: false,
    steps: ['Am Kabel stehen, Seil oder Stange von oben greifen.', 'Ellbogen am Körper, Unterarme nach unten strecken.', 'Langsam zurück bis etwa rechter Winkel.'],
    cues: ['Ellbogen bleiben still.'],
    easier: 'Weniger Gewicht.', harder: 'Einarmig.', spec: '4x12 @ 30kg',
  }),

  // ---------- Rumpf ----------
  ex({
    key: 'plank', name: 'Plank', aliases: ['unterarmstütz', 'planke', 'brett'], group: 'rumpf',
    muscles: 'Bauch, ganzer Rumpf', equipment: 'ohne', level: 1, bodyweight: true,
    steps: ['Auf die Unterarme stützen, Ellbogen unter den Schultern.', 'Körper gerade vom Kopf bis zu den Fersen.', 'Bauch und Po fest, ruhig atmen und halten.'],
    cues: ['Hüfte nicht zu hoch und nicht durchhängen.'],
    easier: 'Auf den Knien.', harder: 'Ein Bein oder einen Arm heben.', spec: '3x60s',
  }),
  ex({
    key: 'seitstuetz', name: 'Seitstütz', aliases: ['side plank', 'seitlicher unterarmstütz'], group: 'rumpf',
    muscles: 'seitlicher Bauch, Hüfte', equipment: 'ohne', level: 1, bodyweight: true,
    steps: ['Seitlich auf einen Unterarm stützen, Beine gestreckt.', 'Hüfte anheben, bis der Körper eine Linie ist.', 'Halten, dann Seite wechseln.'],
    cues: ['Hüfte nicht absinken lassen.'],
    easier: 'Unteres Knie am Boden.', harder: 'Oberes Bein heben.', spec: '3x45s',
  }),
  ex({
    key: 'beinheben', name: 'Beinheben', aliases: ['beinheben liegend', 'leg raises', 'beinheben hängend'], group: 'rumpf',
    muscles: 'unterer Bauch, Hüftbeuger', equipment: 'ohne', level: 2, bodyweight: true,
    steps: ['Auf dem Rücken liegen, Hände neben dem Po.', 'Unteren Rücken in den Boden drücken.', 'Gestreckte Beine bis senkrecht heben.', 'Langsam senken, ohne den Boden zu berühren.'],
    cues: ['Unterer Rücken bleibt am Boden.'],
    easier: 'Mit angewinkelten Knien.', harder: 'Hängend an der Stange.', spec: '4x12-15',
  }),
  ex({
    key: 'dead-bug', name: 'Dead Bug', aliases: ['deadbug', 'käfer'], group: 'rumpf',
    muscles: 'tiefer Bauch, Rumpf-Stabilität', equipment: 'ohne', level: 1, bodyweight: true,
    steps: ['Auf dem Rücken, Arme zur Decke, Knie im rechten Winkel über der Hüfte.', 'Rechten Arm und linkes Bein langsam strecken und senken.', 'Zurück und Seite wechseln.'],
    cues: ['Unterer Rücken bleibt die ganze Zeit am Boden.', 'Langsam und ruhig atmen.'],
    easier: 'Nur die Beine bewegen.', harder: 'Mit leichtem Gewicht in den Händen.', spec: '3x12',
  }),
  ex({
    key: 'crunches', name: 'Crunches', aliases: ['crunch', 'bauchpresse'], group: 'rumpf',
    muscles: 'gerader Bauch', equipment: 'ohne', level: 1, bodyweight: true,
    steps: ['Auf dem Rücken, Knie angewinkelt, Hände an den Schläfen.', 'Schultern vom Boden rollen, Bauch zusammenziehen.', 'Langsam zurück.'],
    cues: ['Nicht am Kopf ziehen.', 'Kleine Bewegung reicht.'],
    easier: 'Arme nach vorne strecken.', harder: 'Oben kurz halten.', spec: '4x20',
  }),
  ex({
    key: 'seitbeugen', name: 'Seitbeugen', aliases: ['seitbeuge', 'seitliches rumpfheben', 'side bends', 'side bend'], group: 'rumpf',
    muscles: 'seitlicher Bauch', equipment: 'kurzhantel', level: 1, bodyweight: false, bothSides: true,
    steps: ['Aufrecht stehen, eine Hantel in einer Hand, die andere Hand an der Hüfte.', 'Oberkörper langsam zur Seite der Hantel neigen.', 'Mit dem seitlichen Bauch wieder aufrichten.', 'Alle Wiederholungen, dann Seite wechseln.'],
    cues: ['Nur zur Seite, nicht nach vorne oder hinten.', 'Nur eine Hantel, sonst gleicht die zweite das Gewicht aus.'],
    easier: 'Ohne Gewicht oder mit kleinerem Weg.', harder: 'Schwerere Hantel oder auf der Schrägbank für den Rücken.', spec: '3x12-15',
  }),

  // ---------- Beweglichkeit ----------
  ex({
    key: 'hueftbeuger-dehnen', name: 'Hüftbeuger dehnen', aliases: ['hüftbeuger dehnung', 'hip flexor stretch', 'hüftbeuger'], group: 'beweglichkeit',
    muscles: 'Hüftbeuger, Oberschenkel vorne', equipment: 'ohne', level: 1, bodyweight: true,
    steps: ['Ein Knie am Boden, anderer Fuß vorne aufgestellt.', 'Po anspannen und Hüfte sanft nach vorne schieben.', 'Halten, ruhig atmen, Seite wechseln.'],
    cues: ['Kein Hohlkreuz.', 'Ziehen ja, Schmerz nein.'],
    easier: 'Weniger weit nach vorne.', harder: 'Arm der Knie-Seite nach oben strecken.', spec: '2x45s',
  }),
  ex({
    key: 'brustwirbelsaeule', name: 'Brustwirbelsäule mobilisieren', aliases: ['bws mobilisation', 'brustwirbelsäule', 'thorax rotation', 'offenes buch'], group: 'beweglichkeit',
    muscles: 'oberer Rücken, Brust', equipment: 'ohne', level: 1, bodyweight: true,
    steps: ['Seitlich liegen, Knie angewinkelt, Arme nach vorne zusammen.', 'Oberen Arm wie ein Buch zur anderen Seite aufdrehen, Blick folgt.', 'Langsam zurück, Seite nach ein paar Wiederholungen wechseln.'],
    cues: ['Knie bleiben zusammen am Boden.'],
    easier: 'Kleinere Bewegung.', harder: 'Am Ende 2 Sekunden halten.', spec: '2x10',
  }),
  ex({
    key: 'schulterkreisen', name: 'Schulterkreisen', aliases: ['schultern kreisen', 'armkreisen'], group: 'beweglichkeit',
    muscles: 'Schultern, Nacken', equipment: 'ohne', level: 1, bodyweight: true,
    steps: ['Locker stehen.', 'Schultern langsam groß nach hinten kreisen, dann nach vorne.', 'Danach die Arme groß kreisen lassen.'],
    cues: ['Gut zum Aufwärmen vor dem Training.'],
    easier: 'Nur die Schultern.', harder: 'Mit leichtem Gummiband.', spec: '2x15',
  }),
  ex({
    key: 'oberschenkel-hinten-dehnen', name: 'Oberschenkel hinten dehnen', aliases: ['beinbeuger dehnen', 'hamstring stretch'], group: 'beweglichkeit',
    muscles: 'Oberschenkel hinten', equipment: 'ohne', level: 1, bodyweight: true,
    steps: ['Ein Bein gestreckt auf eine niedrige Erhöhung legen.', 'Mit geradem Rücken aus der Hüfte nach vorne beugen.', 'Halten, ruhig atmen, Seite wechseln.'],
    cues: ['Rücken gerade, nicht rund machen.'],
    easier: 'Knie leicht beugen.', harder: 'Zehen zu dir ziehen.', spec: '2x45s',
  }),
];

/** Name klein, ohne Akzente und Zeichen: „Bankdrücken“ und „bankdruecken“ sind gleich */
export function normName(s: string): string {
  return s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, ' ').trim();
}

const INDEX = new Map<string, CatalogExercise>();
for (const e of EXERCISES) for (const n of [e.key, e.name, ...e.aliases]) INDEX.set(normName(n), e);

/** Übung zu einem Namen aus einem Plan: genau, sonst ohne Zusätze in Klammern oder am Ende („Kniebeugen schwer“) */
export function findExercise(name: unknown): CatalogExercise | null {
  const n = normName(String(name ?? '').replace(/\(.*?\)/g, ''));
  if (!n) return null;
  const hit = INDEX.get(n);
  if (hit) return hit;
  const words = n.split(' ');
  for (let k = words.length - 1; k >= 1; k--) {
    const e = INDEX.get(words.slice(0, k).join(' '));
    if (e) return e;
  }
  return null;
}

export const getExercise = (key: string) => EXERCISES.find((e) => e.key === key) ?? null;

/** Erklärung als Text für den Bot (HTML wie bei Telegram, Text ist schon unbedenklich) */
export function exerciseText(e: CatalogExercise): string {
  return (
    `🏋️ <b>${e.name}</b>\n${GROUP_LABEL[e.group]} · ${e.muscles} · ${EQUIPMENT_LABEL[e.equipment]} · ${LEVEL_LABEL[e.level]}\n\n` +
    `<b>So geht's</b>\n${e.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\n` +
    `<b>Achte auf</b>\n${e.cues.map((c) => `• ${c}`).join('\n')}\n\n` +
    `⬇️ Leichter: ${e.easier}\n⬆️ Schwerer: ${e.harder}\n📋 Empfehlung: ${e.spec}`
  );
}
