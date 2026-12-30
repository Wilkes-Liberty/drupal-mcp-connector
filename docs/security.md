# Security Guide

> For optional transport, identity, and secrets controls (bearer-authenticated HTTPS, bind-address restriction, `apiTokenEnv`, `requireSecureAuth`), see [security-hardening.md](security-hardening.md).

## Defense-in-Depth Model

Drupal MCP Connector sits between the MCP client and Drupal. Two independent layers must both permit an operation for it to proceed.

```
MCP Client
    │
    ▼
[Layer 1] Connector Security (src/lib/security.js + backend capabilities)
  · Security presets
  · read-only / allowDestructive / allowPublish gates
  · Entity type allow/deny lists (generic *and* specialized tools)
  · Field redaction on canonical JSON:API-shaped responses
  · GraphQL tools gated (`allowGraphql`; mutations also need `allowGraphqlMutations`)
  · Upload path allowlist (MCP_UPLOAD_ROOT / cwd)
  · Safe draft default for published moderated node updates
  · Backend capability gating (writes refused on a read-only backend)
  · Northbound data-flow budgets bound to inbound principal + target (#179)
    │
    ▼
[Layer 2] Drupal-side enforcement
  · Drupal core access system (the API user's role + permissions)
  · MCP Sentinel governance — drupal/mcp_sentinel (if installed):
    role-bound policy profiles, audit log, content locks, OAuth scopes
    │
    ▼
Drupal Database
```

Neither layer trusts the other. A misconfigured Drupal permission cannot bypass connector security, and a misconfigured connector preset cannot bypass Drupal's access system. When MCP Sentinel is installed, it is the **authoritative** server-side gate — it enforces policy on the authenticated account's role and OAuth scopes regardless of how any connector is configured.

On a network listener, inbound discovery and `tools/call` of **built-in**
tools also require an explicit row in the deny-by-default scope table
(DEV-862). A built-in tool that is not in the table, or that lists empty
`requiredScopes`, is not advertised and not callable. Hosted/network startup
refuses to listen when the registered built-in tool set and the table
disagree. Module-owned tools (`drupal_module_*`) are gated by the `scope`
declared in their binding policy instead of a table row. Stdio
local-operator discovery is unchanged.

A granted OAuth scope satisfies a required scope by exact string match
only (DEV-1349). `mcp_config` does not include `mcp_config_read`. That
rule is `grantedScopesSatisfy` in `src/lib/scope-satisfaction.js`, the
same verdict mcp_sentinel applies when it stamps a tool with one exact
scope. Tokens that only carry `mcp_config` lose config-read tools;
grant `mcp_config_read` as well (and update read bindings to declare
it) if those tools must keep working.

### Entity policy on specialized tools

Connector entity allowlists and denylists apply to **specialized tools**
(`drupal_list_nodes`, `drupal_create_media`, taxonomy tools, etc.) the same way
they apply to `drupal_entity_*`. Choosing a friendlier tool name cannot bypass
`deniedEntityTypes` / `allowedEntityTypes`.

### Publish gate

When `allowPublish` is false (every preset except `development`), the connector
refuses writes that carry `status: true` **or** `moderation_state: "published"`.
Media create defaults to **unpublished**. Published moderated **updates** that
omit a moderation state are rewritten to `moderation_state: "draft"` (forward
revision) so live default revisions are not mutated by accident.

### GraphQL gate

`drupal_graphql` and `drupal_graphql_introspect` require
`security.allowGraphql: true`. That flag is **false** on every preset except
`development`. When enabled, query results are still returned as raw GraphQL
`data` — connector entity allowlists and field redaction do **not** apply to
that path. Prefer JSON:API entity tools when connector policy must hold.
Mutation documents additionally require `allowGraphqlMutations` (also off
outside `development`).

