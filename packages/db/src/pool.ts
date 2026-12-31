import pg from 'pg';

// DATE-Spalten als 'YYYY-MM-DD' lesen statt als JavaScript-Date (das wäre Mitternacht in der
// Zeitzone des Servers und verschiebt Tage). Der Planer rechnet mit Ortsdatum des Nutzers.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

let pool: pg.Pool | undefined;

/** Alles, was SQL ausführen kann: der Pool oder ein Client in einer Transaktion. */
export interface Queryable {
  query<R extends pg.QueryResultRow = any>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>>;
}

/** Gemeinsamer Verbindungspool für alle Apps (Bot, später API). */
export function getPool(): pg.Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL fehlt (siehe .env.example)');
    pool = new pg.Pool({ connectionString, max: 5 });
    // Startet die Datenbank neu, melden ruhende Verbindungen einen Fehler. Ohne diese Zeile beendet das Chat und Bot; der Pool verbindet sich von selbst neu.
    pool.on('error', (err) => console.error('Datenbank-Verbindung:', err.message));
  }
  return pool;
}

/** Führt fn in einer Transaktion aus; bei Fehler wird alles zurückgerollt. */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** Bereiche für Sperren (erste Zahl der Advisory-Sperre), damit sich Sperren verschiedener Dinge nie stören. */
export const LOCK = {
  /** Chat-Taler eines Mitglieds */
  wallet: 1,
  /**
   * Charaktere anlegen und löschen (eine Sperre für alle, wegen der Fraktionsbalance) und Änderungen am Helden.
   * Braucht ein Vorgang beide Sperren (z. B. Punkte für Taler kaufen): immer erst rpgCharacters, dann wallet.
   */
  rpgCharacters: 2,
  /** Konto löschen */
  account: 3,
} as const;

/**
 * fn unter Sperre: Wer dieselben Schlüssel sperrt, wartet, bis die Transaktion fertig ist.
 * Mehrere ids werden sortiert gesperrt (keine gegenseitige Blockade).
 * - db ist der Pool: eigene Transaktion, fn bekommt den Client dieser Transaktion.
 * - db ist ein Client: der Aufrufer hat schon BEGIN gemacht (z. B. Tests); die Sperre gilt bis zu seinem Ende.
 *   Dieselbe Verbindung darf mehrfach sperren, verschachtelte Aufrufe sind also erlaubt.
 * Innerhalb von fn immer den übergebenen Client benutzen, nie den Pool (sonst wartet man auf sich selbst).
 */
export async function withLock<T>(db: Queryable, space: number, ids: number[], fn: (c: Queryable) => Promise<T>): Promise<T> {
  const lock = async (c: Queryable) => {
    for (const id of [...new Set(ids)].sort((a, b) => a - b)) {
      await c.query('SELECT pg_advisory_xact_lock($1::int, ($2::bigint % 2147483647)::int)', [space, id]);
    }
    return fn(c);
  };
  if (!(db instanceof pg.Pool)) return lock(db);
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await lock(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function closePool(): Promise<void> {
  await pool?.end();
  pool = undefined;
}
