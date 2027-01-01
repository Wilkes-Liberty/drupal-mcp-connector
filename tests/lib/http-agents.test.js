import { afterEach, describe, expect, it, vi } from "vitest";
import {
  keepAliveDispatcher,
  outboundFetch,
  resetOutboundFetch,
  setOutboundFetch,
} from "../../src/lib/http-agents.js";

describe("outboundFetch", () => {
  afterEach(() => {
    resetOutboundFetch();
  });

  it("passes the shared undici keep-alive dispatcher", async () => {
    const fetch = vi.fn(async () => ({ ok: true }));
    setOutboundFetch(fetch);
    await outboundFetch("https://example.test/jsonapi", { method: "GET" });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [, opts] = fetch.mock.calls[0];
    expect(opts.dispatcher).toBe(keepAliveDispatcher);
    expect(opts.method).toBe("GET");
  });
});
