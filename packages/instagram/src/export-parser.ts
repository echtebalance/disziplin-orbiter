// Liest den Instagram-Datenexport ("Deine Informationen herunterladen", Format JSON).
// Relevante Dateien: following.json und followers_1.json, followers_2.json, ...
// Die Struktur hat sich in den letzten Jahren mehrmals geändert; der Parser akzeptiert
// alle bekannten Varianten (übernommen aus jarvis-satellite/ig-cleanup.js).
import { unzipSync } from 'fflate';

export type ListKind = 'follower' | 'following';

export interface ExportEntry {
  username: string;
  followedAt: Date | null;
}

export class ExportError extends Error {}

const MAX_JSON_BYTES = 30 * 1024 * 1024; // Schutz vor übergroßen bzw. präparierten Dateien
/** Gegen ZIP-Bomben: alle passenden Dateien zusammen höchstens so groß (entpackt) und höchstens so viele */
export const MAX_ZIP_TOTAL_BYTES = 30 * 1024 * 1024;
export const MAX_ZIP_FILES = 20;

export function kindOfFile(filename: string): ListKind | null {
  const base = filename.split(/[\\/]/).pop() ?? '';
  if (base === 'following.json') return 'following';
  if (/^followers_\d+\.json$/.test(base)) return 'follower';
  return null;
}

// ---------- Weitere Dateien für die Like-Runde (docs/LIKE_RUNDE_ENTWURF.md) ----------

/**
 * liked_post / liked_story = da hast du schon gelikt, liked_comment = deren Kommentar hast du gelikt,
 * suggested = von Instagram vorgeschlagen und angesehen, searched = gesucht, der Rest = nie vorschlagen.
 */
export const ACTIVITY_SOURCES = [
  'liked_post', 'liked_story', 'liked_comment', 'suggested', 'searched', 'blocked', 'restricted', 'not_interested', 'dismissed',
] as const;
export type ActivitySource = (typeof ACTIVITY_SOURCES)[number];

/** Gegen ZIP-Bomben, getrennt von den Follower-Listen: ist die Aktivität zu groß, fällt nur sie weg */
export const MAX_ACTIVITY_FILES = 20;
export const MAX_ACTIVITY_TOTAL_BYTES = 40 * 1024 * 1024;

/** Instagram ändert die Dateinamen immer wieder: alle bekannten Namen (Ordner egal). Nachrichten und Kontakte nie. */
export function activityKindOfFile(filename: string): ActivitySource | null {
  const base = (filename.split(/[\\/]/).pop() ?? '').toLowerCase();
  if (base === 'liked_posts.json') return 'liked_post';
  if (base === 'story_likes.json') return 'liked_story';
  if (base === 'liked_comments.json') return 'liked_comment';
  if (/^suggested_(profiles|accounts)_viewed\.json$/.test(base)) return 'suggested';
  if (/^(account|profile)_searches\.json$/.test(base)) return 'searched';
  if (/^blocked_(profiles|accounts)\.json$/.test(base)) return 'blocked';
  if (/^restricted_(profiles|accounts)\.json$/.test(base)) return 'restricted';
  if (/^accounts_you.?re_not_interested_in\.json$/.test(base)) return 'not_interested';
  if (base === 'removed_suggestions.json') return 'dismissed';
  return null;
}

export interface ActivityEntry {
  username: string;
  at: Date | null;
}

