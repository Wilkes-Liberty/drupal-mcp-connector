# Contributing to Drupal MCP Connector

Thank you for your interest in contributing! This project was created by **[Jeremy Michael Cerda](https://www.drupal.org/u/jmcerda)** and is maintained by [Wilkes & Liberty, LLC](https://github.com/Wilkes-Liberty).

By participating, you agree to abide by our [Code of Conduct](CODE_OF_CONDUCT.md).

## Getting Started

**Prerequisites:** Node.js 22.20+ and npm (ships with Node). A local Drupal site is
only needed to exercise the connector end to end — the unit test suite runs
without one.

1. Fork the repository.
2. Clone your fork: `git clone https://github.com/YOUR_USERNAME/drupal-mcp-connector`
3. Install dependencies: `npm install`
4. (Optional, for end-to-end work) Set up a local Drupal site — we recommend
   [DDEV](https://ddev.com) or [Lando](https://lando.dev) — then copy
   `config/config.example.json` → `config/config.json` and point it at the site.
   See [docs/getting-started.md](docs/getting-started.md) for a full walkthrough.

## Development Workflow

```bash
node src/index.js                 # run the server (stdio mode — default)
npm run start:dev                 # run over HTTPS transport on :3443, TLS skipped for local dev

npm test                          # run the test suite once (vitest)
npm run test:watch                # re-run tests on change
npm run lint                      # eslint — must be clean
npm run lint:fix                  # auto-fix what eslint can
npm run lint:actions              # resolve every .github/workflows uses: ref against GitHub (network)
npm run audit                     # fail on high-severity dependency advisories
npm run syntax-check              # node --check over src/**, bin/**, scripts/**
npm run check                     # lint + audit + syntax-check + test (CI and release quality gate)
```

Before pushing, run `npm run check` — this is the CI and release quality gate.

## Tests

Tests use [vitest](https://vitest.dev) and live under `tests/`, mirroring the
`src/` layout (e.g. `src/tools/nodes.js` → `tests/tools/nodes.test.js`). Run a
single file with `npx vitest run tests/tools/nodes.test.js`. Add or update a test
for every new tool and every bug fix.

## Adding a New Tool

For actions owned by a Drupal module, define a Tool API plugin in that module
and expose it through the [module registry](docs/module-tools.md). Keep its
business rules and schemas in Drupal; a new module action does not need a
JavaScript handler here. The following steps apply to built-in connector tools.

All tools follow the same three-part pattern (see [docs/architecture.md](docs/architecture.md),
and [docs/tools-reference.md](docs/tools-reference.md) for naming conventions):

1. Add your implementation function to the appropriate file in `src/tools/`.
2. Add a tool definition to the file's `definitions` export. Name it
   `drupal_<verb>_<noun>` — security gating is inferred from the `get_`/`list_`/
   `create_`/`update_`/`delete_`/`graphql` prefix, so follow the convention.
3. Add a handler entry to the file's `handlers` export.

No changes to `src/index.js` are needed unless you add a new module file.
Tool registration and the security middleware live in `src/tools/index.js`
and `src/lib/dispatch.js`.

### Adding a New Tool Module

1. Create `src/tools/yourmodule.js` following the existing pattern.
2. Add `import * as yourmodule from "./yourmodule.js"` in `src/tools/index.js`.
3. Include `yourmodule` in the module list that builds `allDefinitions` / `allHandlers`.

## Code Style

- ES modules throughout (`import`/`export`).
- 2-space indentation; double quotes (both enforced by ESLint — `npm run lint:fix`).
- `async`/`await`, not raw Promise chains.
- JSDoc comments on all exported functions.

## Coding agents (provider-agnostic)

One instruction file for every agent/IDE assistant:

| File | Role |
|------|------|
| [`AGENTS.md`](AGENTS.md) | **Only** committed agent instructions (architecture, commands, security) |

Do **not** add vendor-specific rule trees or duplicates
(`.grok/`, `.cursor/rules/`, `.claude/`, root `CLAUDE.md`, etc.). Personal
allowlists and machine paths stay in each tool’s home config.

`.agents/commands/` is unrelated to how we *develop* this repo: it is a
generated set of harness-agnostic slash-command stubs so MCP *clients* can
call this server’s tools as `/drupal-*`. Regenerate with
`npm run generate:commands` after tool definition changes; do not hand-edit.
To install into a client home directory (`~/.claude/commands`, `~/.grok/commands`,
`$HOME/.agents/skills/drupal-mcp/` for Codex) run `npm run install:commands` —
never commit a vendor folder for that. Codex custom prompts (`~/.codex/prompts`)
are not written.

## Commit Messages

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(tools): add drupal_metatag_update tool
fix(security): correctly redact nested field values
docs: update getting-started for DDEV setup
```

## Pull Requests

`master` is a protected branch — all changes land via pull request.

- One feature or fix per PR.
- Add a test if you're adding a tool or fixing a bug.
- Add one `changelog.d/<issue>-<slug>.md` fragment. A `CHANGELOG updated` CI check
  enforces this; a trivial PR that genuinely needs no entry can carry the
  `no-changelog` label to bypass it. (Dependabot PRs are exempt automatically.)
- Update [docs/tools-reference.md](docs/tools-reference.md) if you add or change tools.
- CI must pass before merge: `npm run check` (required job on Node 22; the
  same checks also run on Node 24, not required).
- Any review conversations must be resolved before merging (a branch-protection
  requirement). Maintainer review is welcomed but not required to merge a
  green PR.

## Security

If you find a security vulnerability, please do **not** open a public issue.
See [SECURITY.md](SECURITY.md) for private reporting.

## Changelog fragments

A fragment is required by default. The `no-changelog` label exempts trivial
changes from the entry requirement; Dependabot is exempt automatically.
Structural validation still runs for every change.

Add one uniquely named `changelog.d/<issue>-<slug>.md` per pull request instead
of editing `CHANGELOG.md`. For example:

```markdown
---
section: Fixed
---
Describe the user-visible correction and reference its issue.
```

Use `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, or `Security`;
`Docs`, `Documentation`, `Dependencies`, and `Tests` are also accepted.
Fragments do not contain headings or fenced blocks. Shared changelog edits are
reserved for a verified release compilation, regardless of labels.

Commit the fragment and related changes before the entry check: `--base` compares
committed HEAD. For an uncommitted syntax check, omit `--base` and
`--require-entry`. Resolve the same floating `v1` revision used by CI before
fetching the compiler into a temporary location:

```bash
SHARED_CI_REV=$(gh api repos/Wilkes-Liberty/shared-ci/git/ref/tags/v1 \
  --jq 'select(.object.type == "commit") | .object.sha')
test -n "$SHARED_CI_REV"
gh api "repos/Wilkes-Liberty/shared-ci/contents/.github/scripts/changelog-fragments.py?ref=$SHARED_CI_REV" \
  -H 'Accept: application/vnd.github.raw' > /tmp/changelog-fragments.py
python3 -I /tmp/changelog-fragments.py check --base origin/master \
  --preserve-history --enforce-fragments --require-entry \
  --extra-sections Docs,Documentation,Dependencies,Tests
```

For an authorized final release, compile on the release preparation branch
before the final tag. Replace the example version and date with the approved
release values:

```bash
python3 -I /tmp/changelog-fragments.py compile --version X.Y.Z --date YYYY-MM-DD \
  --preserve-history --extra-sections Docs,Documentation,Dependencies,Tests
```

Review and commit the generated changelog plus consumed fragment deletions.
Existing historical sections remain intact. Compilation does not create tags,
merge a PR, publish a package, or authorize deployment.

The connector retains its package and image release workflow. Compile notes before
release preparation, and preserve the container digest section when editing GitHub
release notes as described below.

## Releasing

Releases are cut from `master` and published by the `release.yml` GitHub
Actions workflow when a `v*` tag is pushed: npm (trusted publishing) and a
signed container image to GHCR.

Because `master` is protected, the release commit lands via a PR and the tag is
created **after** the merge, on the resulting `master` commit:

1. Branch off `master` (e.g. `git checkout -b release/vX.Y.Z`).
2. Compile pending fragments using the command above and review the generated
   version section and consumed fragment deletions.
3. Bump the version without tagging yet:
   `npm version <x.y.z> --no-git-tag-version`.
   Set `.cursor-plugin/plugin.json` to the same version, and update the
   installation examples in `README.md` and `docs/getting-started.md`.
4. Commit (`release: vX.Y.Z — …`), push the branch, and open a PR to `master`.
5. Once CI is green, merge the PR (resolve any review threads first).
6. Update local master and tag the merge commit:
   `git checkout master && git pull && git tag -a vX.Y.Z -m "vX.Y.Z"`.
7. Push the tag: `git push origin vX.Y.Z`.
   The tag push triggers `release.yml`, which re-runs `npm run check`, verifies the
   tag matches `package.json`, publishes npm with provenance (`--tag next` for
   a semver prerelease such as `vX.Y.Z-rc.N`, `--tag latest` only for a
   final `X.Y.Z`), and publishes a
   signed GHCR image (`ghcr.io/wilkes-liberty/drupal-mcp-connector`).
   Prereleases are GitHub prereleases and do not move `:latest` / `:X` /
   `:X.Y`. The image job records the immutable `name@sha256:…` digest on
   the GitHub Release (creates the release if it does not exist yet) as
   notes plus `image-digest.json` / `image-digest.txt` assets, and on the
   job summary.
8. If the image job created a digest-only release stub, edit it to include
   the CHANGELOG notes and **keep** the `<!-- ghcr-image-digest -->` section:
   `gh release edit vX.Y.Z --notes-file -`.
   If you prefer to draft the notes first, create the release before or after
   the tag push — the image job will append or replace only that marked
   section and upload the digest assets (`--clobber` on rerun).

The connector reports its own version from `package.json` at runtime (MCP
handshake, `X-MCP-Client` header, startup logs). The Cursor plugin manifest
has its own version field; the marketplace test checks that it matches.

**One-time setup — npm trusted publishing (no token, no secret):**
publishing authenticates via GitHub Actions **OIDC** — npm trusts this exact
repo+workflow identity directly, so there is no `NPM_TOKEN` to create, store, or
rotate. Configure it once on npmjs.com:

> Package `drupal-mcp-connector` → **Settings → Trusted Publishing → GitHub Actions**
> - Organization/owner: `Wilkes-Liberty`
> - Repository: `drupal-mcp-connector`
> - Workflow filename: `release.yml`
> - Environment: *(leave blank)*

The npm job has `id-token: write`; npm provenance is attached automatically.
The image job adds `packages: write`, `id-token: write`, `attestations: write`,
and `contents: write` (release notes/assets only).

**One-time setup — GHCR (after the first image lands):** set the
`drupal-mcp-connector` container package to **Public** if hosted deploys
must pull without a GitHub token
(https://github.com/orgs/Wilkes-Liberty/packages/container/drupal-mcp-connector/settings).
No image-signing secret is stored; cosign is keyless via GitHub OIDC.

To backfill an image for an already-shipped tag (for example `v4.0.0`)
without moving the git tag: Actions → Release → Run workflow, set
`git_ref` to that tag and check `publish_image`. Only exact version tags
are pushed on that path (`4.0.0` / `v4.0.0`), not `latest` / major / minor.

To publish manually instead, run `npm publish --access public` in a real terminal
(no `--otp`); npm opens a browser challenge and you tap the YubiKey. The `--otp=`
flag is TOTP-only and does **not** work with a security key.
