/**
 * Request-scoped auth session store.
 *
 * Kept in its own module, with no imports from the connector, so modules
 * that config.js depends on (the token-exchange grant) can read the caller
 * without importing principal.js, which imports config.js.
 * principal.js owns the public API (runWithIdentity and the getters).
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** The single request identity store. principal.js runs requests in it. */
export const identityStore = new AsyncLocalStorage();

/**
 * Request-scoped auth session, or null outside a request (stdio, startup).
 * @returns {object|null}
 */
export function currentAuthSession() {
  return identityStore.getStore() ?? null;
}
