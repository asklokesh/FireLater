// Deployments may use a separate browser origin or mount point for generated links.
export function notificationBaseUrl(fallback: string): string {
  const configured = process.env.APP_BASE_URL?.trim() || process.env.FRONTEND_URL?.trim() || fallback;
  return configured.replace(/\/+$/, '');
}
