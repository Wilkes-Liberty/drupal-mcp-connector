import { describe, it, expect, vi, beforeEach } from "vitest";

const backend = {
  listEntities: vi.fn(),
  getEntity: vi.fn(),
  getPathInfo: vi.fn(),
  getEntitySchema: vi.fn(),
  createEntity: vi.fn(),
  updateEntity: vi.fn(),
  deleteEntity: vi.fn(),
  rawQuery: vi.fn(),
  toCanonical: vi.fn(),
  resourcePath: vi.fn((entityType, bundle) => `/jsonapi/${entityType}/${bundle}`),
  getFieldDefinition: vi.fn(),
};

function schemaWithBody(type, over = {}) {
  return {
    entityType: "node",
    bundle: "article",
    attributes: { title: "string", body: type },
    relationships: {},
    ...over,
  };
}
vi.mock("../../src/lib/backends/index.js", () => ({ resolveBackend: vi.fn(async () => backend) }));
vi.mock("../../src/lib/config.js", () => ({
  getSiteConfig: vi.fn((n) => ({ _name: n || "d", baseUrl: "https://x", security: {} })),
}));
vi.mock("../../src/lib/security.js", async (orig) => {
  const actual = await orig();
  return { ...actual, resolveSecurityConfig: vi.fn(() => ({
    readOnly: false, allowDestructive: true, allowPublish: true,
    allowedEntityTypes: null, deniedEntityTypes: [],
    globalRedactedFields: [], entityRules: {},
  })) };
});

import { handlers } from "../../src/tools/nodes.js";
import {
  clearTextFormatContextCache,
  rememberTextFormatContext,
} from "../../src/lib/text-format-context.js";

function canonicalNode(over = {}) {
  return { id: "n1", entityType: "node", bundle: "article", title: "T", status: true,
    langcode: "en", created: null, changed: null, url: "/t", fields: { body: { value: "B" } },
    relationships: {}, _backend: "jsonapi", ...over,
    fields: { drupal_internal__vid: 10, body: { value: "B" }, ...over.fields } };
}

/** Default path info (no existing alias) — overridden per alias test. */
function pathInfo(over = {}) {
  return { alias: null, pid: null, langcode: "en", drupalId: 2, aliasId: null, ...over };
}

beforeEach(() => {
  clearTextFormatContextCache();
  Object.values(backend).forEach((f) => f.mockReset());
  // Sane defaults so create/update can read path info + re-read the persisted node.
  backend.getPathInfo.mockResolvedValue(pathInfo());
  backend.getEntity.mockResolvedValue(canonicalNode());
  backend.createEntity.mockResolvedValue(canonicalNode());
  backend.updateEntity.mockResolvedValue(canonicalNode());
  backend.rawQuery.mockImplementation(async ({ path }) => {
    if (path.endsWith("/mcp-translations")) throw new Error("Drupal 404 inventory unavailable");
    throw new Error(
      "Drupal 400 on PATCH /jsonapi/node/article/n1: The selected entity (n1) " +
    "does not match the ID in the payload (00000000-0000-4000-a000-000000000001)."
    );
  });
  backend.resourcePath.mockImplementation((entityType, bundle) => `/jsonapi/${entityType}/${bundle}`);
  backend.toCanonical.mockImplementation(x => x);
  // Unknown allowed_formats keeps the historical default chain (full_html).
  backend.getFieldDefinition.mockResolvedValue(null);
  // Existing summary tests assume a core text_with_summary body. #163 cases
  // that need a different storage shape override this per test.
  backend.getEntitySchema.mockResolvedValue(schemaWithBody("text_with_summary"));
});

/** Authoritative Field API definition returned by the backend mock. */
function fieldDef(fieldName, allowedFormats, fieldType = "text_long") {
  return { fieldName, fieldType, allowedFormats };
}

function mockFieldDefs(defsByName) {
  const map = new Map(Object.entries(defsByName));
  backend.getFieldDefinition.mockImplementation(async ({ fieldName }) => map.get(fieldName) ?? null);
}

/** Sentinel context for the site mock `{ _name: "d", baseUrl: "https://x" }`. */
function rememberSolutionFormats(fields) {
  rememberTextFormatContext(
    { _name: "d", baseUrl: "https://x" },
    { content_types: { solution: { fields } } },
  );
}

