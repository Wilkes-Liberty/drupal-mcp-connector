import { describe, it, expect, afterEach } from "vitest";
import { clientHeaders, CLIENT_NAME, CLIENT_TITLE, CLIENT_VERSION, SERVER_INFO, resolveApiToken, resolveOauth, assertSecureAuth } from "../../src/lib/config.js";
import { SecurityError } from "../../src/lib/security.js";

const ORIG = process.env.MCP_CLIENT_ID;
afterEach(() => { if (ORIG === undefined) delete process.env.MCP_CLIENT_ID; else process.env.MCP_CLIENT_ID = ORIG; });

describe("clientHeaders", () => {
  it("defaults to drupal-mcp-connector/<version> on both headers", () => {
    delete process.env.MCP_CLIENT_ID;
    const h = clientHeaders();
    expect(h["X-MCP-Client"]).toBe(`${CLIENT_NAME}/${CLIENT_VERSION}`);
    expect(h["User-Agent"]).toBe(`${CLIENT_NAME}/${CLIENT_VERSION}`);
    expect(CLIENT_NAME).toBe("drupal-mcp-connector");
  });
  it("honors a custom MCP_CLIENT_ID", () => {
    process.env.MCP_CLIENT_ID = "acme-bot/9.9";
    expect(clientHeaders()["X-MCP-Client"]).toBe("acme-bot/9.9");
  });
  it("can be disabled with an empty MCP_CLIENT_ID", () => {
    process.env.MCP_CLIENT_ID = "";
    expect(clientHeaders()).toEqual({});
  });
});

describe("SERVER_INFO", () => {
  it("keeps the protocol name and advertises the product title", () => {
    expect(SERVER_INFO).toEqual({
      name: "drupal-mcp-connector",
      title: CLIENT_TITLE,
      version: CLIENT_VERSION,
    });
    expect(CLIENT_TITLE).toBe("Drupal MCP Connector");
  });
});

describe("resolveApiToken", () => {
  it("fills apiToken from the named env var when absent", () => {
    process.env.MY_TOK = "from-env";
    const s = resolveApiToken({ _name: "t", baseUrl: "https://x", apiTokenEnv: "MY_TOK" });
    expect(s.apiToken).toBe("from-env");
    delete process.env.MY_TOK;
  });
  it("leaves an explicit apiToken untouched", () => {
    const s = resolveApiToken({ _name: "t", baseUrl: "https://x", apiToken: "explicit", apiTokenEnv: "MY_TOK" });
    expect(s.apiToken).toBe("explicit");
  });
  it("is a no-op when neither is set", () => {
    const s = resolveApiToken({ _name: "t", baseUrl: "https://x" });
    expect(s.apiToken).toBeUndefined();
  });
});

describe("resolveOauth", () => {
  it("is a no-op when no oauth block is present", () => {
    const s = resolveOauth({ _name: "t", baseUrl: "https://x" });
    expect(s.oauth).toBeUndefined();
  });
  it("reads clientSecret from the named env var when absent", () => {
    process.env.MY_OAUTH_SECRET = "shh";
    const s = resolveOauth({
      _name: "t",
      baseUrl: "https://x",
      oauth: { clientId: "c", clientSecretEnv: "MY_OAUTH_SECRET", scopes: ["mcp:read"] },
    });
    expect(s.oauth.clientSecret).toBe("shh");
    delete process.env.MY_OAUTH_SECRET;
  });
  it("leaves an explicit clientSecret untouched", () => {
    const s = resolveOauth({
      _name: "t",
      baseUrl: "https://x",
      oauth: { clientId: "c", clientSecret: "explicit", clientSecretEnv: "MY_OAUTH_SECRET" },
    });
    expect(s.oauth.clientSecret).toBe("explicit");
  });
  it("defaults tokenUrl to /oauth/token and grant to client_credentials", () => {
    const s = resolveOauth({
      _name: "t",
      baseUrl: "https://x",
      oauth: { clientId: "c", clientSecret: "s" },
    });
    expect(s.oauth.tokenUrl).toBe("/oauth/token");
    expect(s.oauth.grant).toBe("client_credentials");
  });
  it("preserves an explicit tokenUrl and grant", () => {
    const s = resolveOauth({
      _name: "t",
      baseUrl: "https://x",
      oauth: { clientId: "c", clientSecret: "s", tokenUrl: "/custom/token", grant: "password" },
    });
    expect(s.oauth.tokenUrl).toBe("/custom/token");
    expect(s.oauth.grant).toBe("password");
  });
});

