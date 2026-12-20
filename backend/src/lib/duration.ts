const UNIT_SECONDS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 60 * 60,
  d: 24 * 60 * 60,
  w: 7 * 24 * 60 * 60,
};

/**
 * Parse a JWT-style duration ("15m", "1h", "7d", or plain seconds) into seconds.
 * Falls back to `fallback` for anything unrecognised.
 */
export function parseDurationSeconds(value: string | number | undefined, fallback: number): number {
  if (typeof value === 'number') return value > 0 ? Math.floor(value) : fallback;
  if (!value) return fallback;
  const match = /^\s*(\d+)\s*([smhdw]?)\s*$/i.exec(value);
  if (!match) return fallback;
  const amount = parseInt(match[1], 10) * (UNIT_SECONDS[match[2].toLowerCase() || 's']);
  return amount > 0 ? amount : fallback;
}
