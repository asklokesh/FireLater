import type { Pool } from 'pg';
import type { QueryMonitor, QueryStats } from './monitor.js';

/**
 * Index recommendations from captured plans: a sequential scan of a large table whose filter keeps
 * few rows, on columns no index leads with. Recommendations are only reported, never applied.
 */

export interface ScanCandidate {
  schema: string;
  table: string;
  alias: string;
  filter: string;
  /** Rows read by the scan and rows it returned (EXPLAIN ANALYZE), or null for an estimated plan. */
  scanned: number | null;
  returned: number;
}

export interface IndexRecommendation {
  schema: string;
  table: string;
  columns: string[];
  statement: string;
  reason: string;
  tableRows: number;
  totalMs: number;
  queries: { id: string; query: string; calls: number; meanMs: number }[];
}

const SELECTIVITY = 0.2;
const MAX_COLUMNS = 3;

export function sequentialScans(plan: unknown, found: ScanCandidate[] = []): ScanCandidate[] {
  if (Array.isArray(plan)) {
    for (const item of plan) sequentialScans(item, found);
  } else if (plan && typeof plan === 'object') {
    const node = plan as Record<string, unknown>;
    if (node['Node Type'] === 'Seq Scan' && typeof node.Filter === 'string'
      && typeof node['Relation Name'] === 'string' && typeof node.Schema === 'string') {
      const loops = Number(node['Actual Loops'] ?? 0);
      const analyzed = node['Actual Rows'] !== undefined && loops > 0;
      const returned = analyzed ? Number(node['Actual Rows']) * loops : Number(node['Plan Rows'] ?? 0);
      found.push({
        schema: node.Schema,
        table: node['Relation Name'],
        alias: String(node.Alias ?? node['Relation Name']),
        filter: node.Filter,
        scanned: analyzed ? returned + Number(node['Rows Removed by Filter'] ?? 0) * loops : null,
        returned,
      });
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') sequentialScans(value, found);
  }
  return found;
}

/**
 * Column sets worth indexing for one filter, as PostgreSQL deparses it. Only comparisons a B-tree
 * serves count: a column wrapped in a function or matched with LIKE needs a different kind of index.
 */
export function filterColumns(filter: string, alias: string, tableColumns: string[]): string[][] {
  const columns = new Set(tableColumns);
  const comparison = /(?<![\w.'"])(?:"?([A-Za-z_]\w*)"?\.)?"?([A-Za-z_]\w*)"?\)?(?:::(?:"?[A-Za-z_][\w ]*"?)(?:\[\])?\)?)?\s*(<=|>=|=|<(?![>@])|>)/g;
  const equality: string[] = [];
  const range: string[] = [];
  for (const match of filter.matchAll(comparison)) {
    const [, prefix, column, operator] = match;
    if (!columns.has(column) || (prefix && prefix !== alias)) continue;
    // "lower((email)::text) =" compares a function result, not the column.
    if (/\w$/.test(filter.slice(0, match.index).replace(/\(+$/, ''))) continue;
    const list = operator === '=' ? equality : range;
    if (!list.includes(column)) list.push(column);
  }
  const ranged = range.filter((column) => !equality.includes(column));
  // One index cannot serve the two sides of an OR.
  if (/\bOR\b/.test(filter)) return [...equality, ...ranged].map((column) => [column]);
  const composite = [...equality, ...ranged.slice(0, 1)].slice(0, MAX_COLUMNS);
  return composite.length ? [composite] : [];
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

interface TableInfo { rows: number; columns: string[]; indexes: string[][] }

export async function recommendIndexes(
  monitor: QueryMonitor,
  pool: Pool,
  schema?: string,
  minRows = Number(process.env.DB_INDEX_MIN_ROWS || 1000),
): Promise<IndexRecommendation[]> {
  const planned = monitor.list(schema).filter((entry) => entry.plan);
  const scans = planned.flatMap((entry) => sequentialScans(entry.plan!.plan).map((scan) => ({ entry, scan })))
    .filter(({ scan }) => schema === undefined || scan.schema === schema);
  if (!scans.length) return [];

  return monitor.untracked(pool, async (client) => {
    const tables = new Map<string, TableInfo | null>();
    const describe = async (scan: ScanCandidate): Promise<TableInfo | null> => {
      const key = `${scan.schema}.${scan.table}`;
      if (tables.has(key)) return tables.get(key)!;
      const target = [scan.schema, scan.table];
      const found = await client.query(
        `SELECT c.reltuples::float8 AS rows,
                ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relname = $2`, target);
      let info: TableInfo | null = null;
      if (found.rows[0]) {
        const indexes = await client.query(
          `SELECT array_agg(a.attname::text ORDER BY k.position) AS columns
             FROM pg_index i
             JOIN pg_class c ON c.oid = i.indrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, position)
             LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
            WHERE n.nspname = $1 AND c.relname = $2 AND i.indisvalid AND i.indpred IS NULL
            GROUP BY i.indexrelid`, target);
        info = { rows: found.rows[0].rows, columns: found.rows[0].columns, indexes: indexes.rows.map((row) => row.columns) };
      }
      tables.set(key, info);
      return info;
    };

    const recommendations = new Map<string, IndexRecommendation & { seen: Set<string> }>();
    for (const { entry, scan } of scans) {
      const info = await describe(scan);
      if (!info) continue;
      // reltuples is -1 for a table that was never analyzed.
      const size = Math.max(scan.scanned ?? 0, info.rows);
      if (size < minRows || scan.returned > size * SELECTIVITY) continue;
      for (const columns of filterColumns(scan.filter, scan.alias, info.columns)) {
        const covered = info.indexes.some((index) => columns.every((column) => index.slice(0, columns.length).includes(column)));
        if (covered) continue;
        add(recommendations, entry, scan, columns, Math.round(size));
      }
    }
    return [...recommendations.values()]
      .map(({ seen: _seen, ...recommendation }) => recommendation)
      .sort((a, b) => b.totalMs - a.totalMs);
  });
}

function add(
  recommendations: Map<string, IndexRecommendation & { seen: Set<string> }>,
  entry: QueryStats,
  scan: ScanCandidate,
  columns: string[],
  tableRows: number,
): void {
  const key = `${scan.schema}.${scan.table}(${columns.join(',')})`;
  let recommendation = recommendations.get(key);
  if (!recommendation) {
    const name = `idx_${scan.table}_${columns.join('_')}`.slice(0, 63);
    recommendation = {
      schema: scan.schema,
      table: scan.table,
      columns,
      statement: `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${quote(name)} ON ${quote(scan.schema)}.${quote(scan.table)} (${columns.map(quote).join(', ')});`,
      reason: `Sequential scan of about ${tableRows} rows filtered on ${columns.join(', ')}, with no index leading with ${columns.length > 1 ? 'those columns' : 'that column'}.`,
      tableRows,
      totalMs: 0,
      queries: [],
      seen: new Set(),
    };
    recommendations.set(key, recommendation);
  }
  if (recommendation.seen.has(entry.id)) return;
  recommendation.seen.add(entry.id);
  recommendation.totalMs += entry.totalMs;
  recommendation.queries.push({ id: entry.id, query: entry.query, calls: entry.calls, meanMs: entry.totalMs / entry.calls });
}
