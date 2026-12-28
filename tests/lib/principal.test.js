import { describe, expect, it } from "vitest";
import {
  assertPrincipalEntitlement,
  callerTargetHints,
  filterPromptsByPrincipal,
  filterResourcesByPrincipal,
  filterToolsByPrincipal,
  principalHasScope,
  principalMayUseTool,
  LOCAL_OPERATOR,
  requiredScopeForCall,
  requiredScopeForTool,
  UNTABLED_FAMILY_SCOPE_DENIAL,
  resolveAuthoritativeTarget,
  resolveGrantedSiteNames,
  resolveActor,
  resolvePolicy,
  runWithIdentity,
  getRequestIdentity,
  visibleSiteTargets,
} from "../../src/lib/principal.js";
import { SecurityError } from "../../src/lib/security.js";
import { requiredScopesForTool } from "../../src/lib/tool-scopes.js";

const prod = {
  _name: "production",
  baseUrl: "https://drupal.example.com",
  requireGovernance: true,
  oauth: { scopes: ["mcp_read", "mcp_write"] },
  security: { preset: "content-editor" },
};
const staging = {
  _name: "staging",
  baseUrl: "https://drupal-staging.example.com",
  requireGovernance: true,
  oauth: { scopes: ["mcp_read", "mcp_write"] },
  security: { preset: "content-editor" },
};
const development = {
  _name: "development",
  baseUrl: "https://drupal.example.test",
  requireGovernance: true,
  oauth: { scopes: ["mcp_read", "mcp_write", "mcp_config"] },
  security: { preset: "config-editor" },
};
const breakGlass = {
  _name: "break-glass",
  baseUrl: "https://localhost:8443",
  oauth: { scopes: ["mcp_read", "mcp_write", "mcp_config", "mcp_admin"] },
  security: { preset: "development" },
  drushSsh: { rawSql: "governed" },
};

const sites = [prod, staging, development, breakGlass];
const names = sites.map((site) => site._name);

const identity = (over = {}) => ({
  sub: "agent-1",
  clientId: "content-agent",
  scopes: ["mcp_read", "mcp_write"],
  sites: null,
  ...over,
});

const defs = [
  { name: "drupal_list_sites" },
  { name: "drupal_governance_status" },
  { name: "drupal_get_node" },
  { name: "drupal_create_node" },
  { name: "drupal_entity_create" },
  { name: "drupal_config_get" },
  { name: "drupal_config_set" },
  { name: "drupal_graphql" },
  { name: "drupal_drush_sql_query" },
];