// Schlüssel, unter denen der Name des anderen Kontos steht (englisch und deutsch, je nach Sprache des Exports)
const NAME_KEYS = ['Username', 'Benutzername', 'Media Owner', 'Medieninhaber', 'Owner', 'Inhaber', 'Author', 'Autor', 'Search', 'Suche', 'Suchbegriff'];
const NAME_LABELS = new Set(NAME_KEYS);
const PROFILE_URL = /^https?:\/\/(?:www\.)?instagram\.com\/(?:_u\/)?([A-Za-z0-9._]{1,30})\/?(?:[?#].*)?$/;

/** Name in label_values (Exporte ab etwa 2025): { label: 'Username', value: '…' }, auch verschachtelt */
function fromLabels(v: unknown, depth = 0): string {
  if (depth > 6 || !v || typeof v !== 'object') return '';
  if (Array.isArray(v)) {
    for (const x of v) {
      const n = fromLabels(x, depth + 1);
      if (n) return n;
    }
    return '';
  }
  const o = v as Record<string, unknown>;
  if (typeof o.label === 'string' && NAME_LABELS.has(o.label) && typeof o.value === 'string') {
    const n = clean(o.value);
    if (VALID_USERNAME.test(n)) return n;
  }
  for (const x of Object.values(o)) {
    if (x && typeof x === 'object') {
      const n = fromLabels(x, depth + 1);
      if (n) return n;
    }
  }
  return '';
}

/**
 * Liest eine Aktivitäts-Datei aus dem Export. Drei bekannte Aufbauten: title + string_list_data (älter),
 * string_map_data (z. B. „Media Owner“, „Search“) und label_values (neuer). Behalten wird nur Name und Zeit.
 */
export function parseActivityJson(text: string): ActivityEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ExportError('Die Datei ist kein gültiges JSON.');
  }
  // Liste direkt oder unter einem Schlüssel wie likes_media_likes, relationships_blocked_users …
  const list: unknown[] = Array.isArray(data)
    ? data
    : data && typeof data === 'object'
      ? Object.values(data as Record<string, unknown>).filter(Array.isArray).flat()
      : [];
  if (!list.length && !(data && typeof data === 'object')) throw new ExportError('Unbekanntes Dateiformat, keine Liste gefunden.');

  const out: ActivityEntry[] = [];
  for (const e of list as any[]) {
    if (!e || typeof e !== 'object') continue;
    const s = Array.isArray(e.string_list_data) ? e.string_list_data[0] ?? {} : {};
    const m = e.string_map_data && typeof e.string_map_data === 'object' ? (e.string_map_data as Record<string, any>) : {};
    const hrefs = [s.href, ...Object.values(m).map((x) => x?.href)].filter((h): h is string => typeof h === 'string');
    const candidates = [
      clean(e.title),
      ...NAME_KEYS.map((k) => clean(m[k]?.value)),
      fromLabels(e.label_values),
      clean(s.value),
      ...hrefs.map((h) => clean(PROFILE_URL.exec(h)?.[1])),
    ];
    const username = candidates.find((n) => VALID_USERNAME.test(n));
    if (!username) continue;
    const times = [s.timestamp, e.timestamp, ...Object.values(m).map((x) => x?.timestamp)].map(Number).filter((t) => Number.isFinite(t) && t > 0);
    out.push({ username, at: times.length ? new Date(Math.max(...times) * 1000) : null });
  }
  return out;
}

export interface ActivityFile {
  name: string;
  source: ActivitySource;
  text: string;
}

const clean = (s: unknown) => String(s ?? '').toLowerCase().trim().replace(/^@/, '');
const fromHref = (h: unknown) =>
  clean(String(h ?? '').split('?')[0]!.replace(/\/$/, '').split('/').pop());

// Instagram-Benutzernamen: Buchstaben, Ziffern, Punkt, Unterstrich, max. 30 Zeichen
const VALID_USERNAME = /^[a-z0-9._]{1,30}$/;

/** Wandelt den Inhalt einer following.json / followers_N.json in Einträge um. */
export function parseListJson(text: string, kind: ListKind): ExportEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ExportError('Die Datei ist kein gültiges JSON. Hast du beim Export „JSON“ statt „HTML“ gewählt?');
  }
  const key = kind === 'following' ? 'relationships_following' : 'relationships_followers';
  const list: unknown = Array.isArray(data) ? data : (data as Record<string, unknown> | null)?.[key];
  if (!Array.isArray(list)) throw new ExportError('Unbekanntes Dateiformat, keine Liste gefunden.');

  const out: ExportEntry[] = [];
  for (const e of list as any[]) {
    const s = e?.string_list_data?.[0] ?? {};
    const username = clean(e?.title) || clean(s.value) || fromHref(s.href);
    if (!VALID_USERNAME.test(username)) continue;
    const ts = Number(s.timestamp);
    out.push({ username, followedAt: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : null });
  }
  return out;
}

export interface ExportFile {
  name: string;
  kind: ListKind;
  text: string;
}

/**
 * Holt die relevanten Dateien aus einer Export-ZIP. Alles andere wird gar nicht erst entpackt.
 * activity: auch die Dateien für die Like-Runde (eigene Grenzen; zu groß = nur sie fallen weg, activitySkipped).
 */
