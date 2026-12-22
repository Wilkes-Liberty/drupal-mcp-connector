import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * CLI proof that static verify refuses mixed OAuth + browser sign-in before
 * judging scopes or governance (DEV-1941). Spawns the real bin.
 */

const verifyBin = fileURLToPath(new URL("../../bin/drupal-mcp-verify.js", import.meta.url));

const browserPkce = {
  issuer: "https://login.example.com",
  resource: "https://drupal.example.com",
  clientId: "browser-agent",
  redirectUri: "http://127.0.0.1:8765/callback",
  scopes: ["mcp_read"],
};

const oauthBlock = {
  clientId: "content-agent-prod",
  clientSecretEnv: "MCP_CONTENT_PROD_SECRET",
  scopes: ["mcp_read", "mcp_write"],
  grant: "client_credentials",
};

function siteBase() {
  return {
    baseUrl: "https://drupal.example.com",
    requireSecureAuth: true,
    requireGovernance: true,
    api: "jsonapi",
    security: { preset: "write-plane" },
  };
}

function writeConfig(config) {
  const dir = mkdtempSync(join(tmpdir(), "mcp-verify-"));
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify(config));
  return file;
}

function runVerify(args) {
  return spawnSync(process.execPath, [verifyBin, ...args], {
    encoding: "utf8",
    env: { ...process.env, MCP_TRANSPORT: "stdio" },
    timeout: 20_000,
  });
}

describe("drupal-mcp-verify CLI — mixed authentication mode (DEV-1941)", () => {
  it("fails a mixed OAuth + browser config before judging scopes or governance", () => {
    const file = writeConfig({
      defaultSite: "prod",
      sites: {
        prod: { ...siteBase(), oauth: oauthBlock, pkce: browserPkce },
      },
    });
    const result = runVerify(["--config", file, "--json"]);
    expect(result.status).toBe(1);
    const evidence = JSON.parse(result.stdout);
    const byId = Object.fromEntries(evidence.checks.map((check) => [check.id, check]));

    expect(byId.auth_mode.status).toBe("fail");
    expect(byId.auth_mode.findings.join(" ")).toMatch(/one authentication mode/);
    expect(byId.scope_grant.status).toBe("n/a");
    expect(byId.source_governance.status).toBe("n/a");
    expect(evidence.summary.ok).toBe(false);
  });

  it("prints the mixed-mode refusal in operator-facing output", () => {
    const file = writeConfig({
      defaultSite: "prod",
      sites: {
        prod: { ...siteBase(), oauth: oauthBlock, pkce: browserPkce },
      },
    });
    const result = runVerify(["--config", file]);
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/\[FAIL\] auth_mode/);
    expect(result.stdout).toMatch(/one authentication mode/);
    expect(result.stdout).not.toMatch(/\[PASS\] scope_grant/);
    expect(result.stdout).not.toMatch(/\[PASS\] source_governance/);
  });

  it("still verifies a valid OAuth-only config", () => {
    const file = writeConfig({
      defaultSite: "prod",
      sites: {
        prod: { ...siteBase(), oauth: oauthBlock },
      },
    });
    const result = runVerify(["--config", file, "--json"]);
    expect(result.status).toBe(0);
    const evidence = JSON.parse(result.stdout);
    const byId = Object.fromEntries(evidence.checks.map((check) => [check.id, check]));
    expect(byId.auth_mode.status).toBe("pass");
    expect(byId.scope_grant.status).toBe("pass");
    expect(byId.source_governance.status).toBe("pass");
    expect(evidence.summary.ok).toBe(true);
  });

  it("still verifies a valid browser-only config", () => {
    const file = writeConfig({
      defaultSite: "prod",
      sites: {
        prod: { ...siteBase(), pkce: browserPkce },
      },
    });
    const result = runVerify(["--config", file, "--json"]);
    expect(result.status).toBe(0);
    const evidence = JSON.parse(result.stdout);
    const byId = Object.fromEntries(evidence.checks.map((check) => [check.id, check]));
    expect(byId.auth_mode.status).toBe("pass");
    expect(byId.scope_grant.status).toBe("pass");
    expect(byId.source_governance.status).toBe("pass");
    expect(evidence.summary.ok).toBe(true);
  });
});
