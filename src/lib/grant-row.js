/**
 * Server-owned grant row lookup shared by site, tenant, usage and evidence
 * grants. Kept dependency-free so light modules can use it.
 *
 * Keys may name their kind: `sub:<value>` matches only `identity.sub`,
 * `client:<value>` matches only `identity.clientId`, `group:<value>`
 * matches a verified `groups` claim, and `role:<value>` matches `roles`
 * or `realm_access.roles`. A matching `sub:` row is an explicit override
 * of group/role/client allows. Deny always wins, including a matching
 * `client:` row consulted for deny/revoke even when a `sub:` row is
 * selected. Bare (untyped) keys keep the older lookup — inbound `sub`
 * first, then the client id — so existing installs do not change
 * behaviour besides a startup warning from the config loaders.
 */

const SUB_PREFIX = "sub:";
const CLIENT_PREFIX = "client:";
const GROUP_PREFIX = "group:";
const ROLE_PREFIX = "role:";

const GRANT_ROW_OBJECT_KEYS = Object.freeze(["allow", "deny", "revoked"]);

/**
 * Keys that may grant: present, non-empty after trim, and not a comment (`_…`).
 * Trim is only for classification so `" _comment"` is dropped the same way as
 * `_comment`; returned keys stay the original object keys.
 *
 * @param {object|null} table
 * @returns {string[]}
 */
export function liveGrantKeys(table) {
  if (!table || typeof table !== "object" || Array.isArray(table)) return [];
  return Object.keys(table).filter((key) => {
    const id = key.trim();
    return id && !id.startsWith("_");
  });
}

/**
 * Trim, drop empty and comment (`_…`) entries, and dedupe a grant id list.
 * A non-array is `[]` (a denial), matching every caller of this shape.
 *
 * @param {unknown} values
 * @returns {string[]}
 */
export function normalizeGrantIdList(values) {
  if (!Array.isArray(values)) return [];
  return [...new Set(
    values.map((value) => String(value).trim()).filter((value) => value && !value.startsWith("_")),
  )];
}

/**
 * @param {string} key
 * @returns {{kind: "sub"|"client"|"group"|"role"|"bare", value: string}}
 */
