/**
 * The `source-governed` preset (#616): content policy belongs to MCP Sentinel,
 * the connector keeps its own technical limits.
 *
 * Failure modes these tests exist for, written before the tests:
 *
 *  1. The preset is used without requireGovernance and writes go out ungoverned:
 *     at load, after a caller swallowed the load error, through a direct
 *     resolve, or with explicit permissive keys beside it.
 *  2. Sentinel is not ready or not reachable and a write goes out anyway.
 *  3. A secret, account or governance type becomes reachable because there is
 *     no allowlist, or because the operator added a denylist entry.
 *  4. Raw GraphQL becomes reachable, or a config write goes out without the
 *     mcp_config scope, to core.extension, or past an explicit opt-out.
 *  5. A caller without mcp_write writes.
 *  6. allowDestructive / allowPublish expose something that is not content.
 *  7. A create that says nothing about publication goes live.
 *  8. A stated publish is stored as a draft and reported as a success.
 *  9. Sentinel's refusal reaches the caller as an unexplained failure.
 * 10. Status output claims a permission only Sentinel can know.
 * 11. Another preset changes.
 *
 * Calls go through the real config loader and callTool(); only the network is
 * faked, so what is asserted is what would have reached Drupal.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("node-fetch", () => ({ default: vi.fn() }));

const dir = mkdtempSync(join(tmpdir(), "mcp-source-governed-"));

function writeConfig(name, sites) {
  const file = join(dir, name);
  writeFileSync(file, JSON.stringify({ defaultSite: Object.keys(sites)[0], sites }));
  return file;
}

const siteConfig = (security, over = {}) => ({
  baseUrl: "https://drupal.example.test",
  apiToken: "t",
  api: "jsonapi",
  requireGovernance: true,
  security,
  ...over,
});

const drushSsh = { host: "h", user: "u", keyPath: "~/.ssh/k", drupalRoot: "/var/www/html/web" };

vi.stubEnv("MCP_CONFIG_FILE", writeConfig("governed.json", {
  governed: siteConfig({ preset: "source-governed" }, { drushSsh }),
  extraDeny: siteConfig({ preset: "source-governed", deniedEntityTypes: ["webform_submission"] }),
  noDelete: siteConfig({ preset: "source-governed", allowDestructive: false }),
  explicitDelete: siteConfig({ preset: "source-governed", allowDestructive: true }, { drushSsh }),
  scoped: siteConfig({ preset: "source-governed" }, {
    apiToken: undefined,
    oauth: { clientId: "c", clientSecret: "s", scopes: ["mcp_read", "mcp_write"] },
  }),
}));

const { default: fetch } = await import("node-fetch");
const { callTool } = await import("../../src/lib/dispatch.js");
const { clearGovernanceCache } = await import("../../src/lib/governance.js");
const { principalMayUseTool, runWithIdentity } = await import("../../src/lib/principal.js");
const { getSecuritySummary, resolveSecurityConfig } = await import("../../src/lib/security.js");
const { verifyStatic } = await import("../../src/lib/verify.js");
const { runDoctor } = await import("../../src/lib/doctor.js");
const { allDefinitions } = await import("../../src/tools/index.js");

const UUID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

function response(status, body) {
  const text = body === null ? "" : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "application/vnd.api+json" },
    json: async () => JSON.parse(text),
    text: async () => text,
  };
}

function requestOf(url, options = {}) {
  const json = typeof options.body === "string" && options.body.startsWith("{");
  return { method: options.method ?? "GET", url: String(url), body: json ? JSON.parse(options.body) : null };
}

/** Answer readiness with `ready`; hand every other request to `drupal`. */
function network({ ready = response(200, { contract_ready: true, reason: null }), drupal } = {}) {
  vi.mocked(fetch).mockImplementation(async (url, options = {}) => {
    if (String(url).endsWith("/drupal-mcp/readiness")) {
      if (ready instanceof Error) throw ready;
      return ready;
    }
    return drupal ? drupal(requestOf(url, options)) : response(200, { data: [] });
  });
}

/** Requests that reached Drupal, readiness excluded. */
const sent = () => vi.mocked(fetch).mock.calls
  .map(([url, options]) => requestOf(url, options))
  .filter(({ url }) => !url.endsWith("/drupal-mcp/readiness"));

/** A Drupal that stores what it is sent. */
const store = ({ method, body }) => (method === "DELETE"
  ? response(204, null)
  : response(200, { data: { type: body?.data?.type ?? "node--page", id: UUID, attributes: body?.data?.attributes ?? {} } }));

