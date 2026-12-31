import { describe, it, expect, afterEach } from "vitest";
import { clientHeaders, CLIENT_NAME, CLIENT_TITLE, CLIENT_VERSION, SERVER_INFO, resourceDisplayName, serverInfo, resolveApiToken, resolveOauth, assertSecureAuth, assertSingleAuthMode, MIXED_AUTH_MODE_ERROR, authHeaders } from "../../src/lib/config.js";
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
  it("keeps the protocol name and advertises the product title and Drupal drop", () => {
    const info = serverInfo({});
    expect(info.name).toBe("drupal-mcp-connector");
    expect(info.title).toBe("Drupal MCP Connector");
    expect(info.version).toBe(CLIENT_VERSION);
    expect(CLIENT_TITLE).toBe("Drupal MCP Connector");
    expect(info.icons).toHaveLength(1);
    expect(info.icons[0].mimeType).toBe("image/svg+xml");
    expect(info.icons[0].sizes).toEqual(["any"]);
    expect(info.icons[0].src.startsWith("data:image/svg+xml,")).toBe(true);
    expect(info.icons[0].src).toContain("%23009CDE");
    expect(SERVER_INFO.name).toBe(CLIENT_NAME);
    expect(SERVER_INFO.version).toBe(CLIENT_VERSION);
  });

  it("uses MCP_RESOURCE_NAME for the hosted display name", () => {
    expect(resourceDisplayName({ MCP_RESOURCE_NAME: "Drupal" })).toBe("Drupal");
    expect(resourceDisplayName({ MCP_RESOURCE_NAME: "Drupal staging" })).toBe("Drupal staging");
    expect(resourceDisplayName({ MCP_RESOURCE_NAME: "Drupal dev" })).toBe("Drupal dev");
    expect(serverInfo({ MCP_RESOURCE_NAME: "Drupal staging" }).title).toBe("Drupal staging");
  });

  it("refuses a display name that is not a short product name", () => {
    expect(() => resourceDisplayName({ MCP_RESOURCE_NAME: "Grok Bot MCP — public PKCE" }))
      .toThrow(/MCP_RESOURCE_NAME/);
    expect(() => resourceDisplayName({ MCP_RESOURCE_NAME: "Drupal\nstaging" }))
      .toThrow(/MCP_RESOURCE_NAME/);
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

describe("assertSingleAuthMode", () => {
  const pkce = {
    issuer: "https://login.example.com",
    resource: "https://cms.example/mcp",
    clientId: "cli",
    scopes: ["mcp_read"],
    redirectUri: "http://127.0.0.1:8765/callback",
  };

  it("allows OAuth-only and browser-only sites", () => {
    expect(() => assertSingleAuthMode({ oauth: { clientId: "c", clientSecret: "s" } })).not.toThrow();
    expect(() => assertSingleAuthMode({ pkce })).not.toThrow();
    expect(() => assertSingleAuthMode({})).not.toThrow();
  });

  it("refuses OAuth client credentials combined with browser sign-in", () => {
    expect(() => assertSingleAuthMode({
      pkce,
      oauth: { clientId: "c", clientSecret: "s" },
    })).toThrow(MIXED_AUTH_MODE_ERROR);
  });

  it("is the same refusal runtime auth uses", () => {
    const site = { _name: "ambiguous", pkce, oauth: { clientId: "c" } };
    expect(() => authHeaders(site)).toThrow(MIXED_AUTH_MODE_ERROR);
    expect(() => assertSecureAuth({
      ...site,
      requireSecureAuth: true,
      baseUrl: "https://x",
      oauth: { clientId: "c", clientSecret: "s" },
    })).toThrow(MIXED_AUTH_MODE_ERROR);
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

describe("typed grant keys (DEV-1535)", () => {
  async function loadWithAuth(auth) {
    const { vi } = await import("vitest");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "mcp-config-"));
    const file = join(dir, "agent.json");
    writeFileSync(file, JSON.stringify({
      defaultSite: "dev",
      sites: { dev: { baseUrl: "https://dev.example.test", apiToken: "t" } },
      auth,
    }));
    vi.resetModules();
    vi.stubEnv("MCP_CONFIG_FILE", file);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const fresh = await import("../../src/lib/config.js");
      return { loadConfig: fresh.loadConfig, warn };
    } catch (error) {
      warn.mockRestore();
      vi.unstubAllEnvs();
      vi.resetModules();
      throw error;
    }
  }

  afterEach(async () => {
    const { vi } = await import("vitest");
    vi.unstubAllEnvs();
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("warns once per table that still uses untyped keys", async () => {
    const { loadConfig, warn } = await loadWithAuth({
      grants: { "content-agent": ["dev"] },
      tenantGrants: { "content-agent": ["tenant-a"] },
    });
    loadConfig();
    const messages = warn.mock.calls.map((call) => call[0]);
    expect(messages.filter((line) => String(line).includes("auth.grants uses untyped keys"))).toHaveLength(1);
    expect(messages.filter((line) => String(line).includes("auth.tenantGrants uses untyped keys"))).toHaveLength(1);
    expect(messages.some((line) => String(line).includes("\"content-agent\""))).toBe(true);
  });

  it("refuses to start when a typed key and a bare key share a value", async () => {
    const { loadConfig } = await loadWithAuth({
      grants: { "sub:alice": ["dev"], alice: ["dev"] },
    });
    expect(() => loadConfig()).toThrow(/Config error: auth\.grants has both a typed key and a bare key for "alice"/);
  });

  it("loads typed-only tables without a warning", async () => {
    const { loadConfig, warn } = await loadWithAuth({
      grants: { "sub:alice": ["dev"], "client:content-agent": ["dev"] },
    });
    expect(loadConfig().auth.grants["client:content-agent"]).toEqual(["dev"]);
    expect(warn.mock.calls.some((call) => String(call[0]).includes("untyped keys"))).toBe(false);
  });

  it("loads group and role site grants including allow/deny objects", async () => {
    const { loadConfig, warn } = await loadWithAuth({
      grants: {
        "group:mcp-access": ["dev"],
        "role:content-editor": { allow: ["dev"], deny: ["ghost"] },
      },
    });
    const grants = loadConfig().auth.grants;
    expect(grants["group:mcp-access"]).toEqual(["dev"]);
    expect(grants["role:content-editor"]).toEqual({ allow: ["dev"], deny: ["ghost"] });
    expect(warn.mock.calls.some((call) => String(call[0]).includes("untyped keys"))).toBe(false);
  });

  it("refuses group keys on tenant grant tables", async () => {
    const { loadConfig } = await loadWithAuth({
      tenantGrants: { "group:mcp-access": ["tenant-a"] },
    });
    expect(() => loadConfig()).toThrow(/Config error: auth\.tenantGrants does not accept group: or role: keys/);
  });

  it("refuses an unknown object key on a site grant row", async () => {
    const { loadConfig } = await loadWithAuth({
      grants: { "group:mcp-access": { uuid: "nope" } },
    });
    expect(() => loadConfig()).toThrow(/Config error: auth\.grants "group:mcp-access" is not a site list/);
  });

  it("refuses a non-boolean revoked on a site grant row (DEV-2348)", async () => {
    const { loadConfig } = await loadWithAuth({
      grants: { "sub:alice": { revoked: "true" } },
    });
    expect(() => loadConfig()).toThrow(/Config error: auth\.grants "sub:alice" revoked must be a boolean/);
  });

  it("refuses a non-list deny on a site grant row", async () => {
    const { loadConfig } = await loadWithAuth({
      grants: { "sub:alice": { allow: ["dev"], deny: "dev" } },
    });
    expect(() => loadConfig()).toThrow(/Config error: auth\.grants "sub:alice" is not a site list/);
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
