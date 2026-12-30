# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- `loadConfig()` keeps a config only after it passes validation. Before, a second call returned a config that the first call had refused (#622).

## [5.14.0] - 2026-12-29

### Changed
- The `source-governed` preset sends `drupal_config_set` on for MCP Sentinel to decide. 5.13.0 refused it in the connector. The `mcp_config` scope is still required, `core.extension` stays refused, and Drush tools do not change. Set `"allowConfigWrite": false` to keep config writes off for a site (#619).

## [5.13.0] - 2026-12-29

### Added
- Security preset `source-governed`, for sites where MCP Sentinel decides content policy. Creates, updates, deletes and publishes are sent on for Sentinel to permit or refuse. The connector keeps its denylist for account, credential and governance types, and keeps raw GraphQL, config writes and module uninstalls off. The preset needs `requireGovernance: true`; without it the config does not load. `drupal_mcp_whoami` reports `"sentinel"` for a capability Sentinel decides. Other presets do not change (#616).

## [5.12.0] - 2026-12-29

### Added
- Hosted `auth.grants` can map verified token `groups` and `roles` (including Keycloak `realm_access.roles`) to site names with `group:<name>` and `role:<name>` keys, so adding a person to a governed group grants the site without a per-user overlay. Existing `sub:` rows stay an explicit override. Deny always wins. Missing, malformed, or unverified membership claims fail closed.

### Changed
- Raise the Node.js runtime floor from 20 to 22.20 so HTTPS can negotiate the hybrid post-quantum TLS group X25519MLKEM768. Node 20 (OpenSSL 3.0) is no longer supported. The container image stays on Node 24 LTS, which already bundles OpenSSL 3.5 (DEV-1543).
- Component, nested, and canonical drafts share one Sentinel helper that refuses continuing when the default language on the working copy is still published. Each path keeps its existing error type and message.
- Grant table loaders now share `normalizeGrantIdList` and `liveGrantKeys` so trim, comment-key, and live-key checks cannot drift across site, tenant, usage, evidence, and promotion grants.
- JSON:API, GraphQL, upload, and Sentinel context fetches now reuse the shared keep-alive HTTP(S) agent so multi-site listing does not open a TLS session per hop. Context fetch still uses an 8s budget and remaps a principal kill to the generic deny.

### Security
- Site-grant rows whose `revoked` value is not a boolean are refused at config load and relay-edge startup instead of being dropped. A mistyped revoke (`"true"`, `1`) can no longer keep group or role site access. `{ revoked: false }` remains not a revocation. Malformed `deny` lists and unknown row keys are also refused before freeze on the relay edge.
- Site grants now apply a matching `client:` (or bare client-id) deny, empty list, revoke, or malformed row even when a `sub:` row is selected. A `sub:` allow list still replaces client allows; deny on either row always wins.

### Docs
- Revision tool copy now names Drupal 10/11 instead of Drupal 9.3+ JSON:API revisions, matching the declared Drupal floor.
- The shipped `config/config.example.json` still points `drushSsh.keyPath` at `~/.ssh/id_ed25519` and now documents an ECDSA P-384 identity beside it (`~/.ssh/id_ecdsa_p384`). Leave the example on the Ed25519 key until a login with the P-384 key is proven.

## [5.11.1] - 2026-12-23

### Fixed
- Token-exchange sites request `oauth.audienceScope` with every exchange, for authorization servers (Keycloak) that add the audience through an optional client scope. Without it the exchanged token lacks the Drupal audience. Review fixes: a 401 clears only the failing caller's cached tokens; an exchange that returns an unrequested write scope is refused; writes request `mcp_write` only; an empty client secret is never sent; per-caller governance and text-format caches are bounded; GraphQL-only and `serverTools` sites are refused at load; doctor skips readiness on such sites. `auth.scopesSupported` adds scopes to the protected-resource metadata without making them required, so sign-in clients can request write scopes (#597).

## [5.11.0] - 2026-12-23

### Added
- A `token-exchange` site grant: in hosted mode, the connector exchanges the signed-in caller's access token (RFC 8693) for a Drupal-audience token for that caller, so Drupal records the person, not a shared account, as the revision author. Scopes are the caller's scopes within the site ceiling. Writes always get a fresh, write-scoped exchange. Missing caller, a failed exchange, or a write without `mcp_write` is refused, with no fallback to a shared credential. GraphQL and Drupal-side MCP tools are refused on such a site. See `docs/token-exchange.md` (#597).

### Fixed
- Live `drupal-mcp-verify` reports the configured browser sign-in scopes on the evidence subject instead of an empty list. Token-gated live checks are not applicable for that sign-in mode, because the live check mints only client-credentials tokens and must not run the entitlement probe against an empty grant. (DEV-1940, #591)
- Static `drupal-mcp-verify` now runs the same mixed-mode validation as the runtime and reports a site that combines OAuth client credentials with browser sign-in before judging scopes or governance (DEV-1941, #592).
- GraphQL `introspect()` now returns the full entity resource surface (`media`, `taxonomy_term`, `user`, `paragraph`, `block_content`) instead of only node bundles, matching `listResourceTypes()` and JSON:API.

## [5.10.1] - 2026-12-21

### Changed
- Stop re-exporting `principalGrantRow` from `principal.js` and describe `LOCAL_OPERATOR` as unauthenticated loopback after 4.0.0.

### Fixed
- Use browser sign-in scope configuration for local scope checks and capability summaries. Missing or malformed browser scopes remain denied, and read-only sessions do not claim write or configuration capabilities. Exact-match scope rules still apply to browser sessions: a write scope does not satisfy a distinct read scope. `drupal-mcp-verify` treats a browser sign-in site as governed, so it reports a missing `requireSecureAuth` or `requireGovernance`, and it no longer reports such a site as having no credential.

### Docs
- Correct leftover source comments that still pointed gating or workflow prompts at `index.js`, and drop release-tag asides from alias-pid comments.
- Align versioning, whitepaper, and architecture docs with the six shipped security presets, Scheduler/Content Moderation tools, the published npm package, and inbound OAuth RFC 7662 introspection.

## [5.10.0] - 2026-12-18

### Added
- The handshake and RFC 9728 metadata advertise a display name and the Drupal drop. `MCP_RESOURCE_NAME` sets the name (default remains "Drupal MCP Connector"). `GET /icon.svg` and `GET /favicon.ico` serve the drop without a token. (#580)

### Changed
- `invokeReadTool` (used by `resources/read`) prefers `structuredContent` over parsing `content[0].text`. Built-in handlers return the payload; `callTool` wraps once. The Adding a Tool example matches that contract.

### Docs
- Correct source comments that pointed operation gating at `index.js`. Name-prefix classification lives in `operations.js`; middleware enforcement lives in `dispatch.js`.

## [5.9.1] - 2026-12-14

### Changed
- `drupal_search` and `drupal_search_content` share one JSON:API title CONTAINS helper. Public names, inputs, envelopes, and empty-query behavior are unchanged: `drupal_search` still returns `{ mode: "fallback", note, results }` and refuses an empty query; `drupal_search_content` still returns a redacted node array and does not refuse an empty query.

### Fixed
- `drupal_report_missing_field` treats JSON:API empty relationship lists (`[null]`, `[{id:""}]`) as empty, matching field-completeness scoring.

## [5.9.0] - 2026-12-10

### Changed
- Governed draft preflight confirmation is one `assertMcpDraftPreflight` helper, and `writeDraft`'s default `/mcp-draft` PATCH now goes through `mcpDraftPatch`. Paragraph PATCH and translation POST stay on the internal Sentinel client. Refusal wording is unchanged.
- Built-in tools advertise MCP catalog hints (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) from the same operation classifier as gating. Successful `tools/call` results include `structuredContent` alongside the JSON text payload. These are hints only; dispatch still gates.

## [5.8.0] - 2026-12-07

### Changed
- Component, canonical, nested-host, and nested-atomic drafts send `/mcp-draft` PATCH through one `mcpDraftPatch` helper on the Sentinel client. Headers, absence rewrite, and payload shape are unchanged.

### Security
- Grant tables accept typed `sub:<value>` and `client:<value>` keys so a user row and a client row cannot collide (DEV-1535). Bare keys still work and log one startup warning per table. A table that mixes a typed key with a bare key of the same value refuses to start.

### Dependencies
- Raise `@modelcontextprotocol/node`, `@modelcontextprotocol/server`, and `@modelcontextprotocol/client` caret floors to the lockfile versions so a fresh install cannot pair `@modelcontextprotocol/node` with a pre-2.4 server.

## [5.7.0] - 2026-12-02

### Added
- The relay agent runs in any dev environment (#560). The container image now includes the `bin/` entry points, so `node bin/drupal-mcp-agent.js` works from the published image. `MCP_CONFIG_FILE` loads a config file from any path, and fails instead of falling back when it can't. The single-site environment fallback adds `DRUPAL_SITE_NAME`, so each agent behind one edge can have its own site, and OAuth client credentials (`DRUPAL_OAUTH_CLIENT_ID`, `DRUPAL_OAUTH_CLIENT_SECRET`, `DRUPAL_OAUTH_SCOPES`, `DRUPAL_OAUTH_TOKEN_URL`). New guide: `docs/relay-agent.md`.

## [5.6.0] - 2026-12-02

### Added
- `auth.grants` and `auth.tenantGrants` accept the inbound `sub` as a key, looked up before the client id, as `auth.actors` and `auth.policies` already do (#555). One relay edge can now serve many people who sign in through the same MCP client: each person reaches only the agent bound to their own `sub`. Usage attribution, `/usage` and `/assessor` resolve the tenant the same way, so each person reads only their own partition. Without a `sub` row, the client id row applies as before. Offboarding removes and tombstones the row the caller routes by: offboarding one user of a shared client does not lock out the others, and the offboarded user cannot fall back to the client row. A grant row that is not a list is now a denial instead of being ignored.

### Changed
- OAuth scope checks are exact match only (DEV-1349). A token that holds `mcp_config` and not `mcp_config_read` is refused for config-read tools (`drupal_config_get`, `drupal_config_list`, `drupal_drush_config_status`, and config-read module bindings), matching mcp_sentinel. `mcp_config_read` still admits those reads; `mcp_config` still admits config writes. Grant both scopes to a developer consumer that must read and write config, and update config-read bindings from `mcp_config` to `mcp_config_read`.

### Security
- Bump `hono` to 4.13.23 and `@hono/node-server` to 2.1.11 (#557), past GHSA-3gg2-335m-rxc6, GHSA-rmxm-3fg6-px4f, GHSA-jpvv-r467-5p4w and GHSA-qv5m-9pm6-hqp3. The `overrides` floors now require those versions.

## [5.5.1] - 2026-11-12

### Fixed
- Keep the runtime `graphql` dependency on 16.x so a Node 20 install matches `engines.node >=20.0.0` instead of resolving graphql 17, which requires Node 22+ (#544).

## [5.5.0] - 2026-11-11

### Added
- Add `drupal-mcp-login` for local browser sign-in with PKCE and an exact loopback callback. Principal access tokens stay in memory until expiry; hosted transports and alternate credential fallback are refused (#541).

## [5.4.5] - 2026-11-04

### Security
- `@claude` runs now require the commenter to be listed in the `CLAUDE_ALLOWED_ACTORS` repository or organization variable; when it is empty or unset no run starts. A partial workflow re-run cannot reuse an earlier authorization: the Claude job is scheduled only when the gate's recorded run attempt is still the current one, and it re-checks the allowlist before the action starts. Bot senders and logins ending in `[bot]` are skipped, write permissions are granted only to the Claude job, and the turn cap is set explicitly (Wilkes-Liberty/vault#852).
- Collapse leftover sql/config/entity-write name lists in `requiredScopeForTool` onto `TOOL_SCOPE_TABLE`. Live catalog rows are unchanged. For a non-local identity on a non-network surface, untabled `drupal_drush_sql_*`, `drupal_config_*`, and `drupal_drush_config_*` names are refused with an explicit denial (never `null`). `assertPrincipalEntitlement` throws that named reason. Other untabled names still use `isWriteLikeTool` / `mcp_read`. Network listeners already refuse every untabled name. Stdio has no governance-denial audit sink; an untabled name with no handler returns Unknown tool before this gate.

### Docs
- Align the public catalog counts with the live registry after `nested.js` became the 28th tool module: 124 tools, 28 modules, and 129 MCP prompts (one per tool plus five workflow prompts). Name Nested in the README features table and tools-reference navigation, and list `drupal-full-audit` with the other built-in workflows.

## [5.4.4] - 2026-10-29

### Changed
- Run the required `Lint, Syntax & Unit (Node 20)` CI job on Node 20 so the check name, `engines.node` (>=20.0.0), and the runner agree. The same quality-gate steps also run on Node 24 in a separate non-required job. The container image and release publish stay on Node 24 LTS.
- Un-export leftover same-file helpers and drop unused eval re-exports. Inbound identity now uses the shared `freezeKeyClaims` helper so the `iss|sub|azp|act` copy cannot drift from principal context.

### Docs
- Rewrite the npm package description and README lead as two plain sentences: what the connector is, what it connects over, and how hosted HTTPS mode checks each call.

## [5.4.3] - 2026-10-27

### Changed
- Use independent pull request changelog fragments and validate release notes through the shared workflow.

### Removed
- Unused leftover production exports (third wave after #505): same-file
  helpers and constants that nothing outside the defining file imported
  (`NETWORK_JWT_VERIFY_BUDGET_MS` / `DEFAULT_MAX_TOKEN_LIFETIME` /
  `DEFAULT_TOKEN_ALGORITHMS`, `assertAssuranceClass`, `generate`,
  `buildPkce` / `probeHost`, `planWorkflowStubs` /
  `discoverModuleDefinitions`, `upstreamRawUrl` / `upstreamApiUrl` /
  `fetchUpstreamVectors`, `createLabCredentialRegistry` /
  `createStubDrupal` / `createLabRelay`, `assertTypedDecision` /
  `assertExecutionReceipt`). Implementations stay except
  `assertAssuranceClass`, which had no call sites. Tests keep using the
  public harness and kit runners, not these names.
- Unused leftover eval/test exports (fourth wave after #509): same-file
  helpers and constants that nothing outside the defining file imported
  (`REQUIRED_SCOPES` / `mutantSwap`, `knownRedEntry`, `FIXTURE_NOW`,
  `ORPHAN_TOOL` / `DELETED_CASE`, `canaryFor`, `emptyPost`,
  `STUB_ISSUER_URL` / `STUB_AUDIENCE`, `opensslAvailable`,
  `INTROSPECTION_URL` / `INTROSPECTION_CLIENT_ID` /
  `INTROSPECTION_CLIENT_SECRET`). Implementations stay except
  `inboundAuthModeForEval`, `mutantIds`, `FAKE_INTROSPECTION_URL`,
  `STUB_INTROSPECTION_URL`, the unused `EVAL_HTTP_MODE` child-env key,
  and the `fixtures.js` re-export of `createMemoryApproval` /
  `createMemoryEvidenceSink` / `createLocalRelay`, which had no call
  sites. Callers keep importing those three from their defining files
  or the documented `contracts/index.js` barrel. `createMemoryBackend`
  stays on `fixtures.js`.

### Fixed
- Omit token-error details from OAuth discovery challenges when bearer credentials are absent, while preserving 401 refusals, protected-resource metadata, and errors for rejected bearer tokens (#518).

### Security
- **npm audit high and moderate advisories cleared without a connector
  release.** The required `Lint, Syntax & Unit (Node 20)` job fails on
  `npm audit --audit-level=high`. Three new advisories landed after the
  last green default-branch run: high `zod` below 4.6.6
  ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5),
  memory exhaustion while validating oversized constrained collections),
  moderate `hono` 4.12.4–4.13.10
  ([GHSA-5r4p-p66f-jhc7](https://github.com/advisories/GHSA-5r4p-p66f-jhc7),
  `serveStatic` double decode), and moderate `fast-uri` 3.0.0–3.1.8
  (scheme spoofing, host confusion, and related URI GHSAs, fixed in
  3.1.9). This connector does not depend on those packages directly.
  Overrides now pin `zod` `^4.6.6`, `hono` `^4.13.11`, and `fast-uri`
  `^3.1.9` so the lockfile resolves zod 4.4.3 → 4.6.7, hono 4.13.7 →
  4.13.13, and fast-uri 3.1.8 → 3.1.9. `npm audit` reports 0
  vulnerabilities. Package version stays 5.4.2.

  **Zod reachability.** Reachable from an MCP client. The TypeScript SDK
  (`@modelcontextprotocol/core`) parses every inbound JSON-RPC message
  with Zod — including `tools/call` — before connector handlers run.
  Hosted HTTPS still admits the request first (Origin, Host, live
  introspection). Stdio and loopback-unauthenticated HTTP reach Zod from
  the connected client. Tool `arguments` are
  `z.record(z.string(), z.unknown())`; the SDK does not convert the
  connector's JSON Schema `inputSchema` into Zod. Most protocol arrays
  are unbounded (4.6.6 does not change those). The protocol `.max(100)`
  is on completion *results*, not inbound tool arguments. Valid-sized
  input still validates the same. Oversized bounded collections now fail
  closed with one `too_big` instead of allocating one issue per element.
  Connector-authored tool schemas stay JSON Schema / Ajv (module tools)
  or dispatch-time checks (built-ins).

  **Hono / fast-uri.** The HTTP surface does not mount `serveStatic`;
  the hono bump is a same-minor patch to clear the advisory. `fast-uri`
  stays on 3.x (Ajv's range) for `$id`/`$ref` resolution of module-tool
  schemas. Operators: pull this lockfile; no config or version bump.

## [5.4.2] - 2026-10-23

### Fixed

- **npm package description no longer ends mid-word.** The registry stores
  at most 255 characters. 5.4.1's description was cut off at "init writes
  a cli". The short description now finishes its sentences.

## [5.4.1] - 2026-10-23

### Fixed

- **Hosted audience check uses the signed JWT when JWKS verifies
  (DEV-1052).** Network admission still requires a live RFC 7662
  introspection result (inactive is 401, issuer down is 503). When the
  bearer is a compact JWS and verification succeeds, `iss` / `aud` come
  from that JWT. Introspection that returns only `account` does not
  refuse a token whose signed `aud` is this resource. A verified JWT
  for another resource is still 401, even if introspection names this
  audience. `auth.resource` must equal `auth.audience` at startup.
  Audience matching treats a space-delimited `aud` string and a trailing
  slash as the same identifier; it does not accept a different host or
  path.

### Security

- **Container image and CI move from Node 20 to Node 24 LTS.** Node 20 is
  end-of-life and did not get the
  [2026-10-21 Node.js security release](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases)
  (CVE-2026-111497 Brotli plus three High TLS/DNS fixes; fixed in 22.23.4,
  24.22.1 and 26.12.1). The `Dockerfile` now builds `FROM node:24-alpine`, and
  the CI and release workflows run Node 24. `engines.node` stays `>=20.0.0`.
  The required check keeps its `Lint, Syntax & Unit (Node 20)` name until
  branch protection is updated.

### Removed

- Unused leftover production exports (second wave after #503): same-file
  helpers and constants that nothing outside the defining file imported
  (`keyIdOf` / `canonicalInclusion`, `SUMMARY_DEPRECATED_WARNING`,
  `CANONICAL_DRAFT_TYPES` / `REVISION_IDENTITY_CODE` /
  `DRAFT_CONTINUATION_UNSUPPORTED_CODE` / `WRITE_RESULT_UNCERTAIN_CODE` /
  `uncertainWriteError`, `DRAFT_COMPONENTS_OPERATION`,
  `SOURCE_BUDGET_REASONS` / `DEFAULT_BUDGETS` / `resolveBudgetLimits`,
  `resolveDoctorSite` / `resolveAgentClientId`, `asFormatList` /
  `fieldDefinitionFromDrush`, `READINESS_TIMEOUT_MS` / `FAIL_TTL_MS` /
  `cachedSourceGovernance`, `LEGACY_SESSION_IDLE_MS` /
  `sessionlessMethodRefused`, `NESTED_REPLACEMENT_OPERATION` /
  `nestedDraftPartial` / `nestedDraftUncertain`, `OAUTH_TOKEN_TIMEOUT_MS`,
  `isIntrospectionBody`, `PATCH_WORKING_COPY_STALE_CODE` /
  `PATCH_TARGET_AMBIGUOUS_CODE` / `PatchTargetAmbiguousError` /
  `loadWorkingCopy`, `actChainFromClaim` / `PRINCIPAL_ABORT_REMAP` /
  `isPrincipalAbort`, `PRINCIPAL_KEY_SEPARATOR` /
  `PRINCIPAL_KEY_MAX_PART_LENGTH` / `assertSafePart`, `TARGET_HINT_KEYS`,
  `EDGE_WRITE_REINTROSPECT`, `REVISE_PUBLISHED_TRANSLATION` /
  `REVISE_OVER_WORKING_COPY`, `SERVER_TOOL_TIMEOUT_MS`,
  `DEFAULT_SITE_DEADLINE_MS` / `DEFAULT_CATALOG_TTL_MS` /
  `DEFAULT_NEGATIVE_TTL_MS` / `DEFAULT_CATALOG_CONCURRENCY` /
  `catalogCacheKey` / `logOmittedSite`, `hostedScopeTableFatal`,
  `TRANSPORT_PRESETS`, `WIZARD_PROBE_TIMEOUT_MS` / `resolveWizardAnswers` /
  `buildClientConfigs` / `runReadinessChecks` / `writeClientConfigs` /
  `formatWizardReport`, `WRITE_REINTROSPECT_GUARD` /
  `WRITE_INTROSPECT_CACHE`). Implementations stay. Tests keep using the
  public flip helpers and string codes, not these names.
- Unused leftover production exports: `resetKeepAliveAgents` and the
  same-file-only helpers left public after #496 (`ALLOWED_HANDLER_OVERRIDE_KEYS`,
  `assertHandlerOverrides`, `plainHttpNonLoopbackReason`,
  `applyHttpsSecurityHeaders`, `USAGE_PHASES` / `USAGE_DECISIONS` /
  `RECEIPT_OUTCOMES`, `assertBundleAllowed` / `assertOperationAllowed`,
  `keepAliveHttpAgent` / `keepAliveHttpsAgent`, `parseWizardArgs`,
  `DOCTOR_USAGE` / `parseDoctorArgs`, `mapDrupalAction`,
  `lookupKeychainItem`, `firstEnabledModuleEntry`, `allowAuth`,
  inbound-auth `normalize*` helpers, and `hasCompleteNetworkResourceServer`).
  Implementations stay except `resetKeepAliveAgents`. No production call
  sites remained.

## [5.4.0] - 2026-10-19

### Added

- **Hosted MCP acceptance probe (DEV-817 / DEV-953) (#494).** `npm run eval:hosted`
  re-runs discovery, Origin allow/deny, authorization-request
  accept/reject, and closed dynamic client registration against the
  staging and production `/mcp` endpoints. Signed-in initialize /
  tools/list / `drupal_list_content_types` run only when the operator
  supplies a documented token or client-credentials identity. Tokens,
  secrets, cookies, and tool payloads never reach the report. Protected-resource
  `authorization_servers` is compared as a parsed URL, so a lookalike
  that merely contains the issuer string does not pass. A foreign Origin
  that starts returning 200 turns the run red. `EVAL_HTTP_STAGING_*` token
  aliases apply only to the staging host. `tools/list` is classified with
  the connector's `isWriteLikeTool` table; a write-shaped name in the
  advertised catalog fails the step. The probe never sends a write
  `tools/call`.

### Changed

- **Threat model current as of 5.3.0 (#495).** T1 cites `shell-quote` argv
  quoting plus `validateMachineName` (not a leftover SSH-arg escaper).
  T5 matches loopback unauthenticated local-operator behavior after
  `MCP_AUTH_TOKEN` was removed in 4.0.0. T9 matches the governed
  `drushSsh.rawSql` + `mcp-sentinel:sql-query` residual. Stale
  "1.0 hardening pass" / "this pass" / "post 2.2" wording and the
  "MCP 2.0.0 packages" line are gone.
- Rate-limit and session-key comments name `iss|sub|actor` (not the
  retired `sub`+`clientId` formula). HTTP audit sanitization no longer
  uses an empty `if` to keep a numeric status (#496).

### Removed

- Unused SSH-arg escaper, process-wide in-flight registry getter, and
  live-introspect binder (#495). No call sites remained.
- Unused leftover production exports: `READY_CHECK_NAMES`, `OPS_PATHS` /
  `isOpsPath`, `snakeToPascal`, `isTrustedProxy`,
  `rewriteWorkingCopyPatchError`, `isJsonRpcNotification` /
  `isJsonRpcResponse`, and `quotasRequired` (#496). No production call sites
  remained.

### Fixed

- **DEV-943 hosted acceptance expectations (#500).** `npm run eval:hosted` now
  allowlists `https://claude.ai` (POST 401, OPTIONS 204; infra-overlay
  v1.16.1) and keeps the 403 deny case on `https://evil.example` plus the
  `https://claude.ai.evil.example` lookalike. Authorize expects come from
  one client inventory plus `--clients-provisioned` /
  `HOSTED_MCP_CLIENTS_PROVISIONED` (default: not provisioned). When
  provisioned, a registered Grok CIMD or Claude hosted redirect must not
  be `client_not_found` and an unregistered redirect is still refused.
  Consent and the operators staff gate (role `wl-operator`, flow
  `browser-deny-non-operators`; keystone#1564) are signed-in authorize
  steps when the login page does not expose them. The staff-gate
  classifier detects that deny page. Skipped security gates are named
  on the Overall line; `--require-signed-in` exits 2 when they skip.
  Claude hosted authorize uses the keystone CIMD `client_id`
  `https://claude.ai/oauth/mcp-oauth-client-metadata`.
- **DEV-1019 tools/list and prompts/list timeout (#497, #499).** Cold `tools/list` and
  `prompts/list` walked configured sites one at a time and exceeded the
  client's 30s window, so Claude Cowork/Code reported
  `MCP drupal: Couldn't start`. Per-site discovery is concurrent (default
  16). Delivery is per session: a notified first list waits up to 4s
  (built-ins plus ready snapshots, then `list_changed`); an unnotified
  first list waits for the in-flight chain (default 20s). The **whole
  listing** — catalog wait plus the listing governance re-check — is
  hard-capped at 25s. Governance is re-checked in parallel under a 4s
  shared deadline (not leftover unnotified budget per site). Order on
  each site: governance → Drupal `tools/list` → `onTools`; prompt hops
  start after governance. A denied or unready site is omitted. Catalogs
  warm at process start and on MCP initialize. Full wait matrix, cache
  TTLs, and session-delivery rules:
  [docs/module-tools.md](docs/module-tools.md#catalog-listing-dev-1019).
- **DEV-1019 catalog order docs (#502).** The `site-catalog` module docblock and
  the catalog-listing section now match the code: prompt hops start after
  source governance and overlap the Drupal handshake / `tools/list`.

## [5.3.0] - 2026-10-18

### Added

- **Principal freeze (#488).** Network tool calls carry the verified
  principal (`iss|sub|actor`) and tenant from the access token only. The
  connector never widens, rewrites, or invents those fields. A JS
  `fromClaims` twin matches mcp_sentinel `McpPrincipalKey` against the
  shared `tests/fixtures/principal-key-vectors.json` fixture. Session,
  rate-limit, and data-flow budget keys use that twin (PR #455 follow-on).
- **DEV-839 tenant ownership (#488).** Network calls take tenant only from
  the token's `tenant` claim. Headers and tool arguments are ignored. A
  missing claim is the same generic deny as a missing principal.
- **DEV-846 kill switch follow-on (#488).** Before a governed write
  commits, the connector re-introspects the bearer (RFC 7662). Inactive or
  killed tokens abort with the generic deny; the response is not echoed.
  The 8s `/ready` probe cache is not consulted on this path. A bounded
  in-flight registry (global cap 128, 16 per principal, fail closed)
  cancels matching calls in the same process when that process's write
  re-check denies.

### Changed

- **Breaking (network binds) (#488).** Network tokens without a string
  `tenant` claim, or without `azp` / top-level `act.sub` for the actor part
  of `iss|sub|actor`, are denied. Session, rate-limit, and data-flow budget
  keys now use that formula, which resets existing network sessions and
  buckets. Tokens that previously keyed on `client_id` must be reissued
  with `azp` (or `act.sub`). Tenant enforcement on the reference governance
  module needs mcp_sentinel ≥ 3.1.0; the kill switch needs ≥ 3.2.0.
  Stdio local-operator clients (Cursor plugin, Claude Code/Desktop, local
  Grok) are unchanged. Hosted Cursor / Grok Bot keep working when the
  issuer already mints a string `tenant` and `azp` (or `act.sub`); tokens
  that lack those claims are denied. Modern request-scoped `/mcp` has no
  session to drop. A 2025-era sessionful client must start a new session
  because the key formula changed.
- **DEV-846 cancel-on-kill is same-process (#488).** Matching in-flight
  writes are aborted only in the process that re-introspects the bearer.
  Direct HTTPS re-introspects in the connector process. When the relay
  edge is in use, it re-introspects before fan-down and stamps `tokenLive`
  on the frame; the inbound bearer never crosses the tunnel, so the tenant
  agent does not re-introspect and cannot cancel from a later kill. There
  is no kill-subscription frame or extra frame type. A network-origin call
  with no bearer is denied, including loopback `MCP_ALLOW_UNAUTHENTICATED`;
  only stdio may skip the write re-check. Loopback unauthenticated HTTP
  cannot make write-like calls, with or without an `Authorization` header.
  A stray `Authorization: Bearer` on that mode does not skip the write
  re-check. A kill abort on a governed Drupal POST (server-tool, JSON:API,
  GraphQL, or upload), including during the response body read after
  headers, is the same generic deny (node-fetch drops `signal.reason`).
- **Canonical inventory GET uses the Sentinel draft client (#492).**
  Library and custom-block reads of `/mcp-translations` go through
  `readOptionalDraftInventory` (a Drupal 404 or 405 is still absence, not
  the missing `/mcp-draft` sentence). Draft PATCH `If-Match` and
  `X-MCP-Draft-*` headers are built by shared `draftPatchHeaders`.

### Fixed

- **Drush SSH exec quotes argv (#488).** The remote command is
  `shell-quote` of `vendor/bin/drush --root <drupalRoot> …`, not a
  concatenated `cd … && …` string.

## [5.2.1] - 2026-10-17

### Fixed

- **Hosted `/mcp` Origin allowlist names the keystone#1539 public-client
  Origins (DEV-953, #489).** `config/config.example.json` now lists
  `https://cursor.com`, `https://www.cursor.com`, `https://grok.com`, and
  `https://console.x.ai` — the HTTPS origins of the pre-registered
  `cursor-mcp` and `grok-bot` PKCE clients, plus the Origin the Cursor
  browser sends. Matching stays exact (`https://host[:port]` after
  normalization): no wildcards, no suffix match, no reflecting the request
  Origin. Lookalikes such as `https://cursor.com.evil.test` and
  `http://cursor.com` remain 403. An omitted or empty extra list still
  refuses every present third-party Origin (fail closed). A missing
  `Origin` header is unchanged. Operators copy the list into the hosted
  `auth.allowedOrigins` or `MCP_ALLOWED_ORIGINS`; this repo does not
  change a live deploy.

### Changed

- **Hosted MCP URLs in operator docs (DEV-983 / DEV-817).** README and
  `docs/mcp-clients.md` list `https://mcp.wilkesliberty.com/mcp` and
  `https://mcp.staging.wilkesliberty.com/mcp`, the RFC 9728 discovery
  URL `/.well-known/oauth-protected-resource`, and the OAuth path per
  client (`cursor-mcp` for Cursor, `grok-bot` for Grok Bot, `mcp_read`
  only). stdio remains the default local path. `--preset public-https`
  stays gated for operator-run HTTPS. Connector HTTP transport already
  serves unauthenticated `GET /health`; no transport change in this
  release.

- **Single Sentinel draft HTTP client.** Canonical library/block drafts,
  component drafts, and nested host/atomic drafts send `/mcp-draft` through
  `sentinelDraftRequest` (optional `meta` / `body` on that helper and on
  `writeDraft`). A Drupal 404 or 405 is rewritten with the same
  missing-endpoint sentence on every path. `If-Match` and `X-MCP-Draft-*`
  headers are unchanged.

### Fixed

- Example config documents `auth.allowedPrincipals` and describes the
  `auditor` preset as denying sensitive types with PII redaction. The
  deployment pre-exposure checklist includes that admission list.
  CONTRIBUTING no longer claims CodeQL runs in CI. The adapter-contract
  matrix drops the stale "unreleased" note.

## [5.2.0] - 2026-10-15

### Added

- **HTTP transport eval pack increment 3.** `npm run eval:mutants`
  copies `src/` and applies declared mutations at the auth-gate order, Origin
  check, grant fall-through, scope table, and audit denial-code sites. Each
  mutant must be killed by its pinned case for the pinned reason; a survivor
  fails the run. A non-required CI job runs the runner. X1 is a live-inventory
  scanner: every HTTP route and tool from `allDefinitions` and the transport
  route tables reaches dispatch only after authn and authz. The production
  "no eval hooks" pin is now an import of `buildProductionHttpsOptions`, not
  a source-text grep. `npm run eval:http:staging` aims the same deny/allow
  twins at a real staging endpoint (env-configured base URL and issuer,
  read-only, no secrets in the repo) and skips cleanly when unset. New
  synthetic cases cover wrong-audience, expired, insufficient-scope, and
  non-member tokens. Production request handling is unchanged except that
  `src/index.js` now passes `buildProductionHttpsOptions(...)` into
  `startHttpsTransport` (same keys as before).

## [5.1.2] - 2026-10-15

### Added

- Hosted HTTP audit rows classify a request that never binds a verified
  identity. `actor` is `anonymous` when no `Authorization` header is
  present and `unverified` when presented credentials do not verify,
  including invalid, expired, revoked, and wrong-audience tokens. `principal`
  stays the bound `sub` or `clientId` and is omitted along with `actor` for
  a loopback local operator. Audit output still excludes token material (#472).

### Changed

- **Test-only relocation and leftover cleanup (nightly 2026-10-15).** Move the
  loopback `createLocalPolicyEnforcement` stand-in out of `src/` into
  `tests/` (the `policyEnforcement` hook on `createRelayAgent` stays). Drop
  the leftover `toolCount` parameter on `startHttpsTransport` (callers
  already pass `listenLabel`). `npm run lint` and `npm run syntax-check`
  now cover `bin/` and `scripts/` as well as `src/`. Core Node imports use
  the `node:` prefix. Delete unused `wizardUsage()` and the
  `isReservedDocumentationHost` re-export from the operator wizard.

## [5.1.1] - 2026-10-15

### Fixed

- HTTP audit rows now include a bounded tool outcome for successful calls,
  tool errors and server authorization denials, including denials returned as
  HTTP 200. Request-scoped state keeps concurrent outcomes separate without
  recording tool arguments, results or credential material.

## [5.1.0] - 2026-10-14

### Added

- Optional exact client/subject admission policy for authenticated HTTP access.
  Unlisted identities receive 403 before dispatch, an empty configured list
  denies all, and malformed policies prevent startup. Existing scope and
  site authorization still apply.

- **Mesh-only readiness and metrics listener (DEV-863).** Disabled by
  default. Set `MCP_OPS_LISTEN=<addr:port>` (or `ops.listen`) to bind a
  second socket that serves `GET /ready` and `GET /metrics`. The bind may
  be loopback or a Tailscale address (`100.64.0.0/10`,
  `fd7a:115c:a1e0::/48`) only; `0.0.0.0`, `::`, port 0, and any other
  public or non-mesh address are fatal at startup. The ops listener has
  no auth of its own — `100.64.0.0/10` is also carrier NAT space, so
  operators must confirm the address is Tailscale and restrict the port
  with Tailscale ACLs. `/ready` is 200 only on a 2xx introspection
  response with an RFC 7662-shaped body (`active` boolean) plus complete
  hosted scope table and allowlists; 401 / 404 / 5xx are 503. Probes are
  single-flighted and cached for 8s so mesh peers cannot amplify IdP
  traffic. `/metrics` is Prometheus text for request counts by route and
  status, deny counts by reason, 401 / 403 / 429 counts, rate-limit
  buckets in use, and in-flight requests, with no principals, subjects,
  client ids, tokens, tenants, or IPs. The public listener does not serve
  these paths (normal 401 or 404). `GET /health` is unchanged.

### Changed
- **Hosted HTTP leftovers (nightly 2026-10-14).** Drop the unused
  `toolCount` parameter on `createMcpRequestHandler` (`/health` is still
  `{status: "ok"}` with no catalog). Bound the 2025 session map to 128
  with idle eviction, matching the outbound server-tools cache. SIGTERM
  and SIGINT close the modern handler, leftover 2025 transports, and the
  listener. `MCP_TRANSPORT=http` is documented as an `https` alias
  (removing it would break operators who already set it). The eval
  harness no longer carries a dead `shared_bearer` inbound-mode arm.

### Fixed
- **Hosted Origin allowlist is fail-closed and names both Cursor origins
  (DEV-953).** `auth.allowedOrigins` / `MCP_ALLOWED_ORIGINS` is exact-match
  only. An omitted or empty extra list refuses every present third-party
  Origin. The origin of `auth.resource` / `auth.audience` is still
  auto-included so a same-origin browser of the MCP URL works without extra
  config. A missing `Origin` is allowed by design for non-browser clients;
  this guard only limits browsers and DNS rebinding and does not
  authenticate. `config/config.example.json` lists `https://cursor.com` and
  `https://www.cursor.com` (Cursor's documented OAuth callback host).
  Lookalikes such as `https://www.cursor.com.evil.example` and
  `http://cursor.com` still receive 403 (`bad_origin` on the audit row).
  Grok Bot's distinct browser Origin is not verified — add it via config or
  env once confirmed. A present `MCP_ALLOWED_ORIGINS`, including empty, still
  replaces the extra list. Missing identity is still 401 before dispatch.

- **Introspection cannot be turned off from the environment (DEV-844).**
  The hosted resource-server guard no longer reads `VITEST` or
  `MCP_TEST_DISABLE_INTROSPECTION_GUARD`. A production launch that sets
  those variables still introspects every authenticated network call.
  Tests that need the pre-DEV-844 path call `setNetworkIntrospectionGuard`
  in-process.
- **Incomplete loopback OAuth no longer starts unauthenticated (DEV-844).**
  A loopback bind with any resource-server setting (`auth.issuer`,
  `auth.audience`, or RFC 7662 introspection) but an incomplete set fails
  at startup and names the missing setting. It does not fall through to
  unauthenticated. This can stop a misconfigured loopback install from
  starting, which is intended. Loopback with no resource-server config at
  all stays unauthenticated. Non-loopback startup rules are unchanged.
- **Stdio has no revocation path (DEV-844).** The security docs and the
  example config no longer say the revocation file is an extra deny on
  stdio. Stdio has no bearer authentication or revocation path. No stdio
  authenticator was added.
- **Image backfill works for tags cut before the release tooling.**
  A `workflow_dispatch` rebuild of `v5.0.0` failed at "Resolve image
  coordinates" because the job ran `scripts/release-channel.js` from the
  checked-out tag, which predates it. The image job now runs the channel
  tool from the workflow's own commit, staged outside the build context.
- **Prerelease tags publish to npm `next`, not `latest` (DEV-841).**
  `release.yml` derived no dist-tag, so a `vX.Y.Z-rc.N` (or any semver
  prerelease) would have taken npm `latest` or failed. The workflow now
  runs `scripts/release-channel.js`: prereleases (`-rc`, `-pre`, …) use
  `--tag next`, are GitHub prereleases, and do not receive GHCR `:latest`
  / `:X` / `:X.Y`. A final `X.Y.Z` still takes `latest`. CI dry-runs both
  channels on every pull request (no publish).
- **Release workflow pins an existing cosign-installer version (#464).** The
  GHCR image job referenced `sigstore/cosign-installer@v4`, a major tag that
  upstream never published (only `v4.x.y` releases exist), so the v5.0.0
  tag published npm but failed before building the image. The step now pins
  the `v4.1.2` commit SHA with a version comment. The dispatch path can
  rebuild an existing version without moving its tag.
- **CI resolves every workflow action reference on pull requests (#464).**
  `npm run lint:actions` (`scripts/lint-actions.js`) reads each `uses:` in
  `.github/workflows/*.yml` and checks the tag, branch, or commit exists on
  GitHub; a SHA pin's full `# vX.Y.Z` comment must point at that commit
  (a floating `# v4` is not checked), and a reusable-workflow path must
  exist at the resolved commit. An unknown SHA (GitHub answers 422) is
  reported as missing. A line that cannot be a GitHub reference (no
  `@ref`, or an owner, repository, path, or ref segment such as `..` that
  would change the API route) is reported as `INVALID` and the rest of the
  file is still checked. Lookups retry on 5xx / 429 / network errors and
  honour `Retry-After`; a lookup that still fails is reported as `ERROR`
  next to the other results and never as missing. The required CI job runs
  it, so a reference that would fail at "Set up job" fails on the pull
  request, not on the release tag.

## [5.0.0] - 2026-10-13

### Added

- **Signed GHCR image on every release tag (DEV-923).** Pushing a `v*` tag
  still publishes npm exactly as before, and now also builds the repo
  `Dockerfile`, pushes `ghcr.io/wilkes-liberty/drupal-mcp-connector` with the
  release version tags, signs the immutable digest keyless with
  Sigstore/cosign (GitHub OIDC), and attaches SLSA provenance plus an SBOM.
  The pin (`name@sha256:…`) is written to the GitHub Release (notes and
  `image-digest.json` / `image-digest.txt` assets) and the job summary so
  hosted deploys can set `hosted_mcp_image`. CI builds the image on pull
  requests without pushing. A `workflow_dispatch` on `release.yml` can
  backfill a tag such as `v4.0.0` without moving the git tag.

- **HTTP transport eval pack increment 2 (DEV-866).** `npm run eval:http`
  now drives the hosted HTTP surface through `startHttpsTransport` (the
  same startup path `src/index.js` uses) and covers the DEV-840 / #452
  route and method shapes, DEV-858 / #451 audit rows on `/mcp`, `/usage`,
  and `/assessor`, and the increment-1 review holes: a dispatch-then-401
  mutant (a-1), pinned mutant kill-labels (a-2), T7 twins for every T1
  shape (a-3), live tool-registry and route-table coverage pin (a-5), known-red
  ticket + expiry + reason (c-1, c-2), and T1n real startup (c-4). A
  separate, non-required GitHub Actions job runs the pack. Known-red
  entries that expire or omit a ticket fail the pack. Production request
  handling is unchanged except for the fail-closed `500` on an `onRequest`
  throw or rejection described under DEV-840 below.

- **Streamable HTTP 2026-07-28 conformance on `/mcp` (DEV-840).** The connector
  HTTP surface now matches the current MCP Streamable HTTP revision so
  non-stdio clients can add the operator-run URL with an OAuth bearer.
  Targeted revision: **2026-07-28** (dual-era 2025 sessionful arm retained).
  After fail-closed auth: `Origin` allowlist (`auth.allowedOrigins` /
  `MCP_ALLOWED_ORIGINS`; missing Origin allowed; present disallowed Origin is
  `403`); `MCP-Protocol-Version` `400` with `-32022` before dispatch;
  `Accept` `406` when the header lists neither `application/json` nor
  `text/event-stream`; JSON-RPC batches `400` (`-32600`); sessionless
  `GET`/`DELETE` `405` (`Allow: POST`); 2025 sessions bound to
  `sub`+`clientId` (`403` on cross-principal reuse, `404` after `DELETE`);
  Last-Event-ID / GET SSE resumability are not implemented (the 2026
  revision does not support them). Hosted rollout, TLS termination, and
  marketplace listings remain DEV-817 / Keystone — this change does not
  claim a public URL is live.

### Changed

- **Sessionless `GET`/`DELETE` `/mcp` is `405` (DEV-840, breaking).** Those
  methods without `Mcp-Session-Id` previously reached the 2025 arm and
  returned `400`. Revision 2026-07-28 has no standalone GET stream; clients
  that probed GET without a session should treat `405` as "POST only".
  Authenticated requests with a present `Origin` not on
  `auth.allowedOrigins` / `MCP_ALLOWED_ORIGINS` are now `403`. A JSON-RPC
  batch array is `400`. An `Accept` header that lists neither
  `application/json` nor `text/event-stream` is `406`.
- **Authenticated `/mcp` Host must be on the allowlist (DEV-861, breaking).**
  After a resolved identity, a missing or disallowed `Host` is `403`
  (`Forbidden host`). The default list is the host of `auth.resource` /
  `auth.audience`, plus loopback hostnames on a loopback bind. Operators
  add names with `auth.allowedHosts` / `MCP_ALLOWED_HOSTS` (a present empty
  env value clears the configured extras). Unauthenticated requests are
  still the shared `401` with `resource_metadata` first (DEV-845 / DEV-877).
  This does not claim a hosted MCP URL is live.

### Fixed

- **IPv6 loopback startup url and log, edge router driven by its route table, eval prerequisites (DEV-866 follow-up).**
  `startHttpsTransport` brackets an IPv6 literal in both the returned url
  and the listen log (`http://[::1]:3443/mcp`). `EDGE_NORTHBOUND_AUX_ROUTES`
  is now the edge's router, so a route change alters runtime behavior and
  the eval coverage pin together. The HTTP eval pack names `openssl` as a
  prerequisite and fails by name when it is missing. A stray `node_modules`
  symlink committed by #456 is removed and the ignore pattern now covers a
  symlink too.

- **HTTPS listen error handler is detached after bind.** A leftover
  `once("error")` on the listen promise consumed the first later `server`
  error as a no-op. The listener is removed when bind succeeds so a
  post-listen failure is visible again.

- **Host allowlist port matching (DEV-861).** An `allowedHosts` entry that
  names port `80` now matches only that port (`http:` URL parsing no longer
  drops it as "any port"). IPv6 entries that name a port keep RFC 3986
  brackets (`[2001:db8::1]:8443`) so they accept the intended Host and not
  a different address.

- **Address limiter holds are bounded, overflow-aware, and leave no trace (DEV-860).**
  A bucket with an outstanding hold survives pruning and rolls its window
  in place, so in-flight reservations can never outgrow the `maxKeys` cap.
  `commit` charges the target the hold was taken on, including the shared
  overflow bucket, instead of re-resolving the caller key after prune. A
  released hold drops the untouched bucket it created, so verified clients
  from many IPs cannot fill `maxKeys` and push new unauthenticated traffic
  into overflow.

### Security

- **Standalone `/mcp` rate-limits authenticated requests per verified principal (DEV-860).**
  Authenticated Streamable-HTTP requests are keyed by `sub` + `clientId` from
  the validated token — never a caller-supplied identity header.
  Unauthenticated requests are still limited per client address **before**
  auth work, so a missing token stays on the shared 401 writer (DEV-845 /
  DEV-877) and a 429 body is only `Too Many Requests` (no tool data).
  `X-Forwarded-For` is honored only when the immediate peer is on
  `auth.trustedProxies` / `MCP_TRUSTED_PROXIES` (default: trust none).
  Defaults remain **120 req / 60s** on non-loopback TLS; `MCP_RATE_LIMIT=0`
  disables; `MCP_PRINCIPAL_RATE_LIMIT` overrides the post-auth gate;
  `MCP_RATE_MAX_KEYS` (default 10_000) hard-caps tracked keys so spray
  cannot exhaust limiter memory. Counts stay per-process — multi-replica
  deployments still need a shared limiter at the reverse proxy. This does
  not claim a hosted MCP URL is live.
- **Deny-by-default tool scope table (DEV-862).** Every built-in tool has an
  explicit `requiredScopes` row. On any network listener a name missing
  from the table, or listed with empty `requiredScopes`, is omitted from
  `tools/list` and refused on `tools/call` with a named reason and no
  upstream call. Hosted/network startup is fatal when any registered tool
  lacks a row or has empty `requiredScopes`. Stdio local-operator discovery
  is unchanged. The v3.2.x default (`mcp_read` for an unknown name) no
  longer applies on HTTP.
- **Host header validation on `/mcp` (DEV-861).** Completes Origin+Host
  validation after the DEV-840 Origin allowlist. `bad_host` is a closed
  audit code, marked by the handler that wrote the 403, never by
  re-running the predicate at finish.
- **HTTPS startup seam hardening (DEV-866 review L1–L3).**
  `handlerOverrides` is allowlisted to predicate `*Fn` hooks and
  `sessionPrincipalKeyFn`; `checkAuth`, `authenticate`,
  `allowLocalOperator`, `auditWriter`, and unknown keys throw at
  construction. Injected predicates are type-checked when the handler
  is built. `onRequest` rejections answer `500` fail-closed with no
  dispatch. `src/index.js` logs the limit and window from
  `createStartupRateLimiter` instead of recomputing them.
- **Hosted HTTP path writes one audit row per request, refusals included (DEV-858).**
  Streamable-HTTP `/mcp` and the relay northbound edge emit a closed-field
  row (`timestamp`, `route`, `method`, `status`, denial `code`, `requestId`,
  and principal/tenant only when known) when the response finishes. Missing
  token, invalid token, rate-limit, bad Origin, bad Host, client abort, and
  allow each get a code from `unauthenticated` / `invalid_token` /
  `rate_limited` / `bad_origin` / `bad_host` / `forbidden` / `aborted` /
  `ok`. `bad_origin` and `bad_host` are recorded from the handler's own 403
  decision, never by re-running the predicate at finish; `/usage` and
  `/assessor` rows carry the authenticated principal and resolved tenant.
  Bearer tokens, `Authorization`, cookies, and raw bodies are never copied
  in. A writer/sink error is swallowed so a refused request cannot become
  an allowed one. Origin refusals come from the DEV-840
  `auth.allowedOrigins` guard; Host refusals come from the DEV-861
  `auth.allowedHosts` guard.
- **Hosted JWT principals without a grant entry or `sites` claim get no sites (DEV-848).**
  When `auth.grants` is omitted, a bearer token that also lacks a `sites` /
  `mcp_sites` claim is entitled to no configured site. Tool calls are
  refused with a closed denial (`Not entitled` / `Access denied`) that names
  no site. An explicit `auth.grants` row or a `sites` claim is unchanged.
  Stdio and loopback local-operator identities still see every configured
  site.

## [4.0.0] - 2026-10-12

### Removed
- **Loopback `shared_bearer` inbound auth, `MCP_AUTH_TOKEN` (#231, breaking).**
  The HTTPS transport authenticates only as an OAuth resource server
  (`auth.issuer` + `auth.audience`). Loopback without one is the explicit
  local operator, as it already was when no token was set. A set
  `MCP_AUTH_TOKEN` is now fatal at startup at any bind host, with a reason
  that names the removal, so a stale deployment cannot keep running while
  believing the token gates `/mcp`. The startup deprecation warning and the
  `loopback_shared_bearer` verify residual are gone; `npm run verify` fails
  `inbound_auth` when the variable is set. The wizard's `--transport https`
  requires `--auth oauth` and no longer emits a static `Authorization`
  header. `drupal-mcp-edge` never read the variable and is unchanged.

### Security
- **Every authenticated network call is introspected at the issuer (DEV-844).**
  Hosted HTTPS and the relay edge validate the bearer with RFC 7662 at the
  single configured issuer on every call. There is no positive cache: a
  revoked token fails on the next call. Introspection unreachable, timed
  out (default **2s**, `auth.introspectionTimeoutMs` /
  `MCP_INTROSPECTION_TIMEOUT_MS`), or errored is **503** and does not
  dispatch; `active: false` is **401**. `iss` must be present and equal
  the configured issuer; audience is an exact match against the one
  configured plane. JWT algorithms stay pinned (`none` never; `HS*` only
  when explicitly configured). The revocation file is **not** an authority
  on network surfaces (keep it as an additional deny for stdio-dev only).
  Startup refuses a network bind without issuer, audience, introspection
  URL, and introspection client credentials (`MCP_INTROSPECTION_URL`,
  `MCP_INTROSPECTION_CLIENT_ID`, `MCP_INTROSPECTION_CLIENT_SECRET`, or
  `auth.introspectionClientIdEnv` / `auth.introspectionClientSecretEnv`).
  Stdio local-operator and loopback unauthenticated modes are
  unchanged. DEV-845 (null identity is 401 before dispatch on network
  surfaces) is unchanged.
- **Resource-server and relay 401s carry RFC 9728 `resource_metadata` (DEV-877).**
  On a configured OAuth resource server (`auth.issuer` + `auth.audience`),
  standalone HTTP `/mcp` (modern and legacy), authenticator throws, the
  DEV-845 unresolved-identity refusal, and relay edge `/mcp`, `/usage`,
  and `/assessor` emit `WWW-Authenticate: Bearer` with `resource_metadata`
  pointing at the served `/.well-known/oauth-protected-resource` URL, plus
  RFC 6750 `error` / `error_description` where applicable. One shared
  writer (`writeUnauthorized` / `unauthorizedChallenge`) is the only 401
  path so a future site cannot omit the pointer. Unauthenticated loopback
  has no RFC 9728 document, so a refusal there is now a `Bearer` challenge
  with `error="invalid_token"` (previously a bare `Bearer`) and no
  `resource_metadata`.
- **Network listeners refuse a null principal before dispatch (DEV-845).**
  HTTP `/mcp` (modern and legacy), relay edge routes, and any non-stdio
  listener return 401 when no identity was resolved. No tool handler,
  Drupal call, or budget charge runs. `tools/list` for an unresolved
  principal on a network surface is empty. Stdio is unchanged (null
  still means local operator).
- **`MCP_ALLOW_UNAUTHENTICATED` is loopback-only (breaking).** A
  non-loopback bind with that flag is fatal at startup with the named
  reason `non-loopback bind with MCP_ALLOW_UNAUTHENTICATED is not
  permitted`. Operators who used it behind a trusted proxy on
  `0.0.0.0` must bind loopback or configure `auth.issuer` +
  `auth.audience`.
- **Unauthenticated HTTP allowlist is health and RFC 9728 metadata
  only.** `GET /health` stays open for mesh probes but no longer
  includes a tool count. `GET /.well-known/oauth-protected-resource`
  (and `/…` suffixes) stay open so clients can discover how to
  authenticate. Every other route without a resolved identity is 401.
- **Hosted resource-server bearer tokens require `exp`, a bounded lifetime, and a pinned algorithm allowlist (DEV-876).** `jwtVerify` now passes `requiredClaims: ["exp", "iat"]`, `maxTokenAge`, and `algorithms`. After JWT or RFC 7662 introspection, the connector also refuses a missing/expired `exp`, a missing `iat`, a future `iat` (beyond `clockTolerance`), and `exp - iat` (or age since `iat`) above `auth.maxTokenLifetime` (default **3600** seconds). Default `auth.algorithms` is the asymmetric set `RS256`/`RS384`/`RS512`, `ES256`/`ES384`/`ES512`, `PS256`/`PS384`/`PS512`, `EdDSA`; `none` is stripped even if configured. **Breaking:** issuers that mint access tokens without `exp`/`iat`, or with a lifetime longer than the cap, receive `401 invalid_token`. Raise `auth.maxTokenLifetime` or `MCP_MAX_TOKEN_LIFETIME` only when the authorization server cannot issue shorter tokens. A missing `iss` on an introspection result is now refused when `auth.issuer` is set (audience was already fail-closed; without `iss` the result cannot be bound to that authorization server). `exp` is an exclusive boundary on both paths. With introspection configured, a compact JWS whose protected header names an algorithm outside the allowlist is refused before the introspection fallback; non-JWS tokens are still introspected. Env overrides: `MCP_MAX_TOKEN_LIFETIME`, `MCP_TOKEN_ALGORITHMS`.

### Fixed
- **Attribute-only library drafts (#442).** A governed draft of a published
  `paragraphs_library_item` or `block_content` with no `relationships`
  reported `WRITE_RESULT_UNCERTAIN` when Entity Reference Revisions saved a
  newer revision of a paragraph the item already pinned. The forward revision
  now counts as preserved when it pins the same paragraphs, in the same order
  per field, at the pre-write revision or newer. An older revision, a
  different paragraph, a different order, or a missing pin still fails, and
  the published revision and its pins are still compared exactly.
- Doctor loads local credentials through the same secret map as server startup (#439). An explicit config uses the map beside that file; exported credentials take precedence, help does not access Keychain, and a missing secret is reported without attempting OAuth acquisition.
- **Empty translation coverage reports (#436).**
  `drupal_report_translation_coverage` on a bundle with no readable nodes
  reported `unavailable: true` and blamed the Sentinel inventory endpoint,
  although no inventory read had been attempted. An empty population now
  returns `scanned: 0`, `inventoried: 0`, `populationEmpty: true`, and empty
  language, missing, outdated, and findings lists. A nonempty population whose
  inventory endpoint is missing is still `unavailable`, and a denied inventory
  still throws.

## [3.2.3] - 2026-10-11

### Added
- **HTTP transport eval harness skeleton (DEV-866, increment 1).**
  `npm run eval:http` runs a test-only pack over the hosted HTTP request
  handler with a stub token issuer (not Paladin), a fake loopback upstream, and
  synthetic keys. T1 checks that a missing identity gets 401 before dispatch,
  T7 is its allow twin, and T1n records the unauthenticated non-loopback start
  (DEV-845) as an expected failure that fails the pack if it ever passes.
  Nothing under `src/` changes.

## [3.2.2] - 2026-10-07

### Fixed
- **Library draft paragraph revisions (#420).** Entity Reference Revisions
  saves a new paragraph revision when an existing host saves a new revision.
  A library or custom-block draft matches when it pins that same paragraph,
  in order, at the submitted revision or a newer one. An older revision, a
  different paragraph, or a different order still fails. The published
  revision's pins must still match exactly.

## [3.2.1] - 2026-10-07

### Fixed
- **Text formats from Sentinel context (#429).** Node writes read
  `allowed_formats` from `GET /drupal-mcp/context` when JSON:API field
  config is not readable. A present list is enforced, including a
  one-element `{ value, format }` array. A missing key stays an unknown
  list, so an older Sentinel still passes an explicit format through.
  Entity, translation, bulk, paragraph, and media writes use the same
  check and do not invent `full_html` for a string body. A JSON:API row
  whose field name does not match the request is ignored. A context miss
  is remembered for 30 seconds, and only tools that resolve text formats
  wait on that document. Component drafts and nested paragraph children,
  including their translations, are checked before preflight or create.
  An update that sends a one-element text array without a format reuses
  the stored format. Hosts stay on the previous behavior until Sentinel
  2.32.0, which emits the key, is deployed.

### Added
- **Consumers pin a version and check advisories before upgrade (#423).**
  The README tells operators to pin an exact version, confirm the registry
  integrity checksum, read the changelog, and run `npm audit --omit=dev`
  before upgrading. No separate scanner. The install and `npx` examples,
  and the post-upgrade doctor command, name that same version.

## [3.2.0] - 2026-10-05

### Added
- **`drupal_draft_nested_components` (#421).** Replaces a nested paragraph
  by creating new unpublished paragraphs and pinning a new direct parent
  from the host's unpublished draft. The published host and the paragraphs
  it already pins are not edited. `children` is the full new list (`keep`,
  `replace`, `insert`; omit a child to leave it off the draft only). The
  first host draft requires MCP Sentinel 2.29.0 (`open_draft`); an existing
  working copy continues through `/mcp-draft`. There is no `mcp_components`
  payload and no direct paragraph write. `dryRun` creates nothing and does
  not evaluate the host payload. A host write that fails after preparation
  reports the new paragraph UUIDs. When a parent was prepared, recovery is
  `resumeParentId` with the same child list; that retry checks the prepared
  paragraph's fields, other references, and child revision pins before any
  host write. A failure before a parent exists says to delete the prepared
  paragraphs. New paragraphs are created in the host's default language, and
  the new parent keeps the published parent's other references. A lost
  response stays uncertain until a re-read proves the prepared revision is
  pinned. Reusable library items are refused; update those with
  `drupal_entity_update`.

### Changed
- **Advertised library and custom-block drafts (#420, #422).** When the host
  inventory lists `open_draft`, `drupal_entity_update` opens and continues a
  published moderated `paragraphs_library_item` or `block_content` through
  `/mcp-draft`. The body has no `mcp_components`. `If-Match` is the live
  revision, or `live:working` when a forward draft already exists. The
  published revision and its paragraph pins are re-read. A continuation
  compares the forward revision with the pre-write working pins unless
  relationships were submitted. When `open_draft` is not advertised, the
  canonical draft PATCH remains, and an existing forward draft is still
  refused before any write.
- **Advertised nested replacement (#421, #422).** When the host inventory
  lists `nested_replacement`, `drupal_draft_nested_components` sends one
  `/mcp-draft` with `meta.mcp_nested_replacement`. `parentId` is sent as
  `parent`. The connector creates no paragraphs and does not also send the
  host paragraph field. `dryRun` uses that non-saving preflight. Hosts that
  do not advertise the operation keep the client sequence, including
  `resumeParentId`.

### Fixed
- **Reusable library and custom-block revision identity (#420).**
  `drupal_internal__revision_id` is kept for `paragraphs_library_item` and
  `block_content`. A published item with no forward revision is updated by a
  canonical draft (`moderation_state: draft` or `review`); the connector then
  re-reads the published revision, `rel:working-copy`, and the published
  paragraph pins, including their order. Success requires a new working
  revision and an unchanged published revision. `rel:latest-version` is the
  latest default revision, so a difference there fails closed instead of
  being treated as the draft. An existing forward draft is refused before
  any write, because these types have no governed continuation endpoint. A
  missing revision id, a denied version read, or a lost response fails
  closed. A lost response is described from a follow-up re-read and is not
  called a rollback. A completed 4xx is returned when that re-read matches
  the published revision and pins; the same 4xx stays uncertain when the
  re-read shows a change or cannot be finished. Drupal's working-copy "No
  pending revision" response is treated as no draft only when its status is
  403. An unmoderated library item or custom block keeps the ordinary update
  and is not required to answer the version aliases.

## [3.1.0] - 2026-10-03

### Added
- **`drupal_update_node` `components` (#416).** Field changes for paragraphs
  the node references (hero, text blocks, CTA banners) are saved in the same
  unpublished draft revision as the node fields. The live page does not
  change until the draft is published. Opens the working copy from live when
  none exists. Requires MCP Sentinel 2.29.0 (`draft_components`,
  `open_draft`); older hosts are refused before any write, and there is no
  fallback to a direct paragraph write. The paragraph write policy applies to
  each component. After the write, each component is read back at its
  working revision and the submitted values are compared; a value that did
  not land is reported as an error, not a success.
- **stdio Cursor plugin scaffold.** `.cursor-plugin/plugin.json`,
  root `mcp.json` (`npx -y drupal-mcp-connector`, no `url`), one short
  skill, and [PRIVACY.md](PRIVACY.md). No hosted MCP URL and no listing
  submit.

### Changed
- **SECURITY.md supported versions** now list 3.x (not 0.x).
- **CI and release run the advertised quality gate.** `npm run check` is
  lint + high-severity `npm audit` + `syntax-check` + test. CI and the
  release workflow both run that command, so a high advisory fails CI and
  a tag that fails syntax-check does not publish. Lockfile pins
  `brace-expansion` `5.0.12` so the new audit step is clean.

## [3.0.1] - 2026-10-01

### Fixed
- **Shared-bearer removal target is v4.0.0.** 3.0.0 shipped the node-tool
  break and left loopback `shared_bearer` in place. The startup warning and
  the verify residual now name v4.0.0 (#231).

## [3.0.0] - 2026-10-01

### Fixed
- **`drupal_schedule_publish` site refusals (#402).** A 422 such as
  `publish_state: You do not have access to transition from Draft to
  Published` was rewritten as "Scheduler fields are not available", because
  any message naming a Scheduler field counted as a missing field. Only the
  "The attribute X does not exist on the Y resource type" form counts now. Other 4xx refusals,
  including MCP Sentinel denials, return the site's reason verbatim with the
  HTTP status.
- **`drupal_schedule_publish` no longer refuses on its own (#402).** A
  moderated bundle without `publish_state` / `unpublish_state` is written and
  the result carries a warning; Drupal and Sentinel decide. A date without
  its state is still refused when the bundle has the state field, since
  Drupal accepts that schedule and it never runs. That check now also applies
  when `moderation_state` is not visible to the account.
- **`drupal_report_scheduled_content` on an empty bundle (#403).** A bundle
  with no nodes reports pending 0 / overdue 0 with `schedulerFields:
  "unknown"` instead of `gated: true`. A gated bundle that hit the sample cap
  keeps `approximate: true`.
- **`listContentTypes` read only the first 50 node types (JSON:API).** It
  now follows `links.next`, so all-bundle scans and
  `drupal_report_content_summary` see every content type.

### Changed
- **No node tool defaults to the `article` bundle any more (#403).** On a
  site without that bundle the old default returned a 404 or scanned nothing.
  - Require `type`: `drupal_report_duplicate_content`, `_workflow_bottlenecks`,
    `_translation_coverage`, `_readability`, `_orphan_pages`, `_pii_exposure`,
    `_seo_meta_coverage`, `_stale_content`, `_content_by_author`,
    `_revision_hotspots`, `_seo_audit`, `_accessibility_audit`,
    `_broken_links`, `_alias_coverage`, `_broken_embeds`, `_missing_field` and
    `_orphaned_references`. `drupal_report_taxonomy_usage` requires
    `contentType`. The error points to `drupal_list_content_types`.
  - Scan every node bundle when `type` is omitted:
    `drupal_report_scheduled_content` (one row per bundle in `byContentType`),
    `drupal_report_recently_published` and `drupal_report_unpublished`
    (merged newest first; unreadable bundles in `bundleErrors`), and
    `drupal_search` / `drupal_search_content` (merged newest first; a bundle
    that cannot be read fails the search and is named).
  - `drupal_audit_site_health` without `type` reports its content-type
    sections as unavailable and still runs the site-wide ones.
- **Local operator files stay untracked.** `config/config.*.json` is ignored
  except `config/config.example.json`. One-off `scripts/*-staging.mjs`
  loaders are ignored too.

## [2.26.0] - 2026-10-01

### Changed
- **Nightly leftover cleanup (#399).** CI pins Node 20 (no 1-cell matrix) and
  runs `npm run syntax-check` recursively over `src/`. The two
  `resources/read` URIs (`content-types`, `security-policy`) go through
  `invokeReadTool` → `callTool`. AGENTS, CONTRIBUTING, threat-model, and
  ops docs point middleware at `src/lib/dispatch.js`.

### Removed
- **Production-dead `redactResource`.** Canonical `redactCanonicalEntity` is
  the only redaction path; JSON:API-shape tests folded into it.
- **Leftover public exports** from `workflow-prompts.js`, `server-tools.js`,
  and `allModules` (module-private after #395).

### Added
- **Terminal install wizard (`wizard` / `init`).**
  `npx drupal-mcp-connector init` (also `wizard`, `npm run init`,
  `drupal-mcp-wizard`) collects transport (stdio vs remote HTTPS), auth
  (OAuth vs sealed token), and agent client id, then prints Cursor
  `.cursor/mcp.json` and Claude Code `mcpServers` snippets. Files are
  written only with `--write` and never clobbered without confirm unless
  `--yes`. Post-config `whoami` + `contract_ready` print pass/fail with a
  next fix, or a clear skip when the host is unreachable. Remote HTTPS is
  Tailscale / local-VPN only — not a public SaaS path.
- **`doctor` CLI.** `npx drupal-mcp-connector doctor` runs ordered
  gates (reachability → auth/401 → agent client → allowlist →
  `contract_ready` → version skew), prints one primary failure plus the
  exact next fix, exits non-zero on fail, and supports `--json` with no
  secrets.
- **Transport presets.** Wizard `--preset local-stdio|tailscale|public-https`
  and docs table. Public HTTPS is listed as a preset and is not a hosted service.
- **Version skew.** Doctor and wizard print “you are on X;
  site needs Y” when readiness reports versions. No auto-upgrade.
- **Happy-path recipe.** README walkthrough using
  `drupal_mcp_whoami` → `drupal_list_sites` → unpublished
  `drupal_list_nodes` / `dryRun` `drupal_create_node`.

### Fixed
- **A `changed` / `revision_timestamp` gap on the default revision no longer blocks the next draft (#405).**
  `#273` treated `possiblyPatchBlocked` as local proof of a hidden revision and
  refused before Sentinel ran. When inventory `working` is null and both
  JSON:API aliases report the same published vid, a `moderationState: draft`
  write now proceeds to the core probe / Sentinel. An actual Sentinel
  stale-copy refusal is still rewritten. `drupal_list_revisions` still reports
  the warning.
- **`drupal_report_scheduled_content` no longer reports Scheduler fields missing when every date is empty (#403).**
  Field presence is the key on the JSON:API attributes, not a non-empty value.
  Keys present and all null: `summary: { pending: 0, overdue: 0 }`. `gated`
  only when the keys are actually absent.
- **`drupal_schedule_publish` writes `publish_state` / `unpublish_state` on moderated bundles (#402).**
  Optional `publishState` / `unpublishState` are accepted. When the bundle is
  moderated and those fields exist, the matching state is required whenever a
  date is set. Dates alone were accepted by Drupal and then failed at cron.
- **Revise guard uses `moderation_state`, not `status: false`, to decide "already a draft" (#400).**
  After revising a translation over a working copy, Sentinel copies the live
  published moderation record onto the carried default language (`status: false`
  + `moderation_state: published`). Neither `drupal_update_node` nor
  `drupal_create_translation` revise can open a draft of that language while
  the other translation draft exists (drupal.org #3626919). Both tools now
  say so and name the manual path: publish or discard the translation draft,
  or edit in the UI.
- **Config reads accept the read-only `mcp_config_read` scope (#397).**
  `drupal_config_get` / `drupal_config_list`, config reports, and codegen
  inspect/diff accept `mcp_config` or `mcp_config_read`. Writes still require
  `mcp_config`. `drupal_mcp_whoami` reports `configRead: true` for a
  read-scope token. A token with neither scope is still refused.

## [2.25.0] - 2026-10-01

### Added
- **Menu tools return `fields.drupal_internal__id`.** The numeric menu-link
  id is kept on JSON:API canonicalization so list/create/update responses
  can build `/admin/structure/menu/item/{id}/edit` (and `…/edit/{langcode}`).

### Fixed
- **`drupal_update_menu_link` with `langcode` targets the translation via a JSON:API URL prefix (#398).**
  Stock Drupal negotiates content language from `/{langcode}/jsonapi/…` (the
  same path that returns Spanish for nodes). The connector only sent
  `Accept-Language` / `Content-Language` headers, which most production sites
  ignore unless Browser detection is enabled — so a Spanish menu-link
  translation was served as English and the write refused. Reads and writes
  with `langcode` now try the prefixed path first and fall back to the
  unprefixed path plus headers when the prefix 404s. Taxonomy get/update
  with `langcode` use the same backend path. A mismatch after both attempts
  still fails loud.

## [2.24.2] - 2026-09-30

### Removed
- **No-op Drupal integration CI job.** The `integration` job booted Drupal 10
  and MariaDB, waited on `localhost:80`, then re-ran `npm test`. Nothing in
  the suite talks to that service: stdio transport tests hard-code
  `DRUPAL_BASE_URL=http://127.0.0.1:8888`, and no test reads the job's
  `DRUPAL_BASE_URL` / credentials. The unit suite now runs once on Node 20
  (the advertised floor) instead of repeating on Node 22.

## [2.24.1] - 2026-09-29

### Removed
- **Unused validate helpers and stale workflow-prompt exports.** `clampLimit` /
  `MAX_PAGE_LIMIT` and `validateFieldName` / `FIELD_NAME_RE` had no callers.
  `workflowIndex`, `WORKFLOW_LIMITS`, and the unused `toolNameToPromptName`
  re-export are gone. Filter/sort field names stay unvalidated so JSON:API
  relationship paths keep working; `URLSearchParams` remains the T3 control.

## [2.24.0] - 2026-09-29

### Added
- **Paragraphs Library items on the content tiers.** `paragraphs_library_item`
  joins the structural content set, so the `content-editor`, `config-editor`
  and `write-plane` presets can create and edit reusable library items through
  `drupal_entity_*`. Deletes stay blocked. A write carrying
  `moderation_state: published` or `status: true` is refused when
  `allowPublish` is false, as for every other type; drafts pass. On a site
  that moderates library items, Drupal's workflow is the second gate.

### Fixed
- **A library item created by a tier that cannot publish stays unpublished.**
  Drupal publishes Paragraphs Library items by default. On a site that does
  not moderate them, `drupal_entity_create` or `drupal_bulk_create` without
  `status` put the item live on every page that places it, although
  `allowPublish` was false. When publishing is not allowed and the caller sets
  neither `status` nor `moderation_state`, the connector now sends
  `status: false`. Other entity types are unchanged.
- **Node update preflight no longer accepts a body format the save rejects (#327).**
  Node body is a base field. Its `allowed_formats` live on
  `base_field_override`, which field lookup did not read, so an omitted format
  fell back to `defaultTextFormat` / `full_html`. On a published moderated node
  with no working copy, `dryRun` only probes core's working-copy guard and does
  not send fields, so the preview succeeded and the save returned 422
  `body.0.format is not a valid choice`. Lookup now reads
  `base_field_override` (JSON:API, then Drush
  `core.base_field_override.*`). When the allowed list is still unknown, an
  update reuses the format already stored on the field. The preview and the
  save resolve that same format, including on the core PATCH-guard path.

## [2.23.3] - 2026-09-28

### Fixed
- **Revise a published translation on a node that has a working copy.**
  `drupal_create_translation` with `revise: true` used to refuse
  client-side when the node had a working copy (for example an English draft)
  and told the caller to continue it. Continuing cannot draft a language that
  is still published on the working copy, so that language had no path to a
  draft. The tool now sends both revision IDs (`If-Match: "live:working"`),
  and Sentinel drafts the language on that working copy while the other
  drafts carry forward. This needs MCP Sentinel 2.25.0 or later, detected by
  `revise_over_working_copy` in the translation inventory. Older hosts are
  refused before any write, and the message names the version.
- **Refusals no longer point at each other.** A language that is already a
  draft on the working copy is sent to `drupal_update_node` with `langcode`.
  `drupal_update_node` with `langcode` on a language that is still published
  on the working copy is sent to `drupal_create_translation` with
  `revise: true`.

## [2.23.2] - 2026-09-28

### Fixed
- **Adapter-neutral `drupal_list_translations` fallback.** When Sentinel's
  translation inventory is unavailable, the tool reads `langcode` from
  `backend.getEntity` instead of a JSON:API `rawQuery` path. GraphQL
  backends can report the one observable language; `FALLBACK_NOTE` is
  unchanged.
- **Inbound IdP HTTP timeouts.** RFC 8414 / OIDC discovery, JWKS retrieval,
  and RFC 7662 introspection abort after 30s (`AbortSignal.timeout`), matching
  outbound Drupal HTTP. A hung issuer fails closed (discovery throw on HTTPS
  bring-up; 401 on `/mcp` auth) instead of stalling the process.

## [2.23.1] - 2026-09-23

### Fixed
- **Default-language draft on a multilingual node (#379).** `drupal_update_node`
  and the other update tools without `langcode` no longer stop at Sentinel's
  409 when the working revision holds more than one language. When the default
  language is the unpublished draft in that revision, the connector names it in
  `X-MCP-Draft-Langcode`, on the preflight and on the write. It reads the
  translation inventory only after Sentinel asks for the language, so other
  writes make no extra request. A translation-only draft over published default
  copy still needs an explicit `langcode`. When an older Sentinel refuses a
  shared-field or paragraph change as a translation write, the message names
  MCP Sentinel 2.24.2.

## [2.23.0] - 2026-09-23

### Added
- **Revise a published translation (#376).** `drupal_create_translation` accepts
  `revise: true` to open an unpublished draft over a language that is already
  published on the live revision and has no working copy. The call uses
  Sentinel's translations endpoint and `X-MCP-Draft-Mode: revise`, including
  on `dryRun`. A host that does not advertise `revise_published_translation`
  is refused before any write; the message names MCP Sentinel 2.24.0.
  `drupal_update_node` and `drupal_update_media` with `langcode` name that
  flag instead of sending the caller to a create that is certain to 409.
  A plain create that hits the existing-language 409 says to pass `revise: true`
  when the language is published and there is no working copy, and to continue
  with the update tool when an unpublished working translation already exists.

## [2.22.0] - 2026-09-20

### Added
- **Remote Drupal workflow prompts (#371).** The module-workflow loader fetches
  `prompts/list` and `prompts/get` from `serverTools.url` (contrib `mcp_server`
  `McpPromptConfig` entities) and merges them into the v1 path. A remote
  workflow is listed only when local `serverTools.modules.workflows` names it
  and every `{tool:alias}` is already in `serverTools.modules.tools`. Local
  bodies remain the fallback when the catalog omits an enabled id. Write
  workflows still require `mcp_write` and append that module writes are not
  retried. See `docs/module-workflows.md`.

## [2.21.0] - 2026-09-19

### Added
- **Module-owned workflow prompts (#333).** Workflows are definitions the
  connector loads, filters and relays. v1 sources them from built-in
  definitions (the five connector-authored workflows, now the same format)
  and from `serverTools.modules.workflows` next to approved module tools.
  A workflow names tools by local alias (`{tool:alias}`), is listed only
  when every named tool is visible, and cannot invent a tool the site did
  not already approve. Write workflows require `mcp_write`, tell the model
  to confirm, and append that module writes are not retried. Design:
  `docs/module-workflows.md`. The example config ships `review_and_log` on
  `example_site`. Drupal `prompts/list` is specified there and not
  implemented in this change.

### Fixed
- **Remaining northbound HTTP timeouts.** Server-tool `tools/call` (including
  governed config), the OAuth token POST, and the Sentinel readiness GET now
  abort with `AbortSignal.timeout` so a hung Drupal/Sentinel host cannot stall
  the MCP process. `requestServerTool` always attaches the 256 KiB body cap and
  a 15s abort; those were previously gated on `maxBytes`, so `callGovernedServerTool`
  could hang unbounded. Token acquisition fails as `OAuthError` after 30s.
  A hung readiness probe stays `sentinel_unreachable`.

## [2.20.0] - 2026-09-19

### Added
- **Prompts for module-owned tools (#332).** Every module tool that discovery
  returns for a request also gets a per-tool prompt
  (`drupal-module-<operation>-<namespace>--<alias>`). Visibility follows the
  tool: same caller scope, site grant and source checks, no cross-request
  cache. The prompt lists the module's own parameters and explains the
  `{ catalogRevision, arguments }` call shape without embedding a revision.
  Write prompts say that module writes are not retried; delete prompts carry
  the destructive warning.
- **Opt-in slash stubs for module-owned tools (#332).**
  `npm run install:commands -- --modules` discovers the module tools your local
  config approves and writes `drupal-<namespace>-<alias>.md` stubs next to the
  built-in ones (and adds them to the Codex catalog). A name that matches a
  built-in command, or that two module tools share, is refused. If a source
  returns nothing the run fails and writes nothing; if it returns only some
  configured tools, the missing ones are named and older stubs are kept. A
  plain `install:commands` never writes module stubs and leaves installed ones
  in place.
- **Example config documents module tools and bindings (#348).**
  `config/config.example.json` now has a `_server_tools.example` block with
  `serverTools.modules` (a namespace, two module-owned tools) and all seven
  `serverTools.bindings`, plus notes on each key. The `drushSsh` SQL note names
  the `sqlQuery` binding. A test runs the example through the module registry's
  validation.

### Changed
- Prompts and command stubs show a parameter's allowed values when its schema
  has a short string `enum` (`one of: full, minimal`). Eight built-in stubs
  under `.agents/commands/` were regenerated.
- **`drupal_drush_module_disable` refuses protected modules (#346).** The tool
  no longer uninstalls governance, integrity, secrets, auth and API modules
  (`mcp_sentinel`, `audit_chain`, `field_guard`, `file_gate`, `key`, `encrypt`,
  `simple_oauth`, `consumers`, `jsonapi`, `serialization`, `mcp_server`,
  `mcp_server_tool_bridge`, `tool`, `content_moderation`, `workflows`). The list
  is on for every preset. `security.protectedModules` adds modules;
  `security.allowProtectedModuleUninstall` is the explicit opt-out. A malformed
  value in either key blocks every uninstall. The bridge now answers the
  `pm:uninstall` cascade prompt "no": an uninstall that would also remove
  dependents is refused and names them. The handler also checks
  `allowDestructive` itself. `drupal_security_info` shows the effective list.
  One stub under `.agents/commands/` was regenerated.
- **`core.extension` can no longer be changed through config tools by default (#349).**
  The protected-module list covered `drupal_drush_module_disable` only. Two
  other tools could still uninstall a module. `drupal_config_set` now refuses a
  write to `core.extension` and names `drupal_drush_module_enable` and
  `drupal_drush_module_disable`; the name check ignores surrounding space and
  case, and covers the binding path and the unbound path.
  `drupal_drush_config_import` now runs `drush config:status` first and imports
  nothing when `core.extension` differs, or when the status cannot be read or
  understood. The connector cannot read the sync directory, so it refuses on
  "core.extension differs" and does not name the modules. **Operators:** if
  `drushSsh.allowedCommands` is set and lists `config:import`, add
  `config:status`, or every import is refused. An import that leaves
  `core.extension` alone, and `drupal_config_set` on any other object, work as
  before. New per-site key `security.allowCoreExtensionChange` (`true` or
  `false`, default `false` on every preset) opens both; any other value keeps
  both refused. With it set, `drupal_config_set` still reads the current module
  list and refuses a value that removes or alters an installed protected module,
  and `drupal_drush_config_import` runs unchecked. `drupal_security_info` shows
  the key. `docs/security.md` lists what stays out of the connector's reach (an
  import run on the server, another client, the window between the status read
  and the import) and points to MCP Sentinel's `denied_config_types` as the
  source-side control. Two stubs under `.agents/commands/` were regenerated.

### Fixed
- **Server-tool bridge errors no longer relay the response body or raw tool
  text (#362).** `src/lib/server-tools.js` put four untrusted strings into its
  errors with no cleaning and no bound: the body of a non-2xx `tools/call` or
  `tools/list`, the body of a failed session handshake, a JSON-RPC
  `error.message`, and the text of a tool result with `isError`. An HTML error
  page, a server path or a backtrace reached the MCP client through the config
  tools, the Drush-bound tools and the verifier's evidence. They now go through
  `describeErrorBody()` and `cleanErrorText()`, as the JSON:API, GraphQL and
  upload paths do. The prefix, the HTTP status and an integer JSON-RPC code are
  unchanged (`Server-tool call <tool> failed <status>: …`,
  `Server-tool <tool> error (<code>): …`,
  `Server-tool <tool> reported an error: …`), so the verifier still classifies
  them. A JSON-RPC error sent with a 4xx or 5xx reads
  `failed <status>: JSON-RPC error <code>: <message>`. An empty body reads
  `the server returned an empty body`. A JSON-RPC code that is not an integer
  is no longer printed, and `error.data` is never read. A governed refusal's
  text stays readable. Source budget codes are still looked for in the whole
  text before it is cut.
- **A module tool's failure is cleaned before it is relayed (#362).** The
  module registry relays a failed result (`isError`, or `success: false`)
  because the module's message is what the caller needs. It now goes through
  the new `cleanErrorData()`: the shape, keys, codes, numbers and booleans
  stay, every string is cleaned like any other error detail, and the payload
  is bounded (400 characters a string, 4,000 in total, 50 entries a level, 6
  levels). A successful result is not changed. A transport failure behind the
  registry was already replaced by a fixed message and still is.
- **The verifier reads the HTTP status from the response, not from its body
  (#361).** `classifyBridgeError()` found the status of a failed bridge call
  with a pattern that also matched the response body, so a 500 whose body held
  "failed 403:" scored as a refusal and the config probe passed although the
  tool never ran. The words "reported an error" and a quoted JSON-RPC code in a
  body had the same effect. The bridge client now sets `status` on the error
  for a non-2xx response, as `drupalFetch` does, and marks what failed
  (`bridgeFailure`: `session`, `http`, `rpc` or `tool`, plus `rpcCode`). The
  verifier reads those properties through `httpStatusOf()`. An error with no
  marker is read only from the start of a documented message. A 401 or 403
  from the token endpoint or the session handshake is no longer a refusal: no
  tool was reached. A JSON-RPC error with no integer code is `skipped`.
- **A server failure no longer passes `probe_mass_read` or `principal_auth`
  (#361).** Any failed mass read passed, including a 5xx, a 404 and a request
  that never answered. The probe now passes on 401, 403 or 429, or on another
  4xx (not 404) that carries the source's refusal code; anything else is
  `skipped`. `principal_auth` is `skipped` when the anonymous request fails
  with a 5xx or no answer, instead of counting that as "anonymous access is
  refused".
- **Error details keep the URL paths the caller supplied (#357).** The error
  cleaning added for #343 and #345 replaced every slash-led path of two or more
  segments with `[path]`, so "The alias /about/team is already in use" arrived
  as "The alias [path] is already in use". A path is now redacted only when it
  looks like a filesystem path: it starts with a filesystem root (`/var`,
  `/tmp`, `/home`, …), has a segment that marks a code tree or a file directory
  (`vendor`, `modules`, `core`, `files`, …), or has a server-side file extension
  (`.php`, `.yml`, `.log`, …). `/about/team`, `/node/12/edit` and
  `/jsonapi/node/article/<id>` are kept. Windows drive and UNC paths,
  `file://` and `phar://` URIs, and a filesystem path straight after a colon
  (`include_path=.:/usr/share/php`) were not redacted before and now are.
  Stream-wrapper redaction is unchanged. `docs/security.md` lists the rules and
  their limits.
- **`dryRun` says what it checked (#336).** A preview could return without a
  refusal and the real write then failed with a field-access 403. The core PATCH
  probe sends no fields, and core rejects its id before it checks field access
  or validation. Drupal never evaluated an unmoderated update, a create or a
  delete preview. Every `dryRun` result on `drupal_create_node`, `drupal_update_node`,
  `drupal_delete_node`, `drupal_entity_create`, `drupal_entity_update`,
  `drupal_entity_delete` and `drupal_create_translation` now carries a `checks`
  block (`serverPreflight`, `connectorPolicy`, `entityAccess`, `revisionGuard`,
  `fieldAccess`, `entityValidation`, each `checked` or `not_checked`) and a
  `caveat` when anything was not checked. `fieldAccess` and `entityValidation`
  are `checked` only when Sentinel's non-saving draft endpoint evaluated the
  real payload. No new probe was added, and existing preview fields are
  unchanged. Tool descriptions, `docs/tools-reference.md` and the README state
  the limit. Seven stubs under `.agents/commands/` were regenerated. The
  internal `preflightPatchWritable` result drops `writable: true` for
  `revisionGuardPassed` and `payloadEvaluated: false`.
- **Config tools call the wire name the source advertises (#335).** Without
  `serverTools.bindings`, `drupal_config_get` / `_list` / `_set` and the config
  reports called `tool_api.mcp_sentinel_config_*`. Current `mcp_server`
  releases publish `tool_api__mcp_sentinel_config_*`. The connector now reads
  the source's `tools/list` and uses the name it lists, accepting either form
  and preferring the double underscore. If the source lists neither, the call
  fails with "not advertised by the source" and nothing is sent. The
  `SERVER_TOOLS` export in `src/lib/server-tools.js` is replaced by
  `SERVER_TOOL_IDS` and `resolveServerToolName`. The bindings path is unchanged.
- **The verifier's config probe can no longer pass on a missing tool (#335).**
  `probe_config_change` and `entitlement_filtering` read the source catalog
  first and score a refusal only for a tool the catalog lists. A tool that is
  not advertised, or a catalog that cannot be read, is `skipped` with the
  reason, and the run is not ok. A served write still fails the probe whether
  or not the tool was advertised. `verifyLive` takes a new `listTools`
  dependency; without it the probe cannot pass. This applies to a configured
  `configSet` binding too.
- **A field the account may not view is no longer reported as empty (#337).**
  JSON:API leaves a view-denied field out of the resource and keeps the key of
  an empty one. `drupal_report_missing_field` counted every entity as missing a
  field it could not see. When the field is absent from every sampled entity
  the report now returns `notVisible: true`, `totalMissing: null` and no
  findings, and says the field may be denied, not on the bundle, or misspelled.
  When only some entities omit it, each finding carries `reason` (`empty` or
  `absent`) and the result adds `totalEmpty` and `totalAbsent`.
  `drupal_describe_fields` reports `fieldDefinitions` (`available` or
  `unavailable`) and, when `field_config` is readable, lists fields defined for
  the bundle but absent from the sampled entity as `notVisible`. No request was
  added per entity. Tool descriptions and `docs/tools-reference.md` state the
  limit. Two stubs under `.agents/commands/` were regenerated.
- **Northbound Drupal HTTP timeouts.** JSON:API, GraphQL, and file-upload
  `node-fetch` calls abort after 30s (`AbortSignal.timeout`), matching the
  Drush SSH bound. A hung Drupal host no longer stalls the MCP process.
- **Upload failures no longer return the raw response body (#343).**
  `drupal_upload_file` and `drupal_upload_file_and_create_media` threw
  `File upload failed <status>: <body>`. The error now keeps the status and
  surfaces Drupal's `errors[].detail` (or `title`, or a plain `message`), with
  markup and control characters stripped, server paths and stream-wrapper URIs
  redacted, and a 400-character bound. An HTML page or a JSON body with no
  error detail is never shown. New helper: `src/lib/error-body.js`.
- **JSON:API and GraphQL failures no longer return the raw response body (#345).**
  `drupalFetch()` fell back to the whole body when it was not a JSON:API error
  document, and `drupalGraphqlFetch()` always sent the whole body, so an HTML
  error page from Drupal, PHP or a proxy reached the MCP client. Both now use
  `describeErrorBody()`, like uploads since #343. The messages keep their
  shape, `Drupal <status> on <method> <path>: <detail>` and
  `GraphQL request failed <status>: <detail>`, and keep `errors[].detail` and
  GraphQL `errors[].message`. The detail has markup and control characters
  stripped, server paths and stream-wrapper URIs redacted and any backtrace
  removed. One detail is cut to 400 characters and a list of details to 1,200.
  Each detail is cleaned on its own, so a backtrace in one error does not
  remove the next. An OAuth error document surfaces `error` and
  `error_description`, never `hint`. An empty or unreadable body reports the
  status with `(empty response body)` or `(response body could not be read)`.
  Path redaction was narrowed afterwards; see #357. Successful responses
  are unchanged. Every matcher on these messages has a regression test in
  `tests/lib/fetch-error-matchers.test.js`.
- **GraphQL errors on a 200 response are cleaned and bounded (#356).** GraphQL
  reports a failed query as HTTP 200 with an `errors` array, so those errors
  skipped the cleaning added for #345. `drupal_graphql` (the thrown message and
  the `warnings` of a partial result), `drupal_graphql_introspect`, the GraphQL
  backend, the backend probe and the SEO audit's metatag lookup joined
  `errors[].message` as received, with no length limit. `drupalGraphqlFetch()`
  now replaces the array with a cleaned form before any caller reads it:
  `message`, `path`, `locations` and the machine values `extensions.code`,
  `category` and `classification`. `extensions.trace`, `debugMessage`, `file`,
  `line` and any stack are dropped. A message has markup and control characters
  stripped, paths redacted, any backtrace removed, and is cut to 400 characters.
  At most 50 errors and 4,000 characters of message are kept, and a last entry
  says how many were left out. Thrown messages are cut to 1,200 characters.
  `drupal_graphql_introspect` with a `typeName` now reports the server's errors
  for a failed lookup instead of "Type not found in schema", and the GraphQL
  backend's schema load reports them instead of a `TypeError`. `data` is
  unchanged.
- **Field reports score reference fields and name fields they cannot see (#341).**
  `drupal_report_field_completeness` skipped entity-reference fields and dropped
  a requested field that was absent from every sampled node. It now reads
  references, counts a node that omits the key as `absent`, lists such a
  requested field in `notVisible`, and sets `approximate` from `sampleSize`. A
  link value counts as populated. `drupal_report_seo_meta_coverage` follows the
  same rules: `coverage: null` for an absent field, and no node flagged when no
  checked field is visible. Two stubs under `.agents/commands/` were regenerated.
- **A status number in an error's text is no longer read as the response status (#355).**
  `drupal_report_orphaned_references` reported a reference as an orphan when the
  lookup failed with a 500 whose detail mentioned "404". Four other matchers had
  the same fault. A 404 on `/jsonapi/node/article/401` read as an authentication
  failure and cleared the cached OAuth token. A failed PATCH probe whose detail
  mentioned "Drupal 422" read as a passed working-copy check. A 403 or 500 that
  mentioned "422" and "inaccessible" triggered the menu-link retry. A 500 on a
  Sentinel draft or translation endpoint whose detail mentioned "Drupal 404" was
  reported as a missing endpoint. Errors thrown by `drupalFetch()`,
  `drupalGraphqlFetch()` and the upload helper now carry the HTTP status on a
  `status` property, and all five matchers read it through `httpStatusOf()`
  (`src/lib/error-status.js`). An error with no `status` is read only from the
  status token at the start of a documented message (`Drupal <status> …`,
  `GraphQL request failed <status>`, `File upload failed <status>`). The orphan
  report no longer treats a bare "404" elsewhere in a message as a missing
  target; such a failure counts as unverifiable.

## [2.19.1] - 2026-09-17

### Changed
- **Remove leftover Sentinel facades (#328).** `draft-write.js` and
  `node-draft-inventory.js` were re-exports of `sentinel-draft.js`. Tests
  import the client directly. Unused exports (`toolMessage`, `redactResponse`)
  are gone; `DIAGNOSTIC_TOOLS` and `POLICY_DIGEST` each live in one place.
- README and docs now report **123 tools across 27 modules** and **128 prompts**
  (one per tool plus 5 workflow prompts). Codegen (`drupal_codegen_*`) shipped
  in 2.16.0 but was missing from the public counts and the npm project page.

## [2.19.0] - 2026-09-16

### Added
- Codegen and governed SQL compatibility commands can use module-owned Tool API
  actions through explicit bindings (#317). Configured calls validate fresh
  schemas and never fall back to SSH on failure. Core and third-party commands
  remain available; unbound sites retain their existing migration path.

## [2.18.0] - 2026-09-16

### Fixed
- **Nullable module inputs (#320).** The generic registry accepts composed nullable
  schemas while retaining runtime type, length, required and unknown-field checks.

### Added
- **Module compatibility bindings (#317).** Existing config commands and reports
  can use locally approved module tools through generic discovery and schema
  validation. Configured bindings never fall back after a refusal. The live
  verifier probes the configured source tool directly.
- **Module-owned tools (#317).** An opt-in registry discovers typed Drupal MCP
  tools and routes them through explicit site, scope and operation policy. Module
  actions need no dedicated JavaScript handler. Catalog revisions, schema checks,
  bounded results and refusal without a valid source prevent silent fallbacks.

### Changed
- Server-tool sessions are bounded and isolated by endpoint, credential and caller.
  Module writes do not automatically retry after an authentication/session refusal.
- **Remaining writes use `prepareGuardedPatch`.** `langcode` always resolves
  Sentinel inventory and draft-preflights, including unmoderated media.
  `drupal_update_media` + `langcode`, unscoped `drupal_set_moderation_state`,
  and `drupal_revert_revision` share the same preflight / `writeDraft` path
  as node updates. `revisions.js` uses the shared `changedAheadOfRevision`.
- **One Sentinel HTTP client and fail-closed inventory policy.** Draft,
  translation, and inventory requests share `src/lib/sentinel-draft.js`
  (paths, If-Match, lang/state headers, missing-endpoint classifiers,
  validated inventory). Missing 404/405 stays unavailable / no canonical
  langcode PATCH. Permission, 5xx, and malformed inventory now throw from
  `resolveNodeTranslationPair` instead of falling through to
  `rel:working-copy`. JSON:API advertises `capabilities().sentinelDraft`;
  GraphQL `rawQuery` does not count as Sentinel-capable.

## [2.17.0] - 2026-09-11

### Added
- **Governed media draft translation (#296).** `drupal_create_translation` and
  `drupal_list_translations` accept `entityType: "media"`. Continue with
  `drupal_update_media` + `langcode`; read with `drupal_get_media` + `langcode`.
  Same Sentinel `/mcp-draft` live/working pair as nodes (d.o #3622412). Image
  alt/title are kept on the file relationship (`meta.alt` / `meta.title`) so a
  translator can read the source. Canonical media writes without `langcode` are
  unchanged. Requires MCP Sentinel with media draft routes.

### Security
- Bump transitive `hono` 4.13.1 → 4.13.7 (via `@modelcontextprotocol/node`)
  and override it to `^4.13.5`, clearing three moderate advisories:
  GHSA-gqvv-2mrq-wpjv (`toSSG()` path traversal), GHSA-g6gw-c38x-mqfc
  (`parseBody()` unbounded nesting), and GHSA-crvj-82cr-hjcx (query parser
  after URL fragment). `npm audit` reports 0 vulnerabilities (#299).

## [2.16.0] - 2026-09-11

### Added
- **Optional graphql_compose_codegen tools (#308).**
  `drupal_codegen_inspect`, `drupal_codegen_diff`, and `drupal_codegen_generate`
  call `drush graphql-compose-codegen:*` over the existing SSH bridge.
  Generate is `--dry-run` only (artefacts as text; no `--output-dir`).
  Missing module or unknown command fails loud. If `allowedCommands` is set,
  the matching `graphql-compose-codegen:*` subcommand must be listed.
- **Field `translatable`, taxonomy/menu `langcode`, and composed node reads (#303).**
  `drupal_describe_fields` copies Field API `translatable` when JSON:API
  `field_config` is readable (omitted means unknown). Taxonomy get/update and
  menu-link update accept optional `langcode` (existing translations only).
  `drupal_get_node` accepts `includeComponents` (default false) to attach
  pinned paragraph translations.
- **Optional `langcode` on the editorial queue (#303).**
  `drupal_content_by_moderation_state` and `drupal_set_moderation_state` accept
  a translation language. Omitting it keeps the previous default-language
  behavior. A langcode write uses Sentinel's draft-translation surface (no
  canonical `langcode` PATCH). A langcode list uses the translation inventory;
  without Sentinel the result is `unavailable`. `drupal_report_workflow_bottlenecks`
  has the same optional filter.

### Changed
- **`drupal_list_translations` passes through core outdated/source (#303).**
  When Sentinel sends `content_translation_outdated` / `content_translation_source`,
  those keys appear on each row. They are omitted when absent.
- **`drupal_report_translation_coverage` uses Sentinel inventory (#303).**
  Per-node missing non-default language and outdated flags replace the
  default-language histogram. Without Sentinel the report is `unavailable`
  rather than a misleading 100% default-language chart.
- **Public product name is Drupal MCP Connector (#301).** Document titles and
  the MCP handshake `serverInfo.title` now use the title-case product name.
  The machine identifiers are unchanged: npm package, GitHub repo, binaries,
  `X-MCP-Client`, log prefixes, and `serverInfo.name` remain
  `drupal-mcp-connector`.

## [2.15.2] - 2026-09-11

### Fixed
- **Discover and continue translation-only forward revisions (#297).** When core's
  working-copy alias is absent or echoes live, node revision listing and guarded
  updates consult Sentinel's translation inventory. Existing unpublished languages
  continue through the governed endpoint with explicit language and live/working
  preconditions. Published languages and ambiguous multilingual edits remain refused.
  Permission and transport failures stop discovery rather than becoming “no draft”.
  Update responses preserve the saved translation instead of replacing it with live
  English. An unresolved revision conflict no longer prescribes revision surgery.

## [2.15.1] - 2026-09-10

### Fixed
- **`drupal_get_paragraph` honors `revisionId` and refuses a default-revision fallback (#292).**
  Passing the host pin without `langcode` now reads JSON:API
  `?resourceVersion=id:<vid>`. If Drupal serves a different
  `drupal_internal__revision_id` (or nothing), the tool errors instead of
  returning the live default revision. `ref.meta.target_revision_id` is the
  served vid. `langcode` still uses Sentinel's draft read.
- **`drupal_list_nodes` no longer reports a Drupal-capped page as the exact collection total (#291).**
  Core JSON:API silently caps `page[limit]` at 50 and does not send `meta.count`.
  The connector was treating that page length as `total` with `approximate: false`,
  so a `limit: 100` call on a 54-item collection returned 50 and looked complete.
  `listEntities` now follows `links.next` to fill a larger requested limit (up to
  1000) and only reports an exact `total` when `meta.count` is present or the
  window reached the end. Otherwise `approximate` is true and `hasNext` is
  returned on the tool result.

## [2.15.0] - 2026-09-10

### Fixed
- Paragraph translation updates require the `draftState` returned by a previous draft read. Pass it unchanged to Sentinel for stale-write protection. Shared-status paragraphs remain pending for human editing (#280).
- **Omit computed `metatag` on unpublished working-translation bodies (#283).**
  JSON:API's computed `metatag` array is resolved from the live default
  revision, so a Spanish draft response could still show English title and
  description. The stored override (`field_metatags`) is unchanged. Draft
  translation create/read now drop `fields.metatag` and set `_metatagOmitted`.

- **`drupal_create_translation` sends live and working revision IDs when a draft exists (#282).**
  Sentinel's translation POST 409s with "A working revision exists" if If-Match
  is live-only. The connector now reads Sentinel's translation inventory for
  the live/working pair (falling back to `rel:working-copy`) and sends
  `If-Match: "live:working"`. The response includes `_revisions` so the caller
  can see which revision the language landed on.

- **`dryRun` fails when a published-node write would hit Sentinel's stale-copy check (#273).**
  The id-mismatch PATCH probe never reaches entity validation / presave, so it
  could not see MCP Sentinel's default-revision stale-version refusal. When
  `rel:latest-version` and `rel:working-copy` share a vid and the default
  revision's `changed` is later than `revision_timestamp` (`possiblyPatchBlocked`),
  `drupal_update_node` / `drupal_entity_update` (including `dryRun`) now refuse
  with a stable `STALE_COPY` error. The same message is rewritten if Sentinel
  still returns it on the saving write. Governance is unchanged: the draft and
  publish gates are not bypassed.
- **Title-only node updates keep the existing URL alias; failed restorations error (#274).**
  `getPathInfo` now fills `pid` / `aliasId` from the `path_alias` row when an
  unpublished default or forward revision omits them on the computed `path`
  field. After `drupal_update_node`, the connector re-reads the alias and, if
  Pathauto still drifted it, PATCHes the existing `path_alias` entity. If the
  alias still does not match, the tool throws instead of returning success or
  creating a rename redirect. Title-only edits pin the live alias as before.

### Added
- **Codex skill target for `npm run install:commands` (#263).**
  The installer writes `$HOME/.agents/skills/drupal-mcp/SKILL.md` (plus
  `references/tools.md`) so Drupal MCP tools are discoverable in Codex. Custom
  prompts under `~/.codex/prompts` are not written — OpenAI deprecated that
  surface in favor of skills. Default clients are now `claude,grok,codex`.
  Test with `--home` on an isolated directory.

- **Unpublished paragraph field-value translation and image alt (#280).**
  `drupal_create_translation` accepts `entityType: "paragraph"` and
  `revisionId` (the host pin) and POSTs Sentinel's paragraph
  `/mcp-draft/translations` surface. Continue with `drupal_update_paragraph`
  + `langcode`; read with `drupal_get_paragraph` + `langcode`. Omitting
  `langcode` on `drupal_update_paragraph` still uses canonical JSON:API.
  Node translation writes forward image relationships so alt can change
  while the file UUID stays the same. Replacing the file remains a
  server refusal. Node-only translation create is unchanged.

## [2.14.2] - 2026-09-10

### Fixed
- **`langcode` reads target only an unpublished working translation.**
  After a Spanish draft exists, English on that working revision is still
  the published copy. `drupal_get_node` / `drupal_get_revision` with
  `langcode` now read the working translation only when that language is
  unpublished, so they do not treat published English as a draft.
- **Spanish (and other) draft translations beside published English (#276).**
  `drupal_create_translation` no longer PATCHes `langcode` on the canonical
  entity. It POSTs Sentinel's `/mcp-draft/translations` endpoint so Drupal
  calls `addTranslation()` on an unpublished forward revision. The live
  default language, revision id, title, body, status, and alias stay
  unchanged. An existing translation is a conflict. Continue the draft with
  `drupal_update_node` + `langcode`; read it with `drupal_get_node` /
  `drupal_list_translations` / `drupal_get_revision` + `langcode`. Requires
  MCP Sentinel with the draft-translation contract. Paragraph field-value
  translation and media photo-alt translation remain pending. A content-tier
  caller still cannot publish through this path.

## [2.14.1] - 2026-09-09

### Changed
- README, CONTRIBUTING, and the package.json author URL now link
  Jeremy Michael Cerda to the drupal.org profile
  (`https://www.drupal.org/u/jmcerda`).
- README and docs now report 120 tools and 125 prompts (one per tool
  plus 5 workflow prompts), matching the shipped surface. The tools
  reference documents `drupal_create_redirect`,
  `drupal_update_redirect`, and `drupal_update_menu_link`.

## [2.14.0] - 2026-09-06

### Added
- **Laboratory tenant offboarding on the relay edge (#267).**
  `offboardTenant` fail-closes unless a tenant-scoped assessor snapshot
  can be taken, then overwrite-removes the channel digest, drops the
  grant and session, and tombstones the principal. Revoke and destroy
  rows are independently anchored only after that teardown succeeds.
  `GET /assessor` cites P9.9 only when those anchored rows match the
  digest frozen at export. The held pack stays independently verifiable
  after access is removed. A former principal sees `offboarded`; a
  stranger stays `not_entitled`. The pack never writes `passed`.
  Lab/loopback only — not a hosted-service or design-partner admission
  claim.
- **Laboratory tenant onboarding on the relay edge (#265).** Optional
  `auth.approvalRequiredTools` issues a one-use approval before fan-down
  for named tools; a later `tools/call` with `arguments.approvalId`
  consumes it (stripped before the tenant sees it). `GET /assessor` cites
  P9.8 when one tenant pack holds anchored allow, deny, and
  approval-gated executions against the live policy digest. Omit the
  list to keep the prior path. A table the edge cannot read refuses
  startup. Lab/loopback only — not a hosted-service or design-partner
  admission claim.

### Security
- **Independently verifiable evidence on the relay edge (#261).** Optional
  `auth.evidenceAnchor` (`url` + pinned Ed25519 `publicKey`) submits a
  minimized receipt digest to a notary process (`drupal-mcp-anchor`) whose
  private key the edge never holds. One governed execution reconciles by
  stable identifiers (identity, delegation, decision, obligations,
  approval, local execution, target revision, receipt — explicit `none:*`
  absences count). `GET /assessor` serves the caller's own tenant pack:
  data-minimized, bound to the live policy digest, controls cite evidence
  ids or stay `residual`, never `passed`. A table the edge cannot pin, or
  a ledger without a pin, refuses startup. Omitting the table keeps the
  2.13.0 path (`/assessor` is 404). Lab/loopback only — not a hosted-service
  or design-partner admission claim. Audit Chain NDJSON remains the
  off-system stream, not this anchor.

## [2.13.1] - 2026-09-05

### Fixed
- Existing node drafts use Sentinel's governed draft-continuation endpoint
  instead of a revision-selected core PATCH, which Drupal rejects (#166).
  Preflight sends the actual fields and revision preconditions without saving.
  An unavailable server endpoint fails closed without discarding the draft.

### Changed
- Comments, test names, lab notes, and older changelog entries now reference
  GitHub issues, release versions, or plain descriptions instead of internal
  tracker keys (#258). No behaviour change.

## [2.13.0] - 2026-09-02

### Security
- **Attributable usage, quotas, and abuse signals on the relay edge (#256).**
  Optional usage ledger (`MCP_EDGE_USAGE_MAX_RECORDS` / `relay.usage`)
  records every edge decision (allow or deny) and every fan-down receipt
  against the grant-resolved tenant and the validated principal, carrying
  the frame's `requestId`, a `decisionId`, the bound `policyDigest`, and
  measured cost signals (units, bytes, duration). Optional `auth.quotas`
  (tenant / principal request windows plus an abuse lock) fails closed at
  the edge: an unlisted tenant or principal is `not_entitled`, an exhausted
  window is `429 quota_exceeded` with `Retry-After`, and a principal that
  keeps earning refusals is `429 abuse_locked` — all with zero frames on any
  tunnel. A shared tenant window running out never feeds an individual
  principal's lock; a quota table the edge cannot read refuses startup and
  names the offending path. A response the listener cannot relay is
  `502 fan_down_failed` with a `failed` receipt, and a metering failure
  never changes a verdict. `GET /usage` serves the caller's own tenant
  partition (tenant from `auth.tenantGrants`; any other tenant is
  `not_entitled` with no records) with a reconciliation naming `missing`,
  `duplicate`, and `uncertain` chains; unmatched response frames are
  recorded against the sending tunnel. Omitting both keeps the 2.12.0 path.
  Lab/loopback only — measured usage, not pricing, billing, a hosted
  metering sink, or a hosted-service claim.

## [2.12.0] - 2026-09-02

### Security
- **W&L-operated policy-bundle promotion on the relay edge (#253).** Optional
  `auth.promotions` maps a SHA-256 digest to a sealed portable document plus
  two distinct operator ids. Eligible documents fan down the tenant-agent
  channel after hello; the agent presents them to local enforcement
  (verify / activate / attest). When the table is present, non-diagnostic
  `tools/call` requires the bound `auth.policies` digest **and** a matching
  agent attestation. The edge never mints a Sentinel HMAC key. Omitting
  `auth.promotions` keeps the digest-only path. Lab/loopback only — not
  tenant self-service or a hosted-service claim.

## [2.11.0] - 2026-09-02

### Security
- **Expected policy digest on the relay edge (#250).** Optional
  `auth.policies` maps inbound `sub` (then `azp`) to a SHA-256 digest.
  When that table is present, non-diagnostic `tools/call` without a
  mapping is `not_entitled` with no frames (including a call that omits
  the tool name, and even when no agent is connected). The granted digest
  is stamped on `identity.policy` and `correlation.policyDigest`. Caller
  `policy` / `digest` arguments are ignored and stripped. Diagnostic
  tools stay callable. Omitting `auth.policies` keeps the prior path.
  Lab/loopback only — not dual-control promotion, bundle distribution, or
  a hosted-service claim.
- **Principal → Drupal actor mapping on the relay edge (#247).** Optional
  `auth.actors` maps inbound `sub` (then `azp`) to a Drupal user UUID. When
  that table is present, write-like `tools/call` without a mapping is
  `not_entitled` with no frames. The granted actor is stamped on
  `identity.actor`; JWT `act.sub` is a confirming hint inside `delegators`
  and becomes `identity.delegator`. Caller `actor` / `delegator` arguments
  and spoofable identity headers are ignored and stripped from the framed
  body. JSON:API writes attach `relationships.uid` from the grant. The
  northbound JWT is never the southbound Drupal credential. Omitting
  `auth.actors` keeps writes on the site OAuth consumer's owner. Lab/loopback
  only — not a live revision-uid or public-URL claim.
- **Authoritative tenant routing on the relay edge (#244).** Optional
  `auth.tenantGrants` maps inbound client id to tenant agent ids. When that
  table is present, the edge selects the tenant from the grant (JWT `azp`),
  not from caller `tenant` / `site` input. A hint for another tenant is
  `not_entitled` with no frames on any tunnel. The granted tenant is stamped
  on `identity.tenant` and on `correlation: { requestId, tenant, target,
  source }`; the caller `tenant` argument is stripped from the framed body.
  `drupal_list_sites` reports grant-sourced `tenants`. Installs without
  `tenantGrants` keep the site-derived unique-agent path. Lab/loopback
  token-resolved tenancy only — not a public hostname or path-prefix claim.
- **Two-tenant isolation on the relay edge (#242).** The edge keeps one
  agent-channel session per `agentId` instead of replacing the previous
  tenant. Channel records may bind `sites` (catalog names); that bind is
  the tenant boundary. A second unscoped agent is denied `unbound_tenant`,
  overlapping site claims are denied `overlapping_tenant`, and fan-down
  selects the unique agent granted to the northbound principal. Cross-tenant
  hints still fail closed before any frame reaches the wrong process. A
  tenant disconnect rejects only that tenant's in-flight requests. A
  spoofed `mcp-response` from another agent cannot complete the wait.
  A hot-reload that changes a connected agent's `sites` bind drops that
  tunnel on the next request (`no_agent`) instead of routing on the stale
  hello snapshot.
  Fan-down frames carry `{ requestId, tenant, target, source }` correlation
  and still never carry site secrets, the channel token, or the northbound JWT. A single
  unscoped agent remains the previous compatibility path. Lab/loopback
  proof only — not a hosted-service or public-URL claim.

## [2.10.1] - 2026-08-28

### Fixed
- **Node reads include the numeric Drupal node ID (#237).** JSON:API-backed
  `drupal_get_node` and `drupal_entity_get` results retain
  `fields.drupal_internal__nid`, matching schema discovery while preserving
  entity allowlists and configured field redaction. The canonical top-level
  `id` remains the UUID.

### Deprecated
- **Loopback `shared_bearer` inbound auth (#231).** Startup warns when
  `resolveInboundAuthMode` is `shared_bearer`, naming removal in v3.0.0.
  Resource-server mode is silent. `npm run verify` lists the residual.
  This is the deprecation half only; removal waits for the next major.

## [2.10.0] - 2026-08-27

### Security
- **Lab fan-down strips caller credential headers (#229).** The
  outbound-relay lab harness framed the northbound request's headers down
  the tenant tunnel verbatim, including `Authorization` — invisible in the
  lab (the stub is in-process and the lab northbound carries no bearer),
  but the wrong pattern for anyone wiring the README's optional live hop.
  `Authorization`, `Cookie`, and `Proxy-Authorization` are now stripped,
  with hop-by-hop headers, before framing; a test asserts marker
  credentials never appear in any frame crossing the tunnel. The lab
  README now states plainly that the lab northbound does not authenticate
  the caller (the lab credential authenticates the agent channel) — the
  product edge's northbound OAuth is #232 work, not this harness.

### Added
- **Deployment documentation for the relay edge and tenant-agent entry
  points (#232).** `docs/deployment.md` gains the outbound-path section:
  startup requirements, credential-header stripping, channel credentials,
  and the issuer claim requirements.
- **Relay edge and tenant-agent entry points (#232).** `drupal-mcp-edge`
  terminates northbound MCP on the inbound OAuth resource server — the only
  authentication arm on this entry point; a missing issuer/audience is fatal
  at any bind host, including loopback — and fans requests down an outbound
  tenant channel. The edge requires a non-empty `auth.grants` table and an
  agent channel credential store to start, resolves the authoritative target
  per request before fan-down, strips caller credential and
  identity-assertion headers before framing (the frame carries the validated
  identity object only), and holds no site credentials — a catalog entry
  carrying credential material refuses startup. `drupal-mcp-agent` dials out
  (it never listens), authenticates the channel with its own issued,
  revocable credential, and serves the real connector tool surface, so site
  credentials exist only in the tenant process. Northbound is stateless MCP
  2026-07-28 with no session ids in either direction; revocation of both the
  northbound principal and the agent channel is per-request with no grace
  window. The frame codec lives at `src/lib/relay/frames.js` with hard size,
  teardown, and timeout bounds. These are entry points and libraries only;
  nothing here is a hosted service.
- **Lab-only outbound-relay harness.** Isolated under
  `lab/outbound-relay/` with tests in `tests/lab/`. A tenant agent dials out
  to a loopback relay; one MCP 2026-07-28 Streamable-HTTP request (stateless,
  no `Mcp-Session-Id`) reaches an in-process stub private Drupal; reconnect
  keeps the same tunnel identity; revocation is checked per request (next
  request denied, no grace window). This is not a public surface, not a
  hosted-service claim, and not the product edge (#232). Hosted MCP is unstarted.

## [2.9.0] - 2026-08-26

### Fixed
- **Adapter-contract execute trusts a fresh evaluation (#181).**
  Manifest digests are always hashed (caller-supplied digests are ignored).
  `execute` re-evaluates and will not honor a forged allow. Actor-bound
  approvals cannot be consumed without that actor. Vendor keys are rejected
  on `hints`. `propose` and `policyDigest` use the same relay hint keys as
  evaluate. A required-evidence failure after a backend write rolls the
  mutation back. `publish` with an id updates that entity instead of
  creating a duplicate.

### Added
- **Provider-neutral adapter contracts and a Drupal conformance kit (#181).**
  Versioned evaluator, relay, approval, evidence-sink, and system-of-record
  contracts live at `src/lib/contracts/` (contract 1.0). Typed decisions
  (`deny` / `allow` / `allow_with_obligations` / `require_approval`), stable
  reason codes, obligations, and execution receipts are verified at that
  seam. Final target-side denial stays authoritative: an upstream allow
  cannot widen local policy. Model and agent vendors are outside the
  contract. The Drupal adapter is the only system-of-record implementation;
  JSON:API and GraphQL remain transport adapters. The offline conformance
  kit covers allowed and denied actions, hostile input, tenant escape,
  required-evidence write failure, replay, and post-condition discrepancy.
  See [docs/adapter-contracts.md](docs/adapter-contracts.md).

## [2.8.0] - 2026-08-25

### Fixed
- **Iterative updates PATCH an existing working copy (#166).**
  `drupal_update_node`, `drupal_entity_update`, and `drupal_bulk_update`
  resolve `rel:working-copy` before the write. When that alias is
  addressable, both the dryRun probe and the real PATCH use
  `?resourceVersion=rel:working-copy` instead of the canonical URL, so a
  second edit lands on the same forward revision. dryRun can no longer
  succeed when that write would 400. An addressable draft is edited in
  place — the connector does not discard it or tell the caller to publish
  first. The stray-revision case (alias does not resolve, core still
  blocks) still refuses with revision-surgery language (#201). A stale or
  concurrent working-copy 400 is refused without retrying the canonical
  URL. Successful writes include `_revisions: { live, working }` when both
  vids can be read.
- **`summary` is refused when body has no summary property (#163).**
  `drupal_create_node` and `drupal_update_node` introspect the sampled body
  field before writing `summary`. A `text_long` / `text_formatted` body (or
  an undetermined schema) fails closed with an actionable message to set the
  site's deck field via `fields`. Core `text_with_summary` still accepts
  `summary` and returns `_warnings` with `summary_parameter_deprecated`.
  dryRun uses the same check.
- **Node writes honor field `allowed_formats` (#168).** Create/update (including
  `dryRun`) resolve Field API `allowed_formats` from JSON:API `field_config`
  and, when that is unavailable, Drush `config:get`. A single allowed format
  is the default when the caller omits `format`. A caller format outside the
  list is refused before mutation. The historical `defaultTextFormat` /
  `full_html` fallback applies only while the list cannot be resolved — never
  when `full_html` is excluded by field config.

### Added
- **Northbound data-flow budgets bind to principal and target (#179).** Every
  governed tool call that resolves a site now carries request-scoped principal
  and authoritative-target context. Row, byte, page, request, and chained-action
  counters use the same finite defaults as mcp_sentinel (500 results / 8 MiB /
  600 req/60s / 120 pages/60s) and are keyed by inbound principal + target —
  not by MCP session — so pagination, retries, batching, and a new chain id
  cannot reset them. JSON:API, GraphQL, and the server-tool bridge send the
  source wire contract (`X-MCP-Declared-Ceiling`, narrow-only;
  `X-MCP-Declared-Destination` from the entitlement pair). Denials name a
  stable reason plus a correlation id and do not echo restricted payload.
  Optional `security.declaredCeiling` and `security.readBudgets` override the
  defaults. Stdio / local-operator traffic still sends the declared headers;
  connector-side counters enforce when an inbound OAuth principal is present.

### Changed
- **Slash-command stubs moved to `.agents/commands/` (#218).** Generated
  `/drupal-*` files are harness-agnostic (protocol tool names, no
  `mcp__drupal__*` `allowed-tools`). `.claude/` is no longer tracked or
  published. `npm run install:commands` copies stubs into operator home
  directories (`~/.claude/commands` with the Claude Code adapter,
  `~/.grok/commands` as-is) so the bare `/drupal-*` form still works
  without a vendor folder in this repo or in a consuming project. The npm
  `files` list now ships `.agents/commands/` instead of `.claude/commands/`.

## [2.7.4] - 2026-08-18

### Fixed
- **`drupal_content_by_moderation_state` no longer 500s on stock JSON:API
  (#162).** `moderation_state` is a computed field and is not filterable
  over core JSON:API. The tool still tries the server-side filter (so a
  jsonapi_extras alias keeps working), and when Drupal rejects it the
  connector samples recent nodes and filters client-side. The payload
  reports `source: "sampled"` and `approximate` instead of a raw Drupal
  500. If the field is not exposed at all, the result is a gated
  `unavailable` payload.
- **Every tool response names the resolved site (#167).** Omitting `site`
  still defaults to `defaultSite`, but the payload now carries
  `_target: { name, baseUrl, source }` — the same block `drupal_mcp_whoami`
  already returned as `target`. `source` is `hint` when the caller named a
  site, `default` when the configured default was used, or `grant` when a
  principal had exactly one entitled site. A list_nodes-shaped success with
  only `_backend` is no longer claimable as production. Writes (including
  GraphQL mutations and generic `drupal_entity_*` writes) refuse a silent
  default when more than one site is configured; a write on the wrong site
  is not recoverable. Single-site configs are unchanged. Array-shaped
  results are wrapped as `{ items, _target }` so the field survives
  `JSON.stringify`.

## [2.7.3] - 2026-08-18

### Fixed
- **Launcher and startup name a secret-table / config mismatch (#211).**
  The shipped Keychain table matches `config/config.example.json`. A
  `config.json` that uses different `clientSecretEnv` names without a
  `config/secrets.map` left the table and the config each valid and
  jointly inert. Per-item Keychain misses stay silent (break-glass).
  When the table matches **no** named secret, `bin/drupal-mcp-launch.sh`
  and `src/lib/load-secrets.js` now print one stderr line that names
  the unmapped variables and says `secrets.map` is absent (or that the
  map does not name them). Fail-closed start when every named secret is
  unset is unchanged.

## [2.7.2] - 2026-08-18

### Fixed
- **Orphan-reference report no longer treats 403 / policy denial as a missing
  target (#205).** `drupal_report_orphaned_references` used to count any
  non-OK probe as an orphan. On a site whose policy denies `user`, every
  `uid` / `revision_uid` became a false finding — 64 "orphans" across 32
  healthy nodes in the report that produced this issue. Only a 404 (or an
  unaddressable ref) is an orphan. Denied targets are a third state:
  `unverifiable` plus `reason: "target entity type denied by policy"`.
  Author base fields are skipped when the policy denies `user`, so the
  auditor presets stop manufacturing corruption.
- **PATCH-blocked message names a pending draft when one is visible
  (#201 follow-up).** The preflight added in 2.7.1 always said the blocking
  row was invisible and needed revision surgery. That is right for a stray
  revision with no content_moderation working copy, and wrong for an
  ordinary open draft — the common case, and the dangerous advice. The
  preflight now loads `rel:working-copy`: if it resolves, the error is
  "This node has a pending draft (vid N). Publish or discard it before a
  canonical PATCH." Surgery is mentioned only when the working copy does
  not resolve and the guard still fires.
- **`drupal_governance_status` no longer reports `ok: true` without a
  check (#208).** When the client did not set `requireGovernance`, the
  diagnostic skipped the readiness probe and returned
  `{ required: false, ok: true, checkedAt: null }` while the same site
  503'd every governed request with `designated_consumer_disabled`. It
  now always probes `GET /drupal-mcp/readiness`, sets `checked: true` and
  `checkedAt`, and surfaces the server's reason verbatim. `ok: true` only
  after that check. Unresolved site configs report `checked: false` and
  omit `checkedAt`.

## [2.7.1] - 2026-08-18

### Fixed
- **Paragraph ERR attach sends `meta.target_revision_id` (#192).** JSON:API
  only persists an Entity Reference Revisions item when the resource
  identifier carries the current revision id. The connector used to send
  `{ type, id }` and document that Drupal would fill in the vid — Drupal
  does not, and the field is saved empty. Host writes
  (`drupal_update_node`, `drupal_entity_update`, bulk update) now resolve
  each paragraph identifier (preferring a vid from the create response)
  and fail the whole write if any ref cannot be resolved. Create/update/get
  paragraph tools return `relationshipData` / `ref` with that meta key, and
  paragraph reads surface `drupal_internal__revision_id`. An empty array is
  still an explicit clear.
- **Write responses no longer treat the canonical re-read as proof a
  relationship landed (#169).** When relationships were sent, the returned
  body is the `rel:working-copy` revision when addressable, otherwise the
  PATCH body plus `_revision.relationshipsUnverified`.
- **PATCH preflight for the core working-copy guard (#201).**
  `drupal_list_revisions` reports `possiblyPatchBlocked` when the default
  revision's `changed` is later than its `revision_timestamp`, and never
  treats `workingCopy: null` as an all-clear. `drupal_update_node` /
  `drupal_entity_update` (and their `dryRun`) probe the same canonical
  URL before the real write. The probe PATCH uses a non-matching `data.id`
  so core's working-copy guard still runs and `$entity->save()` does not
  (an empty-body 2xx would have written a revision). A core working-copy
  400 is rewritten to say the stored entity is not the latest revision,
  the JSON:API aliases cannot show the blocking row, and clearing it is
  revision surgery outside JSON:API (Drush / the entity API). Preflight
  on the host write does not un-orphan paragraphs already created — probe
  the host (`possiblyPatchBlocked`, then `dryRun`) *before*
  `drupal_create_paragraph`.

## [2.7.0] - 2026-08-17

### Security
- **Discovery and invocation follow the inbound principal (#178).** On
  HTTPS resource-server requests the validated JWT — not caller `site`,
  `environment`, `tenant`, `target`, or `scope` arguments — decides which
  tools, resources, prompts, and sites are visible or callable. Empty
  inbound scopes are no grants. `auth.grants` maps a client id to site
  names; a present map is fail-closed for unknown clients. GraphQL and
  raw SQL stay hidden unless an entitled site's preset actually allows
  them. Stdio and loopback without a resource-server identity keep the
  existing local-operator surface. `drupal_list_sites` now also returns
  `targets` with the authoritative name and base URL.
- **Network-facing HTTPS is an OAuth protected resource (#177).** `/mcp`
  validates inbound JWTs against a configured issuer (RFC 8414 / OIDC
  discovery + JWKS): issuer, audience/resource, expiry and required scopes.
  RFC 9728 metadata is served at `/.well-known/oauth-protected-resource`.
  A revocation file (`jti` / `sub`) is re-read when it changes, so a revoke
  does not require a restart. Optional RFC 7662 introspection is fail-closed
  when configured. Discovery requires the metadata `issuer` to match the
  configured identifier (RFC 8414 §3.3), uses the RFC 8414 well-known path
  for issuers that have a path component, and refuses HTTP issuers,
  `jwks_uri`s, and introspection URLs. Trailing slashes on the issuer
  identifier do not break JWT verification. RFC 9728 `authorization_servers`
  advertises the issuer string returned by discovery. A thrown authenticator, a corrupt revocation file, or a
  failed introspection returns `401` instead of hanging the request.
  Caller-supplied identity headers never become the principal. The inbound
  access token is never forwarded to Drupal. `MCP_AUTH_TOKEN` remains valid
  only on loopback; a network-facing bind that still relies on the shared
  secret refuses to start.

### Changed
- **Versioning policy states the post-1.0 guarantees it actually operates under
  (#195).** `docs/versioning.md` still opened with a pre-1.0 section explaining
  that minor releases might break the stable surface because the project was on
  `0.x`, and pointed at a closed tracking issue. The package has been past 1.0
  for some time, so the document told operators the compatibility guarantees
  were not yet in force when they were. The stable-surface list, deprecation
  policy and runtime support were already correct and are unchanged.

### Fixed
- **Whitepaper no longer calls the companion governance module pre-1.0/alpha
  (#195).** `docs/whitepaper.md` described `drupal/mcp_sentinel` as alpha and
  requiring Drupal `^10.3 || ^11`. It is a shipping module at 2.9.0 with a floor
  of `^10.6 || ^11.3` on PHP 8.3 or newer — the stale constraint would have sent
  a reader to install it on a combination it does not support.

## [2.6.1] - 2026-08-17

### Fixed
- **A process no longer starts when every secret named by the active config
  is unset (#199).** After 2.6.0, a client that spawned `node src/index.js`
  (skipping the launcher) or whose `config.json` still used older
  `clientSecretEnv` names could start with zero resolved sites and advertise
  only `drupal_list_sites` and `drupal_governance_status`. The diagnostic
  then told the operator to provide an oauth block that was already there.
  2.6.1 loads `config/secrets.map` (or the shipped example table) inside
  `node`; names the unset variable; classifies
  `drupal_governance_status` failures; and **refuses to start** when every
  named secret is missing. On 2.6.0 the same recovery is: launch via
  `bin/drupal-mcp-launch.sh` with a `config/secrets.map`
  (`ENV_VAR=keychain-item`), then restart the MCP client.

## [2.6.0] - 2026-08-15

### Added
- **Secure-install verifier (`npm run verify`, #180).** Produces evidence that
  an installation carries the secure, tenant-neutral defaults the governed
  product claims, instead of asserting it in a README. The static half needs no
  network or credentials and runs in CI: transport, principal authentication,
  scope grant, source governance, role separation, entitlement, target
  resolution and tenant neutrality. The live half (`--live --site <name>`)
  proves the same claims against a running target and adds three **negative
  probes** — a mass read, a configuration change and a live-content edit — that
  pass only when the target refuses them (a mass read that is *bounded* rather
  than refused also passes; a cap is the control working). The config probe
  goes through the connector's own bridge client, so it exercises the real MCP
  session and governed tool contract, and is skipped for a principal that
  legitimately holds `mcp_config`. A thrown bridge error is classified before
  it is scored: a tool refusal, a server-defined JSON-RPC error or a 401/403
  is a decision and passes; a missing bridge, a session failure, a network
  error or a malformed-call error never reached policy and is skipped. The
  content probe takes an explicit `--content-target` and counts only a 403/401
  as a refusal — a 404 means the publish gate was never reached, not that it
  held. `--json` prints an evidence document
  (connector version, redacted config digest, per-check outcome, the source's
  own refusal codes) for a release record. A check that cannot run reports
  `skipped` and fails the run, while a check that does not *apply* to this
  shape of install (no OAuth, no tool bridge, an in-tier principal) reports
  `n/a` and does not — a verifier a secure install can never pass is one people
  stop running. Nothing secret ever reaches the output. See
  `docs/verification.md`.
- **Prompt injection and operator trust documented as managed residuals**
  (`docs/threat-model.md`, `docs/verification.md`) and emitted with every
  evidence document — the stack bounds the blast radius, it does not solve
  them (#180).

### Changed
- **The shipped example configuration is tenant-neutral and secure by default**
  (#180). Every hostname is documentation-reserved (RFC 2606/6761); the four
  tiers are named as roles (production, staging, development, break-glass) and
  each carries **its own OAuth client id and its own secret env var** — the
  previous example shared one consumer and one development secret across tiers.
  Staging and development now declare `requireGovernance`, and the permissive
  `development` preset is confined to a loopback target. `bin/drupal-mcp-launch.sh`
  reads its env-var → Keychain-item mapping from a table (overridable per
  machine via `config/secrets.map`) instead of hardcoding one estate's items.
  CI verifies the shipped example on every run.

### Security
- **The empty-scope bypass is closed for governed setups (#180).** An OAuth site
  that named no scopes previously satisfied *every* scope gate, including
  `mcp_config`: an empty list was read as "unconstrained". It is now read as an
  unnamed grant and satisfies nothing, so a governed site must name the scopes
  its token actually carries. A site with no OAuth block (a plain
  `apiTokenEnv`/anonymous install) is unaffected and stays preset-only.

## [2.5.0] - 2026-08-14

### Fixed
- **An unrequested published-state change is no longer silent (#171).**
  `status` stays strictly opt-in on updates — the connector never adds it to a
  PATCH — but a server-side gate can still flip it (an unmoderated-entity
  publish backstop, or a write landing as an unpublished forward revision).
  `drupal_entity_update`, `drupal_update_node`, and `drupal_update_media` now
  compare the written state against a pre-write read and, when the caller sent
  neither `status` nor an explicit moderation state, report a flip via a
  `_statusChanged` marker (`from`/`to` plus a verification note) instead of
  returning a clean success. The marker survives `returning: "minimal"`.
  Regression tests pin that relationships-only and field-only updates send
  neither `status` nor `moderation_state` across the entity, media, node, and
  bulk update tools.
- **Media tools route reference-shaped `fields` to relationships (#171).**
  `drupal_update_media` and `drupal_create_media` forwarded entity-reference
  values under `fields` as JSON:API attributes, which Drupal rejects with a 422
  ("relationship fields were provided as attributes"). Values in linkage shape
  (`{ data: { type, id } }`, an array of those, or `{ data: null }` to clear)
  are now sent as relationships, matching what `drupal_entity_update` accepts;
  composite attribute values (`{ value, format }` and friends) are untouched.
  The linkage-shape helpers live in `src/lib/canonical.js` for reuse.

## [2.4.1] - 2026-08-14

### Fixed
- **One unresolvable site no longer kills tool discovery (#187).** 2.4.0's
  discovery gate resolved every configured site eagerly, so a deliberately
  credential-less site — the inert break-glass tier keeps its Keychain item
  absent by design — threw `requireSecureAuth` during `tools/list` and took
  the whole tool surface down. Discovery now skips sites whose resolution
  throws; execution against such a site still surfaces its own descriptive
  error at call time, exactly as in 2.3.0.

## [2.4.0] - 2026-08-14

### Added

- **Source governance is now enforceable on every governed product path
  (#176).** A site with `requireGovernance: true` requires the Drupal
  source's governance contract to verify before any tool call runs against
  it: the connector probes `GET /drupal-mcp/readiness` as its own principal
  (mcp_sentinel ≥ 2.4.0), caches a passing verdict for 60 seconds, and
  re-proves it after that. A failed, stale, or unreachable verification
  denies tool discovery and execution with the source's own stable reason —
  it never falls back to a plain JSON:API or GraphQL path, on any backend or
  bridge. The new `drupal_governance_status` tool stays callable while
  governance is failing and reports which required condition failed, without
  credentials. Ungoverned sites are untouched.

### Changed

- The security middleware and tools/call dispatch moved from the entry point
  into `src/lib/dispatch.js` (side-effect-free, testable per backend); the
  entry point now only boots transports. Tool discovery accepts a per-request
  `list` hook so governance can gate what is discoverable.

## [2.3.0] - 2026-08-13

### Added

- **MCP 2026-07-28 transport support (#172).** HTTP and stdio now serve the
  current request-scoped protocol through the stable 2.0.0 server, Node, and
  client packages. Modern HTTP requests use a fresh server instance, expose
  `server/discover`, carry client metadata/capabilities in the request envelope,
  and do not create `Mcp-Session-Id` state.

### Changed

- **One `/mcp` URL now has explicit dual-era routing.** Auth and rate limiting
  run before a POST body is read once and bounded; the SDK classifier then sends
  that parsed body to exactly one arm. Current requests use the strict modern
  handler. 2025-era clients keep the existing sessionful handler by default and
  can be disabled with `MCP_LEGACY_TRANSPORT=reject`. stdio uses the same server
  factory and preserves both eras.
- **MCP SDK packages are migrated to stable v2.** Runtime dependencies are now
  `@modelcontextprotocol/server` and `@modelcontextprotocol/node` 2.0.0; the
  matching client package supplies integration evidence. Node.js 20+ remains
  the runtime floor.

### Security

- Unexpected request conversion, era classification, and handler failures no
  longer expose internal error messages. Before response headers they return a
  generic 500; after headers they terminate the response without a second write.
  Protocol/header/body disagreements continue to return the SDK's typed 400
  errors, and the outbound private-Drupal bridge remains pinned to its
  sessionful 2025-06-18 contract.

## [2.2.2] - 2026-08-12

### Security
- Bump `hono` to 4.13.1, `ip-address` to 10.5.0, and `fast-uri` to 3.1.5,
  closing eight npm advisories (GHSA-mwp4-54f8-5fhr, GHSA-4xrf-jv44-h6hh,
  GHSA-22jq-vg5j-6vgg, GHSA-7p8r-x3mc-p8w7, GHSA-8j4g-w8fx-2239,
  GHSA-f23p-vx2j-j53r, GHSA-79qm-7rj5-m7r9, GHSA-54fx-42gc-7vw4). Lockfile-only
  bumps within existing ranges; `npm audit` reports 0 vulnerabilities (#173).

### Changed

- **CI: the attribution check is now the shared workflow.**
  `.github/workflows/attribution.yml` becomes a thin caller pinned to
  `Wilkes-Liberty/shared-ci@v1`, and the vendored `.github/scripts/` copies are
  removed. One implementation for every repository makes copy drift structurally
  impossible instead of merely detectable.
- **CI: the changelog gate is required-by-default again.** The brief conversion
  to the org's opt-in model is reverted: this package's CHANGELOG ships as a
  published artifact, so an entry is the default and trivial PRs opt out with
  the `no-changelog` label. The conversion's hardening is kept — fixed-string
  match, checkout skipped on bypassed PRs, Dependabot exempt.

## [2.2.1] - 2026-08-02

### Fixed
- **The body text format is no longer hardcoded to `full_html`.** Node writes
  that used the `body` convenience parameter always sent `format: "full_html"`,
  so the connector could not write a body at all on a site whose text formats
  omit it — and on sites that do define it, content was silently written into
  the most permissive core format. Writes now resolve the format explicitly: a
  new per-call `format` argument, then the site config's `defaultTextFormat`,
  then `full_html` as the unchanged last-resort fallback. A text format is
  Drupal's HTML-filtering boundary, so it should be a decision rather than an
  assumption.
- **A body-only update no longer blanks an existing body summary.** The body
  descriptor set `summary: ""` whenever no summary was supplied, so updating
  just the body erased the summary as a side effect. The property is now sent
  only when the caller supplies it; passing `summary: ""` still clears it
  deliberately.

### Changed
- **`summary` documents what it actually targets.** The parameter writes the
  `summary` property of the core `text_with_summary` body field. Headless sites
  commonly use a dedicated summary/deck field for teasers and meta descriptions
  instead; on those, the value written here is stored but may never be rendered.
  Both node tools now say so, and point at `fields` for the dedicated field.

### Added
- **`@claude` GitHub Action (inline).** Maintainers can tag `@claude` on an
  issue or PR and Claude acts on the repo and opens a PR. Only
  owner/member/collaborator authors trigger it; bot actors are excluded; the
  job runs on `ubuntu-latest`, stops at opening a PR, and adds no AI
  attribution. Inert until the Claude GitHub App is installed and the
  `CLAUDE_CODE_OAUTH_TOKEN` org secret is made visible to this repo.
- **CI: No AI attribution gate.** Pull requests fail when commits, the
  PR title, or the PR body credit AI with authorship (shared Wilkes & Liberty
  drop-in). Covers server-side paths that local hooks cannot see.

### Changed
- **CI: the attribution gate reads its scripts from the base commit.** A
  pull request can no longer supply the code that decides whether it passes.

### Fixed
- **CI: the `@claude` workflow can fetch its OIDC token.** The action exchanges
  a GitHub OIDC token for its app credentials in every auth mode; without
  `id-token: write` the first activation run failed before reaching Claude.
- **CI: the attribution gate no longer fails on clean commits.** The stripper
  compared each commit message against a copy that had gained a trailing newline,
  so every commit looked modified and the run ended with `strip count > 0 but tip
  unchanged`.


## [2.2.0] - 2026-07-30

### Security
- **Default security preset is `production-strict` (#140).** Omitting `security`
  or passing `{}` no longer opens the site under the `development` preset.
  Local and integration work must set `"preset": "development"` (or another
  explicit preset) deliberately. Migration: add
  `"security": { "preset": "development" }` to any site config that relied on
  the old open default.
- **GraphQL tools fail closed (#142).** `drupal_graphql` and
  `drupal_graphql_introspect` require `security.allowGraphql` (true only on the
  `development` preset). Mutations still need `allowGraphqlMutations` as well.
  When GraphQL is opted in, results remain raw (no entity allowlist/redaction
  on that path); prefer JSON:API entity tools for policy-bound reads.
- **Dependency advisories cleared (#128).** Bump
  `@modelcontextprotocol/sdk` to `^1.30.0` and pin overrides for
  `@hono/node-server` `^2.0.5` and `postcss` `^8.5.18` so `npm audit` reports
  zero vulnerabilities.

### Documentation
- README, security guide, threat model, architecture, tools reference, and
  SECURITY.md updated for the secure default, GraphQL gate, and residual-risk
  table.

## [2.1.1] - 2026-07-31

### Documentation
- **npm package page / README.** Security model table lists all six presets and
  the 2.1 connector-side gates (entity policy on specialized tools, publish/draft
  defaults, upload roots, fail-closed HTTPS). Quick start leads with `npm install`
  for package consumers; clone path remains for development.
- Normalize `package.json` `repository.url` to the form npm expects
  (`git+https://…`).

## [2.1.0] - 2026-07-31

### Security
- **Specialized tools honor entity allowlists/denylists (#138).**
  `drupal_*_node`, media, and taxonomy tools now call the same
  `assertReadAllowed` / `assertWriteAllowed` / `assertDeleteAllowed` gates as
  `drupal_entity_*`, so a denied type (e.g. `media`) cannot be reached by
  switching tool names.
- **Upload path allowlist and path segment hardening (#137).** File uploads
  must resolve under `MCP_UPLOAD_ROOT` (or the connector cwd by default);
  entity/bundle/field path segments are machine-name validated and encoded;
  Content-Disposition filenames are sanitized. Sensitive paths (`.env*`,
  `.ssh`, connector `config.json`) are refused even under an allowed root.
- **Media no longer publishes by default (#139).** `drupal_create_media` and
  upload-and-create default to `status: false` and honor `assertPublishAllowed`.
  `moderation_state: published` and `drupal_set_moderation_state` to published
  are treated as publish-bearing.
- **HTTPS fails closed without auth when non-loopback (#141).** Binding beyond
  loopback requires `MCP_AUTH_TOKEN` unless `MCP_ALLOW_UNAUTHENTICATED=1`.
  Non-loopback HTTPS defaults to 120 req/min rate limiting when
  `MCP_RATE_LIMIT` is unset.
- **Link-checker does not follow redirects (#143).** Live checks use
  `redirect: "manual"` to avoid SSRF via 302 to private/metadata targets.
- **auditor / production-strict apply SENSITIVE_DENY** (partial #140). Secrets,
  governance, and account entity types stay denied on those presets. Default
  when `security` is omitted remains `development` (tracked in #140).

### Fixed
- **Published moderated updates default to a draft forward revision (#131).**
  `drupal_update_node`, `drupal_bulk_update`, and `drupal_entity_update` now
  sniff the target entity: when it is published under content_moderation and
  the caller omitted `moderation_state` / `moderationState`, the write is sent
  as `moderation_state: draft` instead of omitting the field. That keeps bulk
  relationship-wiring and field edits as reviewable forward revisions rather
  than live default-revision mutations if a server-side publish gate
  mis-classifies the write. Callers that want a same-state save must pass an
  explicit moderation state.

### Added
- **Provider-agnostic agent instructions.** Root `AGENTS.md` is the only
  committed agent rule file (any coding agent). No vendor-specific
  `.grok/` / `CLAUDE.md` / parallel rule trees. Generated slash stubs under
  `.claude/commands/` remain client ergonomics for MCP operators, not project
  development rules.

### Documentation
- Security, hardening, deployment, tools-reference, threat-model, and
  architecture docs updated for the 2.1 controls (fail-closed HTTPS, upload
  roots, publish/draft defaults, GraphQL policy caveat).

## [2.0.0] - 2026-07-29

### Fixed
- **Re-pushing a release tag no longer fails the publish job.** The workflow
  now skips publishing a version already on the registry. Moving or recreating
  a tag is a normal recovery operation, and npm's E403 "cannot publish over the
  previously published version" reads as a broken release when the registry is
  in exactly the state you wanted.

### Changed
- **BREAKING: `drupal_drush_sql_query` no longer runs ungoverned SQL, and is off
  by default.** It called `drush sql:query`, which executes below Drupal's
  entity API — so a site's `mcp_sentinel` policy profile, its denied entity
  types, its redacted fields and its audit log had no effect on anything this
  tool read. A statement could return exactly the data the same site refused
  over JSON:API, and nothing recorded that it had. That is not fixable on the
  Drupal side: Drush caps `sql:query`'s bootstrap below the level at which
  module command files are discovered, so no module hook can run on its path.
  Nor is it fixable here — this process holds the SSH key, so a client-side
  check is a promise made by the thing being constrained.

  The tool now calls `drush mcp-sentinel:sql-query` (mcp_sentinel ≥ 1.14),
  where Drupal is fully bootstrapped and the policy profile decides. Two
  independent opt-ins are required, both off by default: `drushSsh.rawSql:
  "governed"` on the site here, and `allow_raw_sql` on the policy profile
  there. There is no ungoverned mode — keeping one behind a flag would have
  left the bypass a config key away and still invisible when used.

  **To migrate:** set both flags, add `mcp-sentinel:sql-query` to
  `allowedCommands` if the site pins that list, and expect a narrower tool —
  the server accepts a single `SELECT` over entity tables only (no `SHOW` /
  `DESCRIBE` / `EXPLAIN`, no expressions, no `SELECT *` on a table carrying a
  redacted column). Schema introspection moves to the site-context and
  entity-schema tools. Sites that do not run mcp_sentinel lose this tool; raw
  database access belongs to the operator's own shell, not to an agent.

### Fixed
- **Docs: redirect entities are publishable.** The `redirects.js` header claimed
  redirect entities have no enabled/disabled flag. That has been stale since the
  redirect module's dev-1.x made the entity publishable (`enabled` is the published
  key). Corrected the doc and added a verify-after-create caveat for sites on older
  `mcp_sentinel` releases (≤ 1.9), where agent-created redirects can arrive silently
  disabled until the publish gate exempts redirects.

## [1.8.1] - 2026-07-23

### Security
- Resolved npm audit high/low advisories via a compatible lockfile bump:
  `brace-expansion` DoS (GHSA-3jxr-9vmj-r5cp), `fast-uri` host confusion
  (GHSA-v2hh-gcrm-f6hx, GHSA-4c8g-83qw-93j6), and `body-parser` DoS
  (GHSA-v422-hmwv-36x6). Two residual moderate `@hono/node-server` advisories
  (Windows-only path traversal, GHSA-frvp-7c67-39w9) are tracked in #128, blocked
  on an `@modelcontextprotocol/sdk` release accepting hono 2.x.

## [1.8.0] - 2026-07-23

### Added
- **`returning: "minimal"` on write tools (#113).** `drupal_entity_create/update` and
  `drupal_create_node/update_node` returned the complete re-read entity on every write —
  several thousand tokens for a node with a body (included twice, `value` + `processed`),
  most of it unrelated to the change, which made bulk content work exhaust an agent's
  context window. A new `returning` parameter (`"full"` default, preserving today's
  contract; `"minimal"` opt-in) returns just identity + state (id, type, bundle, title,
  status, changed, url), recommended for bulk writes. (`drupal_bulk_create/update` already
  return only per-item id + status.)
- **`security.allowPublish` policy knob (#114).** A local, fail-fast publish gate,
  symmetric with `allowDestructive`: defaults `false` in every preset except
  `development`, and an operator opts in per site. `assertPublishAllowed` rejects a
  write carrying `status: true` before the round-trip when publishing is not permitted.
  `drupal_mcp_whoami` now **derives** `capabilities.publish` from it (`allowPublish &&
  write`) instead of returning a hardcoded `false`. The remote Drupal's permissions
  (and any server-side governance) remain the real authority — this is defence in depth.
- **Launcher: auditor secret sourcing.** `bin/drupal-mcp-launch.sh` now optionally
  sources the read-only **config-auditor** Keychain secrets (`drupal-mcp-auditor-secret`
  → `MCP_AGENT_AUDITOR_SECRET`, `drupal-mcp-auditor-secret-stg` →
  `MCP_AGENT_AUDITOR_SECRET_STG`) for the `prod-audit` and `staging-audit` connector
  sites. Both exports are guarded — silent no-ops until the auditor consumers are
  provisioned — matching the existing per-environment secret-sourcing pattern.
- **Launcher: content-auditor and break-glass admin secret sourcing.**
  `bin/drupal-mcp-launch.sh` now also sources the read-only **content-auditor**
  secrets (`drupal-mcp-content-auditor-secret` → `MCP_AGENT_CONTENT_AUDITOR_SECRET`,
  `drupal-mcp-content-auditor-secret-stg` → `MCP_AGENT_CONTENT_AUDITOR_SECRET_STG`) and
  the on-demand **break-glass admin** secret (`drupal-mcp-admin-secret` →
  `MCP_AGENT_ADMIN_SECRET`). All are guarded no-ops until the matching Keychain items
  exist; the admin item is deliberately absent by default so the `prod-admin` site stays
  inert until you opt in for a session and remove it afterward.

### Changed
- **`drupal-content-audit` prompt is now content-type-agnostic (#122).** The prompt
  hardcoded `article` for its SEO and accessibility steps, so on a site without that
  type — or one whose model was consolidated — those steps scanned zero nodes and the
  audit reported no findings, indistinguishable from a genuinely clean scan. It now
  derives the types to audit from `drupal_report_content_summary`'s `byContentType`
  inventory, iterates the per-type checks across every type that has nodes, records
  zero-node types as empty rather than clean, prefers `drupal_report_seo_meta_coverage`
  (which reads the site's actual meta field) for the SEO step, and states which types
  were scanned so an empty or unexpected model can't be mistaken for a passing audit.

### Fixed
- **`drupal_describe_fields` entity-type parameter name mismatch (#116).** The tool took
  the entity type as `type` while its siblings (`get_entity_schema`, `entity_create`,
  `entity_update`, `resolve_reference`) take `entityType`; passing the sibling name
  slipped through as `undefined` and surfaced a misleading "Entity type 'undefined' is
  not in the allowedEntityTypes list" access error. It now accepts `entityType` as an
  alias for `type`, and errors clearly (naming both accepted parameters) when neither is
  given instead of reporting a phantom access-control failure.
- **Backend resolution misdiagnosed auth failures as unreachable (#119).** The probe
  swallowed every error and reported "none of the configured api backends are usable —
  check the api setting and that the endpoint is reachable," sending operators to chase
  network/DNS when the real problem was an expired/invalid OAuth token. Resolution now
  captures each protocol's underlying error, classifies auth failures (401,
  invalid_client/grant, unauthorized) distinctly, includes the underlying detail in
  every message, and on an auth failure clears the cached token so the next call
  re-attempts the client-credentials grant instead of latching "unusable."
- **`drupal_create_node` / `drupal_update_node` couldn't set entity-reference fields (#115).**
  Everything in `fields` was sent as JSON:API attributes, so any create/update that set a
  reference field (taxonomy, related content, media) failed with a 422 — the node tools
  could only produce untagged, unclassified content. Both tools now take a `relationships`
  parameter (JSON:API shape, same as `drupal_entity_create`) that is passed through to the
  backend, and `fields`/`relationships` are documented so reference fields land in the right
  place.
- **Publish state silently dropped on writes (#111).** A write carrying `status: true`
  at a tier that cannot publish was silently discarded (200, entity unchanged, no
  diagnostic). Two causes, both fixed: the new `assertPublishAllowed` gate now rejects
  such a write up front with a clear error, and the JSON:API moderated-status retry no
  longer matches a generic `field (status)` **permission** denial — that is a real
  refusal and now surfaces, instead of being retried away as a moderation quirk. Only
  the unambiguous "published field of moderated entities" error still triggers the
  status-drop retry.
- **`dryRun` echoed input instead of validating (#112).** `dryRun` returned the request
  parameters without applying tier policy, so it previewed writes that could not happen.
  It now runs the same write **and publish** checks as the real call, so a dry run fails
  exactly where the write would.
- **`whoami` hardcoded `capabilities.publish: false` (#114).** A site-specific claim in
  a site-agnostic tool, neither derived nor enforced. Now derived from `allowPublish`
  (see Added).
- **Bulk writes bypassed the publish gate.** `drupal_bulk_create`/`drupal_bulk_update` now
  apply `assertPublishAllowed` per item (a publish-bearing item fails on its own, without
  aborting the batch), so the new `allowPublish` policy can't be sidestepped in bulk.
- **SEO audit: false "0 missing meta descriptions" on Metatag sites (#120).**
  `drupal_report_seo_audit` counted the JSON:API `metatag` field as a present
  description, but that field is an unresolved placeholder over JSON:API, so every
  node looked covered and the audit reported zero gaps while pages shipped without a
  description. The meta check now resolves the **rendered** description from GraphQL
  Compose's normalized `metatag` field (`route(path:)`, no introspection required —
  reflecting defaults *and* per-node overrides), falls back to a plain
  `field_meta_description`/`metaDescription` field on non-Metatag sites, and when
  neither is readable reports the check as `unavailable` rather than a false zero. The
  result now carries a `metaSource` of `graphql` | `jsonapi` | `unavailable`.
- **Docs: stale counts corrected.** The getting-started first-run banner and the
  architecture/whitepaper figures still read `v1.3.0 / 93 tools / 21 modules / 4 prompts`;
  updated to the current build — **119 tools across 26 modules, 3 resources, 124 prompts**
  — so onboarding output matches what a new user actually sees.

### Changed
- **Docs: per-client cross-link.** `getting-started.md` §6 now points to `mcp-clients.md`
  for copy-paste config per client (Claude Code/Desktop, Grok Build, OpenAI Codex, Cursor).

## [1.7.0] - 2026-07-01

### Added
- **A slash command for every tool.** All 119 `drupal_*` tools are now exposed as
  `drupal-<tool>` MCP prompts (e.g. `drupal-create-node`), generated dynamically from
  the tool definitions at startup and merged with the 5 existing workflow prompts.
  Being protocol-native prompts, they surface as slash commands in **any** MCP client
  (Claude, Gemini, Codex, …); each takes the tool's parameters as arguments and drives
  a single governed call to that tool, with destructive tools flagged to confirm first.
- **Claude Code command files** — `npm run generate:commands` writes one
  `.claude/commands/drupal-<tool>.md` per tool, giving the literal `/drupal-<tool>`
  form in Claude Code. Each file is scoped via `allowed-tools` to only its own
  `mcp__drupal__<tool>`. The committed files are kept in sync by a staleness test.
- New `src/tools/index.js` — single source of truth aggregating every tool
  definition/handler, shared by the server, the per-tool prompts, and the command
  generator so the three can never drift. Operation classification (write/destructive)
  extracted to `src/lib/operations.js` and reused for the confirm-first warnings.

## [1.6.0] - 2026-06-29

### Added
- **Audit command suite — 22 new read-only audit tools across four groups**, expanding
  the connector from content reporting into link/404 integrity and configuration
  posture. All follow the existing `drupal_report_*` / `drupal_audit_*` convention
  (auto-classified read-only), degrade with a `gatedReport`/`gated` payload when a
  required source is absent, and flag `approximate`/`truncated` when sampling-bounded.
  - **Links & 404 integrity** (`reports-links.js`): `drupal_report_404_log`,
    `drupal_report_redirect_health`, `drupal_report_broken_links`,
    `drupal_report_alias_coverage`, `drupal_report_menu_integrity`,
    `drupal_report_broken_embeds`.
  - **Config & site-health** (`reports-config.js`): `drupal_report_config_drift`,
    `drupal_audit_config_best_practices`, `drupal_report_module_audit`,
    `drupal_report_permission_audit`, `drupal_report_status_report`,
    `drupal_report_text_format_audit`, `drupal_report_cache_config`.
  - **Content quality & governance** (`reports-content.js`):
    `drupal_report_duplicate_content`, `drupal_report_workflow_bottlenecks`,
    `drupal_report_translation_coverage`, `drupal_report_scheduled_content`,
    `drupal_report_readability`, `drupal_report_orphan_pages`,
    `drupal_report_pii_exposure`, `drupal_report_seo_meta_coverage`.
  - **Composite** (`audit-composite.js`): `drupal_audit_site_health` — a scored
    dashboard that runs a configurable battery of the above and rolls them into one
    letter grade, with each section degrading independently.
- **`drupal-full-audit` MCP prompt** — walks a client through running the composite
  audit and turning the dashboard into a prioritized action plan.
- **Opt-in live link checking.** `drupal_report_broken_links` performs no network
  egress by default; with `checkLive: true` it verifies links via a bounded,
  SSRF-guarded checker (`src/lib/link-checker.js`) that refuses
  loopback/private/link-local/metadata addresses, requires a host allowlist for
  external hosts, and caps concurrency, timeout, and link count. Configurable per site
  via an optional `audit` block (`linkCheckAllowedHosts`, `linkCheckConcurrency`,
  `linkCheckTimeoutMs`, `linkCheckMaxLinks`).
- **Self-sufficient privileged audits.** Log/config/module/permission/requirements
  audits read their data through the connector's own **drush bridge** (`watchdog:show`,
  `config:status`/`config:get`, `pm:list`/`pm:security`, `role:list`,
  `core:requirements`, and a read-only `sql:query` to enumerate `filter.format.*`), so
  they work against stock Drupal with **no companion module required**. The
  config-inspection audits additionally prefer the existing governed config server-tool
  when a site has `serverTools` configured. Each returns a `gated`/`unavailable` payload
  (never throws) when no source is configured.

### Changed
- `sshDrush` and `parseDrush` are now exported from `src/tools/drush.js`, and a
  `toolResultData` helper is exported from `src/lib/server-tools.js`, so the audit tool
  groups can reuse the hardened drush bridge and the existing governed config transport.

### Security
- The drush bridge no longer logs secret-bearing flag values (`--password`/`--token`/
  `--secret`/`--api-key`) in clear text — they are redacted to `***` in the operational
  stderr log line (`redactSecretArgs`). Clears a `js/clear-text-logging` finding.

## [1.5.1] - 2026-06-29

### Fixed
- **Node URL aliases set via the connector now actually persist.** Setting an
  alias with `drupal_update_node` (`fields.path = { alias, pathauto: 0 }`) returned
  success but silently reverted, causing nav 404s. Root cause: JSON:API deserialized the
  `path` field without the existing alias's **`pid`**, so Drupal's `PathItem::postSave`
  *created a duplicate* `path_alias` (the older one stayed canonical) instead of updating
  in place. The connector now reads the current alias's `pid` (new
  `backend.getPathInfo`) and round-trips it, so the alias is **updated in place** — one
  canonical alias, no duplicate. Verified end-to-end over JSON:API on Drupal 11.
- **Path-less updates no longer create duplicate aliases.** The 1.5.0 "preserve" path
  re-pinned the current alias *without* its `pid`, hitting the same duplicate bug; it now
  round-trips the `pid` too.
- **Honest write responses.** `drupal_create_node` / `drupal_update_node` now **re-read**
  the node after writing and return the *persisted* `url`, instead of echoing the
  requested value (which masked the revert).

### Added
- **Automatic rename redirect.** When an explicit alias change replaces a different
  existing alias, the connector creates a 301 redirect from the old path to the node
  (`entity:node/<id>`, alias-independent), so the previous URL keeps resolving. Idempotent
  — skipped when a redirect for that source already exists or the alias is unchanged.
- **`backend.getPathInfo(ref)`** on the backend interface — exposes the raw `path` field
  (`alias` / `pid` / `langcode`) and internal id; default returns nulls (read-only/
  path-less backends are unaffected). `buildRedirectAttributes()` is now exported from the
  redirects module for reuse.

### Notes
- Connector-created nodes still rely on Pathauto to generate their alias when no explicit
  `path` is given. A **separate, server-side** Pathauto pattern misconfiguration (some
  `pathauto.pattern.*` had `bundles` stored as a sequential array instead of the
  associative map the `entity_bundle` condition requires) prevented alias generation for
  affected bundles (e.g. `industry`, `platform`); that fix lives in the Drupal site
  (webcms), not in the connector.

## [1.5.0] - 2026-06-29

### Added
- **`drupal_update_paragraph`** — update an existing Paragraph entity's field values
  in place (partial JSON:API PATCH) by bundle + UUID, so component / key-capability
  paragraphs can be maintained end-to-end without re-embedding.
- **`drupal_update_menu_link`** — update a menu link by UUID (rename, re-weight,
  re-target, re-parent, enable/disable). `enabled` is preserved across edits unless
  passed explicitly.
- **`drupal_create_menu_link`** now accepts **`parent`** (nest under a parent link
  plugin id) and **`enabled`** on create, and creates links **enabled by default** so
  they render immediately — closing the "menu links created disabled / no parent on
  create" gap.

### Fixed
- **Menu links no longer silently regress to disabled.** Every menu-link write now
  asserts `enabled` explicitly (default true on create; the current value re-pinned on
  update), so an unrelated edit can't drop a live link to disabled through the JSON:API
  write path.
- **Node updates preserve the existing URL alias.** When `drupal_update_node` is called
  without a `path`, the connector reads the current alias and re-pins it
  (`{ alias, pathauto: 0 }`) so a save can't let Pathauto revert the alias to a stale
  value. Pass `fields.path` to set the alias explicitly.
- **Intermittent `drupal_create_menu_link` 422 "path '/…' is inaccessible".** This is a
  transient path-validator/access-cache race in Drupal's `LinkAccessConstraint`; menu-link
  create/update now retries once after a short delay when it hits that specific error.
  Prefer an `entity:node/<id>` target over `internal:/<alias>` to avoid the alias
  resolution step entirely.

## [1.4.0] - 2026-06-29

### Added
- **Redirect tools** (`drupal_create_redirect`, `drupal_update_redirect`) for the
  contrib Redirect module. `drupal_create_redirect` produces a redirect that serves
  its 301 (or chosen code) immediately: the source path's leading slash is stripped
  to the module's stored, slash-less form (the classic "redirect saved but never
  fires" cause), the destination is normalized to a Drupal link-field URI (a bare
  path is wrapped as `internal:`, while `entity:node/ID` and absolute URLs pass
  through), and `status_code` defaults to 301 with 302 (and 303/307/308) accepted.
  `drupal_update_redirect` repoints an existing redirect's source/target or changes
  its status code via a partial update — the path to activate/fix a redirect that
  isn't firing. Both are governed by the per-site security policy (redirect writes /
  `administer redirects`). Resolves the gap where connector-created redirects were
  inactive and could not be enabled.

## [1.3.2] - 2026-06-27

### Fixed
- `drupal_config_set` now forwards the configuration map under the `data` key the
  server-side tool requires, instead of `value`. The governed tool
  (`tool_api.mcp_sentinel_config_set`) declares its inputs as `name` plus `data` (a
  map of top-level keys to new values, applied as a partial update). Previously the
  connector sent `{ name, value }`, so every `config_set` was rejected with
  `-32602 Invalid parameters … Missing required properties: \`data\``. The public
  tool surface is unchanged — callers still pass `value` (a map); it is translated to
  `data` at the call site. `config_get` / `config_list` were unaffected.

## [1.3.1] - 2026-06-27

### Fixed
- The server-tool bridge client now performs the MCP Streamable-HTTP session handshake
  before calling governed config tools. It POSTs `initialize`, reads the `Mcp-Session-Id`
  response header, sends `notifications/initialized`, then issues `tools/call` carrying that
  session id — caching the session per site and re-initialising transparently on server-side
  expiry. Previously it POSTed a bare `tools/call` with no session, which Drupal's
  session-mandatory `mcp_server` rejected with `-32600` ("A valid session id is REQUIRED for
  non-initialize requests"), so `drupal_config_get` / `_list` / `_set` always failed. Responses
  are now parsed for both `application/json` and `text/event-stream` (SSE) transports, and the
  request advertises `MCP-Protocol-Version: 2025-06-18`. The existing 401 → token-refresh retry
  is preserved and layered with a single session re-init/replay.

## [1.3.0] - 2026-06-27

### Fixed
- `drupal_mcp_whoami` no longer over-reports configuration capabilities. Capabilities are
  now the intersection of the connector security preset **and** the token's effective OAuth
  scopes: `configRead` / `configWrite` require the dedicated `mcp_config` scope (config-editor
  / Developer tier), and `write` / `delete` require `mcp_write`. Previously a content-tier
  token (`mcp_read` / `mcp_write`) was reported with `configRead: true` even though the server
  denies every `config_*` tool without `mcp_config`. When a site declares no OAuth scopes,
  behaviour is unchanged (preset-only).

### Changed
- The config tools (`config_get` / `config_list` / `config_set`) now check for the
  `mcp_config` scope up front (when OAuth scopes are configured) and fail fast with a clear
  message instead of dispatching a call the governed server will deny — keeping connector
  behaviour consistent with `drupal_mcp_whoami`. Aligns with mcp_sentinel isolating the config
  tools under the dedicated `mcp_config` scope.

## [1.2.0] - 2026-06-27

### Changed
- Widened the content/developer security presets so the connector supports full content
  building and management. `content-editor` and `write-plane` now allow `paragraph`,
  `block_content`, `menu_link_content`, `redirect`, `path_alias`, and `file` in addition
  to `node`/`taxonomy_term`/`media`. `config-editor` (developer tier) additionally allows
  the site-building config entities (`node_type`, `paragraphs_type`, `block_content_type`,
  `media_type`, `field_config`, `field_storage_config`, `entity_form_display`,
  `entity_view_display`, `taxonomy_vocabulary`) for read/introspection — content-model
  changes go through the governed config bridge / `drush config:import`, not JSON:API
  entity create.
- Corrected the server-tool bridge tool names: `mcp_server_tool_bridge` exposes Tool-API
  tools as `tool_api.<id>`, so the governed config tools are
  `tool_api.mcp_sentinel_config_get` / `_list` / `_set` (previously documented as bare
  `config_get` / `_list` / `_set`, which never resolved). Updated `SERVER_TOOLS` and
  `docs/integration-contract.md` accordingly. These tools must be registered as enabled
  `mcp_tool_config` entities on the Drupal site; they are not exposed by default.

### Security
- Deny-hardened the content/developer presets: `oauth2_token`, `key`, `consumer`,
  `encryption_profile`, `mcp_tool_config`, and `mcp_policy_profile` are now in
  `deniedEntityTypes` alongside `user`, so secrets, the agent's own governance config,
  and account data stay blocked even if an allowlist is later widened. PII-bearing
  `webform_submission` and `profile` are intentionally left off the allowlists.

## [1.1.1] - 2026-06-26

### Fixed
- Docs: corrected stale tool/module counts (89→93, 20→21) and the example startup
  banner version (v1.0.0→v1.1.0) in `architecture.md`, `getting-started.md`,
  `whitepaper.md`, and `tools-reference.md` after the 1.1.0 release.

## [1.1.0] - 2026-06-26

### Security
- Bump transitive `hono` 4.12.23 → 4.12.27 (via `@modelcontextprotocol/sdk`), clearing
  5 advisories (1 high, 4 moderate): GHSA-88fw-hqm2-52qc (CORS wildcard-with-credentials),
  GHSA-wwfh-h76j-fc44 (serve-static path traversal), GHSA-j6c9-x7qj-28xf, GHSA-rv63-4mwf-qqc2,
  GHSA-wgpf-jwqj-8h8p. Lockfile-only; the SDK's `^4.11.4` range already permits the fix.
  `npm audit` clean.

### Added
- Environment-keyed governance tiers. The `config/config.example.json` template now
  models four least-privilege tiers — `prod`/`staging` (content), `dev` (developer),
  `dev-admin` (admin/break-glass) — each pinned by OAuth scopes and a security preset.
- New `config-editor` security preset (Developer tier): content-editor capabilities plus
  governed config read/write. All presets gained `allowConfigRead` / `allowConfigWrite`
  caps (mirroring the server-side governance profile), with `assertConfigReadAllowed` /
  `assertConfigWriteAllowed` gates. Caps are surfaced by `drupal_security_info`.
- Governed configuration tools: `drupal_config_get`, `drupal_config_list`,
  `drupal_config_set`. These call Drupal's authoritative server-side MCP config tools via a
  new JSON-RPC bridge (`src/lib/server-tools.js`, per-site `serverTools.url`) — not drush —
  and are gated by the new config caps as a defence-in-depth second layer.
- `drupal_mcp_whoami` — reports the agent's effective tier, preset, OAuth scopes, and
  capabilities (read/write/delete/config/publish) for a site, so permitted actions are
  visible up front. Publishing is always reported as server-gated.
- Per-site `drushSsh.allowedCommands` allowlist. When set, only those Drush subcommands
  may run on that site; the example `dev` site is pinned to `config:export` /
  `config:status`, and prod/staging carry no `drushSsh` block at all.
- CI: Slack release notification (`.github/workflows/release-notify.yml`) — posts to the
  maintainers' release channel on release tags; no-ops without the `SLACK_WEBHOOK_RELEASES` secret.
- `bin/drupal-mcp-launch.sh` — launcher script for starting the connector
  (secret-manager-friendly local launch).

### Removed
- `.playwright-mcp/` page snapshots — throwaway browser-automation captures
  that were committed by mistake; the directory is now gitignored.

### Changed
- CI: the CHANGELOG check now exempts Dependabot PRs automatically (author
  `dependabot[bot]`), so dependency bumps no longer need a changelog entry or the
  `no-changelog` label.
- CI: made the Dependabot auto-merge workflow self-contained instead of calling
  the private `Wilkes-Liberty/.github` reusable workflow. A public repo cannot use
  a private reusable workflow, so the previous version startup-failed and
  Dependabot PRs never auto-merged. Removed the dead `changelog-autoupdate.yml`
  (also a private-reusable caller that needs an org GitHub App).

### Fixed
- JSON:API filter values are now DB-portable, fixing report-tool 500s on
  PostgreSQL-backed sites. Boolean filters (e.g. `status`) serialized as
  `'true'`/`'false'` were rejected by Postgres' `smallint` columns ("invalid
  input syntax for type smallint"); they are now `1`/`0`.
  `drupal_report_stale_content` filtered the integer `changed` timestamp with an
  ISO-8601 string (same class of error); it now uses epoch seconds. MySQL coerced
  both, which masked the bug. (#71)
- `drupal_report_user_activity` now surfaces a top-level `approximate` flag when
  any of its account counts hit the backend's safety ceiling — matching
  `drupal_report_content_summary` and `drupal_report_taxonomy_usage`. Previously a
  capped count (e.g. 1000 users) was presented as exact. (#75)
- JSON:API `countEntities` now returns the **exact** total by paginating through
  `links.next`, instead of trusting `meta.count` — which Drupal core JSON:API does
  not provide. Previously every report count collapsed to the requested page size
  (e.g. `1` per non-empty content type), reported as exact. Counts beyond a safety
  ceiling (1000 records) are returned and flagged `approximate`. Fixes the
  undercount in `drupal_report_content_summary`, `drupal_report_taxonomy_usage`,
  and `drupal_report_user_activity`. (#73)

## [1.0.0] - 2026-06-15

First stable release. The tool surface, security model, and configuration
schema are now considered stable and will follow semantic versioning.

### Added
- Stable **1.0** milestone: 89 tools across 20 modules with full read +
  governed-write coverage (node/entity CRUD, revisions, moderation, scheduler,
  fields, references, bulk operations, translations, paragraphs, structure,
  search, and reports), `dryRun` preview on every write tool, the JSON:API and
  GraphQL backends, the `write-plane` security preset, and multi-client launch
  support (Claude Code, Claude Desktop, Grok Build).

### Changed
- No functional changes since 0.10.0 — this release promotes the 0.10.x feature
  set to a stable 1.0 line.

## [0.10.0] - 2026-06-15

### Added
- **`dryRun` option** on the node + generic-entity write tools (`drupal_create_node`,
  `drupal_update_node`, `drupal_delete_node`, `drupal_entity_create`,
  `drupal_entity_update`, `drupal_entity_delete`) (#42). When `true`, the tool runs
  the security checks and builds the final payload, then returns a preview
  (`{ dryRun: true, operation, entityType, bundle, id?, attributes }`) **without
  writing** — no backend call is made. Lets an agent confirm intent safely.
- **23 new tools across 11 modules** (66 → 89 tools), toward 1.0 feature coverage:
  - **Revisions** (#37): `drupal_list_revisions`, `drupal_get_revision`, `drupal_revert_revision` (governed revert; JSON:API addresses revisions by id / latest-version / working-copy — full history enumeration needs the Drush bridge).
  - **Moderation** (#38): `drupal_set_moderation_state`, `drupal_content_by_moderation_state`, `drupal_list_moderation_states` (content_moderation).
  - **Scheduler** (#39): `drupal_schedule_publish` (publish_on / unpublish_on).
  - **Fields** (#40): `drupal_describe_fields` (bundle field schema; best-effort, Drush-enhanced).
  - **References** (#41): `drupal_resolve_reference` (name/title → UUID).
  - **Bulk** (#43): `drupal_bulk_create`, `drupal_bulk_update` (per-item partial-failure reporting).
  - **Translations** (#45): `drupal_list_translations`, `drupal_create_translation`.
  - **Paragraphs** (#44): `drupal_create_paragraph`, `drupal_get_paragraph`.
  - **Structure** (#46): `drupal_list_menu_links`, `drupal_create_menu_link`, `drupal_list_blocks`, `drupal_create_block`.
  - **Search** (#47): `drupal_search` (best-effort title match; Search API/Solr-ready).
  - **Reports (extra)** (#48): `drupal_report_orphaned_references`, `drupal_report_unpublished`, `drupal_report_missing_field`.
  - All reads are policy-redacted; all writes assert the security policy. New write verbs (`bulk_`/`revert_`/`schedule_`/`set_`) added to the middleware write-gating prefixes.

## [0.9.1] - 2026-06-15

### Security
- Validate and URL-encode JSON:API path segments. The entity `id` is now checked
  with `validateUuid` and `entityType`/`bundle` with `validateMachineName` (both
  previously unused), and every segment is `encodeURIComponent`'d. This closes a
  path-traversal vector where a crafted `id` (e.g. `../../user/user/<uuid>`) could
  reach a different resource type and bypass the connector's entity-type/PII
  policy. (Drupal core permissions were always still enforced.)

### Added
- A [Threat Model](docs/threat-model.md) documenting trust boundaries, threats &
  mitigations, residual risks (drush SQL bridge; why filter-field names are not
  machine-name-validated), and the 1.0 security-pass results (`npm audit` clean,
  adversarial review).

## [0.9.0] - 2026-06-15

### Added
- Docs: an [MCP client setup guide](docs/mcp-clients.md) with copy-paste config
  **and per-platform management commands** for Claude (Code `claude mcp …` /
  Desktop), Grok (Build `grok mcp …` + API Remote MCP Tools), and OpenAI (Codex
  `codex mcp …` + ChatGPT/Responses API), plus generic stdio and remote-HTTP
  patterns and the local-vs-remote reachability/secret tradeoffs.
- Test coverage for the Streamable-HTTP transport's request routing (bearer-auth
  gate, session open/reuse, `/health`, 404) via an extracted, unit-tested
  `http-handler` module.
- Regression tests confirming **non-content-moderation Drupal sites are
  unaffected** by the moderation fallback: a plain create sends `status` and
  succeeds on the first request with no retry (the fallback only engages on the
  specific moderated-entity 403).
- Optional built-in **rate limiting** for the HTTPS transport: set
  `MCP_RATE_LIMIT` (per-IP requests per window) and `MCP_RATE_WINDOW_SEC`
  (default 60). Over-limit `/mcp` requests get `429` + `Retry-After`; the check
  runs before auth (throttling brute force) and never limits `/health`. Off by
  default. (#4)
- Reference deployment for the HTTPS transport: a `Dockerfile` (+ `.dockerignore`),
  systemd unit, launchd plist + launcher, a Caddy reverse-proxy example, and a
  [Deployment guide](docs/deployment.md) with a pre-exposure checklist.
- [Versioning & Stability policy](docs/versioning.md) defining the stable public
  surface (tool names/inputs, resource/prompt URIs, config + env vars, transports,
  presets), the deprecation process, MCP-protocol negotiation behavior, and Node
  support — the contract that 1.0 will lock.

### Changed
- Refactor: the HTTP transport's request handler is extracted from `index.js`
  into `src/lib/http-handler.js` (no behavior change), making the routing/auth
  path unit-testable and ready for additional middleware (e.g. rate limiting).

## [0.8.0] - 2026-06-15

### Added
- Docs: an OAuth2 `client_credentials` deployment guide
  (`docs/oauth-client-credentials.md`) covering scope→role mapping, JSON:API
  write enablement, config persistence across deploys, and secret handling, plus
  a reusable `examples/launch-with-secret.sh` secret-manager launcher. Linked
  from the README and getting-started.
- `drupal_create_node` and `drupal_update_node` accept a `moderationState`
  argument (e.g. `"draft"`/`"published"`) for content types under a
  content_moderation workflow. When set, `moderation_state` is sent and `status`
  is omitted (moderated entities own their published state).
- CI: a `Changelog` workflow blocks any pull request that doesn't update
  `CHANGELOG.md`. Trivial PRs that genuinely need no entry can carry the
  `no-changelog` label to bypass the check.
- CI: a `dependabot.yml` enabling weekly version updates for npm (dev
  dependencies grouped) and GitHub Actions.
- CI: a `changelog-autoupdate` workflow (org reusable) that writes a CHANGELOG
  entry on Dependabot PRs and pushes it via a GitHub App token, so the required
  `CHANGELOG updated` check passes without manual edits. No-ops until the
  `CHANGELOG_APP_*` Dependabot secrets are configured.
- CI: Dependabot patch/minor PRs now auto-merge once checks pass (majors still
  reviewed), via the org reusable workflow.

### Changed
- CI: bumped `actions/checkout` and `actions/setup-node` to `v6` (Node 24
  runtime) ahead of GitHub's June 2026 deprecation of Node 20 actions.
- CI: added a `concurrency` group so superseded in-progress runs are cancelled,
  matching the sibling repos' CI hygiene.
- Dependency: bumped `graphql` 16.14.0 → 16.14.1 (patch).
- Dev dependencies: bumped `eslint` `^9`→`^10`, `eslint-plugin-security` `^3`→`^4`,
  `eslint-plugin-n` `^17`→`^18`, and `globals` `^15`→`^17` (Dependabot
  dev-dependencies group). Lint and the full test suite pass on the new majors.

### Fixed
- Create/update no longer fail on content_moderation bundles. The JSON:API
  backend now transparently retries a write without the `status` attribute when
  Drupal rejects it as a moderated entity's published field (HTTP 403), so the
  safe default `status:false` works on moderated types (Drupal applies the
  workflow's default state). Affects all entity create/update paths (nodes,
  entities, media), not just nodes. (#23)
- Docs: replaced a personal email with the `opensource@wilkesliberty.com` role
  address (README, `package.json`); corrected whitepaper tool counts (Drush
  ~10→15, Nodes ~12→6).

## [0.7.1] - 2026-06-08

### Fixed
- The connector now reports its real version — sourced from `package.json` at
  runtime — in the MCP handshake, the `X-MCP-Client` identity header, and the
  startup logs. A hardcoded version literal had drifted and under-reported it
  (0.7.0 still announced itself as `0.6.0`).

### Documentation
- Corrected Node version references (18 → 20) in the README and getting-started
  guide to match `engines.node >=20.0.0`, and updated the example startup banner
  to the current version.
- Rewrote CONTRIBUTING.md: prerequisites, full dev-script list, a tests section,
  accurate PR/CI gates, and the PR-then-tag release flow for protected `master`.

### Changed
- Restored the column-aligned `package.json` `scripts` formatting that
  `npm version` re-flattened while cutting 0.7.0.

## [0.7.0] - 2026-06-08

### Added
- CI: lint/syntax/unit tests now run across a Node `20, 22` matrix so the
  advertised `engines.node >=20` floor is actually exercised.
- CI: `release.yml` publishes to npm on a `v*` tag via **trusted publishing**
  (GitHub Actions OIDC — no token/secret), gated on a tag↔`package.json` version
  match. Provenance is attached automatically. One-time trusted-publisher setup
  on npmjs.com (see CONTRIBUTING.md → Releasing).
- Branch protection on `master`: merges require a pull request with passing CI
  (lint, unit tests on Node 20/22, Drupal integration, CodeQL) and resolved
  review conversations; force-pushes and branch deletion are blocked.

### Fixed
- CI now runs on the `master` default branch. The workflow had been configured
  for a nonexistent `main` branch, so lint/syntax/unit and integration never
  executed on pushes or PRs.

### Removed
- **BREAKING:** dropped support for Node 18 (`engines.node` is now `>=20.0.0`).
  Node 18 reached end-of-life in April 2025, and the vitest 4 dev toolchain
  requires Node >=20.

### Changed
- Dev dependency: bumped `vitest` `^2.1.0` → `^4.1.8`, resolving three Dependabot
  alerts in the test toolchain (vitest UI file read/execute — critical; vite path
  traversal and esbuild dev-server exposure — moderate). All are devDependencies
  and do not ship to consumers.

## [0.6.1] - 2026-06-04

First release published to npm.

### Fixed
- HTTPS transport: import `randomUUID` from `node:crypto` for session IDs instead of
  relying on the bare `crypto` global, which is not available unflagged on Node 18
  (the minimum supported version).

### Changed
- Comprehensive inline-documentation pass (JSDoc on all exported functions/classes,
  canonical descriptor/entity typedefs) and a Node coding-standards audit across `src/`.

## [0.6.0] - 2026-06-03

### Changed
- Renamed the package to `drupal-mcp-connector` — clearer that it is the MCP↔Drupal connector, and avoids confusion with the Drupal `mcp_server` module. The outbound identity header is now `X-MCP-Client: drupal-mcp-connector/<version>`.
- Prepared for npm publication (`bin`, `files`, `keywords`).

## [0.5.0] - 2026-06-03

### Added
- **OAuth2 write-plane authentication.** Per-site `oauth` block enabling the
  `client_credentials` grant against Drupal `simple_oauth`: token acquisition,
  in-memory per-site caching with silent re-acquire (60s expiry skew), refresh-token
  grant with fallback to `client_credentials`, concurrent-acquire de-duplication, and
  a one-shot token clear + retry on `401`. The client secret is sourced from an
  environment variable (`oauth.clientSecretEnv`) and is never stored in config or
  surfaced in errors.
- **`write-plane` security preset** mirroring the recommended server-side governance
  profile: writes enabled, no deletes, no GraphQL mutations, entity access limited to
  `node`/`taxonomy_term`/`media`, `user` entities denied, `pass`/`mail` redacted.

### Changed
- The three fetch helpers resolve auth via an async path so OAuth sites attach a
  freshly-managed Bearer token; static token / Basic-auth sites are unchanged.
- `requireSecureAuth` now accepts a valid `oauth` block as satisfying the Bearer
  requirement.

## [0.4.0] - 2026-06-01

The connector is now **dual-protocol**: every tool runs against an abstract backend
(JSON:API or GraphQL), selectable per site, with one canonical entity shape across both.

### Added
- **Dual-protocol backend layer.** A per-site `api` selector (`"jsonapi"`, `"graphql"`,
  or a priority array; omit to auto-detect) routes every tool through `resolveBackend`.
  JSON:API and GraphQL backends are interchangeable.
- **GraphQL backend** via [GraphQL Compose](https://www.drupal.org/project/graphql_compose):
  introspection-driven, type-aware field selection (`DateTime`/`Language`/`TextSummary`
  scalar wrappers, entity-reference unions), native sort for `created`/`changed`/`title`,
  and client-side filtering over a bounded fetch (results flagged `approximate`/`truncated`).
- **Canonical entity shape** (`{ id, entityType, bundle, title, status, langcode, created,
  changed, url, fields, relationships, _backend }`) produced by both backends.
- **Backend capability model** (`read`/`write`/`delete`/`count`/`filter`/`sort`/`revisions`).
  Writes against a read-only backend raise a clear `BackendCapabilityError`.
- **Security hardening (all optional, safe defaults):** `X-MCP-Client` identity header
  (override/disable via `MCP_CLIENT_ID`), bearer-authenticated HTTPS transport
  (`MCP_AUTH_TOKEN`), bind-address restriction (`MCP_BIND_HOST`), tokens-from-env per site
  (`apiTokenEnv`), and strict per-site auth enforcement (`requireSecureAuth`).
- **GraphQL mutation gate:** parser-based detection rejects any mutation when
  `allowGraphqlMutations` is off, regardless of where it appears in the document.

### Changed
- All 66 tools and 10 reports migrated to the backend layer and canonical output.
- HTTPS transport hardened: HTTPS mandatory, plain HTTP refused off-localhost unless
  `MCP_ALLOW_HTTP=1`; loopback-only bind without TLS; security headers on every response.
- Documentation rewritten for the dual-protocol model, canonical output, capability gating,
  and the optional hardening controls.

### Removed
- Bundled `drupal-module/` reference scaffold. Server-side governance now lives in the
  companion [MCP Sentinel](https://www.drupal.org/project/mcp_sentinel) module
  (`drupal/mcp_sentinel`), which supersedes it.

### Security
- Field-level PII redaction applied to canonical entities and JSON:API resources alike.
- User tools gained explicit PII-access assertions.
- Whole tree lint-clean (`npm run lint`) with object-injection sinks rewritten to safe lookups.

[2.19.1]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.19.1
[2.19.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.19.0
[2.18.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.18.0
[2.17.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.17.0
[2.16.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.16.0
[2.15.2]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.15.2
[2.15.1]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.15.1
[2.15.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.15.0
[2.14.2]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.14.2
[2.14.1]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.14.1
[2.14.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.14.0
[2.13.1]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.13.1
[2.13.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.13.0
[2.12.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.12.0
[2.11.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.11.0
[2.10.1]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v2.10.1
[1.0.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v1.0.0
[0.10.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v0.10.0
[0.9.1]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v0.9.1
[0.9.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v0.9.0
[0.8.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v0.8.0
[0.7.1]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v0.7.1
[0.7.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v0.7.0
[0.6.1]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v0.6.1
[0.6.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v0.6.0
[0.5.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v0.5.0
[0.4.0]: https://github.com/Wilkes-Liberty/drupal-mcp-connector/releases/tag/v0.4.0