describe("requiredScopeForTool", () => {
  it("maps operations onto inbound scopes and special-cases entity writes", () => {
    expect(requiredScopeForTool("drupal_list_sites")).toBeNull();
    expect(requiredScopeForTool("drupal_get_node")).toBe("mcp_read");
    expect(requiredScopeForTool("drupal_create_node")).toBe("mcp_write");
    expect(requiredScopeForTool("drupal_entity_create")).toBe("mcp_write");
    expect(requiredScopeForTool("drupal_entity_delete")).toBe("mcp_write");
    expect(requiredScopeForTool("drupal_config_get")).toBe("mcp_config_read");
    // config:export writes the sync directory, so a read-only config scope
    // must not reach it.
    expect(requiredScopeForTool("drupal_drush_config_export")).toBe("mcp_config");
    expect(requiredScopeForTool("drupal_drush_config_status")).toBe("mcp_config_read");
    expect(requiredScopeForTool("drupal_config_set")).toBe("mcp_config");
    expect(requiredScopeForTool("drupal_drush_config_import")).toBe("mcp_config");
    expect(requiredScopeForTool("drupal_drush_sql_query")).toBe("mcp_admin");
  });

  it("pins TOOL_SCOPE_TABLE rows for previously special-cased names", () => {
    // Removing one of these rows fails this principal test, not only
    // tests/lib/tool-scopes.test.js completeness.
    expect(requiredScopesForTool("drupal_drush_sql_query")).toEqual(["mcp_admin"]);
    expect(requiredScopesForTool("drupal_config_set")).toEqual(["mcp_config"]);
    expect(requiredScopesForTool("drupal_drush_config_export")).toEqual(["mcp_config"]);
    expect(requiredScopesForTool("drupal_drush_config_import")).toEqual(["mcp_config"]);
    expect(requiredScopesForTool("drupal_config_get")).toEqual(["mcp_config_read"]);
    expect(requiredScopesForTool("drupal_config_list")).toEqual(["mcp_config_read"]);
    expect(requiredScopesForTool("drupal_drush_config_status")).toEqual(["mcp_config_read"]);
    expect(requiredScopesForTool("drupal_entity_create")).toEqual(["mcp_write"]);
    expect(requiredScopesForTool("drupal_entity_update")).toEqual(["mcp_write"]);
    expect(requiredScopesForTool("drupal_entity_delete")).toEqual(["mcp_write"]);
  });

  it("denies untabled privileged-family names and keeps master fallbacks for the rest", () => {
    // Network refuses every untabled name first. This is the non-local
    // identity on a non-network surface. Privileged families are an explicit
    // denial, not a grantable scope and not null.
    expect(requiredScopeForTool("drupal_drush_sql_untabled")).toBe(UNTABLED_FAMILY_SCOPE_DENIAL);
    expect(requiredScopeForTool("drupal_config_untabled")).toBe(UNTABLED_FAMILY_SCOPE_DENIAL);
    expect(requiredScopeForTool("drupal_drush_config_untabled")).toBe(UNTABLED_FAMILY_SCOPE_DENIAL);
    expect(requiredScopeForTool("drupal_probe_untabled")).toBe("mcp_read");
    expect(requiredScopeForTool("drupal_create_untabled")).toBe("mcp_write");
    expect(requiredScopeForTool("drupal_delete_untabled")).toBe("mcp_write");
  });

  it("never grants the untabled-family sentinel, even when a token lists it", () => {
    expect(principalHasScope(
      identity({ scopes: [UNTABLED_FAMILY_SCOPE_DENIAL] }),
      UNTABLED_FAMILY_SCOPE_DENIAL,
    )).toBe(false);
  });

  it("requires mcp_write for a drupal_graphql mutation but mcp_read for a query", () => {
    expect(requiredScopeForCall("drupal_graphql", { query: "{ nodeQuery { entities { entityId } } }" })).toBe("mcp_read");
    expect(requiredScopeForCall("drupal_graphql", { query: "mutation { createArticle(input: {}) { entity { entityId } } }" })).toBe("mcp_write");
    expect(requiredScopeForCall("drupal_graphql", {})).toBe("mcp_read");
    expect(requiredScopeForCall("drupal_get_node", { query: "mutation { x }" })).toBe("mcp_read");
    const reader = identity({ scopes: ["mcp_read"] });
    expect(principalHasScope(reader, requiredScopeForCall("drupal_graphql", { query: "mutation { x }" }))).toBe(false);
  });

  it("requires an exact mcp_config_read grant for config reads (DEV-1349)", () => {
    expect(principalHasScope(identity({ scopes: ["mcp_config_read"] }), "mcp_config_read")).toBe(true);
    expect(principalHasScope(identity({ scopes: ["mcp_config_read"] }), "mcp_config")).toBe(false);
    expect(principalHasScope(identity({ scopes: ["mcp_config"] }), "mcp_config_read")).toBe(false);
    expect(principalHasScope(identity({ scopes: ["mcp_config"] }), "mcp_config")).toBe(true);
  });
});

/**
 * Master's leftover untabled fallback, hardcoded. Do not import
 * requiredScopeForTool from principal.js to compute these — that is the
 * code under test.
 */
const MASTER_CONFIG_WRITE = Object.freeze([
  "drupal_config_set",
  "drupal_drush_config_export",
  "drupal_drush_config_import",
]);
const MASTER_CONFIG_READ = Object.freeze([
  "drupal_config_get",
  "drupal_config_list",
  "drupal_drush_config_status",
]);
const MASTER_WRITE_BY_NAME = Object.freeze([
  "drupal_entity_create",
  "drupal_entity_update",
  "drupal_entity_delete",
]);
// Copied from src/lib/operations.js WRITE_PREFIXES / DESTRUCTIVE_PREFIXES
// at master 86c1ac2. Do not import operations.js to derive these.
const MASTER_WRITE_PREFIXES = Object.freeze([
  "drupal_create_", "drupal_update_", "drupal_upload_",
  "drupal_block_", "drupal_drush_cache", "drupal_drush_cron",
  "drupal_drush_config_export", "drupal_drush_config_import",
  "drupal_drush_updatedb", "drupal_drush_module_enable",
  "drupal_drush_module_disable", "drupal_drush_user_create",
  "drupal_bulk_", "drupal_revert_", "drupal_schedule_", "drupal_set_", "drupal_draft_",
  "drupal_config_set",
]);
const MASTER_DESTRUCTIVE_PREFIXES = Object.freeze([
  "drupal_delete_",
  "drupal_drush_module_disable",
]);

/**
 * @param {string} toolName
 * @returns {string|null}
 */
