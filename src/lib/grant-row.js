/**
 * Server-owned grant row lookup shared by site, tenant, usage and evidence
 * grants. Kept dependency-free so light modules can use it.
 *
 * Keys may name their kind: `sub:<value>` matches only `identity.sub`,
 * `client:<value>` matches only `identity.clientId`. A matching `sub:` row
 * wins. Bare (untyped) keys keep the older lookup — inbound `sub` first,
 * then the client id — so existing installs do not change behaviour
 * besides a startup warning from the config loaders.
 */

const SUB_PREFIX = "sub:";
const CLIENT_PREFIX = "client:";

/**
 * Keys that may grant: present, non-empty, and not a comment (`_…`).
 *
 * @param {object|null} table
 * @returns {string[]}
 */
function liveGrantKeys(table) {
  if (!table || typeof table !== "object" || Array.isArray(table)) return [];
  return Object.keys(table).filter((key) => key && !key.startsWith("_"));
}

/**
 * @param {string} key
 * @returns {{kind: "sub"|"client"|"bare", value: string}}
 */
function parseGrantKey(key) {
  if (key.startsWith(SUB_PREFIX)) {
    return { kind: "sub", value: key.slice(SUB_PREFIX.length) };
  }
  if (key.startsWith(CLIENT_PREFIX)) {
    return { kind: "client", value: key.slice(CLIENT_PREFIX.length) };
  }
  return { kind: "bare", value: key };
}

/**
 * Bare keys in `table`, sorted. Comment keys and typed keys are omitted.
 *
 * @param {object|null} table
 * @returns {string[]}
 */
export function untypedGrantKeys(table) {
  return liveGrantKeys(table)
    .filter((key) => parseGrantKey(key).kind === "bare")
    .sort();
}

/**
 * Values that appear as both a typed key (`sub:` / `client:`) and a bare
 * key. Mixing those in one table is ambiguous, so config loaders refuse.
 *
 * @param {object|null} table
 * @returns {string[]}
 */
function conflictingGrantValues(table) {
  const typedValues = new Set();
  const bareValues = [];
  for (const key of liveGrantKeys(table)) {
    const parsed = parseGrantKey(key);
    if (!parsed.value) continue;
    if (parsed.kind === "bare") bareValues.push(parsed.value);
    else typedValues.add(parsed.value);
  }
  return [...new Set(bareValues.filter((value) => typedValues.has(value)))].sort();
}

/**
 * Refuse a table that has both a typed key and a bare key for the same
 * value. `sub:<id>` and `client:<id>` together is allowed — that is the
 * point of typing the keys.
 *
 * @param {object|null} table
 * @param {string} tableName Config path, for example `auth.grants`.
 * @returns {void}
 * @throws {Error} when a typed key and a bare key share a value.
 */
export function assertGrantKeyKinds(table, tableName) {
  const conflicts = conflictingGrantValues(table);
  if (!conflicts.length) return;
  const named = conflicts.map((value) => JSON.stringify(value)).join(", ");
  throw new Error(
    `${tableName} has both a typed key and a bare key for ${named}. `
    + "Use sub:<value> or client:<value>, not both.",
  );
}

/**
 * One startup warning naming the untyped keys in this table. Typed-only
 * and comment-only tables stay quiet.
 *
 * @param {object|null} table
 * @param {string} tableName Config path, for example `auth.grants`.
 * @returns {void}
 */
export function warnUntypedGrantKeys(table, tableName) {
  const untyped = untypedGrantKeys(table);
  if (!untyped.length) return;
  const named = untyped.map((value) => JSON.stringify(value)).join(", ");
  console.warn(
    `[drupal-mcp-connector] Warning: ${tableName} uses untyped keys (${named}). `
    + "Prefer \"sub:<value>\" and \"client:<value>\" so a user row and a client "
    + "row cannot collide.",
  );
}

/**
 * Look up a server-owned grant row for this principal: a matching `sub:`
 * row first, then a matching `client:` row, then a bare key for the
 * inbound `sub`, then a bare key for the client id (`azp`). The same
 * precedence as `auth.actors`. Comment keys (`_…`) never match. A user
 * row lets one client serve many people, each limited to their own grant.
 *
 * @param {object} table Grant table keyed by `sub:<value>`, `client:<value>`,
 *   or a bare `sub` / client id.
 * @param {object|null} identity
 * @returns {unknown}
 */
export function principalGrantRow(table, identity) {
  const key = principalGrantKey(table, identity);
  return key === null ? undefined : new Map(Object.entries(table)).get(key);
}

/**
 * The key of the row `principalGrantRow` would use.
 *
 * @param {object|null} table
 * @param {object|null} identity
 * @returns {string|null}
 */
export function principalGrantKey(table, identity) {
  if (!table || typeof table !== "object" || Array.isArray(table)) return null;
  const keys = new Set(liveGrantKeys(table));
  const sub = typeof identity?.sub === "string" && identity.sub ? identity.sub : "";
  const clientId = typeof identity?.clientId === "string" && identity.clientId
    ? identity.clientId
    : "";

  if (sub) {
    const typed = `${SUB_PREFIX}${sub}`;
    if (keys.has(typed)) return typed;
    // Bare fallback is only an untyped key. A table key that is itself
    // `client:<id>` must not match a user whose `sub` happens to equal
    // that string.
    if (keys.has(sub) && parseGrantKey(sub).kind === "bare") return sub;
  }
  if (clientId) {
    const typed = `${CLIENT_PREFIX}${clientId}`;
    if (keys.has(typed)) return typed;
    if (keys.has(clientId) && parseGrantKey(clientId).kind === "bare") return clientId;
  }
  return null;
}
