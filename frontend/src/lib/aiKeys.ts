/**
 * Browser storage for the user's own AI provider keys. A key lives for the tab
 * session unless the user asks to remember it, is filed under the signed-in
 * user, and is only ever sent to the FireLater backend with a chat request.
 * No imports, so the auth store can use it without pulling in the API client.
 */
export type AiProvider = 'anthropic' | 'openai' | 'openrouter';

const PREFIX = 'firelater-ai-key:';
const slot = (userId: string, provider: AiProvider) => `${PREFIX}${userId}:${provider}`;

export function getAiKey(userId: string, provider: AiProvider): string {
  if (typeof window === 'undefined') return '';
  const name = slot(userId, provider);
  return sessionStorage.getItem(name) || localStorage.getItem(name) || '';
}

export function isAiKeyRemembered(userId: string, provider: AiProvider): boolean {
  return typeof window !== 'undefined' && !!localStorage.getItem(slot(userId, provider));
}

/** An empty key removes it. */
export function saveAiKey(userId: string, provider: AiProvider, key: string, remember: boolean): void {
  const name = slot(userId, provider);
  sessionStorage.removeItem(name);
  localStorage.removeItem(name);
  if (key) (remember ? localStorage : sessionStorage).setItem(name, key);
}

/** Called on sign-out. Keys the user chose to remember stay on the device. */
export function clearAiSessionKeys(): void {
  if (typeof sessionStorage === 'undefined') return;
  for (let i = sessionStorage.length - 1; i >= 0; i--) {
    const name = sessionStorage.key(i);
    if (name?.startsWith(PREFIX)) sessionStorage.removeItem(name);
  }
}
