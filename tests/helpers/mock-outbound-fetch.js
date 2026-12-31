/**
 * Injectable outbound fetch for tests. Replaces `vi.mock("node-fetch")`.
 */

import { afterEach, beforeEach, vi } from "vitest";
import { resetOutboundFetch, setOutboundFetch } from "../../src/lib/http-agents.js";

/**
 * Create an injectable fetch mock and install it around each test.
 *
 * @param {Function} [implementation] Default mock implementation.
 * @returns {import("vitest").Mock}
 */
export function mockOutboundFetch(implementation) {
  const fetch = vi.fn(implementation);
  beforeEach(() => {
    fetch.mockReset();
    if (implementation) fetch.mockImplementation(implementation);
    setOutboundFetch(fetch);
  });
  afterEach(() => {
    resetOutboundFetch();
  });
  return fetch;
}