describe("nodes tools (migrated)", () => {
  it("get_node returns the canonical entity", async () => {
    backend.getEntity.mockResolvedValue(canonicalNode({
      fields: { body: { value: "B" }, drupal_internal__nid: 42 },
    }));
    const out = await handlers.drupal_get_node({ type: "article", id: "n1" });
    expect(out.id).toBe("n1");
    expect(out.fields.drupal_internal__nid).toBe(42);
    expect(backend.getEntity).toHaveBeenCalledWith({ entityType: "node", bundle: "article", id: "n1" });
  });

  it("get_node includeComponents is empty when the host has no paragraph pins", async () => {
    backend.getEntity.mockResolvedValue(canonicalNode({ relationships: {} }));
    const out = await handlers.drupal_get_node({ type: "article", id: "n1", includeComponents: true });
    expect(out.components).toEqual([]);
  });

  it("list_nodes compiles status + structured filters into a descriptor", async () => {
    backend.listEntities.mockResolvedValue({ entities: [canonicalNode()], page: { total: 1, hasNext: false }, approximate: false });
    const out = await handlers.drupal_list_nodes({ type: "article", status: true, filters: [{ field: "promote", op: "eq", value: true }], limit: 5, sort: [{ field: "changed", dir: "desc" }] });
    expect(out.total).toBe(1);
    const desc = backend.listEntities.mock.calls[0][0];
    expect(desc).toMatchObject({ entityType: "node", bundle: "article", page: { limit: 5, offset: 0 } });
    expect(desc.filters).toEqual(expect.arrayContaining([
      { field: "status", op: "eq", value: true },
      { field: "promote", op: "eq", value: true },
    ]));
    expect(desc.sort).toEqual([{ field: "changed", dir: "desc" }]);
  });

  it("search_content uses a title-contains filter", async () => {
    backend.listEntities.mockResolvedValue({ entities: [], page: { total: 0 }, approximate: false });
    await handlers.drupal_search_content({ query: "hello", type: "article" });
    const desc = backend.listEntities.mock.calls[0][0];
    expect(desc.filters).toEqual(expect.arrayContaining([{ field: "title", op: "contains", value: "hello" }]));
  });

  it("search_content returns a redacted node array, not the fallback envelope", async () => {
    backend.listEntities.mockResolvedValue({ entities: [canonicalNode()], page: { total: 1 }, approximate: false });
    const out = await handlers.drupal_search_content({ query: "hello", type: "article" });
    // Keep this distinct from drupal_search, which wraps the same listing.
    expect(Array.isArray(out)).toBe(true);
    expect(out[0].id).toBe("n1");
    expect(out.mode).toBeUndefined();
    expect(out.results).toBeUndefined();
  });

  it("search_content does not refuse an empty query", async () => {
    backend.listEntities.mockResolvedValue({ entities: [], page: { total: 0 }, approximate: false });
    // Whitespace still goes to JSON:API; only drupal_search refuses it.
    await expect(handlers.drupal_search_content({ query: "  ", type: "article" })).resolves.toEqual([]);
    expect(backend.listEntities).toHaveBeenCalledTimes(1);
    expect(backend.listEntities.mock.calls[0][0].filters).toEqual(
      expect.arrayContaining([{ field: "title", op: "contains", value: "  " }]),
    );
  });

  it("search_content adds an optional status equality filter", async () => {
    backend.listEntities.mockResolvedValue({ entities: [], page: { total: 0 }, approximate: false });
    await handlers.drupal_search_content({ query: "hello", type: "article", status: true });
    expect(backend.listEntities.mock.calls[0][0].filters).toEqual(expect.arrayContaining([
      { field: "title", op: "contains", value: "hello" },
      { field: "status", op: "eq", value: true },
    ]));
  });

  it("list_nodes returns offset/nextOffset pagination state", async () => {
    backend.listEntities.mockResolvedValue({ entities: [canonicalNode(), canonicalNode({ id: "n2" })], page: { total: 9 }, approximate: false });
    const out = await handlers.drupal_list_nodes({ type: "article", offset: 20 });
    expect(out.total).toBe(9);
    expect(out.offset).toBe(20);
    expect(out.nextOffset).toBe(22);
  });

  it("list_nodes surfaces hasNext and approximate instead of dropping them (#291)", async () => {
    backend.listEntities.mockResolvedValue({
      entities: [canonicalNode(), canonicalNode({ id: "n2" })],
      page: { total: 2, hasNext: true },
      approximate: true,
      truncated: false,
    });
    const out = await handlers.drupal_list_nodes({ type: "article", limit: 100 });
    expect(out.total).toBe(2);
    expect(out.approximate).toBe(true);
    expect(out.hasNext).toBe(true);
    expect(out.truncated).toBe(false);
    expect(out.nextOffset).toBe(2);
  });

  it("update_node merges fields, builds the body wrapper, and calls updateEntity", async () => {
    backend.updateEntity.mockResolvedValue(canonicalNode());
    await handlers.drupal_update_node({ type: "article", id: "n1", title: "New", body: "<p>y</p>", fields: { field_x: 1 } });
    const arg = backend.updateEntity.mock.calls[0][0];
    expect(arg).toMatchObject({ entityType: "node", bundle: "article", id: "n1" });
    expect(arg.attributes.title).toBe("New");
    expect(arg.attributes.field_x).toBe(1);
    // No summary supplied → the property is omitted rather than blanked, so an
    // existing body summary survives a body-only update.
    expect(arg.attributes.body).toEqual({ value: "<p>y</p>", format: "full_html" });
  });

  it("create_node builds the body wrapper and calls createEntity", async () => {
    backend.createEntity.mockResolvedValue(canonicalNode());
    await handlers.drupal_create_node({ type: "article", title: "T", body: "<p>x</p>", summary: "x", status: false });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg).toMatchObject({ entityType: "node", bundle: "article" });
    expect(arg.attributes.title).toBe("T");
    expect(arg.attributes.body).toEqual({ value: "<p>x</p>", format: "full_html", summary: "x" });
    expect(arg.attributes.status).toBe(false);
  });

  it("create_node with moderationState sends moderation_state and omits status", async () => {
    backend.createEntity.mockResolvedValue(canonicalNode());
    await handlers.drupal_create_node({ type: "article", title: "T", moderationState: "draft" });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.attributes.moderation_state).toBe("draft");
    expect(arg.attributes).not.toHaveProperty("status");
  });

  it("create_node defaults to status:false when neither status nor moderationState is given", async () => {
    backend.createEntity.mockResolvedValue(canonicalNode());
    await handlers.drupal_create_node({ type: "article", title: "T" });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.attributes.status).toBe(false);
    expect(arg.attributes).not.toHaveProperty("moderation_state");
  });

  it("create_node with explicit status (non-moderated site) sends status and no moderation_state", async () => {
    backend.createEntity.mockResolvedValue(canonicalNode());
    await handlers.drupal_create_node({ type: "page", title: "P", status: true });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.attributes.status).toBe(true);
    expect(arg.attributes).not.toHaveProperty("moderation_state");
  });

  it("create_node passes entity-reference fields through as relationships (#115)", async () => {
    backend.createEntity.mockResolvedValue(canonicalNode());
    const relationships = { field_tags: { data: [{ type: "taxonomy_term--tags", id: "t1" }] } };
    await handlers.drupal_create_node({ type: "resource", title: "R", relationships });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.relationships).toEqual(relationships);
    // Reference field is NOT smuggled into attributes.
    expect(arg.attributes).not.toHaveProperty("field_tags");
  });

  it("update_node passes relationships through to the backend (#115)", async () => {
    backend.getEntity.mockResolvedValue(canonicalNode({ url: null }));
    backend.updateEntity.mockResolvedValue(canonicalNode());
    const relationships = { field_resource_type: { data: { type: "taxonomy_term--resource_type", id: "rt1" } } };
    await handlers.drupal_update_node({ type: "resource", id: "n1", relationships });
    const arg = backend.updateEntity.mock.calls[0][0];
    expect(arg.relationships).toEqual(relationships);
  });

  it("create_node returning:minimal strips the body from the response (#113)", async () => {
    backend.createEntity.mockResolvedValue(canonicalNode());
    backend.getEntity.mockResolvedValue(canonicalNode());
    const out = await handlers.drupal_create_node({ type: "article", title: "T", returning: "minimal" });
    expect(out).not.toHaveProperty("fields");
    expect(out.id).toBe("n1");
    expect(out.url).toBe("/t");
  });

  it("update_node with moderationState sends moderation_state and omits status", async () => {
    backend.getEntity.mockResolvedValue(canonicalNode({ url: null }));
    backend.updateEntity.mockResolvedValue(canonicalNode());
    await handlers.drupal_update_node({ type: "article", id: "n1", moderationState: "published" });
    const arg = backend.updateEntity.mock.calls[0][0];
    expect(arg.attributes.moderation_state).toBe("published");
    expect(arg.attributes).not.toHaveProperty("status");
  });

  it("update_node on a published moderated node defaults moderation_state to draft (#131)", async () => {
    backend.getEntity.mockResolvedValue(canonicalNode({
      status: true,
      fields: { moderation_state: "published", body: { value: "B" } },
    }));
    await handlers.drupal_update_node({ type: "article", id: "n1", title: "Wire tags" });
    const arg = backend.updateEntity.mock.calls[0][0];
    expect(arg.attributes.moderation_state).toBe("draft");
    expect(arg.attributes.title).toBe("Wire tags");
  });

  it("update_node does not default draft when caller passes moderationState (#131)", async () => {
    backend.getEntity.mockResolvedValue(canonicalNode({
      status: true,
      fields: { moderation_state: "published" },
    }));
    await handlers.drupal_update_node({ type: "article", id: "n1", title: "Keep live", moderationState: "published" });
    const arg = backend.updateEntity.mock.calls[0][0];
    expect(arg.attributes.moderation_state).toBe("published");
  });

  it("update_node does not inject draft on non-moderated published nodes (#131)", async () => {
    backend.getEntity.mockResolvedValue(canonicalNode({ status: true, fields: { body: { value: "B" } } }));
    await handlers.drupal_update_node({ type: "page", id: "n1", title: "Page edit" });
    const arg = backend.updateEntity.mock.calls[0][0];
    expect(arg.attributes).not.toHaveProperty("moderation_state");
    expect(arg.attributes.title).toBe("Page edit");
  });

  it("update_node dryRun proceeds when changed is ahead of revision_timestamp and there is no working copy (#405)", async () => {
    const stale = canonicalNode({
      status: true,
      changed: "2026-10-01T04:52:12Z",
      fields: {
        moderation_state: "published",
        drupal_internal__vid: 3255,
        revision_timestamp: "2026-10-01T04:51:39Z",
      },
    });
    backend.getEntity.mockResolvedValue(stale);
    const out = await handlers.drupal_update_node({
      type: "basic_page", id: "n1", title: "Draft title", moderationState: "draft", dryRun: true,
    });
    expect(out.dryRun).toBe(true);
    expect(out.attributes.moderation_state).toBe("draft");
    expect(backend.updateEntity).not.toHaveBeenCalled();
    const probe = backend.rawQuery.mock.calls.map(([q]) => q).find((q) => q.options?.method === "PATCH");
    expect(probe).toBeTruthy();
  });

  it("update_node dryRun preview includes the draft default for published moderated targets (#131)", async () => {
    backend.getEntity.mockResolvedValue(canonicalNode({
      status: true,
      fields: { moderation_state: "published" },
    }));
    const out = await handlers.drupal_update_node({ type: "article", id: "n1", title: "Preview", dryRun: true });
    expect(out.dryRun).toBe(true);
    expect(out.attributes.moderation_state).toBe("draft");
    expect(backend.updateEntity).not.toHaveBeenCalled();
  });

  it("update_node without a path preserves the existing alias and round-trips its pid (1.5.1)", async () => {
    backend.getPathInfo.mockResolvedValue(pathInfo({ alias: "/keep-me", pid: "204", langcode: "en" }));
    backend.getEntity.mockResolvedValue(canonicalNode({ url: "/keep-me" }));
    await handlers.drupal_update_node({ type: "article", id: "n1", title: "New" });
    expect(backend.getPathInfo).toHaveBeenCalledWith({ entityType: "node", bundle: "article", id: "n1" });
    const arg = backend.updateEntity.mock.calls[0][0];
    // pid present + pathauto:false → Drupal updates the alias in place (no duplicate).
    expect(arg.attributes.path).toEqual({ alias: "/keep-me", pathauto: false, langcode: "en", pid: "204" });
    expect(arg.attributes.title).toBe("New");
  });

  it("update_node with an explicit alias round-trips the existing pid (in-place, no duplicate)", async () => {
    backend.getPathInfo.mockResolvedValue(pathInfo({ alias: "/platforms/sabal", pid: "204", langcode: "en", drupalId: 2 }));
    backend.getEntity.mockResolvedValue(canonicalNode({ url: "/platforms/nexus" }));
    await handlers.drupal_update_node({ type: "platform", id: "n1", fields: { path: { alias: "/platforms/nexus", pathauto: 0 } } });
    const arg = backend.updateEntity.mock.calls[0][0];
    expect(arg.attributes.path).toEqual({ alias: "/platforms/nexus", pathauto: false, langcode: "en", pid: "204" });
  });

  it("update_node creates a 301 redirect from the old alias on rename (1.5.1)", async () => {
    backend.getPathInfo.mockResolvedValue(pathInfo({ alias: "/platforms/sabal", pid: "204", drupalId: 2 }));
    backend.getEntity.mockResolvedValue(canonicalNode({ url: "/platforms/nexus" }));
    backend.listEntities.mockResolvedValue({ entities: [], page: { total: 0 }, approximate: false });
    const out = await handlers.drupal_update_node({ type: "platform", id: "n1", fields: { path: { alias: "/platforms/nexus" } } });
    const redirectCall = backend.createEntity.mock.calls.find((c) => c[0].entityType === "redirect");
    expect(redirectCall).toBeTruthy();
    expect(redirectCall[0].attributes.redirect_source.path).toBe("platforms/sabal");
    expect(redirectCall[0].attributes.redirect_redirect.uri).toBe("entity:node/2");
    expect(out._redirect).toMatchObject({ created: true, source: "/platforms/sabal" });
  });

  it("update_node does not create a redirect when the alias is unchanged (idempotent)", async () => {
    backend.getPathInfo.mockResolvedValue(pathInfo({ alias: "/same", pid: "9" }));
    backend.getEntity.mockResolvedValue(canonicalNode({ url: "/same" }));
    await handlers.drupal_update_node({ type: "article", id: "n1", fields: { path: { alias: "/same" } } });
    expect(backend.createEntity.mock.calls.find((c) => c[0].entityType === "redirect")).toBeFalsy();
  });

  it("update_node returns the re-read persisted url, not the requested value (honest response)", async () => {
    backend.getPathInfo.mockResolvedValue(pathInfo({ alias: "/old", pid: "1" }));
    backend.getEntity.mockResolvedValue(canonicalNode({ url: "/platforms/nexus" }));
    backend.listEntities.mockResolvedValue({ entities: [], page: {}, approximate: false });
    const out = await handlers.drupal_update_node({ type: "platform", id: "n1", fields: { path: { alias: "/platforms/nexus" } } });
    expect(out.url).toBe("/platforms/nexus");
    expect(backend.getEntity).toHaveBeenCalledWith({ entityType: "node", bundle: "platform", id: "n1" });
  });

  it("update_node repairs a drifted alias via the path_alias entity (#274)", async () => {
    const aliasId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    backend.getPathInfo.mockResolvedValue(pathInfo({
      alias: "/keep-me", pid: "204", aliasId, langcode: "en",
    }));
    backend.getEntity.mockImplementation(async () => {
      const repaired = backend.updateEntity.mock.calls.some((c) => c[0].entityType === "path_alias");
      return canonicalNode({ url: repaired ? "/keep-me" : "/capabilities/intelligence-pipelines" });
    });
    const out = await handlers.drupal_update_node({ type: "article", id: "n1", title: "Intelligence Pipelines" });
    const aliasWrite = backend.updateEntity.mock.calls.find((c) => c[0].entityType === "path_alias");
    expect(aliasWrite[0]).toMatchObject({
      entityType: "path_alias", bundle: "path_alias", id: aliasId,
      attributes: { alias: "/keep-me" },
    });
    expect(out.url).toBe("/keep-me");
  });

  it("update_node does not return a drifted url after a path_alias repair (#274)", async () => {
    const aliasId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    backend.getPathInfo.mockResolvedValue(pathInfo({
      alias: "/keep-me", pid: "204", aliasId, langcode: "en",
    }));
    backend.getEntity.mockResolvedValue(canonicalNode({ url: "/capabilities/intelligence-pipelines" }));
    const out = await handlers.drupal_update_node({ type: "article", id: "n1", title: "Intelligence Pipelines" });
    expect(backend.updateEntity.mock.calls.some((c) => c[0].entityType === "path_alias")).toBe(true);
    expect(out.url).toBe("/keep-me");
  });

  it("update_node fails honestly when an explicit alias does not persist, and does not create a redirect (#274)", async () => {
    backend.getPathInfo.mockResolvedValue(pathInfo({
      alias: "/capabilities/intelligence-pipelines", pid: "1", aliasId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    }));
    backend.getEntity.mockResolvedValue(canonicalNode({ url: "/capabilities/intelligence-pipelines" }));
    await expect(handlers.drupal_update_node({
      type: "article",
      id: "n1",
      fields: { path: { alias: "/capabilities/intelligence-actionable-insights", pathauto: 0 } },
    })).rejects.toThrow(/Alias restoration failed.*intelligence-actionable-insights.*intelligence-pipelines/s);
    expect(backend.createEntity.mock.calls.find((c) => c[0].entityType === "redirect")).toBeFalsy();
  });

  it("update_node sends no path when there is no existing alias to preserve", async () => {
    backend.getPathInfo.mockResolvedValue(pathInfo({ alias: null }));
    await handlers.drupal_update_node({ type: "article", id: "n1", title: "New" });
    const arg = backend.updateEntity.mock.calls[0][0];
    expect(arg.attributes).not.toHaveProperty("path");
  });

  it("create_node with an explicit alias sends a manual path (pathauto:false, no pid)", async () => {
    await handlers.drupal_create_node({ type: "platform", title: "Nexus", fields: { path: { alias: "/platforms/nexus" } } });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.attributes.path).toEqual({ alias: "/platforms/nexus", pathauto: false, langcode: "en" });
    expect(arg.attributes.path).not.toHaveProperty("pid");
  });

  it("create_node without a path omits it (lets pathauto generate) and re-reads", async () => {
    backend.createEntity.mockResolvedValue(canonicalNode({ id: "new1", url: null }));
    backend.getEntity.mockResolvedValue(canonicalNode({ id: "new1", url: "/industries/healthcare" }));
    const out = await handlers.drupal_create_node({ type: "industry", title: "Healthcare", moderationState: "published" });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.attributes).not.toHaveProperty("path");
    expect(backend.getEntity).toHaveBeenCalledWith({ entityType: "node", bundle: "industry", id: "new1" });
    expect(out.url).toBe("/industries/healthcare");
  });

  it("create_node dryRun returns a preview and does not write", async () => {
    const out = await handlers.drupal_create_node({ type: "article", title: "T", moderationState: "draft", dryRun: true });
    expect(out).toMatchObject({ dryRun: true, operation: "create", entityType: "node", bundle: "article" });
    expect(out.attributes.title).toBe("T");
    expect(out.attributes.moderation_state).toBe("draft");
    expect(backend.createEntity).not.toHaveBeenCalled();
    // #336: a create preview never contacts Drupal, and says so.
    expect(out.checks).toMatchObject({ serverPreflight: "none", fieldAccess: "not_checked", entityValidation: "not_checked" });
    expect(out.caveat).toMatch(/NOT checked/);
    expect(out).not.toHaveProperty("writable");
  });

  it("update_node dryRun returns a preview and does not write", async () => {
    const out = await handlers.drupal_update_node({ type: "article", id: "n1", title: "New", dryRun: true });
    expect(out).toMatchObject({ dryRun: true, operation: "update", entityType: "node", bundle: "article", id: "n1" });
    expect(out.attributes.title).toBe("New");
    expect(backend.updateEntity).not.toHaveBeenCalled();
    // #336: an unmoderated target gets no server-side check at all.
    expect(out.checks).toMatchObject({ serverPreflight: "none", revisionGuard: "not_checked", fieldAccess: "not_checked" });
    expect(out.caveat).toMatch(/NOT checked/);
  });

  it("delete_node dryRun returns a preview and does not delete", async () => {
    const out = await handlers.drupal_delete_node({ type: "article", id: "n1", dryRun: true });
    expect(out).toMatchObject({ dryRun: true, operation: "delete", entityType: "node", bundle: "article", id: "n1" });
    expect(backend.deleteEntity).not.toHaveBeenCalled();
    expect(out.checks).toMatchObject({ serverPreflight: "none", entityAccess: "not_checked" });
    expect(out.caveat).toMatch(/delete access/i);
  });

  it("delete_node calls deleteEntity and returns success", async () => {
    backend.deleteEntity.mockResolvedValue(undefined);
    const out = await handlers.drupal_delete_node({ type: "article", id: "n1" });
    expect(out).toEqual({ success: true, deletedId: "n1" });
    expect(backend.deleteEntity).toHaveBeenCalledWith({ entityType: "node", bundle: "article", id: "n1" });
  });
});

