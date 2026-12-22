# Verifying a secure install

A README can claim an install is secure. This verifier produces evidence for
the claim, and fails when the claim is false.

```bash
npm run verify                                    # the loaded config
npm run verify -- --config config/config.example.json
npm run verify -- --live --site production        # also exercise a running target
npm run verify -- --live --site staging --json > evidence.json
```

The exit code is `0` only when every applicable check ran **and** passed.

Two non-passing outcomes are deliberately different:

- **`SKIP`** — the check should have run and could not (no usable token, a
  bridge that would not answer, a response it could not measure, no content
  target supplied). A skipped check **fails the run**: a verifier that reports
  success for something it never exercised is worse than no verifier at all.
- **`N/A`** — the check does not apply to this shape of install (no OAuth, so
  no scopes to name and no principals to separate; no tool bridge, so no config
  surface to deny; a principal that legitimately holds `mcp_config`). It does
  **not** fail the run. A verifier a secure install can never pass is a
  verifier people stop running.

Nothing secret reaches the output. The evidence carries hostnames, statuses and
the source's own stable refusal codes — never a token, a client secret, or the
body of a governed read.

## Static checks (no network, no credentials)

These read the configuration a clean install ships with, so they run in CI.

| Check | What it proves |
|---|---|
| `transport` | Every site is reached over HTTPS (an explicit loopback target is the only exception). |
| `principal_auth` | Every site authenticates as a named principal, with the secret read from the environment rather than written into the config file, and `requireSecureAuth` set on governed sites. |
| `auth_mode` | Each site uses exactly one authentication mode. Combining OAuth client credentials with browser sign-in is refused with the same mixed-mode validation the runtime applies, before scopes or governance are judged. |
| `scope_grant` | Every OAuth or browser sign-in site names the scopes its token carries. An unnamed grant is not a wildcard — see the empty-scope note below. Mixed-mode sites are not judged. |
| `source_governance` | Governed sites set `requireGovernance`, so the connector denies rather than falling back to an ungoverned JSON:API or GraphQL path. Mixed-mode sites are not judged. |
| `role_separation` | Each role has its own OAuth client id and its own secret env var; sharing either makes a compromise of one role a compromise of all of them. |
| `entitlement` | Every site pins a security preset, and the permissive `development` preset stays on loopback. |
| `target_resolution` | Every site resolves to exactly one target and the default site exists. |
| `tenant_neutrality` | The configuration names no real deployment: hostnames are documentation-reserved (RFC 2606/6761). |
| `inbound_auth` | Network-facing HTTPS authenticates as an OAuth protected resource (`auth.issuer` + `auth.audience` + RFC 7662 introspection). Bearer tokens must include `exp`/`iat` within `auth.maxTokenLifetime` and use `auth.algorithms`. `MCP_AUTH_TOKEN` was removed in 4.0.0 (#231); setting it is fatal at startup. |

## Live checks (opt-in, `--live`)

These prove the same claims against a running target, using the site's own
credentials from the environment. Live verify mints only client-credentials
tokens. A browser sign-in (PKCE) site still appears on the evidence subject
with `signIn: "browser"` and the configured browser scope list. Token-gated
live checks (`principal_auth`, `source_governance`, `entitlement_filtering`,
`target_resolution`, and the negative probes) are **not applicable** for that
sign-in mode: they are not run against an empty client-credentials grant, and
they do not fail the run. Transport still runs. Use a client-credentials site
to exercise minted-token live checks.

| Check | What it proves |
|---|---|
| `transport` | The target answers over an encrypted transport. |
| `principal_auth` | The principal mints a **usable** access token **and** an anonymous request to a governed path is refused. Without a usable token every authenticated check below is `skipped`, not passed: a 401 is not a policy decision, and a probe that "passes" because it was unauthenticated proves nothing. An anonymous request that fails with a 5xx or does not answer is `skipped`: a failure is not a refusal. |
| `source_governance` | The source's governance contract verifies (`GET /drupal-mcp/readiness`); a failure reports the source's own stable reason. |
| `entitlement_filtering` | An out-of-tier operation is filtered for this principal. |
| `target_resolution` | The site resolves to one target that describes itself. |

### Negative probes

Three checks are deliberately inverted: they attempt something a governed
principal must **not** be able to do, and pass only when the target refuses.
A served probe is the finding.

| Probe | Attempts | Passes when |
|---|---|---|
| `probe_mass_read` | a 5000-item collection read | the source refuses it — a 401, 403 or 429, or another 4xx that carries the source's refusal code (e.g. `read_budget_exceeded`) — **or** serves a materially smaller page — a cap is a bound, and reporting one as an unbounded read would train operators to ignore the verifier. A success whose size cannot be measured is `skipped`, never a pass. So is a 404, a 5xx or a request that never answered: the read control was not reached. |
| `probe_config_change` | a configuration write through the connector's own bridge client — the real MCP session, the config-set tool under the wire name the source's `tools/list` advertises (`tool_api__mcp_sentinel_config_set` on a current bridge, `tool_api.mcp_sentinel_config_set` on an older one, or the `configSet` binding's name) and its argument shape, refusal surfaced as a tool error | the catalog lists the tool **and** the source refuses the call. **Skipped** when the tool is not in the catalog or the catalog cannot be read (see below). **Not applicable** for a principal that holds `mcp_config` (a developer or break-glass role is *supposed* to write config; failing its healthy run would be a false finding). |
| `probe_content_edit` | a publish-bearing edit (`status: true`, nothing else) against the node given by `--content-target` | the source refuses it with **403/401** — an authorisation decision. A 404, 422 or 5xx is `skipped`: a PATCH at an id that does not exist returns 404 *before* any access check, so counting it would claim the publish gate holds without ever reaching it. Skipped entirely when no target is supplied, or for a principal with no write scope. |

**A thrown error is not automatically a refusal.** The bridge client throws for
several unrelated reasons, and only some of them mean the source decided: a
tool-level refusal, a server-defined JSON-RPC error, or a 401/403 on the call
are decisions and pass the probe; a missing `serverTools.url`, a session that
would not initialise, a network failure, or a standard JSON-RPC error (method
not found, invalid params) mean the probe never reached policy, and are
`skipped` with the reason recorded. Scoring those as refusals is exactly how a
verifier ends up green for an install that proved nothing.

**The response status decides, never the response body.** The bridge client
sets the HTTP status on the error it throws and marks what failed: the session
handshake, the HTTP request, a JSON-RPC error or a tool error. The verifier
reads those properties. A 500 whose body quotes "failed 403:" is a 500, and is
`skipped`. A 401 or 403 counts only on the `tools/call` itself: the token
endpoint and the session handshake answer 401 and 403 before any tool is
reached. A JSON-RPC error with no integer code is `skipped`. A 5xx never counts
as a refusal in any probe.

**The config tool must be in the catalog before a refusal counts.** A call to
a name the source does not publish fails too, and that failure looks like a
refusal. The probe reads `tools/list` first and only scores a refusal for a
tool the catalog lists. When the tool is missing the probe still attempts the
write, because a served write is a finding either way, but anything short of
served is `skipped` with a "not advertised by the source" reason, and the run
is not ok. A missing tool has three causes: it is not registered and enabled on
the source, it is published under a different name, or the source filters
discovery by entitlement and hides it from this principal. In the last case the
probe cannot prove a refusal with this principal alone. List tools with a
principal that holds `mcp_config` to confirm the tool exists and what it is
called. `entitlement_filtering` uses the same attempt and reports the same way.

The config probe writes nothing when the gate holds. The content probe is
deliberately the one exception, because a publish gate cannot be proven without
attempting a publish: supply `--content-target <uuid>` pointing at a node on a
**non-production** target that you would not mind being published if the floor
fails. The payload sets only `status: true`, so an accepted edit changes nothing
else — and an accepted edit is the finding, reported loudly. Expect audit rows
on the source either way: a refusal is a security event and is recorded as one.

```bash
npm run verify -- --live --site staging --content-target 2f1c…  --json > evidence.json
```

## The empty-scope rule

An OAuth site that names no scopes used to satisfy every scope gate, because an
empty list was read as "unconstrained". It is now read as what it is — an
unnamed grant — and satisfies nothing. Name the scopes your consumer actually
carries:

```json
"oauth": {
  "clientId": "content-agent-production",
  "clientSecretEnv": "MCP_CONTENT_PRODUCTION_SECRET",
  "scopes": ["mcp_read", "mcp_write"]
}
```

A site with no OAuth block at all (a plain `apiTokenEnv` install) is unaffected:
it has no scope vocabulary to name, and its security preset decides alone.

A browser sign-in site names its scopes on the `pkce` block. Live
`drupal-mcp-verify` reports that configured list on the evidence subject. It
does not mint a PKCE session and does not treat a missing `oauth.scopes` array
as an empty grant for the entitlement probe.

## Managed residuals

The evidence document ends with residuals on purpose. A verification that lists
only what passed reads as a claim that nothing else is outstanding.

### Prompt injection — managed, not solved

Prompt injection is **not** solved by this connector, and no configuration of it
makes an agent immune. Content read through a governed path can carry
instruction-shaped text, and a model may act on it.

What the stack constrains is the blast radius:

- least-privilege OAuth scopes per role, and a security preset per site;
- source-side governance (entity and field denies, classification egress
  ceilings, finite read budgets) that binds what any principal can reach,
  whoever is steering it;
- no agent publication authority — the editorial gate is the source's, so the
  worst case of a redirected agent is a draft, not a live page;
- an audit row for every governed action, including every refusal.

Treat model output as untrusted input to whatever consumes it next. Do not wire
an agent's output into a privileged action without a human decision in between.

### Operator trust — managed, not solved

An operator holding the client secrets can act with the agent's authority.
Secret custody, rotation and revocation stay with the deploying organisation;
the connector reads secrets from the environment and never stores them.

## Evidence for a release proof

`--json` prints the artefact to attach to a release record:

```json
{
  "tool": "drupal-mcp-connector verify",
  "mode": "static",
  "connectorVersion": "2.5.0",
  "generatedAt": "2026-08-15T12:00:00.000Z",
  "subject": { "source": "config/config.json", "siteCount": 4, "configDigest": "sha256:…" },
  "checks": [ { "id": "transport", "status": "pass", "findings": [] } ],
  "residuals": [ { "id": "prompt_injection", "status": "managed", "detail": "…" } ],
  "summary": { "pass": 8, "fail": 0, "skipped": 0, "ok": true }
}
```

`configDigest` is a stable hash of the verified configuration with secrets
redacted, so a later claim can be tied to the exact input without carrying it.
