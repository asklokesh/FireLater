/**
 * Pure helpers over SQL text and EXPLAIN output. Nothing here keeps or returns a literal value
 * from a statement: what is logged, stored and shown is the shape of a query, not its data.
 */

// One token at a time, so that "--" inside a string or a quote inside a comment is read correctly.
const TOKEN = /(\b[Ee]'(?:[^'\\]|\\.|'')*')|('(?:[^']|'')*')|("(?:[^"]|"")*")|(\$([A-Za-z_]\w*)?\$[\s\S]*?\$\5\$)|(--[^\n]*)|(\/\*[\s\S]*?\*\/)/g;

const NUMBER = /(?<![\w$."])\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g;

/** Comments removed and string literals replaced, quoted identifiers kept. */
function stripLiterals(sql: string): string {
  return sql.replace(TOKEN, (match, escaped, plain, identifier, dollar) => {
    if (identifier) return match;
    if (escaped || plain || dollar) return '?';
    return ' ';
  });
}

export function normalizeSql(sql: string): string {
  return stripLiterals(sql)
    .split(/("(?:[^"]|"")*")/)
    .map((part, index) => (index % 2 ? part : part.replace(NUMBER, '?')))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    // Lists of any length are the same query: IN ($1,$2,$3) and multi-row VALUES.
    .replace(/\(\s*(?:\$\d+|\?)(?:\s*,\s*(?:\$\d+|\?))+\s*\)/g, '($n)')
    .replace(/\(\$n\)(?:\s*,\s*\(\$n\))+/g, '($n)');
}

export type Operation = 'select' | 'insert' | 'update' | 'delete' | 'other';

export function operationOf(normalized: string): Operation {
  const first = /^[\s(]*([a-z]+)/i.exec(normalized)?.[1]?.toLowerCase();
  if (first === 'select' || first === 'insert' || first === 'update' || first === 'delete') return first;
  if (first === 'with') {
    if (/\binsert\s+into\b/i.test(normalized)) return 'insert';
    if (/\bdelete\s+from\b/i.test(normalized)) return 'delete';
    if (/\bupdate\s+[\w."]+\s+(?:as\s+\w+\s+|\w+\s+)?set\b/i.test(normalized)) return 'update';
    return 'select';
  }
  return 'other';
}

/** The one tenant schema a statement reads or writes, or null for public or cross-tenant statements. */
export function tenantSchemaOf(normalized: string): string | null {
  const schemas = new Set<string>();
  for (const match of normalized.matchAll(/(?<![\w.])"?(tenant_[a-z0-9_]*)"?\s*\./gi)) schemas.add(match[1].toLowerCase());
  return schemas.size === 1 ? [...schemas][0] : null;
}

export function isSingleStatement(sql: string): boolean {
  return !/;\s*\S/.test(stripLiterals(sql).replace(/"(?:[^"]|"")*"/g, 'x'));
}

// Statements that do something a read-only transaction does not undo, or that block or signal others.
const SIDE_EFFECTS = /\b(?:insert|update|delete|merge|into|for\s+(?:no\s+key\s+)?(?:update|share)|for\s+key\s+share|nextval|setval|next_id|pg_(?:try_)?advisory\w*|pg_notify|pg_sleep\w*|pg_terminate_backend|pg_cancel_backend|set_config|lo_\w+|dblink\w*)\b/i;

/** EXPLAIN ANALYZE runs the statement, so only plain reads qualify. Everything else gets EXPLAIN. */
export function isSafeToAnalyze(sql: string): boolean {
  const bare = stripLiterals(sql);
  return /^[\s(]*(?:select|with)\b/i.test(bare) && !SIDE_EFFECTS.test(bare);
}

export function isExplainable(sql: string): boolean {
  return /^[\s(]*(?:select|with|insert|update|delete)\b/i.test(stripLiterals(sql)) && isSingleStatement(sql);
}

// Plan fields that hold names, not expressions.
const NAME_FIELDS = new Set([
  'Node Type', 'Relation Name', 'Schema', 'Alias', 'Index Name', 'Join Type', 'Strategy', 'Operation',
  'Parent Relationship', 'Scan Direction', 'Sort Method', 'Sort Space Type', 'Partial Mode', 'Command',
  'CTE Name', 'Function Name', 'Subplan Name',
]);

function redactExpression(value: string): string {
  return value.replace(/'(?:[^']|'')*'/g, "'?'").replace(/(?<![\w$."])\d+(?:\.\d+)?\b/g, '?');
}

/** EXPLAIN output quotes parameter values inside filter and output expressions. Remove them. */
export function redactPlan(plan: unknown, field = ''): unknown {
  if (typeof plan === 'string') return NAME_FIELDS.has(field) ? plan : redactExpression(plan);
  if (Array.isArray(plan)) return plan.map((item) => redactPlan(item, field));
  if (plan && typeof plan === 'object') {
    return Object.fromEntries(Object.entries(plan).map(([key, value]) => [key, redactPlan(value, key)]));
  }
  return plan;
}
