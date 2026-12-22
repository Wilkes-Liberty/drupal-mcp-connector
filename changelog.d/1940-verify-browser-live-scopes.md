---
section: Fixed
---
Live `drupal-mcp-verify` reports the configured browser sign-in scopes on the evidence subject instead of an empty list. Token-gated live checks are not applicable for that sign-in mode, because the live check mints only client-credentials tokens and must not run the entitlement probe against an empty grant. (DEV-1940, #591)
