---
description: "Search nodes by title substring. Returns a redacted node array (not { mode, note, results }). Title, path alias, and body summary are included when present."
argument-hint: "<query> [site] [type] [status] [limit]"
---

Call the MCP tool `drupal_search_content`.

Search nodes by title substring. Returns a redacted node array (not { mode, note, results }). Title, path alias, and body summary are included when present.

Parse the arguments supplied with this command into this tool's parameters:

**Required:**
- `query` (string): Search term to match against node titles

**Optional:**
- `site` (string): Named site from connector config. Omit only on reads: multi-site configs fall back to defaultSite (often local/dev, not production). Writes require an explicit site when more than one site is configured. Every response includes `_target` { name, baseUrl, source } (`hint` when you passed site, `default` when you did not).
- `type` (string): Content type machine name. Omit to search every node bundle (merged, newest first); if any bundle cannot be read the search fails and names it.
- `status` (boolean (true/false)): Filter by publish status
- `limit` (number)

If a required parameter is missing, ask before calling — do not invent values. Coerce each value to its JSON type (booleans → true/false, numbers → numeric, object/array → parse JSON), then make the single tool call and summarize the result.
