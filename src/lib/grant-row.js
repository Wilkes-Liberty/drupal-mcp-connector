/**
 * Server-owned grant row lookup shared by site, tenant, usage and evidence
 * grants. Kept dependency-free so light modules can use it.
 */

/**
 * Look up a server-owned grant row for this principal: the inbound `sub`
 * first, then the client id (`azp`), the same precedence as `auth.actors`.
 * Comment keys (`_…`) never match. A user row lets one client serve many
 * people, each limited to their own grant.
 *
 * @param {object} table Grant table keyed by `sub` or client id.
 * @param {object|null} identity
 * @returns {unknown}
 */
export function principalGrantRow(table, identity) {
  const key = principalGrantKey(table, identity);
  return key === null ? undefined : new Map(Object.entries(table)).get(key);
}

/**
 * The key of the row `principalGrantRow` would use: the inbound `sub` when
 * the table has a row for it, else the client id, else null.
 *
 * @param {object|null} table
 * @param {object|null} identity
 * @returns {string|null}
 */
export function principalGrantKey(table, identity) {
  if (!table || typeof table !== "object" || Array.isArray(table)) return null;
  const keys = new Set(Object.keys(table).filter((key) => !key.startsWith("_")));
  if (typeof identity?.sub === "string" && identity.sub && keys.has(identity.sub)) {
    return identity.sub;
  }
  if (typeof identity?.clientId === "string" && identity.clientId && keys.has(identity.clientId)) {
    return identity.clientId;
  }
  return null;
}
