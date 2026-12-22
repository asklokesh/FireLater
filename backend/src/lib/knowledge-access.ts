export interface ArticleAccess {
  userId: string;
  internal: boolean;
  review: boolean;
  manage: boolean;
}

export function articleAccess(user: { userId: string; roles: string[] }, permissions: string[]): ArticleAccess {
  const manage = user.roles.includes('admin') || permissions.some(p => p === 'kb:publish' || p === 'kb:delete');
  const review = permissions.includes('kb:review');
  const internal = manage || review || user.roles.some(role => role === 'agent' || role === 'manager') ||
    permissions.some(p => p === 'kb:create' || p === 'kb:update');
  return { userId: user.userId, internal, review, manage };
}

/** Applied inside every article query, before pagination, counts, joins and writes. */
export function visibleArticleSql(alias: 'a' | 't', access: ArticleAccess | undefined, addParameter: (value: string) => string): string {
  if (access?.manage) return 'TRUE';
  const visibility = access?.internal ? `${alias}.visibility IN ('public','internal')` : `${alias}.visibility = 'public'`;
  const conditions = [`(${alias}.status = 'published' AND ${visibility})`];
  if (access) {
    const actor = addParameter(access.userId);
    conditions.push(`${alias}.author_id = ${actor}::uuid`, `${alias}.reviewer_id = ${actor}::uuid`);
    if (access.review) conditions.push(`${alias}.status = 'review'`);
  }
  return '(' + conditions.join(' OR ') + ')';
}
