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
  const lookup = new Map(
    Object.entries(table).filter(([key]) => !key.startsWith("_")),
  );
  if (identity?.sub && lookup.has(identity.sub)) return lookup.get(identity.sub);
  if (identity?.clientId && lookup.has(identity.clientId)) return lookup.get(identity.clientId);
  return undefined;
}
