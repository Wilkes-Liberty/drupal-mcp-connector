---
section: Added
---
A `token-exchange` site grant: in hosted mode, the connector exchanges the signed-in caller's access token (RFC 8693) for a Drupal-audience token for that caller, so Drupal records the person, not a shared account, as the revision author. Scopes are the caller's scopes within the site ceiling. Writes always get a fresh, write-scoped exchange. Missing caller, a failed exchange, or a write without `mcp_write` is refused, with no fallback to a shared credential. GraphQL and Drupal-side MCP tools are refused on such a site. See `docs/token-exchange.md` (#597).
