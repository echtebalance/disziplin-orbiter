// Wie viel vom Körpergewicht eine Körpergewichtsübung bewegt (docs/VERLAUF_UND_KOERPERANTEIL_ENTWURF.md, Teil 2).
// Gerundete Faustwerte nach üblichen Körperteil-Anteilen, keine Messung. Erkannt wird am Namen; unbekannt = 100 %.
import { findExercise, normName } from './exercise-catalog.ts';
import { volume, type SetRow } from './parse.ts';

const LEGS = /(beine?|knie) ?(an)?heben|(leg|knee) ?raise/;
const BAR = '(klimmzug|pull ?up|chin ?up|dips?) ?(stange|stangen|bar|bars|station|staender|turm|tower|geraet|geruest|gestell|buegel|barren|rack|rig)';
const SECS = '(\\d+ )?[1-5] ?(s|sek|sekunden?|sec|secs|seconds?)';
const at = new RegExp(`\\b(an|am|in|im|auf|from|on|at) ((der|dem|den|einer|einem|the|a) )?${BAR}\\b`, 'g');
const bare = new RegExp(`\\b${BAR}\\b`, 'g');
const pauseA = new RegExp(`\\b${SECS} ((lang|kurz|oben|unten|top|bottom) )*(halten|hold)\\b`, 'g');
const pauseB = new RegExp(`\\b(halten|hold) ${SECS}\\b`, 'g');

/** Zusätze, die nicht sagen, welche Übung es ist: Gerät, kurze Pause, Band, Dehnung am Ende der Bewegung. w = Name in Wörtern („sit ups“) */
function clean(w: string): string {
  let t = w
    .replace(/\b(toes?|zehen) (to|2|zur|zu|an) ((the|der|die) )?(pull ?up ?bar|klimmzug ?stange)\b/g, 'toes to bar')
    .replace(at, ' '); // „Beinheben an der Klimmzugstange“
  if (LEGS.test(t) || /hang|haengen|crunch|sit ?up/.test(t)) t = t.replace(bare, ' '); // „Leg Raises Pull-up Bar“
  t = t
    .replace(pauseA, ' ').replace(pauseB, ' ') // „3 Sek halten“: Pause bis 5 Sekunden, die Übung bleibt eine Bewegung
    .replace(/\bkurz ((oben|unten) )?halten\b/g, ' ')
    .replace(/\b((mit|zum) )?festhalten\b/g, ' ')
    .replace(/\b((mit|with) )?(dehn|dehnungs|stretch) ?(band|baend\w*)\b/g, ' ')
    .replace(/\b((mit|with|und|inkl|plus) (\w+ ){0,2}|volle[rn]? |tiefe[rn]? |komplette[rn]? )(dehnung|stretch)\b/g, ' ')
    .replace(/(?<=\w )(im|am|in|aus dem|from) (dead ?)?(hang|haengen)\b/g, ' '); // „Knie anziehen im Hang“
  if (LEGS.test(t)) t = t.replace(/\b((im|in) )?(barrenstuetz|armstuetz)\b|\b(im|in) (unterarmstuetz|stuetz)\b/g, ' ');
  return t.replace(/ +/g, ' ').trim();
}

/** „… Beine 90 Grad halten“, „… Gewicht vor der Brust halten“: gehalten wird etwas nebenbei */
const ASIDE = /\b(beine?|fuesse|knie|gewicht|hantel|kurzhantel|scheibe|spannung|ruecken|kopf|arme?|ellbogen)( \w+){0,3} halten\b/g;

/**
 * Reihenfolge zählt: das Genauere zuerst. w = Name in Wörtern („sit ups“), c = ohne Leerzeichen („situps“).
 * 0 = wird gehalten oder gedehnt, zählt nicht ins Volumen.
 */