describe("body text format and summary handling", () => {
  it("uses an explicit format over any default", async () => {
    await handlers.drupal_create_node({
      type: "article", title: "T", body: "<p>x</p>", format: "headless_clean",
    });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.attributes.body.format).toBe("headless_clean");
  });

  it("falls back to the site config's defaultTextFormat", async () => {
    const { getSiteConfig } = await import("../../src/lib/config.js");
    getSiteConfig.mockReturnValueOnce({
      _name: "d", baseUrl: "https://x", security: {}, defaultTextFormat: "site_default_format",
    });
    await handlers.drupal_create_node({ type: "article", title: "T", body: "<p>x</p>" });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.attributes.body.format).toBe("site_default_format");
  });

  it("keeps full_html only as the last-resort fallback", async () => {
    await handlers.drupal_create_node({ type: "article", title: "T", body: "<p>x</p>" });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.attributes.body.format).toBe("full_html");
  });

  it("omits summary when it was not supplied, so a body-only update cannot blank it", async () => {
    await handlers.drupal_update_node({ type: "article", id: "n1", body: "<p>y</p>" });
    const arg = backend.updateEntity.mock.calls[0][0];
    expect(arg.attributes.body).not.toHaveProperty("summary");
  });

  it("writes an empty summary only when explicitly asked to clear it", async () => {
    await handlers.drupal_update_node({ type: "article", id: "n1", body: "<p>y</p>", summary: "" });
    const arg = backend.updateEntity.mock.calls[0][0];
    expect(arg.attributes.body.summary).toBe("");
  });
});

