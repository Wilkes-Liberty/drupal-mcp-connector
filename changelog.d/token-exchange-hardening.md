---
section: Fixed
---
Token-exchange sites request `oauth.audienceScope` with every exchange, for authorization servers (Keycloak) that add the audience through an optional client scope. Without it the exchanged token lacks the Drupal audience. Review fixes: a 401 clears only the failing caller's cached tokens; an exchange that returns an unrequested write scope is refused; writes request `mcp_write` only; an empty client secret is never sent; per-caller governance and text-format caches are bounded; GraphQL-only and `serverTools` sites are refused at load; doctor skips readiness on such sites. `auth.scopesSupported` adds scopes to the protected-resource metadata without making them required, so sign-in clients can request write scopes (#597).
