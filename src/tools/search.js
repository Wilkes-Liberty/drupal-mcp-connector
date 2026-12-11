/**
 * Tool group: content search.
 *
 * Search API / Solr does not expose a JSON:API surface by default, so this tool
 * provides a best-effort search: a JSON:API title CONTAINS match over one
 * content type, or over every node bundle when `type` is omitted (#403). Results are flagged mode:"fallback" and the response notes that
 * true relevance ranking requires a Search API endpoint (or the Drush bridge).
 * Read-only and redacted per the site policy. The listing itself lives in
 * `searchNodesByTitle`; this module wraps it in the fallback envelope.
 */

import { searchNodesByTitle } from "../lib/title-search.js";

/**
 * Search nodes by a query string (title CONTAINS, best-effort). With `type`,
 * searches that bundle; without it, every node bundle the connector may read,
 * merged newest first. A bundle that fails to load fails the search.
 *
 * Empty / whitespace-only query is refused here on purpose. The shared helper
 * does not refuse, because `drupal_search_content` still accepts an empty
 * query and must keep that behavior.
 *
 * @param {object} args - { site?, query, type?, limit? }.
 * @returns {Promise<{query, type, mode, note, results}>}
 */
async function search({ site, query, type, limit = 10 }) {
  if (!query || !String(query).trim()) throw new Error("A non-empty 'query' is required.");
  const results = await searchNodesByTitle({ site, query, type, limit });
  return {
    query,
    type: type || null,
    mode: "fallback",
    note: "JSON:API title CONTAINS match. Relevance-ranked full-text search requires a Search API/Solr endpoint or the Drush bridge.",
    results,
  };
}

export const definitions = [
  {
    name: "drupal_search",
    description: "Search content by a query string. Best-effort title match over a content type. Returns { mode: 'fallback', note, results } rather than a bare node array. Relevance-ranked search requires a Search API/Solr endpoint.",
    inputSchema: {
      type: "object", required: ["query"],
      properties: {
        site:  { type: "string" },
        query: { type: "string", description: "Search term" },
        type:  { type: "string", description: "Content type machine name. Omit to search every node bundle (merged, newest first); if any bundle cannot be read the search fails and names it." },
        limit: { type: "number", default: 10 },
      },
    },
  },
];

export const handlers = {
  drupal_search: search,
};
