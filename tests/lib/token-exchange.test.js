// Failure modes for the token-exchange site grant, written before the
// happy path: every refusal must happen without a shared credential and,
// where the refusal is local, without any network call.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockOutboundFetch } from "../helpers/mock-outbound-fetch.js";

import {
  getExchangedToken,
  clearExchangedTokens,
  callerCacheScope,
  exchangeScopes,
  validateTokenExchangeConfig,
  NO_CALLER_REFUSAL,
  NO_WRITE_SCOPE_REFUSAL,
  TOKEN_EXCHANGE_GRANT_URN,
} from "../../src/lib/token-exchange.js";
import { getAccessToken, clearToken, OAuthError } from "../../src/lib/oauth.js";
import { authHeadersAsync, TOKEN_EXCHANGE_SURFACE_REFUSAL } from "../../src/lib/config.js";
import { runWithIdentity } from "../../src/lib/principal.js";
import { SecurityError } from "../../src/lib/security.js";
import { advertisedScopes, resolveInboundAuthConfig } from "../../src/lib/http-auth.js";

const fetch = mockOutboundFetch();

const TOKEN_URL = "https://auth.example.test/realms/acme/protocol/openid-connect/token";

function site(name = "prod", overrides = {}) {
  return {
    _name: name,
    baseUrl: "https://api.example.test",
    oauth: {
      grant: "token-exchange",
      tokenUrl: TOKEN_URL,
      clientId: "edge-introspector",
      clientSecret: "requester-secret",
      audience: "drupal-prod",
      scopes: ["mcp_read", "mcp_config_read", "mcp_write"],
      ...overrides,
    },
  };
}

function caller(scopes, { sub = "person-1", exp = Math.floor(Date.now() / 1000) + 3600 } = {}) {
  return { sub, iss: "https://auth.example.test/realms/acme", scopes, exp };
}

function asCaller(identity, bearer, fn) {
  return runWithIdentity(identity, fn, { surface: "network", bearer });
}

function exchanged(token, { expiresIn = 300, type } = {}) {
  const body = { access_token: token, expires_in: expiresIn, token_type: "Bearer" };
  if (type !== undefined) body.issued_token_type = type;
  return { ok: true, status: 200, json: async () => body };
}

function formOf(call) {
  return new URLSearchParams(call[1].body);
}

beforeEach(() => {
  vi.mocked(fetch).mockReset();
  clearExchangedTokens(site());
  clearExchangedTokens(site("staging"));
});

describe("token exchange refuses without a caller", () => {
  it("refuses on stdio (no request session) and makes no request", async () => {
    await expect(getExchangedToken(site())).rejects.toThrow(NO_CALLER_REFUSAL);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses the local operator even with a bearer present", async () => {
    await expect(
      asCaller({ localOperator: true, scopes: ["mcp_read"] }, "tok", () => getExchangedToken(site())),
    ).rejects.toThrow(NO_CALLER_REFUSAL);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a network identity with no bearer", async () => {
    await expect(
      asCaller(caller(["mcp_read"]), null, () => getExchangedToken(site())),
    ).rejects.toThrow(NO_CALLER_REFUSAL);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("never mints a shared client_credentials token for a token-exchange site", async () => {
    await expect(getAccessToken(site())).rejects.toBeInstanceOf(OAuthError);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("token exchange refuses writes without the write scope", () => {
  it("refuses a write when the caller token lacks mcp_write", async () => {
    await expect(
      asCaller(caller(["mcp_read", "mcp_config_read"]), "in-1", () => getExchangedToken(site(), { write: true })),
    ).rejects.toThrow(NO_WRITE_SCOPE_REFUSAL);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a write when the site ceiling lacks mcp_write (read-only site)", async () => {
    await expect(
      asCaller(caller(["mcp_read", "mcp_write"]), "in-1", () =>
        getExchangedToken(site("prod", { scopes: ["mcp_read"] }), { write: true })),
    ).rejects.toThrow(NO_WRITE_SCOPE_REFUSAL);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("never requests a write-class scope for a read", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(exchanged("drupal-read"));
    await asCaller(caller(["mcp_read", "mcp_write", "mcp_config"]), "in-1", () =>
      getExchangedToken(site("prod", { scopes: ["mcp_read", "mcp_write", "mcp_config"] })));
    expect(formOf(vi.mocked(fetch).mock.calls[0]).get("scope")).toBe("mcp_read");
  });

  it("never requests a scope the caller does not hold, even within the ceiling", () => {
    expect(exchangeScopes(["mcp_read", "mcp_config_read", "mcp_write"], ["mcp_read"], false)).toEqual(["mcp_read"]);
    expect(() => exchangeScopes(["mcp_read"], ["openid"], false)).toThrow(SecurityError);
  });
});

describe("a failed exchange is refused, with no fallback", () => {
  it("surfaces a non-2xx as OAuthError and makes exactly one request", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: "invalid_request" }) });
    await expect(
      asCaller(caller(["mcp_read"]), "in-1", () => getExchangedToken(site())),
    ).rejects.toBeInstanceOf(OAuthError);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(TOKEN_URL);
  });

  it("refuses a response without access_token", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) });
    await expect(
      asCaller(caller(["mcp_read"]), "in-1", () => getExchangedToken(site())),
    ).rejects.toBeInstanceOf(OAuthError);
  });

  it("refuses an issued token type other than an access token", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      exchanged("x", { type: "urn:ietf:params:oauth:token-type:refresh_token" }),
    );
    await expect(
      asCaller(caller(["mcp_read"]), "in-1", () => getExchangedToken(site())),
    ).rejects.toBeInstanceOf(OAuthError);
  });

  it("does not leak the secret or tokens in the error", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("connect ECONNREFUSED requester-secret in-1"));
    const err = await asCaller(caller(["mcp_read"]), "in-1", () => getExchangedToken(site())).catch((e) => e);
    expect(err).toBeInstanceOf(OAuthError);
    expect(err.message).not.toContain("requester-secret");
    expect(err.message).not.toContain("in-1");
  });
});