function masterRequiredScopeForUntabled(toolName) {
  if (toolName === "drupal_list_sites" || toolName === "drupal_governance_status") return null;
  if (toolName === "drupal_drush_sql_query") return "mcp_admin";
  if (MASTER_CONFIG_WRITE.includes(toolName)) return "mcp_config";
  if (MASTER_CONFIG_READ.includes(toolName)) return "mcp_config_read";
  if (MASTER_WRITE_BY_NAME.includes(toolName)) return "mcp_write";
  if (MASTER_DESTRUCTIVE_PREFIXES.some((prefix) => toolName.startsWith(prefix))) return "mcp_write";
  if (MASTER_WRITE_PREFIXES.some((prefix) => toolName.startsWith(prefix))) return "mcp_write";
  return "mcp_read";
}

/**
 * @param {string[]} scopes
 * @param {string|null} required
 * @returns {boolean}
 */
function masterPrincipalHasScope(scopes, required) {
  if (!required) return true;
  return scopes.includes(required);
}

const INBOUND_SCOPES = Object.freeze([
  "mcp_read",
  "mcp_write",
  "mcp_config",
  "mcp_config_read",
  "mcp_admin",
]);

/** @returns {string[][]} */
function inboundScopeSubsets() {
  const subsets = [];
  const total = 1 << INBOUND_SCOPES.length;
  for (let mask = 0; mask < total; mask += 1) {
    subsets.push(INBOUND_SCOPES.filter((_, index) => (mask & (1 << index)) !== 0));
  }
  return subsets;
}

