# Versioning & Stability Policy

This project follows [Semantic Versioning](https://semver.org/) (`MAJOR.MINOR.PATCH`).
This document defines **what counts as the public, stable surface** — i.e. what a
breaking change is — so you can upgrade with confidence.

## Post-1.0 guarantees

The guarantees below are in force. A change that breaks the stable surface
requires a **MAJOR** bump; additive changes are **MINOR**. Every breaking change
is called out in [CHANGELOG.md](../CHANGELOG.md).

## Stable surface (the contract)

A change that breaks any of these is a **MAJOR** change:

- **Tool names and input schemas** — the `drupal_*` tool names and the shape of
  their accepted arguments (removing a tool, renaming it, removing/retyping a
  required input, or tightening validation in a backward-incompatible way).
- **Resource URIs & prompt names** — e.g. `drupal://sites`,
  `drupal://{site}/content-types`, and the published prompt identifiers.
- **Configuration schema** — recognized keys in `config/config.json` (site
  fields, `oauth`, `security`, `drushSsh`, `tls`, …) and their meaning.
- **Environment variables** — the documented `DRUPAL_*`, `MCP_*`, and `TLS_*`
  variable names and semantics.
- **Transports & endpoints** — stdio transport, and the Streamable-HTTP
  endpoints (`/mcp`, `/health`) plus their auth/status-code contract.
- **Security preset names** — `development`, `content-editor`, `config-editor`,
  `auditor`, `production-strict`, `write-plane`, `source-governed` (semantics may *tighten* in a
  minor only if it never grants more than before).
- **Integration contract** — versioned independently; see
  [integration-contract.md](integration-contract.md) (currently 1.2).
- **Adapter contracts** — versioned independently; see
  [adapter-contracts.md](adapter-contracts.md) (currently 1.0). A breaking
  change to typed records, reason codes, or the narrowing rule is a **MAJOR**
  change of that contract (not automatically of the npm package).

Additive changes to the above (new tools, new optional inputs, new env vars, new
presets) are **MINOR**.

## Not covered (may change in MINOR/PATCH)

These are implementation details — don't build automation on them:

- Internal module layout under `src/lib/**` and function signatures.
- Exact human-readable error/log message wording and formatting.
- Canonical-entity field ordering (the set of fields is stable; ordering is not).
- The exact MCP protocol version negotiated at runtime (see below).
- Test/CI tooling and dev dependencies.

## MCP protocol version

The connector uses the stable modular MCP SDK 2.0.0 packages and supports the
current **2026-07-28** protocol. Modern HTTP is request-scoped: each request gets
a fresh server instance and no `Mcp-Session-Id`. The same `/mcp` URL retains a
time-boxed, sessionful compatibility arm for 2025-era clients. Operators can end
that window with `MCP_LEGACY_TRANSPORT=reject`; changing the default or removing
the arm follows the deprecation policy because transport behavior is stable
surface.

The private outbound connector-to-Drupal server-tool bridge is a separate
contract and remains pinned to **2025-06-18** until the Drupal endpoint migrates.
That pin does not limit northbound clients to the same revision.

## Runtime support

- **Node.js 22.20+** (`engines.node >=22.20.0`). Official Node 22.20+ and
  24.5+ bundle OpenSSL 3.5, so the default TLS groups include the hybrid
  post-quantum key exchange `X25519MLKEM768`. Node 20 (OpenSSL 3.0) is not
  supported. The required CI quality gate runs Node 22 (the engines floor).
  A non-required CI job runs the same checks on Node 24 LTS. The container
  image (`node:24-alpine`) and release publish on Node 24.

| Surface | Floor | OpenSSL / TLS groups |
|---|---|---|
| `engines.node` | `>=22.20.0` | OpenSSL 3.5+ on official 22.20+ / 24.5+ builds |
| Required CI | Node 22 | `Lint, Syntax & Unit (Node 22)` |
| Non-required CI | Node 24 LTS | Same `npm run check` quality gate |
| Container image | `node:24-alpine` | Tracks newest 24.x (OpenSSL 3.5+) |
| Release publish | Node 24 LTS | npm trusted publishing + GHCR image |

- **Drupal 10 / 11** for the Drupal side.

## Before you upgrade

Consumers pin an exact version, confirm `dist.integrity` from the npm registry,
read the changelog, and run `npm audit --omit=dev` before upgrading. The steps
are in the README section **Before you upgrade**.

## Deprecation policy

When something on the stable surface must change:

1. It's marked **Deprecated** in [CHANGELOG.md](../CHANGELOG.md) (and in tool/CLI
   output where practical), with the replacement and timeline.
2. It keeps working for **at least one subsequent MINOR** release.
3. It's removed **no earlier than the next MAJOR**.

Security fixes may move faster when leaving a vulnerability in place is the
greater risk; such exceptions are documented in the release notes.

## Releases

Releases are cut by pushing a `vX.Y.Z` tag; CI publishes to npm via trusted
publishing and a signed container image to GHCR
(`ghcr.io/wilkes-liberty/drupal-mcp-connector`). Pin hosted deploys by
digest (`name@sha256:…`), recorded on the GitHub Release. See
[deployment.md](deployment.md). [CHANGELOG.md](../CHANGELOG.md) (Keep a
Changelog format) is the source of truth for what changed. Release
candidates use `-rc.N` suffixes and publish to the npm `next` dist-tag
(GitHub Release marked prerelease; GHCR keeps only the exact version
tags). They never take npm or GHCR `latest`.