describe("exchange request and caching", () => {
  it("sends an RFC 8693 request for the caller to the Drupal audience", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(exchanged("drupal-read"));
    const token = await asCaller(caller(["mcp_read", "mcp_config_read", "openid"]), "in-1", () =>
      getExchangedToken(site()));
    expect(token).toBe("drupal-read");
    const form = formOf(vi.mocked(fetch).mock.calls[0]);
    expect(form.get("grant_type")).toBe(TOKEN_EXCHANGE_GRANT_URN);
    expect(form.get("subject_token")).toBe("in-1");
    expect(form.get("subject_token_type")).toBe("urn:ietf:params:oauth:token-type:access_token");
    expect(form.get("audience")).toBe("drupal-prod");
    expect(form.get("scope")).toBe("mcp_read mcp_config_read");
    expect(form.get("client_id")).toBe("edge-introspector");
  });

  it("exchanges fresh for every write and requests mcp_write", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(exchanged("w-1"))
      .mockResolvedValueOnce(exchanged("w-2"));
    const who = caller(["mcp_read", "mcp_write"]);
    const first = await asCaller(who, "in-1", () => getExchangedToken(site(), { write: true }));
    const second = await asCaller(who, "in-1", () => getExchangedToken(site(), { write: true }));
    expect([first, second]).toEqual(["w-1", "w-2"]);
    expect(formOf(vi.mocked(fetch).mock.calls[1]).get("scope")).toBe("mcp_read mcp_write");
  });

  it("reuses a read token for the same caller and never shares it across callers", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(exchanged("a-read"))
      .mockResolvedValueOnce(exchanged("b-read"));
    const a1 = await asCaller(caller(["mcp_read"], { sub: "a" }), "in-a", () => getExchangedToken(site()));
    const a2 = await asCaller(caller(["mcp_read"], { sub: "a" }), "in-a", () => getExchangedToken(site()));
    const b = await asCaller(caller(["mcp_read"], { sub: "b" }), "in-b", () => getExchangedToken(site()));
    expect([a1, a2, b]).toEqual(["a-read", "a-read", "b-read"]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not keep a read token past the inbound token's expiry", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(exchanged("r-1", { expiresIn: 3600 }))
      .mockResolvedValueOnce(exchanged("r-2", { expiresIn: 3600 }));
    const soon = caller(["mcp_read"], { exp: Math.floor(Date.now() / 1000) + 10 });
    await asCaller(soon, "in-1", () => getExchangedToken(site()));
    await asCaller(soon, "in-1", () => getExchangedToken(site()));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("clearToken drops the caller's cached read token (401 retry path)", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(exchanged("r-1"))
      .mockResolvedValueOnce(exchanged("r-2"));
    const who = caller(["mcp_read"]);
    await asCaller(who, "in-1", () => getExchangedToken(site()));
    clearToken(site());
    const again = await asCaller(who, "in-1", () => getExchangedToken(site()));
    expect(again).toBe("r-2");
  });

  it("partitions site-level caches per caller", () => {
    const s = site();
    const none = callerCacheScope(s);
    const a = asCaller(caller(["mcp_read"]), "in-a", () => callerCacheScope(s));
    const b = asCaller(caller(["mcp_read"]), "in-b", () => callerCacheScope(s));
    expect(none).toBe("no-caller");
    expect(a).not.toBe(b);
    expect(callerCacheScope({ _name: "cc", oauth: { grant: "client_credentials" } })).toBe("");
  });
});

