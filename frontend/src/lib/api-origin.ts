/** A published workspace shares its browser origin unless its build explicitly selects a separate API. */
export function apiOrigin() {
  const configured = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (configured && configured !== '/') return configured.replace(/\/+$/, '');
  if (!configured && process.env.NODE_ENV !== 'production') return 'http://localhost:3001';
  return typeof window === 'undefined' ? '' : window.location.origin;
}