describe("#163 summary is refused when body has no summary property", () => {
  it("create_node refuses summary against a text_formatted body and does not write", async () => {
    backend.getEntitySchema.mockResolvedValue(schemaWithBody("text_formatted"));
    await expect(handlers.drupal_create_node({
      type: "article", title: "T", body: "<p>x</p>", summary: "teaser",
    })).rejects.toThrow(/no summary property/i);
    expect(backend.createEntity).not.toHaveBeenCalled();
  });

  it("update_node refuses summary against a text_formatted body and does not write", async () => {
    backend.getEntitySchema.mockResolvedValue(schemaWithBody("text_formatted"));
    await expect(handlers.drupal_update_node({
      type: "article", id: "n1", body: "<p>y</p>", summary: "teaser",
    })).rejects.toThrow(/no summary property/i);
    expect(backend.updateEntity).not.toHaveBeenCalled();
  });

  it("create_node refuses summary when the body schema cannot be determined", async () => {
    backend.getEntitySchema.mockResolvedValue({
      entityType: "node",
      bundle: "article",
      note: "No entities exist yet — schema unavailable.",
      attributes: {},
      relationships: {},
    });
    await expect(handlers.drupal_create_node({
      type: "article", title: "T", body: "<p>x</p>", summary: "teaser",
    })).rejects.toThrow(/no summary property|could not be determined/i);
    expect(backend.createEntity).not.toHaveBeenCalled();
  });

  it("create_node dryRun refuses summary against a text_formatted body", async () => {
    backend.getEntitySchema.mockResolvedValue(schemaWithBody("text_formatted"));
    await expect(handlers.drupal_create_node({
      type: "article", title: "T", body: "<p>x</p>", summary: "teaser", dryRun: true,
    })).rejects.toThrow(/no summary property/i);
  });

  it("update_node dryRun refuses summary against a text_formatted body", async () => {
    backend.getEntitySchema.mockResolvedValue(schemaWithBody("text_formatted"));
    await expect(handlers.drupal_update_node({
      type: "article", id: "n1", body: "<p>y</p>", summary: "teaser", dryRun: true,
    })).rejects.toThrow(/no summary property/i);
  });

  it("create_node still writes summary on text_with_summary and flags deprecation", async () => {
    const out = await handlers.drupal_create_node({
      type: "article", title: "T", body: "<p>x</p>", summary: "teaser",
    });
    expect(backend.createEntity.mock.calls[0][0].attributes.body.summary).toBe("teaser");
    expect(out._warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "summary_parameter_deprecated" }),
    ]));
  });

  it("create_node without summary does not introspect the schema", async () => {
    await handlers.drupal_create_node({ type: "article", title: "T", body: "<p>x</p>" });
    expect(backend.getEntitySchema).not.toHaveBeenCalled();
  });
});