function parseGrantKey(key) {
  if (key.startsWith(SUB_PREFIX)) {
    return { kind: "sub", value: key.slice(SUB_PREFIX.length) };
  }
  if (key.startsWith(CLIENT_PREFIX)) {
    return { kind: "client", value: key.slice(CLIENT_PREFIX.length) };
  }
  if (key.startsWith(GROUP_PREFIX)) {
    return { kind: "group", value: key.slice(GROUP_PREFIX.length) };
  }
  if (key.startsWith(ROLE_PREFIX)) {
    return { kind: "role", value: key.slice(ROLE_PREFIX.length) };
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
 * True when `table` names any `group:` or `role:` row.
 *
 * @param {object|null} table
 * @returns {boolean}
 */
function tableHasMembershipKeys(table) {
  return liveGrantKeys(table).some((key) => {
    const kind = parseGrantKey(key).kind;
    return kind === "group" || kind === "role";
  });
}

/**
 * Values that appear as both a typed key (`sub:` / `client:` / `group:` /
 * `role:`) and a bare key. Mixing those in one table is ambiguous, so
 * config loaders refuse.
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

function emptyTypedGrantKeys(table) {
  return liveGrantKeys(table)
    .filter((key) => {
      const parsed = parseGrantKey(key);
      return parsed.kind !== "bare" && parsed.value === "";
    })
    .sort();
}

/**
 * Refuse a table that has both a typed key and a bare key for the same
 * value, or a typed prefix with an empty name. `sub:<id>` and
 * `client:<id>` together is allowed — that is the point of typing the
 * keys. `group:` / `role:` collide with a bare key of the same value
 * the same way.
 *
 * @param {object|null} table
 * @param {string} tableName Config path, for example `auth.grants`.
 * @returns {void}
 * @throws {Error} when a typed key and a bare key share a value, or a
 *   typed key has an empty name.
 */
export function assertGrantKeyKinds(table, tableName) {
  const empty = emptyTypedGrantKeys(table);
  if (empty.length) {
    const named = empty.map((value) => JSON.stringify(value)).join(", ");
    throw new Error(`${tableName} key ${named} has an empty name.`);
  }
  const conflicts = conflictingGrantValues(table);
  if (!conflicts.length) return;
  const named = conflicts.map((value) => JSON.stringify(value)).join(", ");
  throw new Error(
    `${tableName} has both a typed key and a bare key for ${named}. `
    + "Use sub:<value>, client:<value>, group:<value>, or role:<value>, not both.",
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
    + "Prefer \"sub:<value>\", \"client:<value>\", \"group:<value>\", and "
    + "\"role:<value>\" so a user row, a client row, and a group row cannot collide.",
  );
}

/**
 * Look up a server-owned grant row for this principal: a matching `sub:`
 * row first, then a matching `client:` row, then a bare key for the
 * inbound `sub`, then a bare key for the client id (`azp`). The same
 * precedence as `auth.actors`. Comment keys (`_…`) never match. A user
 * row lets one client serve many people, each limited to their own grant.
 * Group and role keys are not selected here — site grants consult them
 * through {@link resolveSiteGrantNames}.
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

  if (sub) {
    const typed = `${SUB_PREFIX}${sub}`;
    if (keys.has(typed)) return typed;
    // Bare fallback is only an untyped key. A table key that is itself
    // `client:<id>` must not match a user whose `sub` happens to equal
    // that string.
    if (keys.has(sub) && parseGrantKey(sub).kind === "bare") return sub;
  }
  return matchingClientGrantKey(table, identity);
}

/**
 * The matching `client:` (or bare client-id) key, independent of a `sub:`
 * match. Site grants consult this for deny/revoke even when a user row is
 * selected. Tenant / actor / policy lookups still use
 * {@link principalGrantKey} only.
 *
 * @param {object|null} table
 * @param {object|null} identity
 * @returns {string|null}
 */
function matchingClientGrantKey(table, identity) {
  if (!table || typeof table !== "object" || Array.isArray(table)) return null;
  const keys = new Set(liveGrantKeys(table));
  const clientId = typeof identity?.clientId === "string" && identity.clientId
    ? identity.clientId
    : "";
  if (!clientId) return null;
  const typed = `${CLIENT_PREFIX}${clientId}`;
  if (keys.has(typed)) return typed;
  if (keys.has(clientId) && parseGrantKey(clientId).kind === "bare") return clientId;
  return null;
}

/**
 * Parse a string list claim (`groups`, `roles`, space/comma delimited
 * string). Missing is empty, not malformed. Any other shape is malformed.
 *
 * @param {unknown} value
 * @returns {{names: string[], malformed: boolean, present: boolean}}
 */
function claimNameList(value) {
  if (value === undefined || value === null) {
    return { names: [], malformed: false, present: false };
  }
  if (typeof value === "string") {
    return {
      names: value.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean),
      malformed: false,
      present: true,
    };
  }
  if (Array.isArray(value)) {
    if (value.some((item) => typeof item !== "string")) {
      return { names: [], malformed: true, present: true };
    }
    return {
      names: value.map((item) => item.trim()).filter(Boolean),
      malformed: false,
      present: true,
    };
  }
  return { names: [], malformed: true, present: true };
}

function realmAccessRoles(claims) {
  if (!Object.hasOwn(claims, "realm_access")) {
    return { names: [], malformed: false, present: false };
  }
  const realmAccess = new Map(Object.entries(claims)).get("realm_access");
  if (!realmAccess || typeof realmAccess !== "object" || Array.isArray(realmAccess)) {
    return { names: [], malformed: true, present: true };
  }
  return claimNameList(new Map(Object.entries(realmAccess)).get("roles"));
}

/**
 * Group and role membership from verified token claims. Missing claims
 * are empty membership. A present claim that is not a string list is
 * malformed — callers fail closed.
 *
 * @param {object|null|undefined} claims
 * @returns {{groups: string[], roles: string[], malformed: boolean}}
 */
export function membershipFromClaims(claims) {
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) {
    return { groups: [], roles: [], malformed: false };
  }
  const groups = claimNameList(new Map(Object.entries(claims)).get("groups"));
  const topRoles = claimNameList(new Map(Object.entries(claims)).get("roles"));
  const realmRoles = realmAccessRoles(claims);
  if (groups.malformed || topRoles.malformed || realmRoles.malformed) {
    return { groups: [], roles: [], malformed: true };
  }
  return {
    groups: groups.names,
    roles: [...new Set([...topRoles.names, ...realmRoles.names])],
    malformed: false,
  };
}

function claimsNameMembership(claims) {
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) return false;
  return Object.hasOwn(claims, "groups")
    || Object.hasOwn(claims, "roles")
    || Object.hasOwn(claims, "realm_access");
}

