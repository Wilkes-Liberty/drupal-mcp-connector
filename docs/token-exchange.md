# Per-caller Drupal identity (token exchange)

In hosted HTTPS mode, a site can reach Drupal as the signed-in caller instead
of as a shared service account. Each Drupal request carries a token that the
connector obtains by exchanging the caller's verified inbound access token at
the authorization server ([RFC 8693](https://www.rfc-editor.org/rfc/rfc8693)).
Drupal then records the caller's own account as the author of every revision.

Use this grant when writes must name the person who made them. Use
[client credentials](oauth-client-credentials.md) for machine access.

## Site configuration

```json
"sites": {
  "production": {
    "baseUrl": "https://drupal.example.com",
    "requireSecureAuth": true,
    "requireGovernance": true,
    "api": "jsonapi",
    "oauth": {
      "grant": "token-exchange",
      "tokenUrl": "https://idp.example.com/realms/acme/protocol/openid-connect/token",
      "clientId": "mcp-introspector",
      "clientSecretEnv": "MCP_EXCHANGE_CLIENT_SECRET",
      "audience": "drupal-production",
      "audienceScope": "drupal-production-audience",
      "scopes": ["mcp_read", "mcp_config_read", "mcp_write"]
    },
    "security": { "preset": "content-editor" }
  }
}
```

| Key | Meaning |
| --- | --- |
| `grant` | `token-exchange` (or the full grant URN). |
| `tokenUrl` | Absolute HTTPS token endpoint of the authorization server. Plain HTTP is accepted only on loopback. |
| `clientId`, `clientSecretEnv` | The requesting client. With Keycloak's standard token exchange, the inbound token's `aud` must name this client. The inbound introspection client is a natural fit. |
| `audience` | The audience Drupal accepts for exchanged tokens. |
| `audienceScope` | Optional. A client scope always requested with the exchange, for an authorization server that adds the audience through an optional scope (Keycloak). It names an audience, not a permission, so it is not intersected with the caller's scopes. |
| `scopes` | The ceiling. The connector never requests a scope outside it. |

A token-exchange site cannot also carry an API token, basic auth, browser
sign-in or `serverTools`, and its `api` must be `jsonapi`. The relay agent
runs without a caller token, so it cannot use this grant. On the
authorization server, keep write scopes optional on the requesting client:
a default write scope would be returned unrequested, and the exchange is
then refused.

## What the connector requests

* **Scopes.** The connector requests the inbound token's scopes, intersected
  with the ceiling. Some authorization servers do not narrow an exchanged
  token to the subject token's scopes, so the connector does it.
* **Reads.** Read requests never ask for a write-class scope (`mcp_write`,
  `mcp_config`). The read token is cached for that caller until it or the
  inbound token expires, whichever comes first.
* **Writes.** Every mutating request gets a fresh exchange that adds
  `mcp_write` (never `mcp_config`). The resource server can therefore treat each write token as
  single-use.

## Refusals

The site fails closed and never falls back to a shared credential:

| Situation | Result |
| --- | --- |
| No inbound caller token (stdio, loopback local operator) | Refused before any request to the authorization server or Drupal. |
| Mutating request without `mcp_write` on the caller's token, or without `mcp_write` in the ceiling | Refused before any exchange or Drupal request. |
| The exchange returns a write scope the connector did not request | Refused, so a cached read token can never carry a write scope. |
| The exchange fails, times out or returns no access token | Refused. There is no retry with another grant. |
| GraphQL, or Drupal-side MCP tools (`serverTools`) | Refused. The grant covers JSON:API and the governance readiness and context endpoints only. |

## Advertising write scopes

Clients choose what to request at sign-in from the protected-resource
metadata. `auth.scopesSupported` adds scopes to `scopes_supported` without
making them required; `auth.requiredScopes` still gates every call.

```json
"auth": {
  "requiredScopes": ["mcp_read"],
  "scopesSupported": ["basic", "mcp_config_read", "mcp_write"]
}
```

Per-site caches that depend on the principal (governance readiness, text
format context) are partitioned by caller on a token-exchange site.

`drupal-mcp-verify --live` and `drupal-mcp-doctor` have no caller token to
exchange, so they report token-gated checks as not applicable.

## Drupal side

Drupal must accept the exchanged token on JSON:API: introspect it, require
the configured audience and requesting client, and map the token subject to
an account the operator bound explicitly. This repository does not ship that
part.
