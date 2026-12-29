import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { verifyStatic, isNeutralHost } from "../../src/lib/verify.js";
import { configuredModuleTools, resolveModuleBinding } from "../../src/lib/module-tools.js";

/**
 * The shipped example configuration is a claim: "this is what a secure,
 * tenant-neutral install looks like". A claim nobody checks is a wish, so the
 * verifier runs against the real file here, in CI, on every change (#180).
 */

const repoFile = (relative) => fileURLToPath(new URL(`../../${relative}`, import.meta.url));
const readRepoFile = (relative) => readFileSync(repoFile(relative), "utf8");

/** The example with its documentation keys (leading underscore) stripped. */
function loadExample() {
  const raw = JSON.parse(readRepoFile("config/config.example.json"));
  const strip = (value) => {
    if (Array.isArray(value)) return value.map(strip);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key]) => !key.startsWith("_"))
          .map(([key, v]) => [key, strip(v)]),
      );
    }
    return value;
  };
  return strip(raw);
}

describe("config/config.example.json — the shipped secure default", () => {
  it("passes every static verification check", () => {
    const result = verifyStatic(loadExample(), { source: "config/config.example.json" });
    const failures = result.checks
      .filter((c) => c.status !== "pass")
      .map((c) => `${c.id} [${c.status}]: ${c.findings.join(" ")}`);
    expect(failures).toEqual([]);
    expect(result.summary.ok).toBe(true);
  });

  it("names no host outside the documentation-reserved ranges", () => {
    const raw = readRepoFile("config/config.example.json");
    const hosts = [...raw.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase());
    expect(hosts.length).toBeGreaterThan(0);
    expect(hosts.filter((h) => !isNeutralHost(h))).toEqual([]);
  });

  it("lists the exact Cursor and Grok Bot browser origins from keystone#1539 (DEV-953)", () => {
    const example = loadExample();
    expect(example.auth.allowedOrigins).toEqual([
      "https://cursor.com",
      "https://www.cursor.com",
      "https://grok.com",
      "https://console.x.ai",
    ]);
    const raw = readRepoFile("config/config.example.json");
    expect(raw).not.toMatch(/TODO\(DEV-953\)/);
    expect(raw).not.toMatch(/https:\/\/cursor\.com\.evil/);
    expect(example.auth.allowedOrigins.every((origin) => !origin.includes("*"))).toBe(true);
  });

  it("documents allowedPrincipals without shipping a live admission list", () => {
    const example = loadExample();
    expect(example.auth.allowedPrincipals).toBeUndefined();
    const raw = readRepoFile("config/config.example.json");
    expect(raw).toMatch(/_allowedPrincipals/);
    expect(raw).toMatch(/pilot-client/);
    expect(raw).toMatch(/Sensitive types denied\. PII redacted/);
  });

  it("carries no deployment-specific identifier in any shipped operator script", () => {
    // The example, the launcher and the deploy unit are all published: a real
    // estate's hostnames, Keychain item names or consumer ids must not ride
    // along in them. (Maintainer attribution in docs is a different thing and
    // is deliberately out of scope here.)
    const shipped = ["config/config.example.json", "bin/drupal-mcp-launch.sh", "deploy/launchd/run.sh"];
    const offenders = [];
    for (const path of shipped) {
      const text = readRepoFile(path);
      for (const [index, line] of text.split("\n").entries()) {
        if (/wilkesliberty|wilkes-liberty/i.test(line) && !/github\.com\/Wilkes-Liberty/i.test(line)) {
          offenders.push(`${path}:${index + 1}: ${line.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("gives every tier its own principal and its own secret env var", () => {
    const example = loadExample();
    const sites = Object.values(example.sites ?? {});
    expect(sites.length).toBeGreaterThan(1);
    const clientIds = sites.map((s) => s.oauth?.clientId).filter(Boolean);
    const secretEnvs = sites.map((s) => s.oauth?.clientSecretEnv).filter(Boolean);
    expect(new Set(clientIds).size).toBe(clientIds.length);
    expect(new Set(secretEnvs).size).toBe(secretEnvs.length);
  });

  it("ships no secret value, only environment variable names", () => {
    const raw = readRepoFile("config/config.example.json");
    expect(raw).not.toMatch(/"clientSecret"\s*:/);
    expect(raw).not.toMatch(/"apiToken"\s*:/);
  });

  describe("the documented serverTools.modules and bindings example (#348)", () => {
    // The example lives under a documentation key, so the static verifier never
    // sees it. It is checked here against the registry's own validation.
    const documented = () => JSON.parse(readRepoFile("config/config.example.json"))._server_tools?.example?.serverTools;
    const exampleSite = () => ({
      _name: "example",
      baseUrl: "https://drupal.example.com",
      security: { preset: "config-editor" },
      drushSsh: { rawSql: "governed" },
      serverTools: documented(),
    });

    /** What each compatibility command requires of its bound alias. */
    const CONTRACTS = new Map([
      ["configGet", { operation: "read", scope: "mcp_config_read", capabilities: ["configRead"] }],
      ["configList", { operation: "read", scope: "mcp_config_read", capabilities: ["configRead"] }],
      ["configSet", { operation: "write", scope: "mcp_config", capabilities: ["configWrite"] }],
      ["codegenInspect", { operation: "read", scope: "mcp_config_read", capabilities: ["configRead"] }],
      ["codegenDiff", { operation: "read", scope: "mcp_config_read", capabilities: ["configRead"] }],
      ["codegenPreview", { operation: "read", scope: "mcp_config_read", capabilities: ["configRead"] }],
      ["sqlQuery", { operation: "read", scope: "mcp_admin", capabilities: ["rawSql"] }],
    ]);

    it("passes the module registry's own policy validation", () => {
      expect(documented()?.url).toBe("/mcp");
      const tools = configuredModuleTools([exampleSite()]);
      expect(tools.length).toBeGreaterThanOrEqual(2 + CONTRACTS.size);
      expect(new Set(tools.map((t) => t.namespace))).toEqual(new Set([documented().modules.namespace]));
    });

    it("documents all seven bindings, each satisfying its command's contract", () => {
      expect(Object.keys(documented().bindings).sort()).toEqual([...CONTRACTS.keys()].sort());
      for (const [binding, required] of CONTRACTS) {
        expect(() => resolveModuleBinding(exampleSite(), binding, required), binding).not.toThrow();
      }
    });

    it("shows two module-owned tools with every policy key", () => {
      const bound = new Set(Object.values(documented().bindings));
      const own = Object.entries(documented().modules.tools).filter(([alias]) => !bound.has(alias));
      expect(own.length).toBe(2);
      for (const [, policy] of own) {
        expect(Object.keys(policy).sort()).toEqual(["capabilities", "name", "operation", "scope"]);
      }
      expect(new Set(own.map(([, policy]) => policy.operation))).toEqual(new Set(["read", "write"]));
    });

    it("uses neutral names and points at the docs and the stub installer", () => {
      const block = JSON.stringify(JSON.parse(readRepoFile("config/config.example.json"))._server_tools);
      expect(block).toMatch(/docs\/module-tools\.md/);
      expect(block).toContain("npm run install:commands -- --modules");
      expect(block).not.toMatch(/crm|client|customer|prod_/i);
    });

    it("points the drush SQL comment at the sqlQuery binding", () => {
      const raw = JSON.parse(readRepoFile("config/config.example.json"));
      const comment = raw.sites.development.drushSsh._comment;
      expect(comment).toContain("serverTools.bindings.sqlQuery");
      expect(comment).toContain("rawSql");
    });
  });

  it("keeps the Ed25519 drush identity and documents a parallel P-384 key beside it", () => {
    const raw = JSON.parse(readRepoFile("config/config.example.json"));
    const ssh = raw.sites.development.drushSsh;
    expect(ssh.keyPath).toBe("~/.ssh/id_ed25519");
    expect(ssh._parallelKeyPath).toBe("~/.ssh/id_ecdsa_p384");
    expect(ssh._comment).toMatch(/ssh-keygen -t ecdsa -b 384/);
    expect(ssh._comment).toMatch(/until a login with the P-384 key is proven/);
    expect(ssh._comment).toMatch(/Do not drop the Ed25519 key/);
    const example = loadExample();
    expect(example.sites.development.drushSsh.keyPath).toBe("~/.ssh/id_ed25519");
    expect(example.sites.development.drushSsh._parallelKeyPath).toBeUndefined();
    const text = readRepoFile("config/config.example.json");
    expect(text).toMatch(/~\/\.ssh\/id_ed25519/);
    expect(ssh).not.toHaveProperty("KexAlgorithms");
    expect(text).not.toMatch(/"KexAlgorithms"/);
    expect(text).not.toMatch(/ssh-ed25519 AAAA/);
    expect(text).not.toMatch(/platform_backup_nas_host_key/);
  });
});
