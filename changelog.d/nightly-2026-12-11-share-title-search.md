---
section: Changed
---
`drupal_search` and `drupal_search_content` share one JSON:API title CONTAINS helper. Public names, inputs, envelopes, and empty-query behavior are unchanged: `drupal_search` still returns `{ mode: "fallback", note, results }` and refuses an empty query; `drupal_search_content` still returns a redacted node array and does not refuse an empty query.
