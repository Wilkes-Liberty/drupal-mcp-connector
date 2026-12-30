---
section: Added
---

Security preset `source-governed`, for sites where MCP Sentinel decides content policy. Creates, updates, deletes and publishes are sent on for Sentinel to permit or refuse. The connector keeps its denylist for account, credential and governance types, and keeps raw GraphQL, config writes and module uninstalls off. The preset needs `requireGovernance: true`; without it the config does not load. `drupal_mcp_whoami` reports `"sentinel"` for a capability Sentinel decides. Other presets do not change (#616).
