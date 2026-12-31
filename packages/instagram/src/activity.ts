// Aktivität aus dem Instagram-Export für die Like-Runde (docs/LIKE_RUNDE_ENTWURF.md):
// nur Benutzernamen, Zeit und Anzahl, keine Texte und keine Links. Ersetzt wird je Quelle, und nur,
// wenn der Export nicht älter ist als der gespeicherte. Ein Export ohne diese Quelle lässt sie stehen.
import type { Queryable } from '@echte-balance/db';
import { ExportError, parseActivityJson, type ActivityEntry, type ActivityFile, type ActivitySource } from './export-parser.ts';

export interface ActivitySourceResult {
  source: ActivitySource;
  count: number;
  /** new = übernommen, older = älter als der gespeicherte Stand, nicht übernommen */
  status: 'new' | 'older';
}

export interface ActivityResult {
  sources: ActivitySourceResult[];
  /** Dateien, die sich nicht lesen ließen (werden übersprungen) */
  failed: string[];
}

/** Liest die Dateien (außerhalb der Transaktion). Kaputte Dateien werden übersprungen, nicht der ganze Import. */
export function parseActivityFiles(files: ActivityFile[]): { parts: { source: ActivitySource; entries: ActivityEntry[] }[]; failed: string[] } {
  const parts: { source: ActivitySource; entries: ActivityEntry[] }[] = [];
  const failed: string[] = [];
  for (const f of files) {
    try {
      parts.push({ source: f.source, entries: parseActivityJson(f.text) });
    } catch (err) {
      if (!(err instanceof ExportError)) throw err;
      failed.push(f.name.split('/').pop() ?? f.name);
    }
  }
  return { parts, failed };
}

/** Speichert die Aktivität. Innerhalb einer Transaktion aufrufen. fileDate = Datum des Exports (ZIP), sonst neuester Eintrag. */
export async function importActivity(
  db: Queryable,
  accountId: number,
  parts: { source: ActivitySource; entries: ActivityEntry[] }[],
  fileDate: Date | null,
  failed: string[] = [],
): Promise<ActivityResult> {
  // je Quelle zusammenfassen: Anzahl und neuester Zeitpunkt pro Name
  const bySource = new Map<ActivitySource, Map<string, { n: number; at: number }>>();
  for (const p of parts) {
    const m = bySource.get(p.source) ?? new Map<string, { n: number; at: number }>();
    bySource.set(p.source, m);
    for (const e of p.entries) {
      const x = m.get(e.username) ?? { n: 0, at: 0 };
      x.n++;
      x.at = Math.max(x.at, e.at?.getTime() ?? 0);
      m.set(e.username, x);
    }
  }
  const sources: ActivitySourceResult[] = [];
  for (const [source, m] of bySource) {
    let newest = 0; // ohne Spread: bei vielen Likes zu viele Argumente
    for (const x of m.values()) if (x.at > newest) newest = x.at;
    const asOf = fileDate ?? (newest > 0 ? new Date(newest) : null);
    const { rows } = await db.query('SELECT as_of FROM instagram.activity_sources WHERE account_id = $1 AND source = $2', [accountId, source]);
    const stored: Date | null = rows[0]?.as_of ?? null;
    if (stored && asOf && asOf.getTime() < new Date(stored).getTime()) {
      sources.push({ source, count: m.size, status: 'older' });
      continue;
    }
    await db.query('DELETE FROM instagram.activity_entries WHERE account_id = $1 AND source = $2', [accountId, source]);
    const names = [...m.keys()];
    if (names.length) {
      await db.query(
        `INSERT INTO instagram.activity_entries (account_id, source, username, last_at, n)
         SELECT $1, $2, u, t, n FROM unnest($3::text[], $4::timestamptz[], $5::int[]) AS x(u, t, n)`,
        [accountId, source, names, names.map((u) => (m.get(u)!.at ? new Date(m.get(u)!.at) : null)), names.map((u) => m.get(u)!.n)],
      );
    }
    await db.query(
      `INSERT INTO instagram.activity_sources (account_id, source, as_of, count) VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, source) DO UPDATE SET as_of = EXCLUDED.as_of, count = EXCLUDED.count, imported_at = now()`,
      [accountId, source, asOf, names.length],
    );
    sources.push({ source, count: names.length, status: 'new' });
  }
  return { sources, failed };
}

export const ACTIVITY_LABEL: Record<ActivitySource, string> = {
  liked_post: 'Beiträge, die du gelikt hast',
  liked_story: 'Storys, die du gelikt hast',
  liked_comment: 'Kommentare, die du gelikt hast',
  suggested: 'Vorschläge von Instagram',
  searched: 'Gesuchte Konten',
  blocked: 'Blockiert',
  restricted: 'Eingeschränkt',
  not_interested: 'Nicht interessiert',
  dismissed: 'Weggeklickte Vorschläge',
};

/** Eine Zeile für den Bot: was für die Like-Runde übernommen wurde */
export function activityText(r: ActivityResult, skipped = false): string {
  const parts = r.sources.map((s) => `${ACTIVITY_LABEL[s.source]}: ${s.count}${s.status === 'older' ? ' (älter, nicht übernommen)' : ''}`);
  return (
    (parts.length ? `❤️ Für die Like-Runde: ${parts.join(' · ')}` : '') +
    (r.failed.length ? `\n⚠️ Nicht lesbar: ${r.failed.join(', ')}` : '') +
    (skipped ? '\n⚠️ Die Dateien für die Like-Runde waren zu groß und wurden übersprungen.' : '')
  ).trim();
}

/** Was aus dem Export da ist (für die Seite) */
export async function activityOverview(db: Queryable, accountId: number) {
  const { rows } = await db.query(
    'SELECT source, as_of, count, imported_at FROM instagram.activity_sources WHERE account_id = $1 ORDER BY source',
    [accountId],
  );
  return rows.map((r) => ({
    source: r.source as ActivitySource,
    count: Number(r.count),
    asOf: r.as_of ? new Date(r.as_of).toISOString() : null,
    importedAt: new Date(r.imported_at).toISOString(),
  }));
}