function sameMembership(left, right) {
  const groupA = [...left.groups].sort();
  const groupB = [...right.groups].sort();
  const roleA = [...left.roles].sort();
  const roleB = [...right.roles].sort();
  return JSON.stringify(groupA) === JSON.stringify(groupB)
    && JSON.stringify(roleA) === JSON.stringify(roleB);
}

/**
 * Combine membership from a locally verified JWT with RFC 7662
 * introspection. Signed claims win when both sides agree. Introspection
 * fills groups/roles the JWT omitted. Disagreement or a malformed side
 * is fail-closed (`groups: 0` is a sentinel `buildIdentity` treats as
 * malformed).
 *
 * @param {object} primary JWT payload when verification succeeded.
 * @param {object|null} fallback Introspection body.
 * @returns {object}
 */
export function mergeMembershipClaims(primary, fallback) {
  const bag = primary && typeof primary === "object" && !Array.isArray(primary)
    ? primary
    : {};
  if (!fallback || typeof fallback !== "object" || Array.isArray(fallback)) {
    return bag;
  }
  const fromJwt = membershipFromClaims(bag);
  const fromIntro = membershipFromClaims(fallback);
  if (fromJwt.malformed || fromIntro.malformed) {
    return { ...bag, groups: 0 };
  }
  const jwtHas = claimsNameMembership(bag);
  const introHas = claimsNameMembership(fallback);
  if (jwtHas && introHas && !sameMembership(fromJwt, fromIntro)) {
    return { ...bag, groups: 0 };
  }
  if (jwtHas || !introHas) return bag;
  const merged = { ...bag };
  if (Object.hasOwn(fallback, "groups")) merged.groups = fallback.groups;
  if (Object.hasOwn(fallback, "roles")) merged.roles = fallback.roles;
  if (Object.hasOwn(fallback, "realm_access")) merged.realm_access = fallback.realm_access;
  return merged;
}

/**
 * Membership already frozen onto a request identity. A non-array
 * `groups` / `roles` field is malformed (callers cannot pass a spoofed
 * object through as membership).
 *
 * @param {object|null|undefined} identity
 * @returns {{groups: string[], roles: string[], malformed: boolean}}
 */
function membershipFromIdentity(identity) {
  if (!identity || typeof identity !== "object") {
    return { groups: [], roles: [], malformed: false };
  }
  if (identity.membershipMalformed === true) {
    return { groups: [], roles: [], malformed: true };
  }
  const groups = identity.groups;
  const roles = identity.roles;
  if (groups !== undefined && groups !== null && !Array.isArray(groups)) {
    return { groups: [], roles: [], malformed: true };
  }
  if (roles !== undefined && roles !== null && !Array.isArray(roles)) {
    return { groups: [], roles: [], malformed: true };
  }
  if (
    (Array.isArray(groups) && groups.some((item) => typeof item !== "string"))
    || (Array.isArray(roles) && roles.some((item) => typeof item !== "string"))
  ) {
    return { groups: [], roles: [], malformed: true };
  }
  return {
    groups: Array.isArray(groups) ? groups.filter(Boolean) : [],
    roles: Array.isArray(roles) ? roles.filter(Boolean) : [],
    malformed: false,
  };
}

/**
 * Keycloak group paths are often `/mcp-access`. Match the raw value and
 * a single leading-slash form so `group:mcp-access` and
 * `group:/mcp-access` both hit the same claim.
 *
 * @param {string} value
 * @returns {string[]}
 */
function membershipAliases(value) {
  if (typeof value !== "string") return [];
  const trimmed = value.trim();
  if (!trimmed) return [];
  const aliases = [trimmed];
  if (trimmed.startsWith("/") && trimmed.length > 1) aliases.push(trimmed.slice(1));
  return aliases;
}

function membershipMatches(claimValues, keyValue) {
  const want = new Set(membershipAliases(keyValue));
  if (!want.size) return false;
  for (const claim of claimValues) {
    if (membershipAliases(claim).some((alias) => want.has(alias))) return true;
  }
  return false;
}

function matchingMembershipKeys(table, membership) {
  const keys = [];
  for (const key of liveGrantKeys(table)) {
    const parsed = parseGrantKey(key);
    if (!parsed.value) continue;
    if (parsed.kind === "group" && membershipMatches(membership.groups, parsed.value)) {
      keys.push(key);
    }
    if (parsed.kind === "role" && membershipMatches(membership.roles, parsed.value)) {
      keys.push(key);
    }
  }
  return keys;
}

