import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mockOutboundFetch } from "../helpers/mock-outbound-fetch.js";

vi.mock("../../src/lib/config.js", async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    authHeadersAsync: vi.fn(async (site) => {
      if (site.failAuth) throw new Error("auth failed");
      return { Authorization: "Bearer tok" };
    }),
    clientHeaders: () => ({ "User-Agent": "test-client" }),
  };
});

import {
  clearTextFormatContextCache,
  ensureTextFormatContext,
  fetchTextFormatContext,
  installTextFormatContextFetcher,
  textFormatDefinitionFromContext,
} from "../../src/lib/text-format-context.js";
import { keepAliveDispatcher } from "../../src/lib/http-agents.js";
import {
  createInFlightRegistry,
  inFlightKeysFromIdentity,
  setInFlightRegistry,
} from "../../src/lib/in-flight.js";
import { GENERIC_PRINCIPAL_REFUSAL } from "../../src/lib/principal-context.js";
import { runWithIdentity } from "../../src/lib/principal.js";

const fetch = mockOutboundFetch();

const site = { _name: "s", baseUrl: "https://example.test", apiToken: "tok" };

beforeEach(() => {
  clearTextFormatContextCache();
  installTextFormatContextFetcher(async () => null);
  vi.mocked(fetch).mockReset();
  vi.useRealTimers();
});

afterEach(() => {
  vi.useRealTimers();
  setInFlightRegistry(null);
});

describe("ensureTextFormatContext", () => {
  it("remembers a failed fetch and does not refetch until that miss expires", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce({ content_types: {} });
    installTextFormatContextFetcher(fetcher);
    await ensureTextFormatContext(site);
    await ensureTextFormatContext(site);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(textFormatDefinitionFromContext(site, "node", "page", "body")).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    await ensureTextFormatContext(site);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("reuses a successful document past the failure window", async () => {
    vi.useFakeTimers();
    const document = {
      content_types: {
        solution: {
          fields: { field_summary: { type: "text_long", allowed_formats: ["plain_text"] } },
        },
      },
    };
    const fetcher = vi.fn(async () => document);
    installTextFormatContextFetcher(fetcher);
    await ensureTextFormatContext(site);
    await vi.advanceTimersByTimeAsync(30_000);
    await ensureTextFormatContext(site);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(textFormatDefinitionFromContext(site, "node", "solution", "field_summary")?.allowedFormats)
      .toEqual(["plain_text"]);
  });

  it("shares one in-flight fetch across concurrent callers", async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const fetcher = vi.fn(async () => {
      await gate;
      return { content_types: {} };
    });
    installTextFormatContextFetcher(fetcher);
    const pending = Promise.all([
      ensureTextFormatContext(site),
      ensureTextFormatContext(site),
      ensureTextFormatContext(site),
    ]);
    await Promise.resolve();
    expect(fetcher).toHaveBeenCalledTimes(1);
    release();
    await pending;
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not treat a null document as a schema", async () => {
    installTextFormatContextFetcher(async () => null);
    await ensureTextFormatContext(site);
    expect(textFormatDefinitionFromContext(site, "node", "solution", "field_summary")).toBeNull();
  });
});

describe("fetchTextFormatContext", () => {
  it("returns null when authentication fails and does not request context", async () => {
    await expect(fetchTextFormatContext({ ...site, failAuth: true })).resolves.toBeNull();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("returns null when the request throws", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("ECONNREFUSED"));
    await expect(fetchTextFormatContext(site)).resolves.toBeNull();
  });

  it.each([
    ["a non-OK response", { ok: false, status: 503, json: async () => ({}) }],
    ["a body with no content_types", { ok: true, status: 200, json: async () => ({ site: "x" }) }],
    ["an array body", { ok: true, status: 200, json: async () => [] }],
    ["malformed JSON", {
      ok: true,
      status: 200,
      json: async () => {
        throw new Error("bad json");
      },
    }],
  ])("returns null for %s", async (_label, response) => {
    vi.mocked(fetch).mockResolvedValue(response);
    await expect(fetchTextFormatContext(site)).resolves.toBeNull();
  });

  it("passes the shared keep-alive agent and keeps the 8s caller timeout", async () => {
    const document = { content_types: {} };
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => document,
    });
    const spy = vi.spyOn(AbortSignal, "timeout");
    try {
      await expect(fetchTextFormatContext(site)).resolves.toEqual(document);
      expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
      const [url, opts] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("https://example.test/drupal-mcp/context");
      expect(opts.dispatcher).toBe(keepAliveDispatcher);
      expect(opts.agent).toBeUndefined();
      expect(opts.method).toBe("GET");
      expect(spy).toHaveBeenCalledWith(8000);
    } finally {
      spy.mockRestore();
    }
  });

  it("returns null when the 8s budget aborts, not the 30s Drupal timeout error", async () => {
    vi.mocked(fetch).mockImplementation((_url, opts) => new Promise((_, reject) => {
      const abort = () => {
        const err = new Error("The operation was aborted");
        err.name = "AbortError";
        reject(err);
      };
      if (opts?.signal?.aborted) {
        abort();
        return;
      }
      opts?.signal?.addEventListener("abort", abort, { once: true });
    }));
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (
      originalTimeout(ms === 8000 ? 20 : 60_000)
    ));
    try {
      await expect(fetchTextFormatContext(site)).resolves.toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("maps a kill abort to the generic deny instead of a miss", async () => {
    vi.mocked(fetch).mockImplementation((_url, opts) => new Promise((_, reject) => {
      const abort = () => {
        const err = new Error("The operation was aborted");
        err.name = "AbortError";
        reject(err);
      };
      if (opts?.signal?.aborted) {
        abort();
        return;
      }
      opts?.signal?.addEventListener("abort", abort, { once: true });
    }));
    const registry = createInFlightRegistry({ maxEntries: 8 });
    setInFlightRegistry(registry);
    const identity = {
      iss: "https://idp.example/realms/agents",
      sub: "human-1",
      azp: "agent-client",
      tenant: "tenant-a",
      scopes: ["mcp_write"],
    };
    const keys = inFlightKeysFromIdentity(identity);
    const flight = registry.begin(keys);
    const pending = runWithIdentity(identity, () => fetchTextFormatContext(site), {
      surface: "network",
      bearer: "tok-live",
      introspect: async () => ({ active: true }),
      abortSignal: flight.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(registry.cancel(keys)).toBe(1);
    await expect(pending).rejects.toThrow(GENERIC_PRINCIPAL_REFUSAL);
  });
});