describe("#171 status stays opt-in on node updates", () => {
  it("update_node without status on a published unmoderated node sends neither status nor moderation_state", async () => {
    await handlers.drupal_update_node({ type: "article", id: "n1", title: "Rename only" });
    const sent = backend.updateEntity.mock.calls[0][0];
    expect(sent.attributes).not.toHaveProperty("status");
    expect(sent.attributes).not.toHaveProperty("moderation_state");
  });
});

describe("#171 unrequested published-state flip is flagged on node updates", () => {
  it("flags a flip observed in the post-write re-read", async () => {
    // Pre-read published; the persisted node re-reads unpublished.
    backend.getEntity
      .mockResolvedValueOnce(canonicalNode({ status: true }))
      .mockResolvedValue(canonicalNode({ status: false }));
    const out = await handlers.drupal_update_node({ type: "article", id: "n1", title: "Rename only" });
    expect(out._statusChanged).toMatchObject({ from: true, to: false });
  });

  it("does not flag when the caller passed an explicit moderationState", async () => {
    backend.getEntity.mockResolvedValue(canonicalNode({ status: false }));
    const out = await handlers.drupal_update_node({ type: "article", id: "n1", moderationState: "draft" });
    expect(out).not.toHaveProperty("_statusChanged");
  });
});

const WC_400 = new Error(
  "Drupal 400 on PATCH /jsonapi/node/article/n1: Updating a resource object " +
  "that has a working copy is not yet supported. See " +
  "https://www.drupal.org/project/drupal/issues/2795279."
);