function parseNameList(value, { required }) {
  if (value === undefined) {
    return { names: [], malformed: required };
  }
  if (!Array.isArray(value)) return { names: [], malformed: true };
  if (value.some((item) => typeof item !== "string")) {
    return { names: [], malformed: true };
  }
  return {
    names: value.map((item) => item.trim()).filter((item) => item && !item.startsWith("_")),
    malformed: false,
  };
}

/**
 * Normalize one site-grant row. An array is an allow list (empty = deny
 * all). An object may name `allow`, `deny`, and `revoked`. `revoked`
 * must be a boolean: `true` denies every site, `false` is not a
 * revocation. Any other `revoked` value is malformed so a string such
 * as `"true"` cannot be dropped and leave group/role allows in force.
 * Any other shape is a denial, matching the older "non-list row denies"
 * rule, unless the object has unknown keys — those are malformed so a
 * typo cannot widen access.
 *
 * @param {unknown} value
 * @returns {{allow: string[], deny: string[], denyAll: boolean, malformed: boolean, allowOverride: boolean}}
 */
function parseSiteGrantRow(value) {
  if (Array.isArray(value)) {
    const listed = parseNameList(value, { required: true });
    if (listed.malformed) {
      return { allow: [], deny: [], denyAll: true, malformed: true, allowOverride: true };
    }
    return {
      allow: listed.names,
      deny: [],
      denyAll: listed.names.length === 0,
      malformed: false,
      allowOverride: true,
    };
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value).filter((key) => key && !key.startsWith("_"));
    if (keys.some((key) => !GRANT_ROW_OBJECT_KEYS.includes(key))) {
      return { allow: [], deny: [], denyAll: true, malformed: true, allowOverride: false };
    }
    const bag = new Map(Object.entries(value));
    if (bag.has("revoked") && typeof bag.get("revoked") !== "boolean") {
      return { allow: [], deny: [], denyAll: true, malformed: true, allowOverride: false };
    }
    if (bag.get("revoked") === true) {
      return { allow: [], deny: [], denyAll: true, malformed: false, allowOverride: false };
    }
    const allow = parseNameList(bag.get("allow"), { required: false });
    const deny = parseNameList(bag.get("deny"), { required: false });
    if (allow.malformed || deny.malformed) {
      return { allow: [], deny: [], denyAll: true, malformed: true, allowOverride: false };
    }
    const allowOverride = bag.has("allow");
    return {
      allow: allow.names,
      deny: deny.names,
      denyAll: allowOverride && allow.names.length === 0,
      malformed: false,
      allowOverride,
    };
  }
  return { allow: [], deny: [], denyAll: true, malformed: false, allowOverride: false };
}

/**
 * Preserve array rows and `{ allow, deny, revoked }` objects; anything
 * else becomes an empty list (a denial). A malformed row is frozen as
 * given so a later parse still sees the defect. Coercing `"true"` off
 * `revoked`, dropping a non-list `deny`, or `String()`-casting a
 * non-string allow entry would turn a denial into an empty object that
 * unions with group/role allows.
 *
 * @param {unknown} value
 * @returns {string[]|{allow?: string[], deny?: string[], revoked?: boolean}|object}
 */
export function freezeSiteGrantValue(value) {
  if (Array.isArray(value)) {
    if (value.some((item) => typeof item !== "string")) {
      return Object.freeze([...value]);
    }
    return value.map(String);
  }
  if (value && typeof value === "object") {
    if (parseSiteGrantRow(value).malformed) {
      const entries = [...new Map(Object.entries(value))].map(([key, item]) => [
        key,
        Array.isArray(item) ? Object.freeze([...item]) : item,
      ]);
      return Object.freeze(Object.fromEntries(entries));
    }
    const out = {};
    if (Array.isArray(value.allow)) out.allow = value.allow.map(String);
    if (Array.isArray(value.deny)) out.deny = value.deny.map(String);
    if (value.revoked === true) out.revoked = true;
    return Object.freeze(out);
  }
  return [];
}

/**
 * Refuse site-grant rows that are not a string list or `{ allow, deny,
 * revoked }`. `revoked` must be a boolean. `group:` / `role:` keys are
 * allowed only on site grants.
 *
 * @param {object|null} table
 * @param {string} tableName
 * @returns {void}
 * @throws {Error}
 */
