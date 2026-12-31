---
section: Changed
---

Outbound Drupal HTTP now uses Node's native `fetch` (engines.node >= 22.20.0) instead of `node-fetch`, with an undici keep-alive dispatcher. Kill-aborts keep `AbortSignal.reason` on the deny path.
