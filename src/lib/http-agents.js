/**
 * Shared keep-alive dispatcher for outbound Drupal / MCP calls.
 *
 * Native `fetch` (undici) ignores `node:http(s).Agent`. Listing walks many
 * sites at once; reusing connections keeps a cold tools/list from opening a
 * new TLS session per hop. Destroyed on stdio stdin/transport close so the
 * process can exit after EOF — the 60s idle timeout would otherwise pin
 * the event loop.
 */

import { Agent } from "undici";
import { assertTestOnly } from "./test-only.js";

/** Idle keep-alive window. Matches the previous `http.Agent` socket timeout. */
const KEEP_ALIVE_TIMEOUT_MS = 60_000;

/** Per-origin connection cap. Matches the previous `maxSockets`. */
const MAX_CONNECTIONS = 64;

/** Shared undici dispatcher (keep-alive pool). */
export const keepAliveDispatcher = new Agent({
  keepAliveTimeout: KEEP_ALIVE_TIMEOUT_MS,
  keepAliveMaxTimeout: KEEP_ALIVE_TIMEOUT_MS,
  connections: MAX_CONNECTIONS,
});

let fetchImpl = globalThis.fetch.bind(globalThis);

/**
 * Replace the outbound fetch implementation. Tests only.
 *
 * @param {typeof fetch} impl Fetch-compatible function.
 * @returns {void}
 */
export function setOutboundFetch(impl) {
  assertTestOnly("setOutboundFetch");
  fetchImpl = impl;
}

/**
 * Restore native fetch after a test injection.
 *
 * @returns {void}
 */
export function resetOutboundFetch() {
  assertTestOnly("resetOutboundFetch");
  fetchImpl = globalThis.fetch.bind(globalThis);
}

/**
 * Native fetch with the shared keep-alive dispatcher.
 *
 * `agent` and `size` are node-fetch options and are stripped: undici
 * ignores `agent`, and stream length belongs on `Content-Length`.
 *
 * @param {string|URL} url Request URL.
 * @param {RequestInit & {agent?: unknown, size?: number}} [options] Fetch options.
 * @returns {Promise<Response>}
 */
export function outboundFetch(url, options = {}) {
  const rest = { ...options };
  delete rest.agent;
  delete rest.size;
  return fetchImpl(url, { ...rest, dispatcher: keepAliveDispatcher });
}

/**
 * Tear down keep-alive sockets so a stdio process can exit after stdin EOF.
 *
 * @returns {void}
 */
export function destroyKeepAliveDispatcher() {
  try {
    keepAliveDispatcher.destroy();
  } catch {
    // Already torn down.
  }
}
