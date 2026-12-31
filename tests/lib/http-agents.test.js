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

  it("passes the shared dispatcher and strips node-fetch agent/size", async () => {
    const fetch = vi.fn(async () => ({ ok: true }));
    setOutboundFetch(fetch);
    await outboundFetch("https://example.test/jsonapi", { method: "GET", agent: {}, size: 12 });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [, opts] = fetch.mock.calls[0];
    expect(opts.dispatcher).toBe(keepAliveDispatcher);
    expect(opts.agent).toBeUndefined();
    expect(opts.size).toBeUndefined();
    expect(opts.method).toBe("GET");
  });
});