describe("authHeadersAsync on a token-exchange site", () => {
  it("refuses GraphQL and Drupal-side MCP surfaces instead of using a shared credential", async () => {
    for (const surface of ["graphql", "mcp"]) {
      await expect(
        asCaller(caller(["mcp_read"]), "in-1", () => authHeadersAsync(site(), { surface })),
      ).rejects.toThrow(TOKEN_EXCHANGE_SURFACE_REFUSAL);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns the caller's exchanged token for a JSON:API write", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(exchanged("w-1"));
    const headers = await asCaller(caller(["mcp_read", "mcp_write"]), "in-1", () =>
      authHeadersAsync(site(), { write: true }));
    expect(headers).toEqual({ Authorization: "Bearer w-1" });
  });
});

describe("token-exchange config validation", () => {
  it.each([
    ["a relative tokenUrl", { tokenUrl: "/oauth/token" }],
    ["a plain-HTTP remote tokenUrl", { tokenUrl: "http://auth.example.test/token" }],
    ["a missing audience", { audience: "" }],
    ["a missing clientId", { clientId: "" }],
    ["an empty scopes ceiling", { scopes: [] }],
  ])("refuses %s", (_label, overrides) => {
    expect(() => validateTokenExchangeConfig(site("prod", overrides))).toThrow(SecurityError);
  });

  it("refuses a token-exchange site that also carries a shared API token", () => {
    expect(() => validateTokenExchangeConfig({ ...site(), apiToken: "shared" })).toThrow(SecurityError);
  });

  it("accepts a loopback HTTP tokenUrl for local development", () => {
    expect(() => validateTokenExchangeConfig(site("prod", { tokenUrl: "http://127.0.0.1:8080/token" }))).not.toThrow();
  });
});

describe("audience scope", () => {
  it("always requests the configured audience scope, without treating it as a permission", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(exchanged("r"));
    await asCaller(caller(["mcp_read"]), "in-1", () =>
      getExchangedToken(site("prod", { audienceScope: "drupal-prod-audience" })));
    expect(formOf(vi.mocked(fetch).mock.calls[0]).get("scope")).toBe("drupal-prod-audience mcp_read");
  });

  it("refuses an audience scope that is not a single scope name", () => {
    expect(() => validateTokenExchangeConfig(site("prod", { audienceScope: "a b" }))).toThrow(SecurityError);
  });
});

describe("advertised scopes for clients that write", () => {
  it("always advertises the required scopes, then the extras, once each", () => {
    expect(advertisedScopes(["mcp_read"], ["basic", "mcp_read", "mcp_write", " ", 7])).toEqual([
      "mcp_read", "basic", "mcp_write",
    ]);
  });

  it("advertising extra scopes never makes them required", () => {
    const cfg = resolveInboundAuthConfig({
      auth: { requiredScopes: ["mcp_read"], scopesSupported: ["mcp_config_read", "mcp_write"] },
    }, {});
    expect(cfg.requiredScopes).toEqual(["mcp_read"]);
    expect(cfg.scopesSupported).toEqual(["mcp_read", "mcp_config_read", "mcp_write"]);
  });
});

describe("review hardening", () => {
  it("refuses a read exchange that comes back with a write scope", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true, status: 200, json: async () => ({ access_token: "x", expires_in: 300, scope: "mcp_read mcp_write" }),
    });
    await expect(asCaller(caller(["mcp_read", "mcp_write"]), "in-1", () => getExchangedToken(site())))
      .rejects.toBeInstanceOf(OAuthError);
  });

  it("a write asks for mcp_write only, never mcp_config", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(exchanged("w"));
    await asCaller(caller(["mcp_read", "mcp_write", "mcp_config"]), "in-1", () =>
      getExchangedToken(site("prod", { scopes: ["mcp_read", "mcp_write", "mcp_config"] }), { write: true }));
    expect(formOf(vi.mocked(fetch).mock.calls[0]).get("scope")).toBe("mcp_read mcp_write");
  });

  it("one caller's 401 clears only that caller's cached token", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(exchanged("a1"))
      .mockResolvedValueOnce(exchanged("b1"))
      .mockResolvedValueOnce(exchanged("a2"));
    const a = caller(["mcp_read"], { sub: "a" });
    const b = caller(["mcp_read"], { sub: "b" });
    await asCaller(a, "in-a", () => getExchangedToken(site()));
    await asCaller(b, "in-b", () => getExchangedToken(site()));
    asCaller(a, "in-a", () => clearToken(site()));
    expect(await asCaller(a, "in-a", () => getExchangedToken(site()))).toBe("a2");
    expect(await asCaller(b, "in-b", () => getExchangedToken(site()))).toBe("b1");
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("refuses to send an empty client secret", async () => {
    await expect(asCaller(caller(["mcp_read"]), "in-1", () =>
      getExchangedToken(site("prod", { clientSecret: "" })))).rejects.toBeInstanceOf(OAuthError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses GraphQL-only and serverTools sites at load", () => {
    expect(() => validateTokenExchangeConfig({ ...site(), api: "graphql" })).toThrow(SecurityError);
    expect(() => validateTokenExchangeConfig({ ...site(), serverTools: { url: "/mcp" } })).toThrow(SecurityError);
    expect(() => validateTokenExchangeConfig({ ...site(), api: "jsonapi" })).not.toThrow();
  });
});