export function extractFromZip(
  zip: Uint8Array,
  opts: { activity?: boolean } = {},
): { files: ExportFile[]; activity: ActivityFile[]; activitySkipped: boolean; hasHtml: boolean } {
  let hasHtml = false;
  let entries: Record<string, Uint8Array>;
  // fflate entpackt gepackte Dateien in einen Puffer genau der angegebenen Größe (originalSize), mehr wird nie geschrieben.
  // Ungepackte kopiert es mit ihrer Größe in der ZIP (size), egal was angegeben ist. Darum zählt immer die größere von beiden.
  let total = 0;
  let count = 0;
  let tooBig = false;
  let actTotal = 0;
  let actCount = 0;
  let actTooBig = false;
  try {
    entries = unzipSync(zip, {
      filter: (f) => {
        const base = f.name.split('/').pop() ?? '';
        const size = Math.max(f.size, f.originalSize);
        if (/^(following|followers_\d+)\.html$/.test(base)) hasHtml = true;
        if (kindOfFile(f.name) === null) {
          if (!opts.activity || activityKindOfFile(f.name) === null) return false;
          if (actTooBig || size > MAX_JSON_BYTES || actCount + 1 > MAX_ACTIVITY_FILES || actTotal + size > MAX_ACTIVITY_TOTAL_BYTES) {
            actTooBig = true;
            return false;
          }
          actCount++;
          actTotal += size;
          return true;
        }
        if (tooBig || size > MAX_JSON_BYTES || count + 1 > MAX_ZIP_FILES || total + size > MAX_ZIP_TOTAL_BYTES) {
          tooBig = true;
          return false;
        }
        count++;
        total += size;
        return true;
      },
    });
  } catch {
    throw new ExportError('Die ZIP-Datei lässt sich nicht öffnen. Ist sie vollständig heruntergeladen?');
  }
  if (tooBig) {
    throw new ExportError('Die ZIP-Datei ist zu groß oder enthält zu viele Listen. Wähle beim Export nur „Follower und gefolgte Personen“ aus.');
  }
  const files: ExportFile[] = [];
  const activity: ActivityFile[] = [];
  for (const [name, bytes] of Object.entries(entries)) {
    const kind = kindOfFile(name);
    if (kind) files.push({ name, kind, text: new TextDecoder().decode(bytes) });
    else if (!actTooBig) activity.push({ name, source: activityKindOfFile(name)!, text: new TextDecoder().decode(bytes) });
  }
  return { files, activity, activitySkipped: actTooBig, hasHtml };
}

/**
 * Datum der Export-Dateien in der ZIP (neuester Eintrag following.json / followers_N.json, oder was match erkennt),
 * aus dem Inhaltsverzeichnis am Ende der ZIP. null, wenn nicht lesbar.
 */
export function zipDate(zip: Uint8Array, match: (name: string) => unknown = kindOfFile): Date | null {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  let best: Date | null = null;
  for (let n = 0; n < count && p + 46 <= zip.length; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const time = v.getUint16(p + 12, true);
    const date = v.getUint16(p + 14, true);
    const nameLen = v.getUint16(p + 28, true);
    const name = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLen));
    if (match(name) && date) {
      const d = new Date(Date.UTC((date >> 9) + 1980, ((date >> 5) & 15) - 1, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2));
      if (!best || d > best) best = d;
    }
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return best;
}

/** Datum im Dateinamen, z. B. instagram-name-2025-11-28-abc.zip */
export function dateFromName(name: string): Date | null {
  const m = /(20\d\d)-(\d\d)-(\d\d)/.exec(name);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return Number.isNaN(d.getTime()) || d.getUTCDate() !== +m[3]! ? null : d;
}

/** Fasst mehrere Dateien zu einer Follower- und einer Following-Liste zusammen (ohne Doppelte). */
export function mergeLists(parts: { kind: ListKind; entries: ExportEntry[] }[]) {
  const maps = { follower: new Map<string, ExportEntry>(), following: new Map<string, ExportEntry>() };
  for (const p of parts) for (const e of p.entries) if (!maps[p.kind].has(e.username)) maps[p.kind].set(e.username, e);
  return { followers: [...maps.follower.values()], following: [...maps.following.values()] };
}
