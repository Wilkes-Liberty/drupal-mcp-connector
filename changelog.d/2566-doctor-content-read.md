---
section: Fixed
---

`doctor` now makes a small bounded set of authenticated content reads after the JSON:API index succeeds, choosing only collections the preset permits. The run fails when every probed read is refused with 403 (or 401), and the suggested fix names the token type as a likely cause. An empty collection is not treated as a refusal. Token-exchange sites report that the live read was not tested.
