---
description: "Search content by a query string. Best-effort title match over a content type. Returns { mode: 'fallback', note, results } rather than a bare node array. Relevance-ranked search requires a Search API/Solr endpoint."
argument-hint: "<query> [site] [type] [limit]"
---

Call the MCP tool `drupal_search`.

Search content by a query string. Best-effort title match over a content type. Returns { mode: 'fallback', note, results } rather than a bare node array. Relevance-ranked search requires a Search API/Solr endpoint.

Parse the arguments supplied with this command into this tool's parameters:

**Required:**
- `query` (string): Search term

**Optional:**
- `site` (string): Named site from connector config. Omit only on reads: multi-site configs fall back to defaultSite (often local/dev, not production). Writes require an explicit site when more than one site is configured. Every response includes `_target` { name, baseUrl, source } (`hint` when you passed site, `default` when you did not).
- `type` (string): Content type machine name. Omit to search every node bundle (merged, newest first); if any bundle cannot be read the search fails and names it.
- `limit` (number)

If a required parameter is missing, ask before calling — do not invent values. Coerce each value to its JSON type (booleans → true/false, numbers → numeric, object/array → parse JSON), then make the single tool call and summarize the result.
