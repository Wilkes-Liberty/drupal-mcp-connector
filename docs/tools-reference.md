# Tools Reference

Complete reference for all 124 tools across 28 modules.

> **Tip:** Call `drupal_list_entity_types` first on an unfamiliar site to discover available resource types, and `drupal_security_info` to see the active access policy.

> **Backends & output shape.** Read tools run against whichever backend the site declares (`api`: JSON:API or GraphQL) and return a canonical entity shape
> (`{ id, entityType, bundle, title, status, langcode, created, changed, url, fields, relationships, _backend }`), so the same tools behave identically across backends. Write tools (create/update/delete) require a JSON:API backend; against a read-only GraphQL site they return a clear capability error. On GraphQL, filters are applied client-side over a bounded fetch and results may be flagged `approximate`/`truncated`.
>
> **Resolved target (#167).** Every tool that addresses a site echoes
> `_target: { name, baseUrl, source }` (`hint` | `default` | `grant`) — the
> same shape as `drupal_mcp_whoami.target`. Omitting `site` on a read still
> uses `defaultSite` (often local/dev, **not** production) and reports
> `source: "default"`. Writes require an explicit `site` when more than one
> site is configured. `drupal_list_sites` and an unscoped
> `drupal_governance_status` have no single target and omit `_target`.
>
> **Drupal HTTP errors (#343, #345).** A failed JSON:API request reports
> `Drupal <status> on <method> <path>: <detail>`, a failed GraphQL request
> `GraphQL request failed <status>: <detail>`, and a failed upload
> `File upload failed <status>: <detail>`. The detail is Drupal's
> `errors[].detail` (or `title`), GraphQL's `errors[].message`, an OAuth
> `error` and `error_description`, or a plain `message`. Markup and control
> characters are stripped. Filesystem paths and stream-wrapper URIs become
> `[path]`; a site-relative URL path such as `/about/team` or `/node/12/edit`
> is kept (#357, see [security.md](security.md#error-detail-path-redaction)).
> A backtrace is removed. One detail is cut to 400
> characters and a list of details to 1,200 (400 for an upload). An HTML page,
> or a JSON body with no error detail, is never returned: the error says so and
> gives the page title. An empty body reports `(empty response body)`.
> The connector branches on the response status, never on a number inside the
> path or the detail (#355).
>
> **Server-tool bridge errors (#362).** The config tools, and the tools behind
> a `serverTools` binding, call Drupal's own MCP tools. A failed call reports
> `Server-tool call <tool> failed <status>: <detail>`, a JSON-RPC error
> `Server-tool <tool> error (<code>): <message>`, and a tool that ran and
> refused `Server-tool <tool> reported an error: <text>`. The detail, the
> message and the text are cleaned and cut the same way. An HTML page is never
> returned. The status and the JSON-RPC code are kept. A module tool's failed
> result keeps its shape; its strings are cleaned and the payload is bounded
> (see [module-tools.md](module-tools.md)).

---

## Navigation

- [Nodes](#nodes) — 6 tools
- [Taxonomy](#taxonomy) — 6 tools
- [Users](#users) — 7 tools
- [Media](#media) — 9 tools
- [GraphQL](#graphql) — 2 tools
- [Site](#site) — 4 tools
- [Entities (Generic)](#entities-generic) — 8 tools
- [Reports](#reports) — 10 tools
- [Configuration & Governance](#configuration--governance) — 4 tools
- [GraphQL Compose Codegen](#graphql-compose-codegen) — 3 tools
- [Drush](#drush) — 15 tools
- [Revisions](#revisions) — 3 tools
- [Moderation](#moderation) — 3 tools
- [Scheduler](#scheduler) — 1 tool
- [Fields](#fields) — 1 tool
- [References](#references) — 1 tool
- [Bulk](#bulk) — 2 tools
- [Translations](#translations) — 2 tools
- [Paragraphs](#paragraphs) — 3 tools
- [Nested](#nested) — 1 tool
- [Structure](#structure) — 5 tools
- [Redirects](#redirects) — 2 tools
- [Search](#search) — 1 tool
- [Reports (Extra)](#reports-extra) — 3 tools
- [Reports — Links & 404](#reports--links--404) — 6 tools
- [Reports — Config & Health](#reports--config--health) — 7 tools
- [Reports — Content Quality](#reports--content-quality) — 8 tools
- [Audit (Composite)](#audit-composite) — 1 tool

**Total: 124 tools across 28 modules.**

---

## Nodes

Tools for creating, reading, updating, and deleting Drupal content nodes. Reads use the configured backend; writes require a JSON:API backend.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_get_node` | `type`, `id` | Fetch a single node by UUID. Returns all attributes. |
| `drupal_list_nodes` | `type` | List nodes with filter, sort, pagination support. Drupal core caps `page[limit]` at 50; a larger `limit` is filled via `links.next`. `total` is exact only when `meta.count` is present or the window reached the end; otherwise `approximate` is true and `hasNext` is set. |
| `drupal_search_content` | `query` | Search nodes by title substring. Returns a redacted node array (not `{ mode, note, results }`). Omit `type` to search every node bundle (merged, newest first); a bundle that cannot be read fails the search and is named. |
| `drupal_create_node` | `type`, `title` | Create a node. Scalar fields via `fields`; **entity-reference fields (taxonomy, related content, media) via `relationships`** (JSON:API shape). `returning: "minimal"` for a compact identity+state response. |
| `drupal_update_node` | `type`, `id` | Update node fields. Only send what you want to change. Reference fields go in `relationships`, not `fields`; `returning: "minimal"` bounds the response size. On a **published moderated** node, omitting `moderationState` defaults the write to `moderation_state: "draft"` (forward revision). An unrequested published-state flip in the persisted node is reported via `_statusChanged` (#171). Paragraph / ERR identifiers are resolved to include `meta.target_revision_id` before PATCH (#192); the write fails if any ref cannot be resolved. On moderated targets a non-saving PATCH preflight runs first, including on `dryRun`, against the same URL the write will hit. An addressable node draft uses Sentinel's governed draft endpoint with live/working revision preconditions (#166). A successful write may include `_revisions: { live, working }` when both vids can be read. When the core working-copy alias is absent or echoes live, Sentinel inventory discovers translation-only revisions (#297). Continue an existing unpublished language with explicit `langcode`; published languages are not converted into drafts. Unresolved revision conflicts fail without advising draft deletion. `components` (#416) carries field changes for paragraphs the node references directly, in the same unpublished draft revision as the node fields; it opens the working copy from live when none exists, needs MCP Sentinel 2.29.0 (`draft_components`, `open_draft`), is refused before any write on older hosts, applies the paragraph write policy to each component, and reads each component back at its working revision to confirm the submitted values. |
| `drupal_delete_node` | `type`, `id` | Permanently delete a node. Requires `allowDestructive: true`. Subject to entity allowlists like all node tools. |

### drupal_get_node

```json
{
  "site": "production",
  "type": "article",
  "id": "550e8400-e29b-41d4-a716-446655440000"
}
```

Returns a canonical entity: `id`, `entityType`, `bundle`, `title`, `status`, `langcode`, `created`, `changed`, `url`, `fields` (body, summary, other non-base fields, and `drupal_internal__nid` on JSON:API node reads), `relationships`, `_backend`. The top-level `id` remains the node UUID.

### drupal_list_nodes

```json
{
  "type": "article",
  "status": true,
  "limit": 20,
  "offset": 0,
  "sort": "-changed",
  "filter": {
    "filter[field_category.name][value]": "Technology"
  }
}
```

The `filter` object accepts raw JSON:API filter parameters for advanced filtering.

`total` is the collection size when the backend knows it. Drupal core JSON:API does not send `meta.count` and caps `page[limit]` at 50, so a `limit` above that cap is filled by following `links.next`. If this window did not reach the end, `approximate` is true and `hasNext` is true — do not treat `nodes.length` as the collection size.

### drupal_create_node

```json
{
  "type": "article",
  "title": "My New Article",
  "body": "<p>Article body HTML</p>",
  "summary": "A brief summary",
  "status": false,
  "fields": {
    "field_tags": [{"type": "taxonomy_term--tags", "id": "term-uuid-here"}],
    "field_category": {"type": "taxonomy_term--category", "id": "cat-uuid-here"}
  }
}
```

`summary` writes `body.summary` only when the sampled body field is
`text_with_summary`. A `text_long` / `text_formatted` body (or an undetermined
schema) is refused — set the site's dedicated deck/summary field via `fields`
instead (#163). A successful `summary` write includes `_warnings` with
`summary_parameter_deprecated`.

### Formatted-text payloads

Body and other formatted fields (`text`, `text_long`, `text_with_summary`) are
Drupal `{ value, format }` items. Represent them in tool payloads as:

- a **string** — the connector stores it as `value` and supplies `format`
- `{ "value": "<p>…</p>" }` — same, format omitted
- `{ "value": "<p>…</p>", "format": "headless_clean" }` — explicit format
- `{ "value": "<p>…</p>", "format": "basic_html", "summary": "…" }` — body /
  `text_with_summary` only, when you also want the teaser

`format` is a Field API machine name. Before create/update (including
`dryRun`) the connector resolves the field's `allowed_formats` from JSON:API
`field_config`, then `base_field_override` (node body is a base field; its
allowed formats are not on `field_config`). A row whose `field_name` is not
the requested field is ignored. Both reads are internal introspection, not
`drupal_entity_get`. If JSON:API has neither row, a cached
`GET /drupal-mcp/context` document supplies the list for node fields when
that field includes `allowed_formats` (#429). A missing key means an older
Sentinel and stays an unknown list. An empty array means the field does not
restrict formats. If that document has no list either, Drush `config:get`
tries `field.field.{entity}.{bundle}.{field}` and then
`core.base_field_override.{entity}.{bundle}.{field}`.

- Exactly one allowed format → used when the caller omits `format`.
- Caller `format` not in the list → the write is refused before mutation. The
  error names the field, the requested format, and the allowed formats.
- Several allowed formats and `format` omitted → site `defaultTextFormat` is
  used only if it is in the list; otherwise the write is refused.
- If `allowed_formats` cannot be resolved at all, the connector does **not**
  invent a list. On the node tools, a **create** keeps the historical default
  (`defaultTextFormat`, then `full_html`). An **update** reuses the format
  already stored on that field, and uses the historical default only when the
  entity has none. The preview and the save use that same format, including
  when the server preflight is the published-node core PATCH guard (that probe
  does not send fields, so it cannot catch a format 422). A known list never
  persists `full_html` (or any other format) when it is not in that list.
- A one-element array of `{ value, format }` is checked the same way. An
  update that sends that one-element shape without `format` reuses the stored
  format when the allowed list is unknown, including when `moderationState`
  is set. Entity, translation, bulk, paragraph, and media writes use this
  check too. Those tools do not invent `full_html` for a string body when the
  list is unknown. `drupal_update_node` components and the caller-supplied
  children and translations of `drupal_draft_nested_components` are checked
  before preflight or create. Attributes copied from an existing paragraph
  are not rewritten.

Dry-run previews return the validated/defaulted `format` on each formatted
attribute so you can see what would be persisted.

### Preview writes with `dryRun`

`drupal_create_node`, `drupal_update_node`, and `drupal_delete_node` all accept an
optional `dryRun` boolean (default `false`). When `true`, the tool validates the
request and returns a preview of the payload it would send. Drupal does not
evaluate a create or delete preview. On a **moderated** `update`, `dryRun` also issues a
non-saving preflight. With an existing draft, Sentinel's `/mcp-draft` endpoint
validates the real fields and live/working revision preconditions (#166;
Sentinel d.o #3621022). The real write creates an unpublished continuation;
it never discards the existing draft. Without a forward draft, the canonical
probe uses a non-matching `data.id` to exercise core's guard without saving.
An unsupported endpoint or failed precondition fails the dryRun. A
`changed` / `revision_timestamp` gap on the default revision
(`possiblyPatchBlocked`) is a warning on `drupal_list_revisions`, not local
proof of a hidden row: when inventory `working` is null and both JSON:API
aliases report the same published vid, a draft write proceeds to the core
probe / Sentinel (#405). If Sentinel's save-time stale-default check still
refuses, that server error is returned — the connector does not claim
Sentinel refused when it never sent the request. Save-time hooks run only
on the real write; preflight does not reserve the revision.
Use this (and
`drupal_list_revisions.possiblyPatchBlocked`) **before** creating dependent
paragraphs; preflight inside the host update cannot un-orphan work that
already happened.

**What a dryRun checks.** A preview that returns without a refusal is not proof
the write will succeed. Every dryRun result carries a `checks` block that names
each check as `checked` or `not_checked`, and a `caveat` sentence when anything
was left out. `checked` means the check ran and passed; a failed check fails
the dryRun instead.

| `checks.serverPreflight` | When | Entity access | Revision guard | Field access | Entity validation |
|---|---|---|---|---|---|
| `sentinel_draft` | update of a node with an existing draft, a `langcode` translation draft, `drupal_create_translation`, a `paragraphs_library_item` or `block_content` whose inventory advertises `open_draft`, or `drupal_draft_nested_components` when the inventory advertises `nested_replacement` | checked | checked | checked | checked |
| `core_patch_guard` | update of any other moderated target | checked | checked | **not checked** | **not checked** |
| `none` | update of an unmoderated target (users, terms, media, paragraphs, unmoderated nodes), every create, every delete | not checked | not checked | **not checked** | **not checked** |

The core probe sends no fields and a non-matching `data.id`. Core checks the
working-copy guard, then rejects the id, and only after that would it evaluate
field access and validation. So on `core_patch_guard` and `none` the real write
can still fail with a field-access 403 ("not allowed to PATCH the selected
field") or a validation 422. Only Sentinel's non-saving draft endpoint receives
the real fields, so only `sentinel_draft` predicts those refusals.
`connectorPolicy` is always `checked`: the connector's own allowlist and publish
gate ran.

```json
{
  "type": "article",
  "title": "My New Article",
  "body": "<p>Article body HTML</p>",
  "dryRun": true
}
```

Returns a preview envelope instead of a created entity:

```json
{
  "dryRun": true,
  "operation": "create",
  "entityType": "node",
  "bundle": "article",
  "attributes": { "title": "My New Article", "body": { "value": "<p>Article body HTML</p>", "format": "full_html" } },
  "checks": {
    "serverPreflight": "none",
    "connectorPolicy": "checked",
    "entityAccess": "not_checked",
    "revisionGuard": "not_checked",
    "fieldAccess": "not_checked",
    "entityValidation": "not_checked"
  },
  "caveat": "Drupal did not evaluate this write. Entity access, field access and entity validation were NOT checked. …"
}
```

For `update` the preview also includes the target `id`; for `delete` it returns
`{ dryRun: true, operation: "delete", entityType, bundle, id, checks, caveat }`.

### URL aliases

Pass `fields.path = { alias: "/your/path" }` to set a node's URL alias explicitly. The
alias is written as a **manual** alias (`pathauto` off) and is **updated in place** — the
connector round-trips the existing alias's `pid` (from the node `path` field, or from the
`path_alias` row when an unpublished/forward revision omits `pid`), so setting an alias
never leaves a stale duplicate behind (the old one stops resolving). When an explicit
alias **replaces a different** existing alias (a rename), the connector also creates a
**301 redirect** from the old path to the node so existing links keep working; this is
idempotent (skipped when a redirect for that source already exists) and runs **only
after** the new alias is what canonical and working-copy re-reads show. Omit
`fields.path` on update to **preserve** the existing alias — title-only edits must not
let Pathauto rewrite it. Both `drupal_create_node` and `drupal_update_node` **re-read**
the node after writing, so the returned `url` is the alias that actually persisted. If
an explicit or preserved alias does not stick, `drupal_update_node` **fails** rather
than reporting success (#274).

---

## Taxonomy

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_list_vocabularies` | — | List all vocabularies on the site. |
| `drupal_get_taxonomy_terms` | `vocabulary` | List terms in a vocabulary. |
| `drupal_get_taxonomy_term` | `vocabulary`, `id` | Fetch a single term by UUID. |
| `drupal_create_taxonomy_term` | `vocabulary`, `name` | Create a term. Supports hierarchy via `parentId`. |
| `drupal_update_taxonomy_term` | `vocabulary`, `id` | Update a term's name, description, or weight. |
| `drupal_delete_taxonomy_term` | `vocabulary`, `id` | Delete a term. Requires `allowDestructive: true`. |

---

## Users

All user tools respect the security config. Set `"deniedEntityTypes": ["user"]` to block all user access. User `pass` and `mail` are redacted in `auditor` and `production-strict` presets.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_list_users` | — | List users. Filter by `status` (boolean) or `role`. |
| `drupal_get_user` | `id` | Fetch a user by UUID including roles. |
| `drupal_get_user_by_name` | `name` | Look up a user by exact username. |
| `drupal_create_user` | `name`, `mail` | Create a user with optional roles and password. |
| `drupal_update_user` | `id` | Update user fields. Role list is a full replacement. |
| `drupal_block_user` | `id` | Block or unblock an account. |
| `drupal_list_roles` | — | List all defined user roles. |

---

## Media

All media tools honor the site entity allowlist/denylist (same gates as
`drupal_entity_*`). Create defaults to **unpublished** (`status: false`); publishing
requires `allowPublish: true` and an explicit `status: true`.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_list_media_types` | — | List all media types (image, document, remote_video, etc.). |
| `drupal_list_media` | — | List media entities. Filter by type, status, name. |
| `drupal_get_media` | `type`, `id` | Fetch a single media entity by UUID. Image alt/title are on the file relationship (`meta.alt` / `meta.title`). Pass `langcode` to read an unpublished working translation via Sentinel. |
| `drupal_create_media` | `type`, `name` | Create a media entity. Pass source field in `fields`; entity-reference values in JSON:API linkage shape (`{ data: { type, id } }`) are sent as relationships automatically (#171). Defaults unpublished. |
| `drupal_update_media` | `type`, `id` | Update a media entity. Partial: `status` is only sent when provided (publish gated by `allowPublish`). Reference-shaped `fields` values route to relationships automatically; an unrequested published-state flip is reported via `_statusChanged` (#171). Pass `langcode` to continue an unpublished working translation via Sentinel (not a canonical live PATCH). |
| `drupal_delete_media` | `type`, `id` | Delete a media entity. Requires `allowDestructive: true`. |
| `drupal_upload_file` | `filePath`, `bundle`, `fieldName` | Upload a local file under `MCP_UPLOAD_ROOT` (or cwd). Returns file UUID for use in create_media. On failure the error keeps the HTTP status and Drupal's `errors[].detail` (for example a rejected file extension), cleaned and cut to 400 characters. An HTML error page is never returned; the error says so and gives the page title. |
| `drupal_upload_file_and_create_media` | `filePath`, `mediaType`, `fieldName` | Upload + create media in one step. Media defaults unpublished. |
| `drupal_find_orphaned_media` | — | Find media entities not referenced by any content. |

### Remote Video Example

```json
{
  "type": "remote_video",
  "name": "My YouTube Video",
  "fields": {
    "field_media_oembed_video": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
  }
}
```

---

## GraphQL

Requires the [GraphQL Compose](https://www.drupal.org/project/graphql_compose) module. GraphQL Compose exposes a read-only schema (no mutations).

**Both tools require `security.allowGraphql: true`** (true only on the
`development` preset by default). When GraphQL is enabled, query results are
returned as raw GraphQL `data` — connector entity allowlists and field redaction
do **not** apply. Prefer JSON:API entity tools when connector policy must hold.
Mutation documents also require `allowGraphqlMutations` (off outside
`development`).

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_graphql` | `query` | Execute a GraphQL query. Requires `allowGraphql`; mutations also need `allowGraphqlMutations`. Not entity-allowlist/redaction-gated. |
| `drupal_graphql_introspect` | — | Inspect schema. Requires `allowGraphql`. Add `typeName` for detailed field info on a specific type. |

**GraphQL errors on a 200 response (#356).** GraphQL reports a failed query as
HTTP 200 with an `errors` array. `data` is returned as received. The errors are
not: each `message` has markup and control characters stripped, filesystem paths
and stream-wrapper URIs redacted, any backtrace removed, and is cut to 400
characters. `extensions.trace`, `debugMessage`, `file`, `line` and any stack are
dropped. At most 50 errors and 4,000 characters of message are kept; a last
entry says how many were left out. With no `data`, `drupal_graphql` fails with
`GraphQL errors: <messages>`, cut to 1,200 characters. With partial `data`, the
messages are returned as `warnings`. `drupal_graphql_introspect` reports the
server's errors for a failed type lookup instead of "Type not found".

### Example Query

GraphQL Compose exposes per-bundle connection fields (e.g. `nodeArticles { nodes { … } }`):

```json
{
  "query": "query GetArticles($first: Int) { nodeArticles(first: $first) { nodes { id title } } }",
  "variables": { "first": 10 }
}
```

### Introspect a Specific Type

```json
{
  "typeName": "NodeArticle"
}
```

---

## Site

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_site_info` | — | Base URL and all available JSON:API resource types. |
| `drupal_list_content_types` | — | All content types with machine names and descriptions. |
| `drupal_list_sites` | — | Sites this principal may address. `sites` is the name list; `targets` names each authoritative site and base URL. |
| `drupal_governance_status` | — | Per-site source-governance condition. Always probes `GET /drupal-mcp/readiness` (even when this client does not require governance) and surfaces the server's reason. Never reports `ok: true` unless that check ran. It does not report permissions; on the `source-governed` preset a `contentPolicy` note says that MCP Sentinel decides. |

---

## Entities (Generic)

Works with **any** Drupal entity type — paragraphs, commerce products, webform submissions, custom entities, and anything else exposed via JSON:API.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_list_entity_types` | — | Discover all accessible JSON:API resource types on this site. |
| `drupal_get_entity_schema` | `entityType`, `bundle` | Inspect available fields before creating/updating. |
| `drupal_entity_list` | `entityType`, `bundle` | List entities with filter, sort, pagination. |
| `drupal_entity_get` | `entityType`, `bundle`, `id` | Fetch any entity by UUID. |
| `drupal_entity_create` | `entityType`, `bundle` | Create any entity with arbitrary attributes and relationships. `returning: "minimal"` for a compact response. |
| `drupal_entity_update` | `entityType`, `bundle`, `id` | Update any entity. `returning: "minimal"` for a compact response. `status` is strictly opt-in; if a server-side gate flips the published state anyway, the response carries a `_statusChanged` marker instead of a silent success (#171). Paragraph / ERR identifiers are resolved to include `meta.target_revision_id` (#192). Moderated targets run the same PATCH preflight and working-copy targeting as `drupal_update_node`, including on `dryRun` (#166 / #201). When the inventory advertises `open_draft`, a published moderated `paragraphs_library_item` or `block_content` opens and continues through `/mcp-draft` (`If-Match` live or `live:working`, no `mcp_components`). The published pins are re-read exactly. A submitted paragraph matches when the draft pins that same paragraph, in order, at the submitted revision or the later revision Entity Reference Revisions saved for the new host revision. A continuation without submitted relationships compares the forward revision with the pre-write working pins. When `open_draft` is not advertised, a published item with no forward revision uses the canonical draft, and an existing forward draft or an unverifiable revision id is refused before any write. An unmoderated item keeps the ordinary update. A completed 4xx is returned when that re-read matches; a lost response stays uncertain (#420). |
| `drupal_entity_delete` | `entityType`, `bundle`, `id` | Delete any entity. Requires `allowDestructive: true`; on the `source-governed` preset MCP Sentinel decides. |
| `drupal_security_info` | — | Show active security configuration for a site, including the effective `protectedModules` list. |

### Paragraphs Example

```json
{
  "entityType": "paragraph",
  "bundle": "text",
  "attributes": {
    "field_text": { "value": "<p>Hello world</p>", "format": "full_html" }
  }
}
```

### Commerce Product Example

```json
{
  "entityType": "commerce_product",
  "bundle": "default",
  "filter": { "filter[status]": "1" },
  "limit": 20
}
```

### Preview writes with `dryRun`

`drupal_entity_create`, `drupal_entity_update`, and `drupal_entity_delete` accept an
optional `dryRun` boolean (default `false`). On a **moderated** `update`, `dryRun`
also uses the same non-saving preflight as `drupal_update_node`: Sentinel's
governed endpoint for an existing draft, or core's id-mismatch probe otherwise.
A `possiblyPatchBlocked` timestamp gap on the default revision is a warning,
not a local dryRun refusal (#405). Core revision selectors are read-only,
not a PATCH target. When `true`, the tool validates the request and returns a
preview of the write without committing it.

The result carries the same `checks` block and `caveat` as the node tools (see
[What a dryRun checks](#preview-writes-with-dryrun)). Most generic-entity
previews are `serverPreflight: "none"`: users, profiles, taxonomy terms, media
and paragraphs are unmoderated, and Drupal never evaluates a create preview. For those,
field access and entity validation are **not** checked.

```json
{
  "entityType": "paragraph",
  "bundle": "text",
  "attributes": { "field_text": { "value": "<p>Hello world</p>", "format": "full_html" } },
  "dryRun": true
}
```

Returns a preview envelope:

```json
{
  "dryRun": true,
  "operation": "create",
  "entityType": "paragraph",
  "bundle": "text",
  "attributes": { "field_text": { "value": "<p>Hello world</p>", "format": "full_html" } },
  "relationships": {},
  "checks": { "serverPreflight": "none", "connectorPolicy": "checked", "entityAccess": "not_checked", "revisionGuard": "not_checked", "fieldAccess": "not_checked", "entityValidation": "not_checked" },
  "caveat": "Drupal did not evaluate this write. Entity access, field access and entity validation were NOT checked. …"
}
```

For `update` the preview also includes the target `id`; for `delete` it returns
`{ dryRun: true, operation: "delete", entityType, bundle, id, checks, caveat }`.

---

## Reports

Read-only audit and analysis tools. All respect the security config.

| Tool | Key params | Description |
|------|-----------|-------------|
| `drupal_report_content_summary` | — | Node counts by type and status. Start here for any audit. |
| `drupal_report_stale_content` | `type` | Content not updated in N days. Default: 180 days. |
| `drupal_report_content_by_author` | `type` | Node count per author UUID, sorted by most prolific. |
| `drupal_report_recently_published` | — | Most recently published content. Omit `type` to read every node bundle, merged newest first; unreadable bundles are listed in `bundleErrors`. |
| `drupal_report_field_completeness` | `type` | % of nodes with optional fields populated. Finds SEO gaps. Reads scalar and entity-reference fields. Each row has `populated`, `empty`, `absent` and `completenessPercent`; a node that omits the key is `absent` and stays out of the percentage. A field you name that is absent from every sampled node is listed in `notVisible` with a `notVisibleNote` and is not scored: it may be denied to this account, not exist on the content type, or be misspelled. `approximate` is true when the scan hits `sampleSize`. |
| `drupal_report_taxonomy_usage` | `vocabulary`, `contentType` | How many nodes reference each term. Finds orphaned terms. |
| `drupal_report_revision_hotspots` | `type` | Nodes with most revisions — spots churn. Requires Drupal 10/11 JSON:API revisions. |
| `drupal_report_user_activity` | `inactiveDays` | Active/blocked/inactive user summary. |
| `drupal_report_seo_audit` | `type` | Missing meta descriptions, title length, thin content. Meta descriptions use the rendered Metatag output via GraphQL when available (`metaSource`: `graphql`/`jsonapi`/`unavailable`); reports the meta check as unavailable rather than a false zero when no source is readable. |
| `drupal_report_accessibility_audit` | `type` | Missing alt text, H1s in body, bad link text, tables without captions. |

---

## Configuration & Governance

Governed configuration tools mediated by Drupal's authoritative server-side MCP tools
(via the `serverTools.url` JSON-RPC bridge — **not** drush). Config **reads**
(`config_get` / `config_list`) require the read-only **`mcp_config_read`**
scope. Config **writes** (`config_set`) require **`mcp_config`**. The two
scopes do not imply each other (DEV-1349): a token that only holds
`mcp_config` is refused for reads, matching mcp_sentinel. Grant both on a
developer consumer that must read and write config. A content-tier token
(`mcp_read` / `mcp_write` only) is denied on all of them. Each tool is
additionally gated by the site's connector-side config caps (`allowConfigRead` /
`allowConfigWrite`) as a defence-in-depth second layer. When OAuth scopes are
configured, the connector checks the matching scope up front and refuses
without it rather than dispatching a call the server will deny. Requires a
`serverTools` block on the site.

| Tool | Required params | Cap | Description |
|------|----------------|-----|-------------|
| `drupal_config_get` | `name` | configRead + `mcp_config_read` | Read one config object (e.g. `system.site`). |
| `drupal_config_list` | — | configRead + `mcp_config_read` | List config object names; optional `prefix`. |
| `drupal_config_set` | `name`, `value` | configWrite + `mcp_config` | Set a config value (governed + audited server-side). Refuses `core.extension` unless the operator set `security.allowCoreExtensionChange`; see [Changes to core.extension](security.md#changes-to-coreextension). |
| `drupal_mcp_whoami` | — | — | Report effective tier, preset, scopes, capabilities, and resolved `target` (`name`, `baseUrl`, `source`) for a site. On the `source-governed` preset a capability that MCP Sentinel decides is `"sentinel"`, not `true`. |

`drupal_config_set` requires the `config-editor` (Developer) tier or
`security.allowConfigWrite: true`. The typical flow is: set config via
`drupal_config_set`, then `drupal_drush_config_export` to write YAML for a PR.
These tools are functional only once the Drupal-side governed config tools are
deployed; until then the server returns a tool-not-found error.

> **Tip:** Call `drupal_mcp_whoami` to see what the current tier permits before
> attempting a write — it reports `configWrite`, `delete`, and `publish` (derived
> from the local `allowPublish` policy) up front.

---

## GraphQL Compose Codegen

Requires `drushSsh` and `drupal/graphql_compose_codegen` on the site. These
tools wrap the module's Drush commands; they do not run GraphQL Code Generator
against the SDL and they do not write files on the Drupal host. Missing module
or unknown command fails loud. If `drushSsh.allowedCommands` is set, include the
matching `graphql-compose-codegen:*` subcommand.

| Tool | Write? | Description |
|------|:------:|-------------|
| `drupal_codegen_inspect` | — | Bundles and extra fields (`gqcc:inspect`). |
| `drupal_codegen_diff` | — | Live schema vs last generate snapshot (`gqcc:diff`). |
| `drupal_codegen_generate` | — | Scaffold artefacts as text (`gqcc:generate --dry-run`). Copy locally; disk write stays a local DDEV/script concern. |

Optional `bundles` and `skipFields` are machine-name lists. Omit for module defaults.

---

## Drush

Requires `drushSsh` config block. SSH key auth only — no passwords. An optional
`drushSsh.allowedCommands` array pins a site to specific subcommands — every other
`drupal_drush_*` tool is then blocked there. (The governance `dev` site is pinned to
`config:export` / `config:status`; prod/staging carry no `drushSsh` block at all.)

| Tool | Write? | Description |
|------|:------:|-------------|
| `drupal_drush_status` | — | Site status report: version, DB, file paths. |
| `drupal_drush_config_status` | — | Config sync status: in sync or list of differences. |
| `drupal_drush_security_updates` | — | Modules with known security advisories. |
| `drupal_drush_module_list` | — | List modules. Filter by enabled/disabled. |
| `drupal_drush_watchdog` | — | Recent dblog entries. Filter by type/severity. |
| `drupal_drush_sql_query` | — | Single read-only `SELECT` via mcp_sentinel's governed command. Off unless the site sets `drushSsh.rawSql: "governed"` **and** the policy profile sets `allow_raw_sql`. Entity tables only; denied types and redacted fields refused; every attempt audited. |
| `drupal_drush_user_list` | — | List users via Drush. |
| `drupal_drush_cache_rebuild` | ✅ | `drush cache:rebuild`. |
| `drupal_drush_cron` | ✅ | `drush cron`. |
| `drupal_drush_config_export` | ✅ | Export config to sync directory. |
| `drupal_drush_config_import` | ✅ | Import config from sync directory. Confirm before prod. Runs `config:status` first and imports nothing when `core.extension` differs or the status cannot be read; see [Changes to core.extension](security.md#changes-to-coreextension). |
| `drupal_drush_updatedb` | ✅ | Run pending DB updates. |
| `drupal_drush_module_enable` | ✅ | Enable a module. Machine name validated. |
| `drupal_drush_module_disable` | ✅ | Uninstall a module. Irreversible. Confirm first. Refuses a protected module (governance, integrity, secrets, auth, API; see [Protected modules](security.md#protected-modules)) and an uninstall that would cascade to dependents. |
| `drupal_drush_user_create` | ✅ | Create a user with roles. Password min 12 chars. |

All write operations require `security.readOnly: false`. Delete-class operations additionally require `security.allowDestructive: true`.

---

## Revisions

Address and restore node revisions over JSON:API. JSON:API cannot enumerate full chronological history — it only addresses revisions by version id or the `latest-version` / `working-copy` aliases. For per-node revision counts use [`drupal_report_revision_hotspots`](#reports); for full history enumeration use the Drush bridge.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_list_revisions` | `type`, `id` | Surface a node's addressable revisions: the latest default revision and the working-copy (forward) revision, with version ids and links. `workingCopy` can come from Sentinel inventory when the core alias misses a translation-only revision (#297). That descriptor includes `source: "sentinel-inventory"` and per-language `translations`, with no aggregate `status` or invented JSON:API link. Permission and transport failures remain errors. `workingCopy: null` is not an all-clear. The payload includes `possiblyPatchBlocked` (true when default `changed` is later than `revision_timestamp`) — call this before creating paragraphs to attach (#201). |
| `drupal_get_revision` | `type`, `id`, `version` | Fetch a single revision by version id or alias. Read-only; attributes redacted per security policy. |
| `drupal_revert_revision` | `type`, `id`, `version` | Revert a node to a prior revision (governed write). Replays the target revision's editable content as a new current revision — history is preserved. Confirm before calling. |

`version` accepts a numeric vid (e.g. `42`), an explicit `id:<vid>`, or the relative aliases `rel:latest-version` / `rel:working-copy`.

### drupal_get_revision

```json
{
  "type": "article",
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "version": "rel:latest-version"
}
```

### drupal_revert_revision

```json
{
  "type": "article",
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "version": 41
}
```

---

## Moderation

Drive content under a `content_moderation` editorial workflow. Authoritative state transitions require the Drush bridge; these tools are best-effort over JSON:API.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_set_moderation_state` | `type`, `id`, `state` | Transition a node to a moderation state, e.g. `draft`, `needs_review`, `published`, `archived`. Governed write. `state: "published"` requires `allowPublish: true`. |
| `drupal_content_by_moderation_state` | `type`, `state` | List nodes of a content type currently in a given moderation state. Supports `limit` / `offset`. Stock JSON:API cannot filter `moderation_state`; when that filter is rejected the tool samples recent nodes client-side (`source: "sampled"`, `approximate`) instead of returning Drupal's 500 (#162). |
| `drupal_list_moderation_states` | `type` | List the moderation states observed on a content type's content (best-effort; `sample` controls how many recent items to inspect). |

### drupal_set_moderation_state

```json
{
  "type": "article",
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "state": "published"
}
```

### drupal_content_by_moderation_state

```json
{
  "type": "article",
  "state": "needs_review",
  "limit": 20,
  "offset": 0
}
```

---

## Scheduler

Schedule future publish/unpublish using the Drupal [Scheduler](https://www.drupal.org/project/scheduler) module. Requires Scheduler installed and enabled for the content type with the `publish_on` / `unpublish_on` fields present on the bundle — otherwise the call fails with a clear capability error. On a bundle under Content Moderation, also set `publishState` / `unpublishState` (moderation state machine names, written as `publish_state` / `unpublish_state`). Those fields exist only with the Scheduler Content Moderation Integration module. Dates alone are accepted by Drupal and then fail at cron (#402).

- When the bundle has a state field and its date is set without the state, the call fails before writing.
- When a moderated bundle has no state field, the dates are written and the result carries `warnings`.
- The connector does not check who may schedule a transition. Drupal validation and the site's MCP Sentinel policy decide. A refusal (for example a 422 "You do not have access to transition from Draft to Published") is returned with the site's reason verbatim and its HTTP status.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_schedule_publish` | `type`, `id` | Set the Scheduler `publish_on` and/or `unpublish_on` fields on a node. Provide at least one of `publishOn` / `unpublishOn`. When the bundle has `publish_state` / `unpublish_state`, the matching `publishState` / `unpublishState` is required with each date. |

Timestamps accept ISO 8601 (e.g. `2026-07-01T12:00:00Z`) or a Unix epoch and are passed through unchanged.

### drupal_schedule_publish

```json
{
  "type": "article",
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "publishOn": "2026-07-01T12:00:00Z",
  "unpublishOn": "2026-08-01T12:00:00Z",
  "publishState": "published",
  "unpublishState": "archived"
}
```

---

## Fields

Introspect the fields of an entity type + bundle before writing. Built on schema **sampling** (an existing entity), so results are approximate — only populated fields are visible, and required/cardinality/allowed-values are inferred from value shape. Authoritative field metadata comes from the Drush bridge (Field API).

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_describe_fields` | `site`, `type` | Return a per-field list of `{ name, type, kind, cardinality?, approximate }`. The entity type may be passed as `type` **or** `entityType` (alias, for parity with the sibling tools). Pass `bundle` for multi-bundle types (defaults to the entity type for single-bundle types). |

### drupal_describe_fields

```json
{
  "site": "production",
  "type": "node",
  "bundle": "article"
}
```

**Fields this account may not view.** When Drupal denies view access to a
field, JSON:API leaves it out of the resource with no marker. An empty field
keeps its key, with a `null` value. So a view-denied field is not in `fields`,
and it looks like a field that does not exist. The tool already reads the
bundle's `field_config` for `translatable`; it uses the same response to find
these fields, with no extra request:

- `fieldDefinitions` is `"available"` or `"unavailable"`.
- When available, `notVisible` lists `{ name, translatable }` for each field
  that `field_config` defines but the sampled entity does not carry, and
  `notVisibleNote` explains it. They are most likely denied to this account.
  They may also be disabled or renamed in JSON:API.
- When unavailable, `notVisible` is omitted and `note` says denied fields
  cannot be detected.
- Nothing is claimed when no entity was sampled.

The list covers configurable fields only (the first 50 `field_config` rows) and
one sampled entity, so it may be incomplete. Base fields are not covered.

---

## References

Resolve a human label to an entity UUID before wiring up an entity-reference field, when you know the name but not the UUID.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_resolve_reference` | `entityType`, `bundle`, `name` | Resolve a name/title (matched as a substring) to a UUID. Returns the best match `{ id, title }` plus any ambiguous candidates. Filters on `title` for nodes and `name` for taxonomy_term / user. |

### drupal_resolve_reference

```json
{
  "entityType": "taxonomy_term",
  "bundle": "tags",
  "name": "Technology",
  "limit": 10
}
```

---

## Bulk

Create or update many entities of a single type + bundle in one call. Permission is checked once; each item runs independently, so the batch continues past individual failures (partial success). Returns per-item `{ index, success, id | error }` and a summary. Writes default to unpublished/draft. Entity allowlists apply. Bulk **updates** of published moderated targets without an explicit `attributes.moderation_state` default to `draft`.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_bulk_create` | `entityType`, `bundle`, `items` | Create many entities. Each item is `{ attributes?, relationships? }`. Summary: `{ created, failed }`. |
| `drupal_bulk_update` | `entityType`, `bundle`, `items` | Update many entities. Each item requires an `id`; items missing one are reported as failures. Summary: `{ updated, failed }`. Published moderated items default to draft when moderation state is omitted. |

### drupal_bulk_create

```json
{
  "entityType": "node",
  "bundle": "article",
  "items": [
    { "attributes": { "title": "First article" } },
    { "attributes": { "title": "Second article" } }
  ]
}
```

### drupal_bulk_update

```json
{
  "entityType": "node",
  "bundle": "article",
  "items": [
    { "id": "550e8400-e29b-41d4-a716-446655440000", "attributes": { "title": "Updated title" } }
  ]
}
```

---

## Translations

Inspect and create entity translations (multilingual / `content_translation`). A translation is an unpublished forward draft beside the live default language — it is **not** a PATCH of `langcode` on the canonical entity. Node, paragraph, and media create/list/update/read go through Sentinel's `/mcp-draft` translation contract when that module is deployed. Without Sentinel, a list serves one observable language per resource. Menu-link and taxonomy `langcode` updates stay on canonical JSON:API (URL prefix, then language headers); see [Structure](#structure).

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_list_translations` | `type`, `id` | List live and working translation langcodes (Sentinel inventory). Falls back to the single observable language on the canonical entity, with a note when the inventory endpoint is absent. Pass `entityType: "media"` or `"paragraph"` when not listing nodes. |
| `drupal_create_translation` | `type`, `id`, `langcode` | Create a target-language **unpublished draft** beside the default language. Does not overwrite an existing translation. When an English working draft exists, both live and working revision IDs are sent so Sentinel accepts the POST (#282). Pass `revise: true` to open a draft over a language that is already published and has no working copy (MCP Sentinel 2.24.0 or later). Continue a node with `drupal_update_node` + `langcode`, a paragraph with `drupal_update_paragraph` + `langcode`, or media with `drupal_update_media` + `langcode`. Image alt is a relationship (same file UUID, `meta.alt`). |

### drupal_create_translation

```json
{
  "type": "basic_page",
  "id": "85fccde4-03be-4c7f-b2ac-0b597c7b394c",
  "langcode": "es",
  "attributes": {
    "title": "Artículos",
    "body": { "value": "<p>Últimos artículos</p>", "format": "full_html" }
  }
}
```

Continue that draft with `drupal_update_node` (`langcode: "es"`) and the same UUID. Read it with `drupal_get_node` (`langcode: "es"`). The published English default revision is not the write target.

To propose new copy for a language that is **already published** and has no working copy, pass `revise: true`. `dryRun: true` posts the same payload to Sentinel's non-saving preflight. The live revision, the other languages, and the alias stay published. Do not use `drupal_update_node` for that case: it refuses and names this flag. Hosts older than MCP Sentinel 2.24.0 are refused before a write, and the error names that version.

```json
{
  "type": "basic_page",
  "id": "85fccde4-03be-4c7f-b2ac-0b597c7b394c",
  "langcode": "es",
  "revise": true,
  "attributes": {
    "title": "Acerca de nosotros",
    "moderation_state": "draft"
  }
}
```

A successful node response includes `_revisions.live` and `_revisions.working` for the revision the language landed on. Callers do not pass revision IDs — the connector loads them from Sentinel's translation inventory (or `rel:working-copy` if that inventory is absent). Computed `metatag` on that body is omitted (`_metatagOmitted`) because JSON:API resolves it from the live English default, not the unpublished translation (#283). Verify the stored `field_metatags` (or `field_metatag`) instead.

For paragraph field values, pass `entityType: "paragraph"`, the paragraph bundle as `type`, and `revisionId` as the host's `meta.target_revision_id`. Nested children are translated the same way; do not retarget the parent ERR field. Image alt on a person (or any translatable image field on a node) is a `relationships` entry with the existing file UUID and `meta.alt` — not a file replacement.

For media entities (`media--image` and other translatable media bundles), pass `entityType: "media"` and the media bundle as `type`. Continue with `drupal_update_media` (`langcode`) and read with `drupal_get_media` (`langcode`). Alt and title live on `field_media_image` (`meta.alt` / `meta.title`) with the same file UUID. Requires MCP Sentinel media draft routes (d.o #3622412). A canonical `drupal_update_media` without `langcode` still writes the live default revision and is not a translation.

---

## Paragraphs

Create and fetch [Paragraph](https://www.drupal.org/project/paragraphs) entities (content fragments). Paragraphs are **not** standalone — they must be referenced by a host entity's paragraph / Entity Reference Revisions field. Drupal's ERR item is empty unless **both** `target_id` and `target_revision_id` are set; over JSON:API that means the resource identifier **must** carry `meta.target_revision_id`. `{ type, id }` alone persists an empty field — it is not a no-op.

The create/update tools return `relationshipData` that includes that meta key. Host writes also resolve a missing vid before PATCH and fail the whole write if they cannot. Run [`drupal_get_entity_schema`](#entities-generic) (entityType `paragraph`, the bundle) first to discover fields.

**Do not create paragraphs and then attach them without probing the host.** A doomed host PATCH (#201) leaves the paragraphs as orphans, and a content-tier agent cannot delete them. Call [`drupal_list_revisions`](#revisions) (`possiblyPatchBlocked`) and `dryRun` the host update *before* `drupal_create_paragraph`. Preflight inside `drupal_update_node` does not un-orphan work that already happened.

Nested children of a paragraph field are replaced with [`drupal_draft_nested_components`](#nested), not by editing a live child.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_create_paragraph` | `paragraphType` | Create a Paragraph of a given bundle. Returns the paragraph plus `relationshipData` (`{ type: 'paragraph--<bundle>', id, meta: { target_revision_id } }`). Governed write. |
| `drupal_update_paragraph` | `paragraphType`, `id` | Partial update of an existing paragraph. Pass `langcode` to continue an unpublished translation via Sentinel. Without `langcode`, canonical JSON:API is still gated on published-host children. Do not use it to change a paragraph a published host still pins. |
| `drupal_get_paragraph` | `paragraphType`, `id` | Fetch a single Paragraph by bundle + UUID. Pass `revisionId` (the host pin) to read that revision; a different served vid is an error, not a silent default-revision fallback. Pass `langcode` to read an unpublished working translation. Returns the redacted paragraph (including `fields.drupal_internal__revision_id`) plus a `ref` with `meta.target_revision_id` when known. |

### drupal_create_paragraph

```json
{
  "paragraphType": "text",
  "attributes": {
    "field_body": { "value": "<p>A reusable text fragment</p>", "format": "full_html" }
  }
}
```

---

## Nested

Governed nested-paragraph draft (`src/tools/nested.js`). Replaces nested children by creating new unpublished paragraphs and pinning a new direct parent from the host node's unpublished draft. Direct (non-nested) component attributes stay on [`drupal_update_node`](#nodes) `components`.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_draft_nested_components` | `bundle`, `id`, `field`, `parentId`, `childField`, `children` | Governed nested-paragraph draft (#421). When the inventory advertises `nested_replacement`, one `/mcp-draft` carries `meta.mcp_nested_replacement` (`parent` is `parentId`), the connector creates no paragraphs, and `dryRun` uses that preflight (`sentinel_draft`). Otherwise it creates new unpublished paragraphs in the host's default language and pins a new direct parent from one host `/mcp-draft` (relationship only, `moderation_state: draft`). The new parent keeps the published parent's other references and replaces only the child field. Never edits a live child and never sends nested UUIDs as `mcp_components`. `children` is the full new list: `keep`, `replace`, or `insert`; omitting a child drops it from the draft only. Copies non-default translations onto the new paragraphs. The first host draft needs MCP Sentinel 2.29.0 (`open_draft`); an existing working copy continues. On a host that does not advertise `nested_replacement`, `dryRun` checks paragraph-create permission, creates nothing, and does not evaluate the host payload. After a failed host write the result names the prepared UUIDs. `resumeParentId` retries the host pin only when that paragraph's fields, other references, and child revision pins match the request. A failure before a parent exists says to delete the prepared paragraphs. A lost re-read is uncertain, and the same UUID at another revision is not success. A reusable library item or `from_library` child is refused; update the library item with `drupal_entity_update`. |

---

## Structure

Manage editable site structure — custom (content) menu links and custom content blocks. These tools operate on `menu_link_content` and `block_content` entities; they do **not** list code/plugin-defined links or blocks.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_list_menu_links` | — | List custom menu links, optionally scoped to one `menu` (e.g. `main`, `footer`). Returns title, target URI, menu, weight, and `fields.drupal_internal__id` (numeric id for admin edit URLs). Supports `limit` / `offset` / `sort`. |
| `drupal_create_menu_link` | `title`, `link`, `menu` | Create a custom menu link. `link` is a Drupal URI such as `internal:/about`, `entity:node/42`, or an absolute URL. |
| `drupal_update_menu_link` | `id` | Partial update by UUID: rename, re-weight, re-target, re-parent, enable/disable. Omit `enabled` to preserve the current state. Pass `langcode` to update an existing translation (does not create one). |
| `drupal_list_blocks` | — | List custom content blocks, optionally scoped to one block `type` (bundle). Returns admin label (`info`) and body. Supports `limit` / `offset` / `sort`. |
| `drupal_create_block` | `type`, `info` | Create a custom content block. `info` is the administrative label; `body` is optional HTML. |

### drupal_create_menu_link

```json
{
  "title": "About us",
  "link": "internal:/about",
  "menu": "main",
  "weight": 0
}
```

### drupal_update_menu_link (existing translation)

Menu-link and taxonomy `langcode` writes use canonical JSON:API language
negotiation, not Sentinel's draft-translation surface (that contract is
node / paragraph / media). The connector requests
`/{langcode}/jsonapi/menu_link_content/menu_link_content/{uuid}` first —
the same prefix that returns a Spanish node from `/es/jsonapi/node/…` —
and falls back to `/jsonapi/…` with `Accept-Language` /
`Content-Language` headers if the prefix 404s.

```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "langcode": "es",
  "title": "Acerca de nosotros"
}
```

If JSON:API still serves the default language after both attempts, the
write is refused. Check:

1. **Content translation** is enabled for `menu_link_content`, and the
   translation already exists (this tool does not create one).
2. **URL language detection** is enabled for *Content* language, and the
   language's path prefix matches the langcode (`es` → `/es/…`). Confirm
   with `GET /es/jsonapi/menu_link_content/menu_link_content/{uuid}` —
   it should return `"langcode": "es"`. If `/es/jsonapi/node/…` is
   Spanish but the menu-link resource is still English, negotiation is
   not reaching `menu_link_content`; that is a site/module gap, not a
   connector one.
3. Browser (Accept-Language) detection is optional once the URL prefix
   works. Do not add `?langCode=` on stock JSON:API — core rejects
   unknown query parameters unless [JSON:API Multilingual](https://www.drupal.org/project/jsonapi_multilingual)
   is installed.

List/create/update responses include `fields.drupal_internal__id`. The
admin edit path is `/admin/structure/menu/item/{id}/edit` (append
`/{langcode}` for a translation).

### drupal_create_block

```json
{
  "type": "basic",
  "info": "Homepage callout",
  "body": "<p>Welcome to our site.</p>"
}
```

---

## Redirects

Create and update URL redirects via the contrib [Redirect](https://www.drupal.org/project/redirect) module. A created redirect serves immediately. `source` is the old path (a leading slash is fine — it is normalized to the module's stored, slash-less form so the redirect matches). `target` is a path (`/new`), an `entity:node/ID`, or an absolute URL.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_create_redirect` | `source`, `target` | Create an active redirect. `statusCode` defaults to 301; pass 302 for a temporary redirect. |
| `drupal_update_redirect` | `id` | Partial update by UUID: repoint source or target, or change the status code. |

### drupal_create_redirect

```json
{
  "source": "/old-slug",
  "target": "/new-slug",
  "statusCode": 301
}
```

---

## Search

Best-effort content search. Title-match fallback over a content type; relevance-ranked search requires a Search API / Solr endpoint. `drupal_search` and `drupal_search_content` share the same JSON:API title CONTAINS listing. They differ in envelope: this tool returns `{ mode: 'fallback', note, results }`; `drupal_search_content` returns the redacted node array.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_search` | `query` | Search content by query string. Returns `{ mode: 'fallback', note, results }` rather than a bare node array. Omit `type` to search every node bundle (merged, newest first); a bundle that cannot be read fails the search and is named. An empty query is refused. |

### drupal_search

```json
{
  "query": "annual report",
  "type": "article",
  "limit": 10
}
```

Returns `{ query, type, mode: "fallback", note, results }`. `results` is the same redacted node list that `drupal_search_content` returns for the same title substring.

---

## Reports (Extra)

Additional read-only audit tools that complement the [Reports](#reports) module. Sampling-bounded scans flag `approximate` when the scan is capped.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_report_unpublished` | — | List unpublished/draft content. Omit `type` to read every node bundle, merged newest first; unreadable bundles are listed in `bundleErrors`. Returns titles, last-changed dates, and paths — surfaces forgotten drafts. |
| `drupal_report_missing_field` | `type`, `field` | Find entities where a given field is empty (scalar or entity-reference). Bounded by `sampleSize`. A field absent from every sampled entity is reported as `notVisible`, not as missing everywhere. |
| `drupal_report_orphaned_references` | `type` | Find entities whose entity-reference fields point at targets that no longer exist. A 404 response is an orphan; 401/403, policy-denied types and any other failure (including a 500 whose text mentions 404) are `unverifiable`, not missing. Bounded by `sampleSize`. |

### drupal_report_missing_field

```json
{
  "type": "article",
  "field": "field_meta_description",
  "sampleSize": 100
}
```

**Absent is not empty.** JSON:API keeps the key of an empty field and leaves
out a field the account may not view. The report reads the keys it already has;
it makes no extra request per entity.

- The field is absent from **every** sampled entity: the result is
  `notVisible: true`, `totalMissing: null` and no findings. The field may be
  denied to this account, not exist on the bundle, or be misspelled. The report
  cannot tell whether any value is missing, so it counts none.
- The field is absent from **some** entities: each finding carries `reason`,
  `"empty"` (key present, no value) or `"absent"` (key missing, possibly
  access-denied). `totalEmpty` and `totalAbsent` give the split, and `note`
  says how many entities omit the field.
- Promoted base attributes (`title`, `status`, `langcode`, `created`,
  `changed`, `path`) always read as present. A denied base attribute cannot be
  told from an empty one.

Reports run by an account that node access restricts still see fewer entities
than exist, with no signal from Drupal. `scanned` is the number this account
could read.

---

## Reports — Links & 404

Read-only link- and 404-integrity audits. Entity-backed audits (redirect, alias, menu, embeds) run against the configured backend and return a `gatedReport` payload when the resource isn't exposed; the 404 log is self-sufficient via the connector's drush watchdog bridge. No companion module is required.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_report_404_log` | — | Aggregate "page not found" events into the top missing URLs ranked by hit count (redirect candidates). Via the drush watchdog bridge; gated when drush isn't configured. |
| `drupal_report_redirect_health` | — | Audit the Redirect table for duplicate sources, self-redirects, and chains/loops. Deterministic from the redirect entity list. |
| `drupal_report_broken_links` | `type` | Inventory internal/external/image links in published bodies and flag malformed hrefs. With `checkLive: true`, verifies links via a bounded, SSRF-guarded checker (no network egress otherwise). |
| `drupal_report_alias_coverage` | `type` | Nodes whose URL is still `/node/N` (no alias), plus conflicting aliases when `path_alias` is exposed. |
| `drupal_report_menu_integrity` | — | Custom menu links that are disabled, placeholder-targeted, or external. Deep target-existence resolution isn't performed (JSON:API can't probe a target by internal id). |
| `drupal_report_broken_embeds` | `type` | Embedded-entity usage by type in published bodies, flagging malformed `data-entity-uuid` embeds. |

### drupal_report_broken_links

```json
{
  "type": "article",
  "sampleSize": 100,
  "checkLive": false,
  "includeExternal": false
}
```

> **Live checking is opt-in.** With `checkLive: false` (default) no outbound HTTP is made. With `checkLive: true`, internal links are checked and external links only when `includeExternal: true` and the host is in the site's `audit.linkCheckAllowedHosts`. The checker refuses loopback/private/link-local/metadata addresses and caps concurrency, timeout, and link count.

---

## Reports — Config & Health

Read-only configuration-posture audits. These read privileged data (config objects, the module list, role permissions, the requirements report) through the connector's own **drush bridge** — so they're self-sufficient against stock Drupal with **no companion module required**. The config-inspection audits additionally prefer the existing governed config server-tool when a site has `serverTools` configured, and return `unavailable` when no source is configured. They also require connector-side config-read access (the `auditor` / `config-editor` / `development` presets; opt-in under `production-strict`).

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_report_config_drift` | — | Active-vs-sync config as an added/changed/removed breakdown. Via the drush bridge (`drush config:status`). |
| `drupal_audit_config_best_practices` | — | Lint key config for prod-readiness/security: error display, CSS/JS aggregation, page cache, open registration, missing 404/403 pages, insecure uploads. Severity-ranked. |
| `drupal_report_module_audit` | — | Development/debug modules enabled in production plus modules with known security advisories. Via the drush bridge (`drush pm:list` + `pm:security`). |
| `drupal_report_permission_audit` | — | Dangerous grants to anonymous/authenticated roles and admin permissions held by non-admin roles. Via the drush bridge (`drush role:list`). |
| `drupal_report_status_report` | — | Drupal status-report requirements at warning/error severity (pending updates, overdue cron, missing deps). Via the drush bridge (`drush core:requirements`). |
| `drupal_report_text_format_audit` | — | Text formats permitting unfiltered HTML (`filter_html` not enabled). Via the drush bridge (or the governed config server-tool when configured); requires config-read. |
| `drupal_report_cache_config` | — | Cache posture from `system.performance` (CSS/JS aggregation, anonymous page-cache max-age) with recommendations. Via the drush bridge (or the governed config server-tool when configured); requires config-read. |

---

## Reports — Content Quality

Read-only, backend-neutral content-quality audits. Each samples via the configured backend and flags `approximate` when sampling-bounded; audits needing a field the site doesn't expose (moderation state, scheduler dates) return a `gated` note instead of failing. Every report below except `drupal_report_scheduled_content` requires `type`; there is no default bundle.

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_report_duplicate_content` | `type` | Duplicate / near-duplicate titles within a content type (normalized grouping). |
| `drupal_report_workflow_bottlenecks` | `type` | Content stuck in a non-published moderation state beyond N days (default 30). Gated without `moderation_state`. |
| `drupal_report_translation_coverage` | `type` | Content distribution by language with lagging-language flags. |
| `drupal_report_scheduled_content` | — | Scheduler publish/unpublish dates split into pending (future) and overdue (past). Omit `type` to scan every node bundle (`byContentType` has one row each). Fields present but empty give pending 0 / overdue 0; gated only when no sampled node has the keys. A bundle with no nodes reports zeros with `schedulerFields: "unknown"`. |
| `drupal_report_readability` | `type` | Flesch Reading Ease per body plus structural issues (no H2s, multiple H1s). |
| `drupal_report_orphan_pages` | `type` | Published pages with no inbound internal links from the sampled set. |
| `drupal_report_pii_exposure` | `type` | Emails / US SSNs / phone numbers in published bodies; matched values are masked in the output. |
| `drupal_report_seo_meta_coverage` | `type` | Per-field structured-meta coverage (metatag, meta description) and nodes missing all meta. Reads scalar and entity-reference fields. A field absent from every sampled node has `coverage: null` and, when you named it, is listed in `notVisible`. When no checked field is visible, `nodesMissingAllMeta` is null and no node is flagged. |

### drupal_report_pii_exposure

```json
{
  "type": "article",
  "sampleSize": 100,
  "kinds": ["email", "ssn", "phone"]
}
```

---

## Audit (Composite)

| Tool | Required params | Description |
|------|----------------|-------------|
| `drupal_audit_site_health` | — | Runs a configurable battery of the content, link, and config audits and rolls them into one scored dashboard with a letter grade. Each section degrades independently — gated/errored sections are recorded, not fatal. Accepts `sections[]` to run a subset and `type` / `sampleSize` to scope the scan. Without `type`, sections that audit one content type are reported unavailable; site-wide sections still run. |

---

## MCP Resources

Browsable resources (not tools) — the client reads these for ambient site context.

| URI | Description |
|-----|-------------|
| `drupal://sites` | All configured site names |
| `drupal://{site}/content-types` | Content types with machine names |
| `drupal://{site}/security-policy` | Active security configuration |

## MCP Prompts

Slash-command workflow templates.

| Name | Arguments | Description |
|------|-----------|-------------|
| `drupal-content-audit` | `site?` | Full content audit: inventory, staleness, SEO, a11y |
| `drupal-full-audit` | `site?`, `type?` | Composite content/links/config audit → prioritized action plan |
| `drupal-create-article` | `site?`, `topic` | Research, draft, and publish an article |
| `drupal-seo-fix` | `site?`, `type?` | Find and fix SEO gaps interactively |
| `drupal-user-cleanup` | `site?` | Audit and clean up user accounts |

Paragraph draft create/read/update responses return `draftState`. Pass it to
`drupal_update_paragraph` with `langcode` and the same `revisionId`. A conflict
requires a new read and reconsideration of the copy; no automatic retry occurs.
Shared-status paragraph bundles are refused by Sentinel, without host repinning.