describe("#192 ERR attach, #169 written revision, #201 preflight", () => {
  const publishedModerated = () => canonicalNode({
    status: true,
    fields: { moderation_state: "published", drupal_internal__vid: 10, body: { value: "B" } },
    relationships: {
      field_key_capabilities: [{ id: "old-1", entityType: "paragraph", bundle: "capability" }],
    },
  });

  const paras = [
    { type: "paragraph--capability", id: "p-a" },
    { type: "paragraph--capability", id: "p-b" },
  ];

  it("resolves vids, probes, PATCHes with meta, and reads the working-copy", async () => {
    backend.getEntity.mockImplementation(async ({ entityType, id, resourceVersion }) => {
      if (entityType === "paragraph") {
        return {
          id, entityType: "paragraph", bundle: "capability",
          fields: { drupal_internal__revision_id: id === "p-a" ? 11 : 12 },
        };
      }
      if (resourceVersion === "rel:working-copy") {
        return {
          ...publishedModerated(),
          status: false,
          fields: { moderation_state: "draft", drupal_internal__vid: 10 },
          relationships: {
            field_key_capabilities: [
              { id: "p-a", entityType: "paragraph", bundle: "capability", meta: { target_revision_id: 11 } },
              { id: "p-b", entityType: "paragraph", bundle: "capability", meta: { target_revision_id: 12 } },
            ],
          },
        };
      }
      return publishedModerated();
    });
    // PATCH body is the default revision — the #169 lie if we returned it as proof.
    backend.updateEntity.mockResolvedValue(publishedModerated());

    const out = await handlers.drupal_update_node({
      type: "article", id: "n1",
      relationships: { field_key_capabilities: { data: paras } },
    });

    expect(backend.rawQuery).toHaveBeenCalledTimes(2);
    const probe = backend.rawQuery.mock.calls[1][0];
    const probeData = JSON.parse(probe.options.body).data;
    expect(probeData).not.toHaveProperty("relationships");
    expect(probeData).not.toHaveProperty("attributes");
    expect(probeData.id).not.toBe("n1");
    const sent = backend.updateEntity.mock.calls[0][0];
    expect(sent.relationships.field_key_capabilities.data).toEqual([
      { type: "paragraph--capability", id: "p-a", meta: { target_revision_id: 11 } },
      { type: "paragraph--capability", id: "p-b", meta: { target_revision_id: 12 } },
    ]);
    expect(out.relationships.field_key_capabilities).toHaveLength(2);
    expect(out._revision.source).toBe("working-copy");
    expect(out._revision.relationshipsUnverified).toBeUndefined();
  });

  it("does not call updateEntity when a paragraph GET 404s", async () => {
    backend.getEntity.mockImplementation(async ({ entityType }) => {
      if (entityType === "paragraph") return null;
      return publishedModerated();
    });
    await expect(handlers.drupal_update_node({
      type: "article", id: "n1",
      relationships: { field_key_capabilities: { data: paras } },
    })).rejects.toThrow(/target_revision_id/);
    expect(backend.updateEntity).not.toHaveBeenCalled();
    expect(backend.rawQuery).not.toHaveBeenCalled();
  });

  it("probe 400 aborts before the real payload; dryRun also fails", async () => {
    backend.getEntity.mockImplementation(async ({ resourceVersion }) => {
      if (resourceVersion === "rel:working-copy") {
        return { ...publishedModerated(), fields: { drupal_internal__vid: 2070 } };
      }
      return publishedModerated();
    });
    backend.rawQuery.mockRejectedValue(new Error("Drupal 409 stale or concurrent draft"));
    await expect(handlers.drupal_update_node({ type: "article", id: "n1", title: "T" }))
      .rejects.toThrow(/stale or concurrent|#166/);
    expect(backend.updateEntity).not.toHaveBeenCalled();

    await expect(handlers.drupal_update_node({ type: "article", id: "n1", title: "T", dryRun: true }))
      .rejects.toThrow(/stale or concurrent|#166/);
    expect(backend.updateEntity).not.toHaveBeenCalled();
  });

  it("marks the response unverified when relationships were sent but no working-copy is addressable", async () => {
    backend.getEntity.mockImplementation(async ({ entityType, resourceVersion }) => {
      if (entityType === "paragraph") {
        return { id: "p-a", entityType: "paragraph", bundle: "capability", fields: { drupal_internal__revision_id: 11 } };
      }
      if (resourceVersion === "rel:working-copy") {
        throw new Error("Drupal 403: No pending revision for moderated entity.");
      }
      return publishedModerated();
    });
    backend.updateEntity.mockResolvedValue(publishedModerated());
    const out = await handlers.drupal_update_node({
      type: "article", id: "n1",
      relationships: { field_key_capabilities: { data: [paras[0]] } },
    });
    expect(out._revision.relationshipsUnverified).toBe(true);
    // Canonical/PATCH body still has the old single ref — not accepted as proof.
    expect(out.relationships.field_key_capabilities).toHaveLength(1);
    expect(out.relationships.field_key_capabilities[0].id).toBe("old-1");
  });
});

describe("#166 iterative working-copy PATCH", () => {
  const live = () => canonicalNode({
    title: "Published",
    status: true,
    url: "/published",
    fields: { moderation_state: "published", drupal_internal__vid: 1500, body: { value: "B" } },
  });
  const draft = (vid = 1510) => canonicalNode({
    title: "CTA pass",
    status: false,
    url: "/draft-alias",
    fields: { moderation_state: "draft", drupal_internal__vid: vid, body: { value: "B" } },
  });

  function mockNoWorkingCopy() {
    backend.getEntity.mockImplementation(async ({ resourceVersion }) => {
      if (resourceVersion === "rel:working-copy") {
        throw new Error("Drupal 403: No pending revision for moderated entity.");
      }
      return live();
    });
  }

  function mockWorkingCopy({ id = "n1" } = {}) {
    backend.getEntity.mockImplementation(async ({ resourceVersion }) => {
      if (resourceVersion === "rel:working-copy") return { ...draft(), id };
      return live();
    });
    backend.rawQuery.mockImplementation(async ({ options }) => {
      if (options.headers?.["X-MCP-Draft-Preflight"] === "1") {
        return { meta: { draft_preflight: true, live: 1500, working: 1510 } };
      }
      return { data: { ...draft(), type: "node--article" } };
    });
  }

  it("published with no working copy PATCHes the canonical URL", async () => {
    mockNoWorkingCopy();
    backend.updateEntity.mockResolvedValue(live());
    await handlers.drupal_update_node({ type: "article", id: "n1", title: "First draft" });
    expect(backend.createEntity).not.toHaveBeenCalled();
    expect(backend.updateEntity).toHaveBeenCalledTimes(1);
    const sent = backend.updateEntity.mock.calls[0][0];
    expect(sent).not.toHaveProperty("resourceVersion");
    expect(backend.rawQuery.mock.calls[0][0].path).toMatch(/mcp-translations$/);
    expect(backend.rawQuery.mock.calls[1][0].path).toBe("/jsonapi/node/article/n1");
  });

  it("addressable working copy uses the governed endpoint without canonical PATCH", async () => {
    mockWorkingCopy();
    backend.updateEntity.mockResolvedValue(draft());
    const out = await handlers.drupal_update_node({ type: "article", id: "n1", title: "CTA pass" });
    expect(backend.createEntity).not.toHaveBeenCalled();
    expect(backend.updateEntity).not.toHaveBeenCalled();
    expect(backend.rawQuery).toHaveBeenCalledTimes(2);
    expect(backend.rawQuery.mock.calls[1][0].path).toMatch(/\/mcp-draft$/);
    expect(out.title).toBe("CTA pass");
    expect(out.status).toBe(false);
    expect(out.url).toBe("/draft-alias");
    expect(out._revisions).toEqual({ live: 1500, working: 1510 });
  });

  it("dryRun with a working copy probes the working-copy URL", async () => {
    mockWorkingCopy();
    const out = await handlers.drupal_update_node({ type: "article", id: "n1", title: "CTA", dryRun: true });
    expect(out.dryRun).toBe(true);
    expect(backend.updateEntity).not.toHaveBeenCalled();
    expect(backend.rawQuery.mock.calls[0][0].path).toContain("/mcp-draft");
    expect(backend.rawQuery.mock.calls[0][0].path).not.toBe("/jsonapi/node/article/n1");
    // #336: the draft endpoint evaluated the real fields, so the preview may say so.
    expect(out.checks).toMatchObject({ serverPreflight: "sentinel_draft", fieldAccess: "checked", entityValidation: "checked" });
    expect(out).not.toHaveProperty("caveat");
  });

  it("dryRun on a moderated node with no draft says the core probe did not evaluate the fields (#336)", async () => {
    mockNoWorkingCopy();
    const out = await handlers.drupal_update_node({ type: "article", id: "n1", title: "First draft", dryRun: true });
    expect(backend.updateEntity).not.toHaveBeenCalled();
    expect(out.checks).toMatchObject({
      serverPreflight: "core_patch_guard", revisionGuard: "checked",
      fieldAccess: "not_checked", entityValidation: "not_checked",
    });
    expect(out.caveat).toMatch(/field access/i);
    expect(out).not.toHaveProperty("writable");
    // The probe carried no attributes: it cannot have evaluated the title.
    const probe = backend.rawQuery.mock.calls.find(([q]) => q.options?.method === "PATCH" && q.path === "/jsonapi/node/article/n1");
    expect(JSON.parse(probe[0].options.body).data).not.toHaveProperty("attributes");
  });

  it("dryRun fails when the working-copy probe 400s — it does not report success", async () => {
    mockWorkingCopy();
    backend.rawQuery.mockRejectedValue(new Error("Drupal 409 stale or concurrent draft"));
    await expect(handlers.drupal_update_node({ type: "article", id: "n1", title: "CTA", dryRun: true }))
      .rejects.toThrow(/stale or concurrent|#166/i);
    expect(backend.updateEntity).not.toHaveBeenCalled();
    expect(backend.rawQuery.mock.calls[0][0].path).toContain("/mcp-draft");
  });

  it("working copy does not resolve plus core 400 keeps the #201 stray-revision message", async () => {
    mockNoWorkingCopy();
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (path.endsWith("/mcp-translations")) throw new Error("Drupal 404 inventory unavailable");
      throw WC_400;
    });
    await expect(handlers.drupal_update_node({ type: "article", id: "n1", title: "T" }))
      .rejects.toThrow(/revision surgery|#201/);
    expect(backend.updateEntity).not.toHaveBeenCalled();
  });

  it("refuses a stale working-copy write and does not retry the canonical URL", async () => {
    mockWorkingCopy();
    backend.rawQuery.mockResolvedValueOnce({ meta: { draft_preflight: true, live: 1500, working: 1510 } })
      .mockRejectedValueOnce(new Error("Drupal 409 stale or concurrent draft"));
    await expect(handlers.drupal_update_node({ type: "article", id: "n1", title: "CTA" }))
      .rejects.toThrow(/stale or concurrent|#166/i);
    expect(backend.updateEntity).not.toHaveBeenCalled();
    expect(backend.rawQuery).toHaveBeenCalledTimes(2);
  });

  it("refuses when the working-copy id does not match the target", async () => {
    mockWorkingCopy({ id: "other-node" });
    await expect(handlers.drupal_update_node({ type: "article", id: "n1", title: "CTA" }))
      .rejects.toThrow(/does not match|ambiguous|#166/i);
    expect(backend.updateEntity).not.toHaveBeenCalled();
    expect(backend.createEntity).not.toHaveBeenCalled();
  });
});

describe("#168 honor field allowed_formats on node writes", () => {
  const IMPACT = "field_mission_impact";

  it("refuses a disallowed explicit format on a fields value before createEntity", async () => {
    mockFieldDefs({ [IMPACT]: fieldDef(IMPACT, ["headless_clean"]) });
    await expect(handlers.drupal_create_node({
      type: "solution", title: "T",
      fields: { [IMPACT]: { value: "<p>x</p>", format: "full_html" } },
    })).rejects.toThrow(/field_mission_impact[\s\S]*full_html[\s\S]*headless_clean/s);
    expect(backend.createEntity).not.toHaveBeenCalled();
  });

  it("defaults an omitted format to the single allowed format for a string field", async () => {
    mockFieldDefs({ [IMPACT]: fieldDef(IMPACT, ["headless_clean"]) });
    await handlers.drupal_create_node({
      type: "solution", title: "T",
      fields: { [IMPACT]: "<p>x</p>" },
    });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.attributes[IMPACT]).toEqual({ value: "<p>x</p>", format: "headless_clean" });
  });

  it("defaults an omitted format on a { value } object to the single allowed format", async () => {
    mockFieldDefs({ [IMPACT]: fieldDef(IMPACT, ["headless_clean"]) });
    await handlers.drupal_create_node({
      type: "solution", title: "T",
      fields: { [IMPACT]: { value: "<p>x</p>" } },
    });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.attributes[IMPACT]).toEqual({ value: "<p>x</p>", format: "headless_clean" });
  });

  it("accepts an explicit format that is on the allowed list", async () => {
    mockFieldDefs({ [IMPACT]: fieldDef(IMPACT, ["headless_clean"]) });
    await handlers.drupal_create_node({
      type: "solution", title: "T",
      fields: { [IMPACT]: { value: "<p>x</p>", format: "headless_clean" } },
    });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.attributes[IMPACT].format).toBe("headless_clean");
  });

  it("uses site defaultTextFormat when it is one of several allowed formats", async () => {
    const { getSiteConfig } = await import("../../src/lib/config.js");
    getSiteConfig.mockReturnValueOnce({
      _name: "d", baseUrl: "https://x", security: {}, defaultTextFormat: "basic_html",
    });
    mockFieldDefs({ [IMPACT]: fieldDef(IMPACT, ["basic_html", "restricted_html"]) });
    await handlers.drupal_create_node({
      type: "solution", title: "T",
      fields: { [IMPACT]: { value: "<p>x</p>" } },
    });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.attributes[IMPACT].format).toBe("basic_html");
  });

  it("refuses an omitted format when the site default is not in the allowed list", async () => {
    const { getSiteConfig } = await import("../../src/lib/config.js");
    getSiteConfig.mockReturnValueOnce({
      _name: "d", baseUrl: "https://x", security: {}, defaultTextFormat: "full_html",
    });
    mockFieldDefs({ [IMPACT]: fieldDef(IMPACT, ["headless_clean", "basic_html"]) });
    await expect(handlers.drupal_create_node({
      type: "solution", title: "T",
      fields: { [IMPACT]: { value: "<p>x</p>" } },
    })).rejects.toThrow(/field_mission_impact[\s\S]*headless_clean[\s\S]*basic_html/s);
    expect(backend.createEntity).not.toHaveBeenCalled();
  });

  it("applies the same allowed_formats check to the top-level body format", async () => {
    mockFieldDefs({ body: fieldDef("body", ["headless_clean"], "text_with_summary") });
    await expect(handlers.drupal_create_node({
      type: "solution", title: "T", body: "<p>x</p>", format: "full_html",
    })).rejects.toThrow(/body[\s\S]*full_html[\s\S]*headless_clean/s);
    expect(backend.createEntity).not.toHaveBeenCalled();
  });

  it("defaults body format to the single allowed format when omitted", async () => {
    mockFieldDefs({ body: fieldDef("body", ["headless_clean"], "text_with_summary") });
    await handlers.drupal_create_node({ type: "solution", title: "T", body: "<p>x</p>" });
    const arg = backend.createEntity.mock.calls[0][0];
    expect(arg.attributes.body.format).toBe("headless_clean");
  });

  it("refuses a disallowed format on dryRun without calling createEntity", async () => {
    mockFieldDefs({ [IMPACT]: fieldDef(IMPACT, ["headless_clean"]) });
    await expect(handlers.drupal_create_node({
      type: "solution", title: "T", dryRun: true,
      fields: { [IMPACT]: { value: "<p>x</p>", format: "full_html" } },
    })).rejects.toThrow(/field_mission_impact[\s\S]*full_html[\s\S]*headless_clean/s);
    expect(backend.createEntity).not.toHaveBeenCalled();
  });

  it("shows the defaulted format on dryRun attributes", async () => {
    mockFieldDefs({ [IMPACT]: fieldDef(IMPACT, ["headless_clean"]) });
    const out = await handlers.drupal_create_node({
      type: "solution", title: "T", dryRun: true,
      fields: { [IMPACT]: { value: "<p>x</p>" } },
    });
    expect(out.dryRun).toBe(true);
    expect(out.attributes[IMPACT]).toEqual({ value: "<p>x</p>", format: "headless_clean" });
    expect(backend.createEntity).not.toHaveBeenCalled();
  });

  it("refuses a disallowed format on update before updateEntity", async () => {
    mockFieldDefs({ [IMPACT]: fieldDef(IMPACT, ["headless_clean"]) });
    await expect(handlers.drupal_update_node({
      type: "solution", id: "n1",
      fields: { [IMPACT]: { value: "<p>x</p>", format: "full_html" } },
    })).rejects.toThrow(/field_mission_impact[\s\S]*full_html[\s\S]*headless_clean/s);
    expect(backend.updateEntity).not.toHaveBeenCalled();
  });

  it("defaults an omitted format on update dryRun attributes", async () => {
    mockFieldDefs({ [IMPACT]: fieldDef(IMPACT, ["headless_clean"]) });
    const out = await handlers.drupal_update_node({
      type: "solution", id: "n1", dryRun: true,
      fields: { [IMPACT]: "<p>x</p>" },
    });
    expect(out.dryRun).toBe(true);
    expect(out.attributes[IMPACT]).toEqual({ value: "<p>x</p>", format: "headless_clean" });
    expect(backend.updateEntity).not.toHaveBeenCalled();
  });

  it("reuses the stored body format for the core-guard preview and the save (#327)", async () => {
    backend.getFieldDefinition.mockResolvedValue(null);
    backend.getEntity.mockImplementation(async ({ resourceVersion }) => {
      if (resourceVersion === "rel:working-copy") {
        throw new Error("Drupal 403: No pending revision for moderated entity.");
      }
      return canonicalNode({
        status: true,
        fields: {
          moderation_state: "published",
          drupal_internal__vid: 10,
          body: { value: "<p>Old</p>", format: "client_html" },
        },
      });
    });
    const preview = await handlers.drupal_update_node({
      type: "article", id: "n1", body: "<p>New</p>", moderationState: "draft", dryRun: true,
    });
    expect(preview.attributes.body).toEqual({ value: "<p>New</p>", format: "client_html" });
    expect(preview.checks.serverPreflight).toBe("core_patch_guard");
    expect(backend.updateEntity).not.toHaveBeenCalled();

    await handlers.drupal_update_node({
      type: "article", id: "n1", body: "<p>New</p>", moderationState: "draft",
    });
    expect(backend.updateEntity.mock.calls[0][0].attributes.body).toEqual({
      value: "<p>New</p>", format: "client_html",
    });
  });

  it("reuses the stored format for a one-element body array when moderation state is explicit (#429)", async () => {
    backend.getFieldDefinition.mockResolvedValue(null);
    backend.getEntity.mockImplementation(async ({ resourceVersion }) => {
      if (resourceVersion === "rel:working-copy") {
        throw new Error("Drupal 403: No pending revision for moderated entity.");
      }
      return canonicalNode({
        status: true,
        fields: {
          moderation_state: "published",
          drupal_internal__vid: 10,
          body: { value: "<p>Old</p>", format: "client_html" },
        },
      });
    });
    const preview = await handlers.drupal_update_node({
      type: "article", id: "n1", moderationState: "draft", dryRun: true,
      fields: { body: [{ value: "<p>New</p>" }] },
    });
    expect(preview.attributes.body).toEqual([{ value: "<p>New</p>", format: "client_html" }]);
    expect(backend.updateEntity).not.toHaveBeenCalled();
  });

  it("refuses an omitted body format on the core-guard path when it is not allowed (#327)", async () => {
    mockFieldDefs({ body: fieldDef("body", ["client_html", "basic_html"], "text_with_summary") });
    const { getSiteConfig } = await import("../../src/lib/config.js");
    getSiteConfig.mockReturnValueOnce({
      _name: "d", baseUrl: "https://x", security: {}, defaultTextFormat: "full_html",
    });
    backend.getEntity.mockImplementation(async ({ resourceVersion }) => {
      if (resourceVersion === "rel:working-copy") {
        throw new Error("Drupal 403: No pending revision for moderated entity.");
      }
      return canonicalNode({
        status: true,
        fields: {
          moderation_state: "published",
          body: { value: "<p>Old</p>", format: "client_html" },
        },
      });
    });
    await expect(handlers.drupal_update_node({
      type: "article", id: "n1", body: "<p>New</p>", moderationState: "draft", dryRun: true,
    })).rejects.toThrow(/body[\s\S]*full_html[\s\S]*client_html/s);
    expect(backend.updateEntity).not.toHaveBeenCalled();
  });

  it("refuses field_summary headless_clean when context allows only plain_text (#429)", async () => {
    rememberSolutionFormats({
      field_summary: { type: "text_long", allowed_formats: ["plain_text"] },
    });
    await expect(handlers.drupal_update_node({
      type: "solution", id: "n1",
      fields: { field_summary: { value: "Deck", format: "headless_clean" } },
    })).rejects.toThrow(/field_summary[\s\S]*headless_clean[\s\S]*plain_text/s);
    expect(backend.updateEntity).not.toHaveBeenCalled();
    expect(backend.createEntity).not.toHaveBeenCalled();
  });

  it("defaults an omitted field_summary format to the single context format (#429)", async () => {
    rememberSolutionFormats({
      field_summary: { type: "text_long", allowed_formats: ["plain_text"] },
    });
    const out = await handlers.drupal_update_node({
      type: "solution", id: "n1", dryRun: true,
      fields: { field_summary: "Deck" },
    });
    expect(out.dryRun).toBe(true);
    expect(out.attributes.field_summary).toEqual({ value: "Deck", format: "plain_text" });
    expect(backend.updateEntity).not.toHaveBeenCalled();
  });

  it("keeps an explicit format when context omits allowed_formats (#429)", async () => {
    rememberSolutionFormats({
      field_summary: { type: "text_long" },
    });
    const out = await handlers.drupal_update_node({
      type: "solution", id: "n1", dryRun: true,
      fields: { field_summary: { value: "Deck", format: "headless_clean" } },
    });
    expect(out.attributes.field_summary.format).toBe("headless_clean");
    expect(backend.updateEntity).not.toHaveBeenCalled();
  });

  it("refuses a disallowed format sent as a one-element list (#429)", async () => {
    rememberSolutionFormats({
      field_summary: { type: "text_long", allowed_formats: ["plain_text"] },
    });
    await expect(handlers.drupal_create_node({
      type: "solution", title: "T",
      fields: { field_summary: [{ value: "Deck", format: "headless_clean" }] },
    })).rejects.toThrow(/field_summary[\s\S]*headless_clean[\s\S]*plain_text/s);
    expect(backend.createEntity).not.toHaveBeenCalled();
  });
});

