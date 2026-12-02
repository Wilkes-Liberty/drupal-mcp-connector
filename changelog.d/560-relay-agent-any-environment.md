---
section: Added
---
The relay agent runs in any dev environment (#560). The container image now includes the `bin/` entry points, so `node bin/drupal-mcp-agent.js` works from the published image. `MCP_CONFIG_FILE` loads a config file from any path, and fails instead of falling back when it can't. The single-site environment fallback adds `DRUPAL_SITE_NAME`, so each agent behind one edge can have its own site, and OAuth client credentials (`DRUPAL_OAUTH_CLIENT_ID`, `DRUPAL_OAUTH_CLIENT_SECRET`, `DRUPAL_OAUTH_SCOPES`, `DRUPAL_OAUTH_TOKEN_URL`). New guide: `docs/relay-agent.md`.