The `errors` of a GraphQL response are untrusted text whatever the HTTP status.
A non-2xx body goes through the same cleaning as a JSON:API failure. The
`errors` array of a 200 response is cleaned in `drupalGraphqlFetch()` before any
tool or backend reads it: `message`, `path`, `locations` and the short machine
values `extensions.code`, `category` and `classification` are kept, and
everything else (`extensions.trace`, `debugMessage`, `file`, `line`, a stack) is
dropped. Messages are stripped of markup, have paths redacted and are bounded in
length, count and total size (#356). `data` is not changed.

### Multi-site targeting

Omitting `site` on a read still resolves to `defaultSite`. The response always
echoes `_target: { name, baseUrl, source }` so a defaulted call cannot be
mistaken for another environment (`source: "default"` vs `"hint"`). Writes
(and GraphQL mutations) require an explicit `site` when more than one site is
configured — a silent default is refused rather than applied to the wrong
target.

### Backend capability gating

Because the connector speaks both JSON:API and GraphQL, write protection is also enforced at the backend layer. The GraphQL (GraphQL Compose) backend advertises `write: false`, so any create/update/delete tool against a GraphQL-only site returns a clear capability error before reaching Drupal. Route writes through a JSON:API backend.

### Northbound data-flow budgets (#179)

When an inbound OAuth principal is present, the connector binds the same
finite budget classes mcp_sentinel already enforces — rows, bytes, pages,
requests, and chained actions — to `(principal, authoritative target)`.
Counters live in process memory and are request-scoped through
`AsyncLocalStorage`. They are **not** keyed by MCP session, client IP, or a
caller-supplied site/tenant field, so paging, a 401 retry, a batch, or a new
chain id cannot start a fresh window.

Defaults match the module (`500` results, `8 MiB`, `600` requests / 60s,
`120` pages / 60s, `600` chained actions / 60s). Override per site with
`security.readBudgets`. Omit a key to keep the shared default.

Every northbound Drupal request (JSON:API, GraphQL, server-tool bridge) also
sends the source wire contract:

- `X-MCP-Declared-Ceiling` — optional `security.declaredCeiling`
  (`public` / `internal` / `restricted`). The source applies
  `min(profile, declared)`; a higher or malformed value is dropped.
- `X-MCP-Declared-Destination` — `{clientId}:{targetName}` from the
  entitlement model, sanitized to `[A-Za-z0-9._:-]{1,128}`.

Denials use the source reason codes (`read_budget_exceeded`,
`page_budget_exceeded`, `response_size_cap_exceeded`,
`chained_action_budget_exceeded`, `classification_egress_denied`) plus a
correlation id, and never echo the refused body. Stdio / local-operator
calls still send the declared headers so source evidence can record
destination; connector-side counters enforce on authenticated inbound
principals (the source uid budget remains the floor on stdio).

---

## Security Presets

Choose the preset that matches your use case. Every site in `config.json` gets its own independent preset. When `security` is omitted or is an empty object, the connector uses **`production-strict`**.

### `development`
```json
{ "preset": "development" }
```
Everything allowed, including freeform GraphQL. **Local development only.** Never use on a site accessible to the internet.

### `content-editor`
```json
{ "preset": "content-editor" }
```
Allows create/update across the full content set — `node`, `media`, `taxonomy_term`,
`paragraph`, `paragraphs_library_item`, `block_content`, `menu_link_content`, `redirect`, `path_alias`, `file`.
No deletes. No GraphQL mutations. Secrets, governance config, and account data
(`user`, `oauth2_token`, `key`, `consumer`, `encryption_profile`, `mcp_tool_config`,
`mcp_policy_profile`) are always denied. No site-building config entities.

Good for: content staging sites, editorial workflows, full page-building.

### `config-editor`
```json
{ "preset": "config-editor" }
```
Developer tier. Everything `content-editor` allows, plus **read/introspection** of
site-building config entities (`node_type`, `paragraphs_type`, `block_content_type`,
`media_type`, `field_config`, `field_storage_config`, `entity_form_display`,
`entity_view_display`, `taxonomy_vocabulary`) and governed config read/write via
`drupal_config_set`. Build/change the content model through the governed config bridge
(or `drush config:import`), **not** `drupal_entity_create` — config entities are not
written over JSON:API. Same secrets/governance/account denylist as `content-editor`.

Good for: a developer-tier agent that builds the content model on a dev environment.

### `auditor`
```json
{ "preset": "auditor" }
```
Read-only. Broad entity reads. **Secrets / governance / account entity types**
(`user`, `oauth2_token`, `key`, `consumer`, `encryption_profile`, `mcp_tool_config`,
`mcp_policy_profile`) are denied via `SENSITIVE_DENY`. User `pass` and `mail` are
redacted when a `user` read is otherwise allowed through custom overrides.

Good for: analytics, content audits, SEO analysis, reporting.

### `production-strict`
```json
{ "preset": "production-strict" }
```
Read-only. Same **SENSITIVE_DENY** denylist as above (includes `user`). Broad PII
field redaction (`pass`, `mail`, `field_private`, `field_api_key`, `field_token`).

Good for: live production sites where any write access is unacceptable.

### `write-plane`
```json
{ "preset": "write-plane" }
```
Governed write access for automated agents. Create and update are allowed on the
content set — `node`, `taxonomy_term`, `media`, plus the structural content entities
`paragraph`, `paragraphs_library_item`, `block_content`, `menu_link_content`, `redirect`, `path_alias`, `file`.
Deletes and GraphQL mutations are blocked; secrets/governance/account types (`user`,
`oauth2_token`, `key`, `consumer`, `encryption_profile`, `mcp_tool_config`,
`mcp_policy_profile`) are denied; and `pass`/`mail` are redacted in all responses.
Site-building config entities are not included (developer tier only).

This preset mirrors the server-side governance profile so the connector and the server agree on what is permitted. The Drupal-side governance layer remains **authoritative** — this preset is defence in depth, not the policy of record.

Good for: an OAuth2 client-credentials agent writing content through the JSON:API write plane.

### `source-governed`
```json
{
  "requireGovernance": true,
  "security": { "preset": "source-governed" }
}
```
For sites where MCP Sentinel decides content policy. The connector sends content
reads, creates, updates, deletes and publishes on, and Sentinel permits or refuses
each one. There is no entity allowlist and there are no per-type rules to keep in
step with the Sentinel profile.

**Requires `requireGovernance: true`.** That key makes the connector confirm that
Sentinel is enforcing before every governed call. Without it the config does not
load. Code that resolves the preset another way gets `production-strict`, and
only keys that narrow access still apply.

The connector keeps the limits that are not content policy:

- **Denied types.** The denylist above, plus `user_role`, `oauth2_scope`,
  `oauth2_token_type`, `oauth2_device_code`, `openid_connect_client`,
  `key_config_override`, `next_site`, `search_api_server`, `tmgmt_translator`,
  `mcp_approval_request`, `mcp_admin_grant` and `mcp_prompt_config`. These hold
  credentials, grant access, or are Sentinel's own controls. The list cannot name
  every contributed module's types. Deny others in the Sentinel profile, or add
  them to `deniedEntityTypes`.
- **Raw GraphQL** stays off.
- **`core.extension`** cannot be written, as on every other preset.
- **Module uninstall** is always refused. Drush runs over SSH, where Sentinel's
  entity policy does not apply. The other Drush tools behave as on `content-editor`.
- **Credential fields** `pass`, `field_api_key` and `field_token` are redacted.
  Personal data such as `mail` is content policy: set it in Sentinel's
  `redacted_fields`, or add it to `globalRedactedFields`.
- **OAuth scopes** gate writes as on every other preset.

Config reads and writes through `drupal_config_get`, `drupal_config_list` and
`drupal_config_set` are sent on too. Reads need the `mcp_config_read` scope and
writes need `mcp_config`; without the scope the connector refuses. Sentinel then
applies the profile's config permissions and denied config names. To keep config
writes off for a site whatever its scopes, add `"allowConfigWrite": false`.

Creates that do not state a status stay unpublished where the connector already
defaults them (nodes, media, `paragraphs_library_item`). An omitted status is not
a request to publish. If Drupal refuses `status: true` because the content is
moderated, the connector returns that refusal; it does not save a draft instead.

`drupal_mcp_whoami` reports `"sentinel"` for a capability that Sentinel decides, and
`drupal_governance_status` adds a `contentPolicy` note. Neither can say in advance
whether Sentinel will permit an operation.

`webform_submission`, `profile` and similar types are content here, so review what the
Sentinel profile permits for them before you use this preset.

Good for: a site with a maintained Sentinel policy profile.

---

## Overriding Preset Defaults

Any key specified alongside a preset overrides it:

```json
{
  "preset": "auditor",
  "allowedEntityTypes": ["node", "media", "taxonomy_term"],
  "globalRedactedFields": ["pass", "mail", "field_ssn", "field_tax_id", "field_dob"]
}
```

An explicit key can also widen a preset, so review it as you would a preset change.
`source-governed` follows the same rule (`"allowGraphql": true` turns raw GraphQL on)
with two exceptions: `deniedEntityTypes` adds to its denylist instead of replacing it,
and `allowDestructive: true` does not permit a module uninstall.

---

## Entity Type Access Control

### Allowlist (most restrictive)
```json
{
  "allowedEntityTypes": ["node", "media", "taxonomy_term"]
}
```
Only the listed types are accessible. All others return "Access denied."

### Denylist (additive block)
```json
{
  "deniedEntityTypes": ["user", "commerce_order", "webform_submission"]
}
```
These types are always blocked, even if they appear in `allowedEntityTypes`.

### Per-entity-type rules
```json
{
  "entityRules": {
    "node": {
      "allowedOperations": ["read", "create", "update"],
      "deniedBundles": ["private_document", "internal_memo"],
      "redactedFields": ["field_internal_notes"]
    },
    "user": {
      "allowedOperations": ["read"],
      "redactedFields": ["pass", "mail", "field_phone", "field_address"]
    }
  }
}
```

---

## Field Redaction

Redacted fields are replaced with `"[REDACTED]"` in all responses. They are never returned to the client, regardless of what is requested.

**Global redaction** — applies to every entity type:
```json
{
  "globalRedactedFields": ["pass", "mail", "field_api_key", "field_token", "field_secret"]
}
```

**Per-entity-type redaction** — applies only to that type:
```json
{
  "entityRules": {
    "user": {
      "redactedFields": ["pass", "mail", "field_phone"]
    }
  }
}
```

Fields are also excluded from `drupal_entity_create` and `drupal_entity_update` inputs — the connector silently strips them before writing.

### PII Field Recommendations

| Field | Type | Why to redact |
|-------|------|--------------|
| `pass` | user | Password hash |
| `mail` | user | Email address — PII |
| `field_phone` | varies | PII |
| `field_address` | varies | PII |
| `field_api_key` | varies | Credential |
| `field_token` | varies | Credential |
| `field_ssn` | varies | Sensitive PII |
| `field_dob` | varies | PII |

### Error detail path redaction

Field redaction covers successful responses. The detail of a failed Drupal request is cleaned separately (`src/lib/error-body.js`): markup and control characters are stripped, a backtrace is removed, the text is bounded, and paths are redacted to `[path]`. The same cleaning applies to the server-tool bridge: a failed `tools/call`, `tools/list` or session handshake, a JSON-RPC error message, a tool's error text, and every string of a module tool's failed result.

A slash-led path of two or more segments is redacted when it looks like a filesystem path:

- its first segment is a filesystem root: `/var`, `/home`, `/srv`, `/usr`, `/opt`, `/tmp`, `/etc`, `/app`, `/mnt`, `/private`, `/Users`, `/data`, `/code`, `/workspace`, `/builds`, `/run`, `/proc`, `/sys`, `/lib`, `/bin`, `/root`, `/www`, `/sites`, `/vendor`, `/web`, `/docroot`, `/html`, `/dev`, `/sbin`, `/boot`, `/lib64`, `/snap`, `/nix`, `/Volumes`; or
- any segment marks a code tree, a web root or a file directory: `vendor`, `node_modules`, `core`, `modules`, `themes`, `profiles`, `sites`, `src`, `lib`, `docroot`, `public_html`, `htdocs`, `files`, `private`, `tmp`; or
- any segment has a server-side file extension: `.php`, `.inc`, `.module`, `.install`, `.theme`, `.engine`, `.yml`, `.yaml`, `.twig`, `.log`, `.sql`, `.sh`, `.env`, `.ini`, `.conf`, `.json`, `.lock`, `.phar`. The extension can sit before another one, as in `.env.local` or `dump.sql.gz`.

Segments compare case-insensitively. These are redacted whatever their shape:

- Windows drive paths (`C:\inetpub\...`, `C:/xampp/...`) and UNC paths (`\\host\share\...`);
- `file://` and `phar://` URIs, which become `file://[path]` and `phar://[path]`;
- Drupal stream-wrapper URIs (`public://`, `private://`, `temporary://`, `s3://`, `assets://`), which become `<scheme>://[path]`.

A path is judged wherever it starts: after a space, a quote, a bracket, `=` or a colon (`include_path=.:/usr/share/php`, `internal:/about/team`). The path part of an absolute URL (`https://example.org/about/team`) is never touched.

Any other slash-led path is kept. `/about/team`, `/node/12/edit` and `/old/page?x=1` are site-relative URL paths that the caller supplied, and a message such as "The alias /about/team is already in use" is useless without them (#357).

Limits of the rule:

- A URL path that matches a rule is redacted too. `/admin/modules/uninstall`, `/sites/default/files/a.pdf` and `/home/welcome` all become `[path]`. The rule errs towards hiding a path.
- A filesystem path that matches no rule is kept, for example `/project/uploads/a.pdf` under a root the list does not name.
- A relative path (`modules/custom/example/example.module`) is not slash-led and is not redacted.
- A path with a space is redacted up to the space.

---

## HTTPS Enforcement

### For Drupal `baseUrl` connections

The connector enforces HTTPS for all non-localhost `baseUrl` values. Plain HTTP on a non-local host throws a `SecurityError` at startup:

```
SecurityError: Site "production": baseUrl "http://mysite.com" uses plain HTTP
on a non-localhost host. All non-local connections must use HTTPS.
```

Localhost targets (`localhost`, `127.0.0.1`, `.lndo.site`, `.ddev.site`, `.local`) log a warning but are permitted.

### For the HTTP transport (multi-client mode)

`MCP_TRANSPORT=https` requires TLS certificates. Without them, the server **refuses to start** unless `MCP_ALLOW_HTTP=1` is set:

```bash
# Correct — production
TLS_CERT_PATH=/etc/ssl/certs/mcp.crt \
TLS_KEY_PATH=/etc/ssl/private/mcp.key \
MCP_TRANSPORT=https node src/index.js

# Development only — plain HTTP on localhost
MCP_ALLOW_HTTP=1 MCP_TRANSPORT=https node src/index.js
```

Security headers applied to every HTTP/HTTPS response:
- `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: no-referrer`
- `Cache-Control: no-store`
- `Content-Security-Policy: default-src 'none'`

### Getting TLS Certificates

**Development (self-signed):**
```bash
openssl req -x509 -newkey rsa:4096 -keyout key.pem -out cert.pem -days 365 -nodes \
  -subj '/CN=localhost'
```

**Production (Let's Encrypt via Certbot):**
```bash
certbot certonly --standalone -d your-server.example.com
# Certs at: /etc/letsencrypt/live/your-server.example.com/
```

**Production (Caddy — automatic HTTPS, recommended):**
```caddyfile
your-server.example.com {
    reverse_proxy localhost:3443
}
```
Caddy handles cert issuance and renewal automatically.

---

## Credential Management

### Bearer Token (Recommended)

1. Install [Simple OAuth](https://www.drupal.org/project/simple_oauth)
2. Create a client with `client_credentials` grant type
3. Generate keys: `drush simple-oauth:create-keys /path/to/keys`
4. Request a token; store as `apiToken` in config or `DRUPAL_API_TOKEN` env var
5. Set a reasonable token expiry (e.g. 1 hour); implement refresh in CI if needed

Tokens can be revoked independently of the user's password. Use separate tokens per environment.

### Environment Variables vs. Config File

```bash
# Preferred for containers / CI / production
export DRUPAL_API_TOKEN="eyJhbGci..."
export DRUPAL_BASE_URL="https://mysite.com"
node src/index.js
```

```json
// Acceptable for local dev — file is gitignored
{
  "sites": {
    "local": { "apiToken": "..." }
  }
}
```

**Never commit `config/config.json`.** It is gitignored. Verify with `git status` before any push.

### Dedicated API User

Create a Drupal user specifically for the connector. Do **not** use the `admin` account:

```bash
drush user:create mcp-api --mail="mcp-api@internal.example.com" --password="$(openssl rand -base64 32)"
drush user:role:add mcp_api mcp-api   # a dedicated least-privilege role you define
```

Give that role only what the connector needs — for read-only auditing, typically:
- `access content`
- `access user profiles`
- `view media`

Grant additional permissions only as needed. Never grant `administer nodes`, `bypass content access`, or any `administer` permission to the API user.

> With the **MCP Sentinel** module installed, bind this role to an `mcp_policy_profile` and issue the connector an OAuth token (Consumer with `mcp_read`/`mcp_write` scopes; add `mcp_config_read` for config reads and `mcp_config` for config writes). Governance and audit then key off the authenticated role and scopes server-side. See the [MCP Sentinel project page](https://www.drupal.org/project/mcp_sentinel).

---

## Drush Bridge Security

The Drush SSH bridge has additional requirements:

- **SSH key auth only** — password-based SSH is not supported
- **Ed25519 keys recommended** — stronger than RSA: `ssh-keygen -t ed25519`. An ECDSA P-384 key (`ssh-keygen -t ecdsa -b 384 -f ~/.ssh/id_ecdsa_p384`) may sit beside that identity. Keep `drushSsh.keyPath` on the Ed25519 key until a login with the P-384 key is proven, and do not drop the Ed25519 key in the same change.
- **Key path validation** — key must be under `$HOME` or `/etc/ssh`
- **No agent forwarding** — disabled in the SSH client config
- **Argument escaping** — all args are single-quote escaped before shell execution
- **Machine name validation** — module names and role names are validated against `/^[a-z][a-z0-9_]*$/`
- **Protected modules** — `drupal_drush_module_disable` refuses the modules the connector's controls depend on. See [Protected modules](#protected-modules).
- **Raw SQL** — off by default; when enabled (`drushSsh.rawSql: "governed"`) runs only through `mcp-sentinel:sql-query` (SELECT over entity tables, policy-gated server-side). There is no ungoverned `sql:query` path.

For production: restrict the SSH key to specific commands in `~/.ssh/authorized_keys`:
```
restrict,command="/var/www/html/vendor/bin/drush" ssh-ed25519 AAAA... mcp-api-key
```

### Protected modules

`drupal_drush_module_disable` runs `drush pm:uninstall`. Uninstalling a governance or integrity module removes a control the connector relies on, and Drupal drops the module's tables on uninstall, so an audit log or stored keys go with it. The tool refuses these modules on every preset:

| Group | Modules |
|-------|---------|
| Governance and integrity | `mcp_sentinel`, `audit_chain`, `field_guard`, `file_gate` |
| Secrets and authentication | `key`, `encrypt`, `simple_oauth`, `consumers` |
| API and governed tool surface | `jsonapi`, `serialization`, `mcp_server`, `mcp_server_tool_bridge`, `tool` |
| Editorial gate | `content_moderation`, `workflows` |

The list is on by default. Two per-site keys under `security` change it:

```json
{
  "preset": "development",
  "protectedModules": ["my_audit_module"],
  "allowProtectedModuleUninstall": ["tool"]
}
```

- `protectedModules` adds modules. It cannot shrink the default list; an empty array changes nothing.
- `allowProtectedModuleUninstall` is the explicit opt-out. It is the only way to remove a module from the list, and it removes only the modules it names.
- A value that is not an array of module machine names in either key blocks every uninstall on that site until it is fixed. It is not ignored.
- Neither key opens another gate. The tool still needs `readOnly: false`, `allowDestructive: true`, and `pm:uninstall` in `drushSsh.allowedCommands` when that list is set. `production-strict` is read-only, so the tool stays refused there.

`pm:uninstall` also uninstalls every module that depends on the named one. The bridge answers that Drush prompt "no", so a cascading uninstall is cancelled and nothing is removed. The error names the dependents and marks the protected ones. Uninstall each dependent by name first; each name goes through the same check. A protected module cannot be removed through one of its dependencies. Drush 13 prompts only for a cascade. An older Drush prompts on every uninstall, so the tool refuses all of them there and says why.

`drupal_security_info` shows the effective list as `protectedModules` and the opt-outs as `protectedModuleOptOuts`.

#### Changes to `core.extension`

`core.extension` is the config object that lists installed modules and themes. Two other connector tools could change it, and so uninstall a module without going through the list above. Both are refused on every preset.

- **`drupal_config_set` refuses `core.extension`.** A write there can install or uninstall any module or theme without running Drupal's install and uninstall steps. The refusal names `drupal_drush_module_enable` and `drupal_drush_module_disable`. The name check ignores surrounding space and case, because the source trims the name. Nothing is sent to the site. The check runs before the binding path and the unbound path split, so it covers both.
- **`drupal_drush_config_import` refuses an import that changes `core.extension`.** `config:import` uninstalls every module the sync directory's `core.extension` no longer lists, and the bridge answers the prompt "yes". Before the import the tool runs `drush config:status --format=json`, a read-only command. If `core.extension` is among the changed objects, nothing is imported. The connector cannot read the sync directory, so it cannot say which modules would change; it refuses on "core.extension differs" alone. If the status cannot be read or understood, nothing is imported. When `drushSsh.allowedCommands` is set it must list `config:status` as well as `config:import`, or every import is refused. An import that leaves `core.extension` alone runs as before.

One per-site key under `security` opens both:

```json
{ "preset": "config-editor", "allowCoreExtensionChange": true }
```

- It is `false` on every preset, `development` included. Only `true` opens it.
- A value that is not `true` or `false` (the string `"true"`, `1`) keeps both refused, and the refusal says the value is malformed.
- It opens no other gate. `readOnly`, `allowConfigWrite`, the `mcp_config` scope and `drushSsh.allowedCommands` still apply.
- With the key set, `drupal_config_set` still checks the value against the protected list. A `module` key replaces the whole module map, so the tool first reads the current `core.extension` through the governed config read and refuses when a protected module that is installed now is missing from the new map. A dotted key such as `module.key` that names a protected module is refused. If the read is disabled, fails, or returns no module map, nothing is written. Name a module in `allowProtectedModuleUninstall` to take it out of this check.
- With the key set, `drupal_drush_config_import` runs without the status read, as it did before. The connector cannot see which modules such an import removes, so the protected list does not apply to it. Set the key only on a site where the sync directory is reviewed before it is imported.

`drupal_security_info` shows `allowCoreExtensionChange`, and `coreExtensionChangeError` when the value is malformed.

What the connector cannot cover:

- **A config import the connector does not run.** A deploy pipeline or a person who runs `drush config:import` or `drush deploy` on the server, or the config sync form in the Drupal UI, never passes through the connector.
- **Another client.** Any client with the same Drupal credentials can call the site's config tool or JSON:API directly.
- **The window between the status read and the import.** Someone who can write to the sync directory can change `core.extension` after the check. The check narrows the path; it does not close that race.
- **A module-owned tool that writes config.** Its rules live in Drupal, not here.

The source-side control covers the first two for governed writes. Add `core.extension` to `denied_config_types` on the MCP Sentinel policy profile that governs the agent. Sentinel then denies the write whichever client sends it, and reverts and refuses a governed save that reaches `Config::save()` directly. A `config:import` run by a person or a deploy on the server is outside Sentinel's agent policy too; protect that path with review of the sync directory and with who holds shell access.

---

## Security Checklist

Before going live with any non-development site:

- [ ] `baseUrl` uses `https://`
- [ ] `apiToken` is a scoped Bearer token (not admin password)
- [ ] `config/config.json` is not committed (`git status` verified)
- [ ] `security.preset` is `auditor` or `production-strict` on live sites
- [ ] `security.allowDestructive` is `false`
- [ ] `security.allowPublish` is `false` (`status: true` and `moderation_state: "published"` are refused locally)
- [ ] `security.readOnly` is `true` for analysis-only workloads
- [ ] Explicit `security.preset` set on every site (omitted / empty security defaults to `production-strict`)
- [ ] GraphQL only where intended (`allowGraphql` / development preset); prefer JSON:API for policy-bound reads
- [ ] Dedicated Drupal API user created with `mcp_api` role only
- [ ] TLS certificates configured for HTTPS transport; non-loopback bind has `auth.issuer` + `auth.audience` + RFC 7662 introspection (`MCP_ALLOW_UNAUTHENTICATED=1` is loopback-only and fatal off loopback)
- [ ] `MCP_UPLOAD_ROOT` set if uploads must come from a directory other than the process cwd
- [ ] `drupal_security_info` called to verify the active policy
- [ ] ESLint passing: `npm run lint`
- [ ] No known vulnerabilities: `npm audit`
