/** Keep local changes and adopt the server's untouched fields when a revision has advanced. */
export function mergeDraftFields<T extends object>(original: T, draft: T, latest: T) {
  const values = { ...latest };
  const conflicts: (keyof T)[] = [];
  for (const key of Object.keys(draft) as (keyof T)[]) {
    if (draft[key] === original[key] || draft[key] === latest[key]) continue;
    values[key] = draft[key];
    if (latest[key] !== original[key]) conflicts.push(key);
  }
  return { values, conflicts };
}