const denied = (status, detail) => () => response(status, { errors: [{ status: String(status), detail }] });

const textOf = (result) => result.content[0].text;

beforeEach(() => {
  vi.mocked(fetch).mockReset();
  clearGovernanceCache();
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("without requireGovernance", () => {
  it.each([undefined, false, "true", 1])("refuses to load when requireGovernance is %j", async (requireGovernance) => {
    const file = writeConfig("ungoverned.json", { bad: siteConfig({ preset: "source-governed" }, { requireGovernance }) });
    vi.resetModules();
    vi.stubEnv("MCP_CONFIG_FILE", file);
    try {
      const fresh = await import("../../src/lib/config.js");
      expect(() => fresh.loadConfig()).toThrow(/site "bad".*"requireGovernance": true/);
      // loadConfig() keeps the parsed config, so a caller that swallowed the
      // error can still reach the site. It must be read-only.
      const site = fresh.getSiteConfig("bad");
      const { resolveSecurityConfig: resolve } = await import("../../src/lib/security.js");
      expect(resolve(site)).toMatchObject({ readOnly: true, allowDestructive: false, allowPublish: false });
    } finally {
      vi.stubEnv("MCP_CONFIG_FILE", join(dir, "governed.json"));
      vi.resetModules();
    }
  });

  it("resolves like production-strict, whatever permissive keys sit beside the preset", () => {
    const strict = resolveSecurityConfig({ security: { preset: "production-strict" } });
    const refused = resolveSecurityConfig({
      security: {
        preset: "source-governed",
        readOnly: false, allowDestructive: true, allowPublish: true,
        allowGraphql: true, allowGraphqlMutations: true,
        allowConfigRead: true, allowConfigWrite: true,
        allowCoreExtensionChange: true, allowProtectedModuleUninstall: ["mcp_sentinel"],
      },
    });
    expect(refused).toEqual({ ...strict, deniedEntityTypes: refused.deniedEntityTypes });
    expect(refused.deniedEntityTypes).toEqual(expect.arrayContaining(strict.deniedEntityTypes));
  });

  it("still applies the keys that narrow access", () => {
    const refused = resolveSecurityConfig({
      security: { preset: "source-governed", allowedEntityTypes: ["node"], deniedEntityTypes: ["media"], globalRedactedFields: ["field_x"] },
    });
    expect(refused.allowedEntityTypes).toEqual(["node"]);
    expect(refused.deniedEntityTypes).toEqual(expect.arrayContaining(["media", "user", "key"]));
    expect(refused.globalRedactedFields).toEqual(expect.arrayContaining(["mail", "field_x"]));
  });

  it("is reported by verify, doctor and the security summary", async () => {
    const site = { ...siteConfig({ preset: "source-governed" }), requireGovernance: undefined };
    const finding = verifyStatic({ defaultSite: "bad", sites: { bad: site } })
      .checks.find(({ id }) => id === "entitlement");
    expect(finding.status).toBe("fail");
    expect(JSON.stringify(finding)).toContain("requireGovernance");

    const report = await runDoctor({ site: { ...site, _name: "bad" }, env: {}, fetch: async () => response(200, {}) });
    expect(report.checks.find(({ id }) => id === "allowlist")).toMatchObject({ status: "fail" });

    expect(getSecuritySummary(site)).toMatchObject({ readOnly: true, presetError: expect.stringContaining("requireGovernance") });
  });
});

describe("readiness comes first", () => {
  it.each([
    ["not ready", response(503, { contract_ready: false, reason: "no_designated_consumer" }), "no_designated_consumer"],
    ["not installed", response(404, {}), "sentinel_unavailable"],
    ["unreachable", new Error("ECONNREFUSED"), "sentinel_unreachable"],
  ])("sends no write when Sentinel is %s", async (_label, ready, reason) => {
    network({ ready, drupal: store });
    for (const [tool, args] of [
      ["drupal_create_node", { type: "page", title: "x" }],
      ["drupal_delete_node", { type: "page", id: UUID }],
      ["drupal_entity_delete", { entityType: "node", bundle: "page", id: UUID }],
      ["drupal_entity_create", { entityType: "node", bundle: "page", attributes: { title: "x", status: true } }],
    ]) {
      const result = await callTool(tool, { site: "governed", ...args });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(reason);
    }
    expect(sent()).toEqual([]);
  });
});

describe("requests forwarded for Sentinel to decide", () => {
  it("sends a delete and a stated publish", async () => {
    network({ drupal: store });
    expect((await callTool("drupal_delete_node", { site: "governed", type: "page", id: UUID })).isError).toBeUndefined();
    expect((await callTool("drupal_entity_create", {
      site: "governed", entityType: "event", bundle: "event", attributes: { title: "x", status: true },
    })).isError).toBeUndefined();
    const writes = sent().filter(({ method }) => method !== "GET");
    expect(writes.map(({ method }) => method)).toEqual(["DELETE", "POST"]);
    expect(writes[1].body.data.attributes.status).toBe(true);
  });

  it("returns Sentinel's refusal with its status and reason", async () => {
    network({ drupal: denied(403, "MCP access is denied.") });
    const gone = await callTool("drupal_delete_node", { site: "governed", type: "page", id: UUID });
    expect(gone.isError).toBe(true);
    expect(textOf(gone)).toContain("403");
    expect(textOf(gone)).toContain("MCP access is denied.");

    network({ drupal: denied(422, "Publishing is denied by MCP Sentinel policy.") });
    const live = await callTool("drupal_create_node", { site: "governed", type: "page", title: "x", status: true });
    expect(live.isError).toBe(true);
    expect(textOf(live)).toContain("Publishing is denied by MCP Sentinel policy.");
  });

  it("does not store a draft and report success when a publish is refused on moderated content", async () => {
    const moderated = ({ method, body }) => (method === "POST" && "status" in body.data.attributes
      ? denied(403, "The current user is not allowed to POST the selected field (status). Cannot edit the published field of moderated entities.")()
      : store({ method, body }));
    network({ drupal: moderated });
    const result = await callTool("drupal_create_node", { site: "governed", type: "page", title: "x", status: true });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/Nothing was written.*moderation state/);
    expect(sent().filter(({ method }) => method === "POST")).toHaveLength(1);

    // The unpublished default still falls back: a draft is what was asked for.
    vi.mocked(fetch).mockClear();
    const draft = await callTool("drupal_create_node", { site: "governed", type: "page", title: "x" });
    expect(draft.isError).toBeUndefined();
    expect(sent().filter(({ method }) => method === "POST")).toHaveLength(2);
  });

  it.each([
    ["drupal_entity_create", { attributes: { label: "x" } }],
    ["drupal_bulk_create", { items: [{ attributes: { label: "x" } }] }],
  ])("%s creates a library item unpublished when the caller did not state a status", async (tool, args) => {
    network({ drupal: store });
    const target = { site: "governed", entityType: "paragraphs_library_item", bundle: "paragraphs_library_item" };
    await callTool(tool, { ...target, ...args });
    const [post] = sent().filter(({ method }) => method === "POST");
    expect(post.body.data.attributes.status).toBe(false);
  });
});

describe("technical limits that stay", () => {
  it.each([
    "user", "user_role", "oauth2_token", "oauth2_scope", "key", "consumer", "encryption_profile",
    "openid_connect_client", "mcp_tool_config", "mcp_policy_profile", "mcp_approval_request", "mcp_admin_grant",
  ])("denies %s for read, create, update and delete", async (entityType) => {
    network({ drupal: store });
    const target = { entityType, bundle: entityType };
    for (const site of ["governed", "extraDeny"]) {
      for (const [tool, args] of [
        ["drupal_entity_get", { id: UUID }],
        ["drupal_entity_create", { attributes: {} }],
        ["drupal_entity_update", { id: UUID, attributes: { x: 1 } }],
        ["drupal_entity_delete", { id: UUID }],
      ]) {
        const result = await callTool(tool, { site, ...target, ...args });
        expect(textOf(result)).toMatch(/^Access denied: .*deniedEntityTypes/);
      }
    }
    expect(sent()).toEqual([]);
  });

  it("refuses raw GraphQL and account tools", async () => {
    network({ drupal: store });
    for (const [tool, args] of [
      ["drupal_graphql", { query: "{ __typename }" }],
      ["drupal_graphql", { query: "mutation { x }" }],
      ["drupal_graphql_introspect", {}],
      ["drupal_create_user", { name: "a", mail: "a@example.test" }],
      ["drupal_update_user", { id: UUID, roles: [UUID] }],
      ["drupal_block_user", { id: UUID }],
    ]) {
      const result = await callTool(tool, { site: "governed", ...args });
      expect(textOf(result), tool).toMatch(/^Access denied: /);
    }
    expect(sent()).toEqual([]);
  });

  it("refuses a module uninstall, which Sentinel would never see, even with an explicit allowDestructive", async () => {
    network();
    for (const site of ["governed", "explicitDelete"]) {
      const result = await callTool("drupal_drush_module_disable", { site, moduleName: "devel" });
      expect(textOf(result)).toMatch(/^Access denied: Module "devel" cannot be uninstalled/);
    }
  });

  it("redacts credentials from what Sentinel lets through", async () => {
    network({ drupal: () => response(200, { data: { type: "node--page", id: UUID, attributes: { title: "x", field_api_key: "k", field_token: "t" } } }) });
    const result = await callTool("drupal_entity_get", { site: "governed", entityType: "node", bundle: "page", id: UUID });
    expect(result.structuredContent.fields).toMatchObject({ field_api_key: "[REDACTED]", field_token: "[REDACTED]" });
  });

  it("applies an explicit key that narrows the preset", async () => {
    network({ drupal: store });
    const result = await callTool("drupal_delete_node", { site: "noDelete", type: "page", id: UUID });
    expect(textOf(result)).toMatch(/^Access denied: Destructive operations/);
    expect(sent()).toEqual([]);
  });

  it("refuses a network write or delete from a caller without mcp_write", async () => {
    network({ drupal: store });
    const reader = { sub: "u", clientId: "c", scopes: ["mcp_read"], sites: ["governed"] };
    for (const [tool, args] of [
      ["drupal_create_node", { type: "page", title: "x" }],
      ["drupal_delete_node", { type: "page", id: UUID }],
      ["drupal_entity_delete", { entityType: "node", bundle: "page", id: UUID }],
    ]) {
      const result = await runWithIdentity(reader, () => callTool(tool, { site: "governed", ...args }), { surface: "network" });
      expect(result.isError).toBe(true);
    }
    expect(sent()).toEqual([]);
  });
});

describe("what the preset exposes and reports", () => {
  it("adds only config_set and the four content delete tools to what content-editor lists", () => {
    const identity = {
      sub: "u", clientId: "c", sites: ["s"],
      scopes: ["mcp_read", "mcp_write", "mcp_config", "mcp_config_read", "mcp_admin"],
    };
    const listed = (preset) => allDefinitions
      .map(({ name }) => name)
      .filter((name) => principalMayUseTool(name, identity, [{ _name: "s", ...siteConfig({ preset }) }], null));
    const before = new Set(listed("content-editor"));
    const after = listed("source-governed");
    expect(after.filter((name) => !before.has(name)).sort()).toEqual([
      "drupal_config_set", "drupal_delete_media", "drupal_delete_node", "drupal_delete_taxonomy_term", "drupal_entity_delete",
    ]);
    expect([...before].filter((name) => !after.includes(name))).toEqual([]);
  });

  it("never reports a content capability as granted", async () => {
    network({ drupal: () => response(200, { access_token: "t", expires_in: 3600 }) });
    const result = await callTool("drupal_mcp_whoami", { site: "scoped" });
    const { capabilities, contentPolicy } = JSON.parse(textOf(result));
    expect(Object.values(capabilities)).not.toContain(true);
    expect(capabilities).toMatchObject({ delete: "sentinel", publish: "sentinel", configRead: false, configWrite: false });
    expect(contentPolicy.decidedBy).toBe("mcp_sentinel");
  });

  it("says in governance status that Sentinel decides, ready or not", async () => {
    for (const ready of [undefined, response(503, { contract_ready: false, reason: "no_designated_consumer" })]) {
      clearGovernanceCache();
      network(ready ? { ready } : {});
      const [row] = (await callTool("drupal_governance_status", { site: "governed" })).structuredContent.sites;
      expect(row.ok).toBe(!ready);
      expect(row.contentPolicy).toMatchObject({ decidedBy: "mcp_sentinel" });
    }
  });
});

describe("other presets", () => {
  const others = ["auditor", "production-strict", "content-editor", "write-plane", "config-editor", "development"];

  it.each(others)("%s ignores requireGovernance and still lets deniedEntityTypes replace its list", (preset) => {
    const security = { preset, deniedEntityTypes: ["media"] };
    const resolved = resolveSecurityConfig({ security });
    expect(resolveSecurityConfig({ requireGovernance: true, security })).toEqual(resolved);
    expect(resolved.deniedEntityTypes).toEqual(["media"]);
    expect(resolved).not.toHaveProperty("sourceGoverned");
    expect(getSecuritySummary({ requireGovernance: true, security })).not.toHaveProperty("contentPolicy");
  });
});
