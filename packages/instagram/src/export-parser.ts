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
export const MAX_ZIP_TOTAL_BYTES = 60 * 1024 * 1024;
export const MAX_ZIP_FILES = 20;

export function kindOfFile(filename: string): ListKind | null {
  const base = filename.split(/[\\/]/).pop() ?? '';
  if (base === 'following.json') return 'following';
  if (/^followers_\d+\.json$/.test(base)) return 'follower';
  return null;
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

/** Holt die relevanten Dateien aus einer Export-ZIP. Alles andere wird gar nicht erst entpackt. */
export function extractFromZip(zip: Uint8Array): { files: ExportFile[]; hasHtml: boolean } {
  let hasHtml = false;
  let entries: Record<string, Uint8Array>;
  // fflate entpackt jede Datei gleich nach dem Filter in einen Puffer genau der angegebenen Größe (originalSize),
  // mehr wird nie geschrieben. Darum reicht es, die angegebenen Größen zusammenzuzählen.
  let total = 0;
  let count = 0;
  let tooBig = false;
  try {
    entries = unzipSync(zip, {
      filter: (f) => {
        const base = f.name.split('/').pop() ?? '';
        if (/^(following|followers_\d+)\.html$/.test(base)) hasHtml = true;
        if (kindOfFile(f.name) === null) return false;
        if (tooBig || f.originalSize > MAX_JSON_BYTES || count + 1 > MAX_ZIP_FILES || total + f.originalSize > MAX_ZIP_TOTAL_BYTES) {
          tooBig = true;
          return false;
        }
        count++;
        total += f.originalSize;
        return true;
      },
    });
  } catch {
    throw new ExportError('Die ZIP-Datei lässt sich nicht öffnen. Ist sie vollständig heruntergeladen?');
  }
  if (tooBig) {
    throw new ExportError('Die ZIP-Datei ist zu groß oder enthält zu viele Listen. Wähle beim Export nur „Follower und gefolgte Personen“ aus.');
  }
  const files = Object.entries(entries).map(([name, bytes]) => ({
    name,
    kind: kindOfFile(name)!,
    text: new TextDecoder().decode(bytes),
  }));
  return { files, hasHtml };
}

/**
 * Datum der Export-Dateien in der ZIP (neuester Eintrag following.json / followers_N.json),
 * aus dem Inhaltsverzeichnis am Ende der ZIP. null, wenn nicht lesbar.
 */
export function zipDate(zip: Uint8Array): Date | null {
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
    if (kindOfFile(name) && date) {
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