export function assertSiteGrantRows(table, tableName) {
  if (!table || typeof table !== "object" || Array.isArray(table)) return;
  for (const key of liveGrantKeys(table)) {
    const raw = new Map(Object.entries(table)).get(key);
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const bag = new Map(Object.entries(raw));
      if (bag.has("revoked") && typeof bag.get("revoked") !== "boolean") {
        throw new Error(
          `${tableName} ${JSON.stringify(key)} revoked must be a boolean, `
          + `not ${JSON.stringify(bag.get("revoked"))}.`,
        );
      }
    }
    const row = parseSiteGrantRow(raw);
    if (row.malformed) {
      throw new Error(
        `${tableName} ${JSON.stringify(key)} is not a site list or `
        + "{ allow, deny, revoked }.",
      );
    }
  }
}

/**
 * Tenant / actor / policy tables still resolve one principal row. A
 * `group:` or `role:` key there would never match and must not look like
 * a site grant.
 *
 * @param {object|null} table
 * @param {string} tableName
 * @returns {void}
 * @throws {Error}
 */
export function assertNoMembershipGrantKeys(table, tableName) {
  const unexpected = liveGrantKeys(table).filter((key) => {
    const kind = parseGrantKey(key).kind;
    return kind === "group" || kind === "role";
  });
  if (!unexpected.length) return;
  const named = unexpected.map((value) => JSON.stringify(value)).join(", ");
  throw new Error(
    `${tableName} does not accept group: or role: keys (${named}). `
    + "Membership grants belong on auth.grants.",
  );
}

/**
 * Static findings for `auth.grants` (verify + config load). Empty when
 * the table is omitted or well-formed.
 *
 * @param {object|null|undefined} auth
 * @returns {string[]}
 */
export function siteGrantConfigFindings(auth) {
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) return [];
  const findings = [];
  const tables = new Map(Object.entries(auth));
  for (const name of ["grants", "tenantGrants", "actors", "policies"]) {
    const table = tables.get(name);
    if (!table || typeof table !== "object" || Array.isArray(table)) continue;
    const path = `auth.${name}`;
    try {
      assertGrantKeyKinds(table, path);
      if (name === "grants") assertSiteGrantRows(table, path);
      else assertNoMembershipGrantKeys(table, path);
    } catch (error) {
      findings.push(error instanceof Error ? error.message : String(error));
    }
  }
  return findings;
}

function principalRowIsSubOverride(table, identity, principalKey) {
  if (!principalKey) return false;
  const parsed = parseGrantKey(principalKey);
  if (parsed.kind === "sub") return true;
  const sub = typeof identity?.sub === "string" && identity.sub ? identity.sub : "";
  return parsed.kind === "bare" && sub !== "" && principalKey === sub;
}

/**
 * Site names this principal is entitled to from a grant table. Group and
 * role rows union. A matching `sub:` (or bare-sub) allow list replaces
 * group/role/client allows. Deny lists and empty/revoked/malformed rows
 * always win, including a matching `client:` (or bare-client) row even
 * when a `sub:` row is selected. Malformed membership or row shapes
 * entitle nothing.
 *
 * @param {object|null} table
 * @param {object|null} identity
 * @returns {string[]}
 */
export function resolveSiteGrantNames(table, identity) {
  if (!table || typeof table !== "object" || Array.isArray(table)) return [];
  const membership = membershipFromIdentity(identity);
  if (tableHasMembershipKeys(table) && membership.malformed) return [];

  const principalKey = principalGrantKey(table, identity);
  const clientKey = matchingClientGrantKey(table, identity);
  const membershipKeys = matchingMembershipKeys(table, membership);
  const keys = [...new Set([principalKey, ...membershipKeys].filter(Boolean))];
  if (!keys.length) return [];

  const rowFor = (key) => {
    const raw = new Map(Object.entries(table)).get(key);
    return { key, raw, parsed: parseSiteGrantRow(raw) };
  };
  const rows = keys.map(rowFor);
  const clientRow = clientKey && !keys.includes(clientKey) ? rowFor(clientKey) : null;
  const denyRows = clientRow ? [...rows, clientRow] : rows;
  if (denyRows.some((row) => row.parsed.malformed)) return [];
  if (denyRows.some((row) => row.parsed.denyAll)) return [];

  const denied = new Set();
  for (const row of denyRows) {
    for (const name of row.parsed.deny) denied.add(name);
  }

  const principalRow = principalKey
    ? rows.find((row) => row.key === principalKey)
    : null;
  const subOverride = principalRow
    && principalRowIsSubOverride(table, identity, principalKey)
    && principalRow.parsed.allowOverride;

  const allowed = [];
  if (subOverride) {
    allowed.push(...principalRow.parsed.allow);
  } else {
    for (const row of rows) allowed.push(...row.parsed.allow);
  }

  return [...new Set(allowed)].filter((name) => !denied.has(name));
}
