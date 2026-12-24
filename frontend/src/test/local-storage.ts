// Node 22+ ships its own `localStorage` global, which is undefined without --localstorage-file and
// hides the DOM one. Import this before any module that reads storage while it loads.
if (!globalThis.localStorage) {
  const items = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, String(value)),
      removeItem: (key: string) => void items.delete(key),
      clear: () => items.clear(),
    },
  });
}
export {};
