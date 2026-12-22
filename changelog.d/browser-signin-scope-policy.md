---
section: Fixed
---
Use browser sign-in scope configuration for local scope checks and capability summaries. Missing or malformed browser scopes remain denied, and read-only sessions do not claim write or configuration capabilities. Exact-match scope rules still apply to browser sessions: a write scope does not satisfy a distinct read scope. `drupal-mcp-verify` treats a browser sign-in site as governed, so it reports a missing `requireSecureAuth` or `requireGovernance`, and it no longer reports such a site as having no credential.
