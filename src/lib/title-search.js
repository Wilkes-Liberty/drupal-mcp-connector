/**
 * JSON:API title CONTAINS search shared by `drupal_search` and
 * `drupal_search_content`.
 *
 * Both public tools list nodes the same way: title substring, newest-changed
 * first, one bundle or every readable node bundle (#403). They differ only in
 * envelope and extra args. This helper owns the listing; it does not refuse an
 * empty query — that stays `drupal_search`'s job so `drupal_search_content`
 * keeps its current empty-query pass-through.
 */

import { getSiteConfig } from "./config.js";
import { resolveBackend } from "./backends/index.js";
import { resolveSecurityConfig, assertReadAllowed, redactCanonicalEntity } from "./security.js";
import { readableNodeBundles, listNodesAcrossBundles } from "./reports-support.js";

/**
 * Search nodes by title substring and return redacted canonical entities.
 *
 * `query` is passed through as the CONTAINS value (no trim). `status` is
 * opt-in so `drupal_search` (no status arg) and `drupal_search_content`
 * (optional status) can share this path without changing either schema.
 *
 * @param {object} args
 * @param {string} [args.site] Site hint; omitted reads use defaultSite.
 * @param {*} args.query Title CONTAINS value.
 * @param {string} [args.type] Node bundle. Omit to search every readable bundle.
 * @param {boolean} [args.status] Optional publish-status equality filter.
 * @param {number} [args.limit=10] Max nodes returned.
 * @returns {Promise<object[]>} Redacted matching nodes.
 */
export async function searchNodesByTitle({ site: siteName, query, type, status, limit = 10 }) {
  const site = getSiteConfig(siteName);
  const sec = resolveSecurityConfig(site);
  assertReadAllowed(sec, "node", type);
  const backend = await resolveBackend(site);
  const filters = [{ field: "title", op: "contains", value: query }];
  // Only search_content exposes status; skip the predicate when the caller
  // did not pass it so drupal_search's descriptor stays title-only.
  if (status !== undefined) filters.push({ field: "status", op: "eq", value: status });
  const descriptor = { filters, sort: [{ field: "changed", dir: "desc" }] };
  const found = type
    ? (await backend.listEntities({ ...descriptor, entityType: "node", bundle: type, page: { limit } })).entities
    : await listNodesAcrossBundles(backend, await readableNodeBundles(backend, sec), descriptor, limit);
  return found.map((e) => redactCanonicalEntity(e, sec, "node"));
}