const RULES: { share: number; hit: (w: string, c: string) => boolean }[] = [
  { share: 1, hit: (w, c) => /burpee|aufsteig/.test(c) || /\bstep ?ups?\b/.test(w) },
  { share: 0, hit: (w, c) => /\b(\w*halten|holds?|isometri\w*|mobility)\b/.test(w) || (/\bstatisch/.test(w) && !/ausfallschritt/.test(c)) || /(pushup|liegestuetz)plank|wandsitz|wallsit(?!up)|dehn|stretch|mobilis|kreisen|kindhaltung|katzekuh|hueftoeffner/.test(c) },
  { share: 0, hit: (_w, c) => /plank|unterarmstuetz|seitstuetz/.test(c) && !/pushup|liegestuetz/.test(c) },
  { share: 0, hit: (w, c) => /^\w*haengen\b|\w*haengen$|\bhangs?$|\b(dead|active|passive) ?hangs?\b/.test(w) && !/klimmz|pullup|chinup|muscleup|heben|raise|toe|t2b|ttb|crunch|situp|dips|anziehen/.test(c) },
  { share: 0.95, hit: (_w, c) => /handstand.*(liegestuetz|push|druecken)|(liegestuetz|pushup|druecken).*handstand|hspu/.test(c) },
  { share: 0, hit: (_w, c) => /handstand/.test(c) },
  { share: 0.45, hit: (w, c) => /\b(t2b|ttb)\b/.test(w) || /toes?(to|2)(the)?bar|zehenzurstange/.test(c) },
  { share: 0.6, hit: (w, c) => /\b(rudern|rows?)\b.*\b(reck\w*|ringen?|trx|schlingen\w*)\b|\b(ringe?|trx|schlingen\w*)\b.*\b(rudern|rows?)\b|\b(klimmz\w*|pull ?ups?) (schraeg|horizontal|waage?recht)\b/.test(w) || /australi|aussie|(schraeg|horizontal|waage?recht)(e|er|en|es)?(klimmz|pullup)|invertedrow|bodyweightrow|umgekehrtesrudern|(reck|ring)rudern/.test(c) },
  { share: 0.6, hit: (w, c) => /\bdips?\b.*(bank\b|bankkante|baenke|\bbench|stuhl|stuehle|\bchairs?\b|couch|sofa|hocker|kiste|\bbox\b)/.test(w) || /(bank|bench|stuhl|chair)dips?/.test(c) },
  { share: 0.6, hit: (_w, c) => /hipthrust|huefte?(an)?heben|(glute|hip)bridge|beckenheben/.test(c) },
  { share: 0.5, hit: (w, c) => /liegestuetz|pushup/.test(c) && (/\b(auf|on|from|mit|von|vom|im) ((den|dem|die|the|beiden) )?(knien?|knees?)\b(?! (zu|zum|zur|to|an|hoch))|\bkniee?nd\w*|\bkneeling\b|\bknie ?liegestuetz|\bknees? ?push/.test(w) || /\b(liegestuetz\w*|push ?ups?) ((eng|weit|breit|schmal)\w* )?(knien?|knees?)\b(?! (zu|zum|zur|to|an|hoch))/.test(w)) },
  { share: 0.95, hit: (w, c) => /klimmz|pullup|chinup|muscleup|barrenstuetz|wadenheben|calfraise|^waden$/.test(c) || /dips?\b/.test(w.replace(/\bhip dips?\b/g, '')) },
  { share: 0.65, hit: (_w, c) => /liegestuetz|pushup|situp|rueckenstreck|hyperextension|backextension/.test(c) },
  { share: 0.9, hit: (w, c) => /kniebeuge|squat|ausfallschritt/.test(c) || /\blunges?\b/.test(w) },
  { share: 0.35, hit: (w) => LEGS.test(w) },
  { share: 0.3, hit: (_w, c) => /crunch|bauchpresse/.test(c) },
  { share: 0.2, hit: (_w, c) => /deadbug|toterkaefer/.test(c) },
];

const byRule = (w: string) => RULES.find((r) => r.hit(w, w.replace(/ /g, '')))?.share ?? null;

const byName = (name: string): number | null => {
  const w = clean(normName(name.slice(0, 200).normalize('NFC')));
  const share = byRule(w);
  return share === 0 ? byRule(w.replace(ASIDE, ' ').replace(/ +/g, ' ').trim()) ?? 0 : share;
};

/** Bewegter Anteil vom Körpergewicht, 0 bis 1. Erst der Name selbst, dann der Name im Übungskatalog, sonst 1 */
export function bodyShare(name: string): number {
  const direct = byName(name);
  if (direct !== null) return direct;
  const ex = findExercise(name);
  if (!ex) return 1;
  if (ex.group === 'beweglichkeit') return /heben|raise/i.test(name) ? 1 : 0; // „Hüftbeuger heben“ ist keine Dehnung
  return byName(ex.name) ?? 1;
}

/**
 * Volumen in kg für eine Übung; bodyKg = Körpergewicht (0 = unbekannt), zählt nur mit KG-Haken und nur mit dem bewegten Anteil.
 * sides = 2 bei „L+R“: die Wiederholungen stehen je Seite da, gemacht wurde beides.
 */
export function exerciseVolume(rows: SetRow[], name: string, bodyweight: boolean, bodyKg: number, sides = 1): number {
  if (!bodyweight) return volume(rows) * sides;
  const share = bodyShare(name);
  return share === 0 ? 0 : volume(rows, bodyKg * share) * sides;
}

/** Text für Seite und Bot: „rechnet mit 65 % vom Körpergewicht (52 kg)“ */
export function shareText(name: string, bodyKg: number): string {
  const share = bodyShare(name);
  if (share === 0) return 'wird gehalten, zählt nicht ins Volumen';
  const kg = bodyKg ? ` (${Math.round(bodyKg * share)} kg)` : '';
  return `Volumen rechnet mit ${Math.round(share * 100)} % vom Körpergewicht${kg}`;
}