describe("assertSecureAuth", () => {
  it("does nothing when requireSecureAuth is unset", () => {
    expect(() => assertSecureAuth({ baseUrl: "http://x", username: "a", password: "b" })).not.toThrow();
  });
  it("requires HTTPS when enabled", () => {
    expect(() => assertSecureAuth({ requireSecureAuth: true, baseUrl: "http://x", apiToken: "t" })).toThrow(SecurityError);
  });
  it("requires a Bearer token (rejects anon/basic) when enabled", () => {
    expect(() => assertSecureAuth({ requireSecureAuth: true, baseUrl: "https://x", username: "a", password: "b" })).toThrow(SecurityError);
    expect(() => assertSecureAuth({ requireSecureAuth: true, baseUrl: "https://x" })).toThrow(SecurityError);
  });
  it("passes with HTTPS + Bearer", () => {
    expect(() => assertSecureAuth({ requireSecureAuth: true, baseUrl: "https://x", apiToken: "t" })).not.toThrow();
  });
  it("passes with HTTPS + a valid oauth block (no apiToken)", () => {
    expect(() => assertSecureAuth({
      requireSecureAuth: true,
      baseUrl: "https://x",
      oauth: { clientId: "c", clientSecret: "s" },
    })).not.toThrow();
  });
  it("rejects an oauth block missing a resolved clientSecret", () => {
    expect(() => assertSecureAuth({
      requireSecureAuth: true,
      baseUrl: "https://x",
      oauth: { clientId: "c" },
    })).toThrow(SecurityError);
  });
  it("names the unset clientSecretEnv instead of asking for an oauth block that exists", () => {
    expect(() => assertSecureAuth({
      _name: "prod",
      requireSecureAuth: true,
      baseUrl: "https://x",
      oauth: { clientId: "c", clientSecretEnv: "MCP_AGENT_CLIENT_SECRET" },
    })).toThrow(/oauth\.clientSecretEnv "MCP_AGENT_CLIENT_SECRET" is not set in the environment/);
  });
  it("names the unset apiTokenEnv when that is the configured credential", () => {
    expect(() => assertSecureAuth({
      _name: "prod",
      requireSecureAuth: true,
      baseUrl: "https://x",
      apiTokenEnv: "DRUPAL_TOKEN_PRODUCTION",
    })).toThrow(/apiTokenEnv "DRUPAL_TOKEN_PRODUCTION" is not set in the environment/);
  });
  it("does not claim the env var is unset when the secret resolved but clientId is missing", () => {
    expect(() => assertSecureAuth({
      _name: "prod",
      requireSecureAuth: true,
      baseUrl: "https://x",
      oauth: { clientSecretEnv: "MCP_AGENT_CLIENT_SECRET", clientSecret: "resolved" },
    })).toThrow(/oauth block has no clientId/);
  });
});

describe("configFromEnvironment", () => {
  it("keeps the single default site when no name or OAuth is set", async () => {
    const { configFromEnvironment } = await import("../../src/lib/config.js");
    const cfg = configFromEnvironment({ DRUPAL_BASE_URL: "https://dev.example.test" });
    expect(cfg.defaultSite).toBe("default");
    expect(Object.keys(cfg.sites)).toEqual(["default"]);
    expect(cfg.sites.default.oauth).toBeUndefined();
  });

  it("names the site so agents behind one edge do not collide", async () => {
    const { configFromEnvironment } = await import("../../src/lib/config.js");
    const cfg = configFromEnvironment({
      DRUPAL_SITE_NAME: " dev-alice ",
      DRUPAL_BASE_URL: "https://dev.example.test",
    });
    expect(cfg.defaultSite).toBe("dev-alice");
    expect(Object.keys(cfg.sites)).toEqual(["dev-alice"]);
  });

  it("builds OAuth client credentials without putting the secret in config", async () => {
    const { configFromEnvironment } = await import("../../src/lib/config.js");
    const cfg = configFromEnvironment({
      DRUPAL_BASE_URL: "https://dev.example.test",
      DRUPAL_OAUTH_CLIENT_ID: "dev-agent",
      DRUPAL_OAUTH_CLIENT_SECRET: "not-copied",
      DRUPAL_OAUTH_SCOPES: "mcp_read, mcp_write mcp_config",
    });
    expect(cfg.sites.default.oauth).toEqual({
      tokenUrl: "/oauth/token",
      clientId: "dev-agent",
      clientSecretEnv: "DRUPAL_OAUTH_CLIENT_SECRET",
      scopes: ["mcp_read", "mcp_write", "mcp_config"],
      grant: "client_credentials",
    });
    expect(JSON.stringify(cfg)).not.toContain("not-copied");
  });
});

describe("MCP_CONFIG_FILE", () => {
  it("fails loudly instead of falling back when the named file is missing", async () => {
    const { vi } = await import("vitest");
    vi.resetModules();
    vi.stubEnv("MCP_CONFIG_FILE", "/nonexistent/drupal-mcp-config.json");
    vi.stubEnv("DRUPAL_BASE_URL", "https://dev.example.test");
    try {
      const fresh = await import("../../src/lib/config.js");
      expect(() => fresh.loadConfig()).toThrow(/ENOENT/);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("loads the named file from any path", async () => {
    const { vi } = await import("vitest");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "mcp-config-"));
    const file = join(dir, "agent.json");
    writeFileSync(file, JSON.stringify({
      defaultSite: "dev-bob",
      sites: { "dev-bob": { baseUrl: "https://dev-bob.example.test", apiToken: "t" } },
    }));
    vi.resetModules();
    vi.stubEnv("MCP_CONFIG_FILE", file);
    try {
      const fresh = await import("../../src/lib/config.js");
      expect(Object.keys(fresh.loadConfig().sites)).toEqual(["dev-bob"]);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