describe("update_node after revise over a working copy (#400)", () => {
  it("refuses a carried published default language instead of pointing at revise", async () => {
    backend.getEntity.mockImplementation(async ({ resourceVersion }) => {
      if (resourceVersion === "rel:working-copy") {
        throw new Error("Drupal 403: No pending revision for moderated entity.");
      }
      return canonicalNode({
        status: true,
        fields: { moderation_state: "published", drupal_internal__vid: 3141 },
      });
    });
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return {
          meta: {
            defaultLangcode: "en",
            operations: ["create_translation", "revise_published_translation", "revise_over_working_copy"],
            live: {
              vid: "3141",
              translations: [
                { langcode: "en", default: true, status: true, moderation_state: "published" },
                { langcode: "es", default: false, status: true, moderation_state: "published" },
              ],
            },
            working: {
              vid: "3171",
              translations: [
                { langcode: "en", default: true, status: false, moderation_state: "published" },
                { langcode: "es", default: false, status: false, moderation_state: "draft" },
              ],
            },
          },
        };
      }
      throw new Error("must not PATCH or draft-write a carried published language");
    });
    await expect(handlers.drupal_update_node({
      type: "basic_page", id: "n1", title: "Federal", moderationState: "draft", dryRun: true,
    })).rejects.toThrow(/3626919|#400|Publish or discard/);
    await expect(handlers.drupal_update_node({
      type: "basic_page", id: "n1", langcode: "en", title: "Federal", moderationState: "draft", dryRun: true,
    })).rejects.toThrow(/3626919|#400|Publish or discard/);
    expect(backend.updateEntity).not.toHaveBeenCalled();
  });
});

