// Keep a signed-out invitation open across password or enterprise sign-in in this tab.
const key = 'firelater.pendingCabInvitation';
const invitationPath = /^\/my-work\/cab\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function rememberCabInvitation(path: string) {
  if (!invitationPath.test(path)) return;
  try {
    sessionStorage.setItem(key, JSON.stringify({ path, expires: Date.now() + 30 * 60_000 }));
  } catch {
    /* Sign-in still works when storage is unavailable. */
  }
}

export function destinationAfterSignIn(home = '/dashboard') {
  try {
    const saved = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    const entry = saved && JSON.parse(saved);
    if (
      entry &&
      typeof entry.path === 'string' &&
      invitationPath.test(entry.path) &&
      entry.expires > Date.now()
    ) {
      return entry.path as string;
    }
  } catch {
    /* Use the workspace home on a missing or invalid invitation. */
  }
  return home;
}
