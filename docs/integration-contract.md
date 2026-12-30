# Integration Contract

**Contract version: 1.2**

This document defines the contract between `drupal-mcp-connector` and an optional
**Drupal-side governance layer**. The connector works against plain Drupal core
(JSON:API and/or GraphQL Compose) with no governance module installed; when a
governance module *is* present, both sides honor the contract below so they
interoperate predictably.

The reference governance implementation is the **[MCP Sentinel](https://www.drupal.org/project/mcp_sentinel)**
module (`drupal/mcp_sentinel`), but the contract is implementation-neutral — any
module that follows it will interoperate.

---

## 1. Identity header (log-only)

Every outbound request the connector makes to Drupal carries:

```
X-MCP-Client: drupal-mcp-connector/<version>
User-Agent:   drupal-mcp-connector/<version>
```

- This is a **log/observability label only** — it MUST NOT be used as an
  enforcement signal. An agent cannot gain or bypass access by setting or
  omitting it.
- The value is overridable via the `MCP_CLIENT_ID` environment variable, or
  disabled by setting it to an empty string.
- A governance layer MAY record this string for audit/attribution display, but
  MUST key authorization on the authenticated identity (below), never on this header.

### 1b. Declared classification and destination (#179)

Governed northbound requests MAY also carry the source's narrow-only
classification contract (shipped in mcp_sentinel 2.9.0):

```
X-MCP-Declared-Ceiling: internal
X-MCP-Declared-Destination: content-agent:production
```

- `X-MCP-Declared-Ceiling` can only **narrow** the effective ceiling. The
  source computes `min(profile ceiling, declared)`. Declaring a higher label,
  or a value that is not in the site's vocabulary, MUST change nothing.
- `X-MCP-Declared-Destination` is a bounded identifier from the connector's
  entitlement model (`{inbound client id}:{authoritative target name}`). The
  source records it in evidence and MUST NOT use it as a flood or budget key.
- Values are `[A-Za-z0-9._:-]+`, max 128 characters. Malformed values are
  dropped, never rewritten into a wider grant.
- Connector-side row/byte/page/request/chained-action budgets bind to the
  inbound principal and resolved target. They use the same finite defaults as
  the source. Pagination, retries, batching, and chained actions MUST NOT
  reset that key. Denials name a stable reason code and a correlation id
  and MUST NOT echo restricted payload.

## 2. Authentication

**Inbound (MCP clients → connector HTTPS).** A network-facing `/mcp` is an
OAuth protected resource. The connector validates the caller's access token
against a configured issuer (RFC 8414 / OIDC + JWKS). That inbound token is
never forwarded to Drupal. The loopback shared secret (`MCP_AUTH_TOKEN`) was
removed in 4.0.0 (#231).

**Outbound (connector → Drupal).** The connector authenticates to Drupal with
**OAuth2** (via Drupal `simple_oauth`):

- **`client_credentials`** grant for unattended/service operation (a dedicated
  Consumer bound to a machine user), or
- **`authorization_code` + PKCE** for named-human attribution (federated to an
  external IdP if configured).

Tokens are obtained from the site's token endpoint (default `/oauth/token`),
cached in memory, and silently refreshed before expiry. The client secret is
sourced from an environment variable (`oauth.clientSecretEnv`) and never stored
in config or surfaced in errors.

## 3. Scopes

OAuth2 scopes partition connector operations. The two base scopes:

| Scope | Operations |
|-------|-----------|
| `mcp_read` | read / list / explain / introspect |
| `mcp_write` | create / update / delete / write-class actions |

Two further scopes key the governance tiers (see §5b): `mcp_config_read` /
`mcp_config` (governed configuration read vs write) and `mcp_admin` (admin /
break-glass). A granted scope satisfies a required scope by exact match
only (DEV-1349); the rule lives in `grantedScopesSatisfy`. Scope names use
the underscore form — the OAuth2 scope entity's `name` (e.g. `mcp_read`), per
[oauth-client-credentials.md](oauth-client-credentials.md).

A governance layer MAY require these scopes per tool/operation. The token's
granted scopes are the authoritative capability set; the connector's own preset
(below) is a complementary, client-side restriction.

On a network-facing HTTPS connector the **inbound** access token is a second
principal (#178). Its scopes gate which MCP tools, resources, and prompts are
discovered or invoked; optional `auth.grants` (`sub:<value>`, `client:<value>`,
`group:<value>`, or `role:<value>` → site names; group/role rows union; a
matching `sub:` allow list overrides; deny wins; bare keys keep the older
lookup) gate which configured targets that principal may address.
Caller-supplied site, group, role, or scope arguments never become that
grant. Membership comes only from the introspected (and, when verified,
signed) token. The inbound token is still never forwarded to Drupal.

The connector **proposes** a frozen principal; Drupal
(mcp_sentinel) **disposes**. Each tool call forwards the verified
principal from the token unchanged (`iss`, `sub`, current actor, tenant).
The connector never widens, rewrites, or invents those fields.

**Tenant (DEV-839).** Tenant is the token's `tenant` claim only. It is
never taken from headers (`X-MCP-Tenant`, `X-Forwarded-Tenant`, …) or
from tool arguments. A network call whose token omits tenant is refused
with the generic sentence `A verified principal context is required.`

**Kill / revocation (DEV-846).** Before a governed write commits, the
connector re-introspects the bearer at the issuer (RFC 7662). An inactive
or killed token is the same generic deny. The 8s `/ready` probe cache
MUST NOT be consulted on that path. In-flight calls for the principal
are cancelled. A killed principal MUST NOT produce a distinct signal.

## 4. Authorization & governance (server-authoritative)

Authorization is decided **inside Drupal**, keyed on the **authenticated account's
role and the token's OAuth scopes** — never on the `X-MCP-Client` header. When a
governance module is installed it is the **authoritative** gate: it may enforce
role-bound policy profiles (operation gates, entity-type allow/deny, field
redaction), audit logging, content locks, and rate limits.

The connector enforces a **complementary, defence-in-depth** policy on its side
(see [security.md](security.md)) — e.g. the `write-plane` preset mirrors a
recommended governance profile (no delete, no GraphQL mutations, entity access
limited to `node`/`taxonomy_term`/`media`, `user` denied, `pass`/`mail` redacted).
The connector preset is advisory hardening; **the Drupal-side policy is the policy
of record.** The `source-governed` preset does not mirror a content policy at all.
It sends content requests on for MCP Sentinel to decide, and is accepted only with
`requireGovernance: true`.

## 5. Backends

- **JSON:API** — read + write. The write plane. Writes (`create`/`update`/`delete`)
  require a JSON:API-enabled site with `read_only: false`.
- **GraphQL** (GraphQL Compose) — read-only. The connector refuses write/delete on
  a GraphQL backend with a capability error before any request is sent.
- **Server-tool bridge** — governed configuration. The connector acts as an MCP
  *client* of Drupal's own server-side MCP tools for config operations
  (`drupal_config_get` / `_list` / `_set`), so config writes are mediated and audited
  by the authoritative governance layer rather than performed via drush. Configuration
  is intentionally **not** writable over JSON:API.

### 5a. Server-tool bridge transport

A site opts in with a `serverTools` block:

```json
"serverTools": { "url": "/mcp" }
```

`url` is the JSON-RPC 2.0 endpoint of Drupal's MCP tool bridge
(`mcp_server_tool_bridge` / `mcp_sentinel`), resolved against `baseUrl` (an absolute
URL is also accepted). `/mcp` is the canonical path: `mcp_server` declares the route at
`/_mcp` but a route subscriber rewrites it to the `mcp_server.base_path` container
parameter (`/mcp`). Because `mcp_server` is session-mandatory, the connector performs
the MCP Streamable-HTTP session handshake per site — `initialize` (reading the
`Mcp-Session-Id` response header) → `notifications/initialized` → `tools/call` carrying
that session id — caching the session and transparently re-initialising it on server-side
expiry. JSON and `text/event-stream` (SSE) responses are both handled. The `tools/call`
payload is `{ "method": "tools/call", "params": { "name", "arguments" } }`, authenticated
with the **same OAuth bearer** as JSON:API (a 401 triggers one token-refresh retry).

`mcp_server_tool_bridge` exposes each Tool-API tool under a wire name built from
the `tool_api` base id and the `mcp_tool_config` id. Current `mcp_server`
releases (2.0.0-beta2 and later) join the two with a double underscore, so the
governed config tools (mcp_sentinel's `McpConfigGet`/`List`/`Set` plugins,
registered as `mcp_sentinel_config_get` / `_list` / `_set`) are advertised as
`tool_api__mcp_sentinel_config_get` / `_list` / `_set`. Older bridge releases
joined them with a dot (`tool_api.mcp_sentinel_config_get`).

The connector does not hard-code either form. On a site without
`serverTools.bindings` it reads the source's `tools/list` before each config
call and uses the name the catalog lists, preferring the double-underscore form
when both appear. If the catalog lists neither, the call fails closed with a
"not advertised by the source" error and nothing is sent. Sites with
`serverTools.bindings` name the tool themselves (see
[module-tools.md](module-tools.md)).

Those three tools must be registered and enabled as `mcp_tool_config` entities
on the Drupal site — they are **not** exposed by default. A source that filters
discovery by entitlement also leaves them out of `tools/list` for an account
that lacks the scope they require. Config caps on the connector side (`allowConfigRead` /
`allowConfigWrite`, set by preset — e.g. `config-editor`) are a complementary
client-side gate; **the Drupal-side policy remains authoritative.**

This outbound bridge is intentionally independent of the connector's northbound
MCP transport. It remains pinned to MCP **2025-06-18** and preserves its
sessionful initialize/initialized/call/reinitialize flow even when a northbound
client negotiates 2026-07-28. A northbound transport migration must not silently
change the private Drupal bridge contract.

### 5b. Governance tiers (reference configuration)

`config/config.example.json` models four environment-keyed least-privilege tiers.
The tier is pinned by the consumer's OAuth scopes (the authoritative signal) and
mirrored by the connector preset:

| Tier | Sites | Scopes | Preset | Config |
|------|-------|--------|--------|--------|
| Content | `prod`, `staging` | `mcp_read`, `mcp_write` | `content-editor` | read-only |
| Developer | `dev` | + `mcp_config_read`, `mcp_config` | `config-editor` | read + write |
| Admin (break-glass) | `dev-admin` | + `mcp_admin` | `development` | read + write |

`drupal_mcp_whoami` reports the effective tier, scopes, capabilities, and
resolved `target` (`name`, `baseUrl`, `source`) for a site. Every other
site-addressing tool echoes the same block as `_target`.
On the `source-governed` preset a capability is `"sentinel"` instead of `true`, and the
result carries a `contentPolicy` note: MCP Sentinel decides each request, so the
connector does not claim the permission. `false` still means the connector refuses.
`publish` is derived from the local `allowPublish` policy (default off in every preset
except `development` and `source-governed`); a write is publish-bearing if it carries `status: true` or
`moderation_state: "published"`. The server-side governance remains the real authority. The drush bridge is wired on
`dev` only and pinned via `drushSsh.allowedCommands` to `config:export` /
`config:status` — the export step turns a governed live config change into YAML for a PR.

## 6. Optional context endpoint

If the governance module exposes a schema/policy context endpoint (the reference
module serves `GET /drupal-mcp/context`), the connector and clients MAY use it to
discover content types, fields, and the active policy. It is optional; the
connector functions without it.

## 7. Compatibility

| `drupal-mcp-connector` | Reference governance module (`drupal/mcp_sentinel`) | Contract |
|------------------------|-----------------------------------------------------|----------|
| ≥ 0.6 | ≥ 1.0 | 1.0 |
| unreleased | ≥ 2.9.0 | 1.1 (declared ceiling/destination + principal-bound budgets) |
| unreleased | ≥ 3.1.0 | 1.2 (principal freeze, tenant claim, live write introspect) |

The connector does **not** depend on the governance module, and the governance
module does **not** depend on this specific connector. They are released
independently; this contract is the stable surface between them.

Provider-neutral evaluator, relay, approval, evidence-sink, and
system-of-record contracts — including version negotiation for adapter
implementers — are documented separately in
[adapter-contracts.md](adapter-contracts.md). That family is not this wire
contract, and this package still ships only the Drupal system-of-record
adapter.

## 8. Versioning

This contract is versioned independently of either project. Backward-compatible
additions bump the minor (1.0 → 1.1); a breaking change to the header semantics,
scope names, auth flow, or endpoint shapes bumps the major (1.0 → 2.0). Both sides
should document the contract version(s) they support.
