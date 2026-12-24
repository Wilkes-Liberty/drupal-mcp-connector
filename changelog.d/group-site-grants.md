---
section: Added
---
Hosted `auth.grants` can map verified token `groups` and `roles` (including Keycloak `realm_access.roles`) to site names with `group:<name>` and `role:<name>` keys, so adding a person to a governed group grants the site without a per-user overlay. Existing `sub:` rows stay an explicit override. Deny always wins. Missing, malformed, or unverified membership claims fail closed.