describe("drupal_update_node components policy", () => {
  const HERO = "11111111-1111-4111-8111-111111111111";

  it("applies the paragraph write policy to each component before any request", async () => {
    const { resolveSecurityConfig } = await import("../../src/lib/security.js");
    resolveSecurityConfig.mockReturnValueOnce({
      readOnly: false, allowDestructive: true, allowPublish: true,
      allowedEntityTypes: null, deniedEntityTypes: ["paragraph"],
      globalRedactedFields: [], entityRules: {},
    });
    await expect(handlers.drupal_update_node({
      type: "article", id: "n1", moderationState: "draft", dryRun: true,
      components: [{ id: HERO, type: "p_hero", attributes: { field_title: "x" } }],
    })).rejects.toThrow(/paragraph/);
    expect(backend.rawQuery).not.toHaveBeenCalled();
  });

  it("keeps the component report and summary warning on a minimal response", async () => {
    const HEROX = "11111111-1111-4111-8111-111111111111";
    backend.getEntity.mockImplementation(async ({ entityType, resourceVersion }) => {
      if (entityType === "paragraph") return { id: HEROX, fields: { field_title: "x" } };
      const pin = resourceVersion ? 7 : 5;
      return canonicalNode({ relationships: { field_components: [{ id: HEROX, type: "paragraph--p_hero", meta: { target_revision_id: pin } }] } });
    });
    backend.getEntitySchema.mockResolvedValue(schemaWithBody("text_with_summary"));
    backend.rawQuery.mockImplementation(async ({ path, options }) => {
      if (path.endsWith("/mcp-translations")) {
        return { meta: { defaultLangcode: "en", live: { vid: "10", translations: [] }, working: null, operations: ["open_draft", "draft_components"] } };
      }
      if (options.headers["X-MCP-Draft-Preflight"] === "1") {
        return { meta: { draft_preflight: true, live: "10", working: "", operation: "open_draft" } };
      }
      return { data: { id: "n1", type: "node--article", attributes: { drupal_internal__vid: 12 } } };
    });
    const out = await handlers.drupal_update_node({
      type: "article", id: "n1", moderationState: "draft", body: "B", summary: "S", returning: "minimal",
      components: [{ id: HEROX, type: "p_hero", attributes: { field_title: "x" } }],
    });
    expect(out._components).toEqual([{ id: HEROX, type: "paragraph--p_hero", livePin: "5", workingPin: "7", verified: ["field_title"] }]);
    expect(out._revisions).toEqual({ live: "10", working: 12 });
    expect(out._warnings?.length).toBeGreaterThan(0);
  });

  it("refuses malformed components before any request", async () => {
    await expect(handlers.drupal_update_node({
      type: "article", id: "n1", moderationState: "draft",
      components: [{ id: "not-a-uuid", type: "p_hero", attributes: { field_title: "x" } }],
    })).rejects.toThrow(/UUID/);
    expect(backend.rawQuery).not.toHaveBeenCalled();
  });
});
