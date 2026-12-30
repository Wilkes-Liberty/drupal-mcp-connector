---
section: Fixed
---

`doctor` now makes one small authenticated content read after the JSON:API index succeeds. A 403 (or 401) on that read fails the run, and the suggested fix names the token type as a likely cause. An empty collection is not treated as a refusal.