describe("untabled privileged-family admission (non-local, non-network)", () => {
  const grants = { "content-agent": ["development"] };
  const entitled = [development];

  /**
   * @param {string} toolName
   * @param {string[]} scopes
   * @returns {boolean}
   */
  function admits(toolName, scopes) {
    return principalMayUseTool(toolName, identity({ scopes }), entitled, grants);
  }

  const familyCases = [
    { name: "drupal_config_set_untabled", family: "mcp_config", master: "mcp_write" },
    { name: "drupal_drush_config_import_untabled", family: "mcp_config", master: "mcp_write" },
    { name: "drupal_drush_sql_dump_untabled", family: "mcp_admin", master: "mcp_read" },
    { name: "drupal_config_get_untabled", family: "mcp_config", master: "mcp_read" },
    { name: "drupal_drush_config_status_untabled", family: "mcp_config", master: "mcp_read" },
  ];

  it.each(familyCases)(
    "denies $name to a token holding only $family and to a token holding only $master",
    ({ name, family, master }) => {
      expect(masterRequiredScopeForUntabled(name)).toBe(master);
      expect(admits(name, [family])).toBe(false);
      expect(admits(name, [master])).toBe(false);
    },
  );

  it("throws the named untabled-family reason, not the generic entitlement message", () => {
    const toolName = "drupal_config_set_untabled";
    const named = `Untabled privileged-family tool is refused (${toolName}).`;
    try {
      assertPrincipalEntitlement({
        toolName,
        args: {},
        identity: identity({ scopes: ["mcp_config", "mcp_write"] }),
        sites: entitled,
        grants,
      });
      throw new Error("expected assertPrincipalEntitlement to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(SecurityError);
      expect(err.message).toBe(named);
      expect(err.message).not.toMatch(/Not entitled to invoke/);
    }
  });

  const untabledSamples = [
    "drupal_config_set_untabled",
    "drupal_drush_config_import_untabled",
    "drupal_drush_sql_dump_untabled",
    "drupal_config_get_untabled",
    "drupal_drush_config_status_untabled",
    "drupal_drush_config_export_untabled",
    "drupal_probe_untabled",
    "drupal_create_untabled",
  ];

  it("admits an untabled name only when master would also admit that scope subset", () => {
    for (const toolName of untabledSamples) {
      const masterRequired = masterRequiredScopeForUntabled(toolName);
      const privilegedFamily = toolName.startsWith("drupal_drush_sql_")
        || toolName.startsWith("drupal_config_")
        || toolName.startsWith("drupal_drush_config_");
      for (const scopes of inboundScopeSubsets()) {
        const masterAdmits = masterPrincipalHasScope(scopes, masterRequired);
        const prAdmits = admits(toolName, scopes);
        expect(
          !prAdmits || masterAdmits,
          `${toolName} with [${scopes.join(", ") || "(none)"}]: PR admitted but master requires ${masterRequired}`,
        ).toBe(true);
        if (!privilegedFamily) {
          expect(prAdmits).toBe(masterAdmits);
        }
      }
    }
  });
});

describe("siteAllowsTool readOnly write-like refusal", () => {
  it("refuses a write-like tool on a readOnly site", () => {
    const readOnlySite = {
      _name: "readonly",
      baseUrl: "https://readonly.example.com",
      security: { preset: "content-editor", readOnly: true },
    };
    const writer = identity({ scopes: ["mcp_read", "mcp_write"] });
    const grants = { "content-agent": ["readonly"] };
    expect(principalMayUseTool("drupal_create_node", writer, [readOnlySite], grants)).toBe(false);
    expect(principalMayUseTool("drupal_entity_create", writer, [readOnlySite], grants)).toBe(false);
    expect(principalMayUseTool(
      "drupal_create_node",
      writer,
      [prod],
      { "content-agent": ["production"] },
    )).toBe(true);
  });
});

describe("deny-by-default tool scope table (DEV-862)", () => {
  const grants = { "content-agent": ["production"] };
  const reader = identity({ scopes: ["mcp_read"] });

  it("applies the network denial to the loopback local operator during discovery", () => {
    const definitions = [{ name: "drupal_eval_unscoped" }, { name: "drupal_get_node" }];
    const sites = [{ _name: "production", baseUrl: "https://prod.example.com" }];
    const onNetwork = runWithIdentity(
      LOCAL_OPERATOR,
      () => filterToolsByPrincipal(definitions, sites, LOCAL_OPERATOR, null),
      { surface: "network" },
    );
    expect(onNetwork.map((d) => d.name)).toEqual(["drupal_get_node"]);
    // Off the network (stdio), the local operator still sees everything.
    expect(filterToolsByPrincipal(definitions, sites, LOCAL_OPERATOR, null)).toEqual(definitions);
  });

  it("does not list or allow a tool missing from the table on a network listener", () => {
    runWithIdentity(reader, () => {
      expect(principalMayUseTool("drupal_eval_unscoped", reader, sites, grants)).toBe(false);
      expect(filterToolsByPrincipal(
        [{ name: "drupal_eval_unscoped" }, { name: "drupal_get_node" }],
        sites,
        reader,
        grants,
      ).map((tool) => tool.name)).toEqual(["drupal_get_node"]);
    }, { surface: "network" });
  });

  it("keeps stdio local-operator discovery unchanged for an unknown name", () => {
    expect(principalMayUseTool("drupal_eval_unscoped", null, sites, null)).toBe(true);
    expect(filterToolsByPrincipal(
      [{ name: "drupal_eval_unscoped" }],
      sites,
      null,
    ).map((tool) => tool.name)).toEqual(["drupal_eval_unscoped"]);
  });
});

describe("resolveGrantedSiteNames", () => {
  it("uses a grant keyed by the signed-in user before the client", () => {
    const grants = {
      "content-agent": ["production"],
      "agent-1": ["development"],
    };
    expect(resolveGrantedSiteNames(identity(), names, grants)).toEqual(["development"]);
  });

  it("gives two users of one client only their own sites", () => {
    const grants = { "user-a": ["staging"], "user-b": ["development"] };
    expect(resolveGrantedSiteNames(identity({ sub: "user-a" }), names, grants))
      .toEqual(["staging"]);
    expect(resolveGrantedSiteNames(identity({ sub: "user-b" }), names, grants))
      .toEqual(["development"]);
    expect(resolveGrantedSiteNames(identity({ sub: "user-c" }), names, grants))
      .toEqual([]);
  });

  it("ignores a comment key that matches the user", () => {
    const grants = { _note: ["production"], "content-agent": ["staging"] };
    expect(resolveGrantedSiteNames(identity({ sub: "_note" }), names, grants))
      .toEqual(["staging"]);
  });

  it("does not give a client the sites of a user whose sub equals that client id", () => {
    const grants = {
      "sub:shared-id": ["staging"],
      "client:shared-id": ["development"],
    };
    expect(resolveGrantedSiteNames(
      identity({ sub: "other-user", clientId: "shared-id" }),
      names,
      grants,
    )).toEqual(["development"]);
    expect(resolveGrantedSiteNames(
      identity({ sub: "shared-id", clientId: "desktop-app" }),
      names,
      grants,
    )).toEqual(["staging"]);
  });

  it("does not filter when there is no inbound principal", () => {
    expect(resolveGrantedSiteNames(null, names, null)).toEqual(names);
  });

  it("uses auth.grants for the inbound client and drops unknown names", () => {
    const grants = { "content-agent": ["production", "nope", "staging"] };
    expect(resolveGrantedSiteNames(identity(), names, grants))
      .toEqual(["production", "staging"]);
  });

  it("denies every site when a grant table exists but the client is absent", () => {
    const grants = { "other-agent": ["production"] };
    expect(resolveGrantedSiteNames(identity(), names, grants)).toEqual([]);
  });

  it("denies a valid mcp_read principal with no site grants when staff grants exist", () => {
    const grants = { "staff-agent": ["production", "staging"] };
    const reader = identity({
      clientId: "prod-realm-user",
      scopes: ["mcp_read"],
      sites: null,
    });
    expect(resolveGrantedSiteNames(reader, names, grants)).toEqual([]);
    expect(principalMayUseTool("drupal_get_node", reader, sites, grants)).toBe(false);
    const call = {
      toolName: "drupal_get_node",
      args: {},
      identity: reader,
      sites,
      grants,
      defaultSite: "production",
    };
    expect(() => assertPrincipalEntitlement(call)).toThrow(SecurityError);
    expect(() => assertPrincipalEntitlement(call)).toThrow(/Not entitled to invoke drupal_get_node/);
  });

  it("denies a valid mcp_read principal whose grant row lists no sites", () => {
    const grants = { "staff-agent": ["production"], "prod-realm-user": [] };
    const reader = identity({
      clientId: "prod-realm-user",
      scopes: ["mcp_read"],
    });
    expect(resolveGrantedSiteNames(reader, names, grants)).toEqual([]);
    expect(() => assertPrincipalEntitlement({
      toolName: "drupal_get_node",
      args: {},
      identity: reader,
      sites,
      grants,
    })).toThrow(/Not entitled to invoke drupal_get_node/);
  });

  it("intersects a JWT sites claim with configured names when no grant table", () => {
    expect(resolveGrantedSiteNames(identity({ sites: ["staging", "ghost"] }), names, null))
      .toEqual(["staging"]);
  });

  it("denies every site when no grant table and no sites claim (DEV-848 / T4b)", () => {
    expect(resolveGrantedSiteNames(identity({ sites: null }), names, null)).toEqual([]);
    expect(resolveGrantedSiteNames(identity({ sites: undefined }), names, null)).toEqual([]);
    expect(resolveGrantedSiteNames(identity(), names, null)).toEqual([]);
  });

  it("keeps an explicit grant for site A and not site B (DEV-848 allow twin)", () => {
    const grants = { "content-agent": ["production"] };
    expect(resolveGrantedSiteNames(identity(), names, grants)).toEqual(["production"]);
    expect(resolveGrantedSiteNames(identity(), names, grants)).not.toContain("staging");
  });

  it("refuses a tool call when the principal has no sites (DEV-848)", () => {
    const call = {
      toolName: "drupal_get_node",
      args: {},
      identity: identity({ sites: null }),
      sites,
      grants: null,
      defaultSite: "production",
    };
    expect(() => assertPrincipalEntitlement(call)).toThrow(SecurityError);
    expect(() => assertPrincipalEntitlement(call)).toThrow(/Not entitled to invoke drupal_get_node/);
  });

  it("allows a group grant and drops unknown site names", () => {
    const grants = { "group:mcp-access": ["production", "ghost", "staging"] };
    expect(resolveGrantedSiteNames(identity({ groups: ["mcp-access"] }), names, grants))
      .toEqual(["production", "staging"]);
  });

  it("revokes group-granted sites when the principal leaves the group", () => {
    const grants = { "group:mcp-access": ["production"] };
    expect(resolveGrantedSiteNames(identity({ groups: ["mcp-access"] }), names, grants))
      .toEqual(["production"]);
    expect(resolveGrantedSiteNames(identity({ groups: [] }), names, grants)).toEqual([]);
  });

  it("lets a per-sub empty list deny a group allow", () => {
    const grants = {
      "group:mcp-access": ["production"],
      "sub:agent-1": [],
    };
    expect(resolveGrantedSiteNames(identity({ groups: ["mcp-access"] }), names, grants))
      .toEqual([]);
  });

  it("lets a revoked client row deny a matching sub allow (DEV-2441)", () => {
    const grants = {
      "sub:agent-1": ["production", "staging"],
      "client:content-agent": { revoked: true },
    };
    expect(resolveGrantedSiteNames(identity(), names, grants)).toEqual([]);
  });

  it("fails closed when group claims are malformed", () => {
    const grants = { "group:mcp-access": ["production"], "sub:agent-1": ["staging"] };
    expect(resolveGrantedSiteNames(
      identity({ membershipMalformed: true, groups: ["mcp-access"] }),
      names,
      grants,
    )).toEqual([]);
  });
});

describe("filterToolsByPrincipal", () => {
  it("keeps the full surface for a local operator (no inbound identity)", () => {
    expect(filterToolsByPrincipal(defs, sites, null).map((d) => d.name))
      .toEqual(defs.map((d) => d.name));
  });

  it("shows config reads but not writes for mcp_config_read (#397)", () => {
    const visible = filterToolsByPrincipal(
      defs,
      sites,
      identity({ scopes: ["mcp_config_read"] }),
      { "content-agent": ["development"] },
    ).map((d) => d.name);
    expect(visible).toContain("drupal_config_get");
    expect(visible).not.toContain("drupal_config_set");
  });

  it("hides config reads from a token that only holds mcp_config (DEV-1349)", () => {
    const grants = { "content-agent": ["development"] };
    const writer = identity({ scopes: ["mcp_config"] });
    const visible = filterToolsByPrincipal(defs, sites, writer, grants).map((d) => d.name);
    expect(visible).not.toContain("drupal_config_get");
    expect(visible).toContain("drupal_config_set");
    expect(principalMayUseTool("drupal_config_get", writer, sites, grants)).toBe(false);
    expect(principalMayUseTool("drupal_config_set", writer, sites, grants)).toBe(true);
    expect(() => assertPrincipalEntitlement({
      toolName: "drupal_config_get",
      args: { site: "development" },
      identity: writer,
      sites,
      grants,
    })).toThrow(/Not entitled to invoke drupal_config_get/);
  });

  it("hides write and config tools from a read-only principal", () => {
    const visible = filterToolsByPrincipal(
      defs,
      sites,
      identity({ scopes: ["mcp_read"] }),
      { "content-agent": ["production"] },
    ).map((d) => d.name);
    expect(visible).toEqual([
      "drupal_list_sites",
      "drupal_governance_status",
      "drupal_get_node",
    ]);
  });

  it("hides GraphQL and raw SQL on governed product presets", () => {
    const visible = filterToolsByPrincipal(
      defs,
      [prod, staging],
      identity(),
      { "content-agent": ["production", "staging"] },
    ).map((d) => d.name);
    expect(visible).not.toContain("drupal_graphql");
    expect(visible).not.toContain("drupal_drush_sql_query");
    expect(visible).toContain("drupal_create_node");
    expect(visible).not.toContain("drupal_config_set");
  });

  it("shows GraphQL only when an entitled site actually allows it", () => {
    const visible = filterToolsByPrincipal(
      defs,
      sites,
      identity({ clientId: "admin-agent", scopes: ["mcp_read"] }),
      { "admin-agent": ["break-glass"] },
    ).map((d) => d.name);
    expect(visible).toContain("drupal_graphql");
    expect(visible).not.toContain("drupal_drush_sql_query");
  });

  it("treats empty inbound scopes as no grants, not a wildcard", () => {
    const visible = filterToolsByPrincipal(
      defs,
      sites,
      identity({ scopes: [] }),
      null,
    ).map((d) => d.name);
    expect(visible).toEqual(["drupal_list_sites", "drupal_governance_status"]);
  });
});

describe("cross-target discovery and conflicting hints", () => {
  const grants = { "content-agent": ["production"] };

  it("does not advertise an ungranted target", () => {
    expect(resolveGrantedSiteNames(identity(), names, grants)).toEqual(["production"]);
  });

  it("denies a direct call against an ungranted site", () => {
    expect(() => assertPrincipalEntitlement({
      toolName: "drupal_get_node",
      args: { site: "staging" },
      identity: identity(),
      sites,
      grants,
    })).toThrow(SecurityError);
    expect(() => assertPrincipalEntitlement({
      toolName: "drupal_get_node",
      args: { site: "staging" },
      identity: identity(),
      sites,
      grants,
    })).toThrow(/Not entitled to the requested target/);
  });

  it("denies a hidden write even when the caller names an entitled site", () => {
    expect(principalMayUseTool(
      "drupal_create_node",
      identity({ scopes: ["mcp_read"] }),
      sites,
      grants,
    )).toBe(false);
    expect(() => assertPrincipalEntitlement({
      toolName: "drupal_create_node",
      args: { site: "production" },
      identity: identity({ scopes: ["mcp_read"] }),
      sites,
      grants,
    })).toThrow(/Not entitled to invoke drupal_create_node/);
  });

  it("refuses conflicting caller hints instead of picking one", () => {
    expect(callerTargetHints({ site: "production", tenant: "staging" }))
      .toEqual([
        { key: "site", value: "production" },
        { key: "tenant", value: "staging" },
      ]);
    expect(() => resolveAuthoritativeTarget(
      { site: "production", environment: "staging" },
      identity(),
      sites,
      { grants, defaultSite: "production" },
    )).toThrow(/Conflicting caller target hints/);
  });

  it("ignores a caller scope argument — it is not a grant", () => {
    expect(principalHasScope(identity({ scopes: ["mcp_read"] }), "mcp_write")).toBe(false);
    expect(principalMayUseTool(
      "drupal_create_node",
      identity({ scopes: ["mcp_read"] }),
      sites,
      grants,
    )).toBe(false);
  });

  it("does not pin governance_status to a single site when no hint is given", () => {
    expect(assertPrincipalEntitlement({
      toolName: "drupal_governance_status",
      args: {},
      identity: identity(),
      sites,
      grants: { "content-agent": ["production", "staging"] },
      defaultSite: "production",
    })).toBeNull();
  });

  it("still denies governance_status against an ungranted hinted site", () => {
    expect(() => assertPrincipalEntitlement({
      toolName: "drupal_governance_status",
      args: { site: "development" },
      identity: identity(),
      sites,
      grants: { "content-agent": ["production"] },
      defaultSite: "production",
    })).toThrow(/Not entitled to the requested target/);
  });

  it("returns the authoritative granted target on a clean call", () => {
    const resolved = resolveAuthoritativeTarget(
      { site: "production" },
      identity(),
      sites,
      { grants, defaultSite: "production" },
    );
    expect(resolved).toMatchObject({
      name: "production",
      source: "hint",
      site: expect.objectContaining({ baseUrl: "https://drupal.example.com" }),
    });
  });
});

describe("resources and prompts", () => {
  const resources = [
    { uri: "drupal://sites" },
    { uri: "drupal://{site}/content-types" },
    { uri: "drupal://{site}/security-policy" },
  ];
  const prompts = [
    { name: "drupal-content-audit" },
    { name: "drupal-create-article" },
    { name: "drupal-get-node" },
    { name: "drupal-create-node" },
  ];

  it("keeps the sites resource and hides site-bound resources without mcp_read", () => {
    const visible = filterResourcesByPrincipal(
      resources,
      identity({ scopes: [] }),
      sites,
      null,
    );
    expect(visible.map((r) => r.uri)).toEqual(["drupal://sites"]);
  });

  it("hides write prompts and write-tool prompts from a read-only principal", () => {
    const tools = [{ name: "drupal_get_node" }];
    const visible = filterPromptsByPrincipal(
      prompts,
      identity({ scopes: ["mcp_read"] }),
      tools,
    ).map((p) => p.name);
    expect(visible).toEqual(["drupal-content-audit", "drupal-get-node"]);
  });
});

describe("visibleSiteTargets", () => {
  it("never includes credentials in the public target list", () => {
    const secretSite = {
      ...prod,
      apiToken: "tok-secret-value",
      oauth: { clientSecret: "oauth-secret-value", scopes: ["mcp_read"] },
      password: "pw-secret-value",
    };
    const payload = visibleSiteTargets(
      identity({ scopes: ["mcp_read"] }),
      [secretSite],
      ["production", "staging"],
      { "content-agent": ["production"] },
    );
    expect(payload).toEqual({
      sites: ["production"],
      targets: [{
        name: "production",
        baseUrl: "https://drupal.example.com",
        source: "grant",
      }],
      tenants: [],
    });
    expect(JSON.stringify(payload)).not.toContain("secret");
  });

  it("lists the grant-stamped tenant and never a caller-supplied one", () => {
    const payload = visibleSiteTargets(
      identity({ scopes: ["mcp_read"], tenant: "tenant-a" }),
      [prod],
      ["production"],
      { "content-agent": ["production"] },
    );
    expect(payload.tenants).toEqual([{ id: "tenant-a", source: "token" }]);
  });
});

describe("resolveActor (#247)", () => {
  const uuid = "11111111-1111-4111-8111-111111111111";
  const actors = {
    "agent-1": { uuid, delegators: ["operator-1"] },
    "client-b": uuid,
  };

  it("is not required when the actors table is omitted", () => {
    expect(resolveActor({ identity: identity() })).toEqual({
      actor: null, delegator: null, required: false, reason: null,
    });
  });

  it("maps sub then clientId and ignores a caller-supplied actor", () => {
    expect(resolveActor({
      identity: identity({ actor: "99999999-9999-4999-8999-999999999999" }),
      actors,
    })).toMatchObject({ actor: uuid, reason: null, required: true });
    expect(resolveActor({
      identity: identity({ sub: "other", clientId: "client-b" }),
      actors,
    })).toMatchObject({ actor: uuid, required: true });
  });

  it("refuses an unmapped principal and a disallowed act.sub", () => {
    expect(resolveActor({
      identity: identity({ sub: "ghost", clientId: "ghost" }),
      actors,
    })).toMatchObject({ actor: null, reason: "not_entitled", required: true });
    expect(resolveActor({
      identity: identity({ actSub: "stranger" }),
      actors,
    })).toMatchObject({ actor: null, reason: "not_entitled" });
  });

  it("stamps an allowlisted delegator from act.sub", () => {
    expect(resolveActor({
      identity: identity({ actSub: "operator-1" }),
      actors,
    })).toEqual({
      actor: uuid, delegator: "operator-1", required: true, reason: null,
    });
  });

  it("trims actor keys and fail-closes a table with keys but no valid UUID", () => {
    expect(resolveActor({
      identity: identity({ sub: "other", clientId: "client-b" }),
      actors: { " client-b ": uuid },
    })).toMatchObject({ actor: uuid, required: true, reason: null });
    expect(resolveActor({
      identity: identity(),
      actors: { "agent-1": "not-a-uuid" },
    })).toMatchObject({ actor: null, required: true, reason: "not_entitled" });
  });

  it("treats whitespace-prefixed comment keys as an omitted table", () => {
    expect(resolveActor({
      identity: identity(),
      actors: { " _comment": "lab" },
    })).toEqual({ actor: null, delegator: null, required: false, reason: null });
  });

  it("does not give a client the actor of a user whose sub equals that client id", () => {
    const other = "22222222-2222-4222-8222-222222222222";
    const typed = {
      "sub:shared-id": uuid,
      "client:shared-id": other,
    };
    expect(resolveActor({
      identity: identity({ sub: "shared-id", clientId: "desktop-app" }),
      actors: typed,
    })).toMatchObject({ actor: uuid, required: true });
    expect(resolveActor({
      identity: identity({ sub: "other-user", clientId: "shared-id" }),
      actors: typed,
    })).toMatchObject({ actor: other, required: true });
  });
});

describe("resolvePolicy (#250)", () => {
  const digest = "aa".repeat(32);
  const policies = {
    "agent-1": digest,
    "client-b": { digest, revoked: false },
  };

  it("is not required when the policies table is omitted", () => {
    expect(resolvePolicy({ identity: identity() })).toEqual({
      policy: null, required: false, reason: null,
    });
  });

  it("maps sub then clientId and ignores a caller-supplied policy", () => {
    expect(resolvePolicy({
      identity: identity({ policy: "bb".repeat(32) }),
      policies,
    })).toMatchObject({ policy: digest, reason: null, required: true });
    expect(resolvePolicy({
      identity: identity({ sub: "other", clientId: "client-b" }),
      policies,
    })).toMatchObject({ policy: digest, required: true });
  });

  it("refuses an unmapped principal and a revoked digest", () => {
    expect(resolvePolicy({
      identity: identity({ sub: "ghost", clientId: "ghost" }),
      policies,
    })).toMatchObject({ policy: null, reason: "not_entitled", required: true });
    expect(resolvePolicy({
      identity: identity({ clientId: "client-b" }),
      policies: { "client-b": { digest, revoked: true } },
    })).toMatchObject({ policy: null, reason: "not_entitled", required: true });
  });

  it("trims keys, lowercases digests, and fail-closes invalid tables", () => {
    expect(resolvePolicy({
      identity: identity({ sub: "other", clientId: "client-b" }),
      policies: { " client-b ": digest.toUpperCase() },
    })).toMatchObject({ policy: digest, required: true, reason: null });
    expect(resolvePolicy({
      identity: identity(),
      policies: { "agent-1": "not-a-digest" },
    })).toMatchObject({ policy: null, required: true, reason: "not_entitled" });
    expect(resolvePolicy({
      identity: identity(),
      policies: { " _comment": "lab" },
    })).toEqual({ policy: null, required: false, reason: null });
  });

  it("does not give a client the policy of a user whose sub equals that client id", () => {
    const other = "bb".repeat(32);
    const typed = {
      "sub:shared-id": digest,
      "client:shared-id": other,
    };
    expect(resolvePolicy({
      identity: identity({ sub: "shared-id", clientId: "desktop-app" }),
      policies: typed,
    })).toMatchObject({ policy: digest, required: true });
    expect(resolvePolicy({
      identity: identity({ sub: "other-user", clientId: "shared-id" }),
      policies: typed,
    })).toMatchObject({ policy: other, required: true });
  });
});

describe("runWithIdentity", () => {
  it("stores the principal for the request and clears it afterwards", async () => {
    expect(getRequestIdentity()).toBeNull();
    const seen = await runWithIdentity(identity(), () => getRequestIdentity());
    expect(seen.sub).toBe("agent-1");
    expect(getRequestIdentity()).toBeNull();
  });
});
