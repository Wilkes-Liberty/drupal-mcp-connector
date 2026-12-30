/**
 * Config loading, site resolution, and auth header generation.
 *
 * Security notes:
 *   - Credentials are loaded once, cached in memory, never logged.
 *   - validateBaseUrl() enforces HTTPS for non-localhost connections.
 *   - All exported functions are pure — no side effects beyond the cache.
 */

import { readFileSync }                  from "node:fs";
import { resolve }                       from "node:path";
import { validateBaseUrl }               from "./validate.js";
import { SecurityError, sourceGovernedPresetProblem } from "./security.js";
import { getAccessToken }                from "./oauth.js";
import {
  getExchangedToken,
  isTokenExchangeSite,
  validateTokenExchangeConfig,
} from "./token-exchange.js";
import { getPkceToken, validatePkceConfig } from "./pkce-login.js";
import {
  assertGrantKeyKinds,
  assertNoMembershipGrantKeys,
  assertSiteGrantRows,
  freezeSiteGrantValue,
  liveGrantKeys,
  normalizeGrantIdList,
  warnUntypedGrantKeys,
} from "./grant-row.js";
import { brandIcon, DEFAULT_RESOURCE_NAME, resourceDisplayName } from "./presentation.js";

/** Runtime refusal when browser sign-in shares a site with another auth mode. */
export const MIXED_AUTH_MODE_ERROR =
  "Invalid browser sign-in configuration: choose one authentication mode per site.";

/**
 * Browser sign-in cannot share a site with OAuth client credentials, an API
 * token, or basic auth. Runtime load/auth and static verify share this so a
 * mixed-mode config cannot pass one path and be refused by the other.
 *
 * @param {object} site Site config.
 * @returns {void}
 * @throws {Error} when `pkce` is combined with another authentication mode.
 */
export function assertSingleAuthMode(site) {
  if (!site?.pkce) return;
  if ([site.oauth, site.apiToken, site.apiTokenEnv, site.username, site.password].some(Boolean)) {
    throw new Error(MIXED_AUTH_MODE_ERROR);
  }
}

function validateSitePkce(site) {
  if (!site.pkce) return;
  validatePkceConfig(site.pkce);
  assertSingleAuthMode(site);
}

// eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed path relative to this module (the package's own package.json), not user input
const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));

/** npm / protocol machine name. Public identifier — not the display name. */
export const CLIENT_NAME = "drupal-mcp-connector";

/** Human-readable product name for docs and the default MCP `serverInfo.title`. */
export const CLIENT_TITLE = DEFAULT_RESOURCE_NAME;

export { resourceDisplayName };

/** Connector version, sourced from package.json so it never drifts out of sync. */
export const CLIENT_VERSION = pkg.version;

/**
 * MCP Implementation advertised in the handshake.
 * `name` is the protocol identifier; `title` is the display name
 * (`MCP_RESOURCE_NAME`, or {@link CLIENT_TITLE}). `icons` is the Drupal drop.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{name: string, title: string, version: string, icons: Array<{src: string, mimeType: string, sizes: string[]}>}}
 */
export function serverInfo(env = process.env) {
  return {
    name: CLIENT_NAME,
    title: resourceDisplayName(env),
    version: CLIENT_VERSION,
    icons: [brandIcon()],
  };
}

/** Handshake identity for this process. Read once at startup. */
export const SERVER_INFO = serverInfo();

/**
 * Identity headers sent on every outbound Drupal request. Lets governance layers
 * label/identify connector traffic. ON by default; set MCP_CLIENT_ID to override
 * the value, or to "" to disable entirely.
 * @returns {Object<string,string>} Header map (empty when the identity is disabled).
 */
export function clientHeaders() {
  const id = process.env.MCP_CLIENT_ID ?? `${CLIENT_NAME}/${CLIENT_VERSION}`;
  if (!id) return {};
  return { "X-MCP-Client": id, "User-Agent": id };
}

/**
 * If a site declares apiTokenEnv and has no explicit apiToken, source the token
 * from that environment variable (keeps secrets out of the config file).
 * @param {object} site Raw site config.
 * @param {NodeJS.ProcessEnv} [env] Credential environment.
 * @returns {object} The site, possibly with apiToken populated from the env var.
 */
export function resolveApiToken(site, env = process.env) {
  if (site.apiToken || !site.apiTokenEnv) return site;
  const fromEnv = new Map(Object.entries(env)).get(site.apiTokenEnv) || "";
  return { ...site, apiToken: fromEnv };
}

/**
 * If a site declares an oauth block, source the client secret from the named
 * env var when no explicit clientSecret is set, and apply defaults for tokenUrl
 * and grant. Keeps the secret out of the config file.
 * @param {object} site Raw site config.
 * @param {NodeJS.ProcessEnv} [env] Credential environment.
 * @returns {object} The site with a normalized oauth block (unchanged if no oauth).
 */
export function resolveOauth(site, env = process.env) {
  if (!site.oauth) return site;
  const oauth = { ...site.oauth };
  if (!oauth.clientSecret && oauth.clientSecretEnv) {
    oauth.clientSecret = new Map(Object.entries(env)).get(oauth.clientSecretEnv) || "";
  }
  oauth.tokenUrl = oauth.tokenUrl || "/oauth/token";
  oauth.grant = oauth.grant || "client_credentials";
  return { ...site, oauth };
}

/**
 * Whether a site has a usable OAuth2 client-credentials block (clientId plus a
 * resolved clientSecret). Used to satisfy the strong-auth requirement.
 * @param {object} site Resolved site config.
 * @returns {boolean}
 */
function hasValidOauth(site) {
  return Boolean(site.oauth?.clientId && site.oauth?.clientSecret);
}

/**
 * Opt-in strong-auth enforcement. When site.requireSecureAuth is true, the site
 * must use HTTPS and either a Bearer apiToken or a valid OAuth2 client-credentials
 * block — anonymous and basic auth are rejected.
 * @param {object} site Resolved site config.
 * @returns {void}
 * @throws {SecurityError} if the site is not HTTPS, or lacks a Bearer/OAuth credential.
 */
export function assertSecureAuth(site) {
  validateSitePkce(site);
  if (!site.requireSecureAuth) return;
  if (!String(site.baseUrl || "").startsWith("https://")) {
    throw new SecurityError(`Site "${site._name}": requireSecureAuth is set but baseUrl is not HTTPS.`);
  }
  if (!site.apiToken && !hasValidOauth(site) && !site.pkce) {
    const siteName = site._name ?? "";
    if (site.oauth?.clientSecretEnv && !site.oauth.clientSecret) {
      throw new SecurityError(
        `Site "${siteName}": requireSecureAuth is set but oauth.clientSecretEnv ` +
        `"${site.oauth.clientSecretEnv}" is not set in the environment.`
      );
    }
    if (site.apiTokenEnv && !site.apiToken) {
      throw new SecurityError(
        `Site "${siteName}": requireSecureAuth is set but apiTokenEnv ` +
        `"${site.apiTokenEnv}" is not set in the environment.`
      );
    }
    if (site.oauth && !site.oauth.clientId) {
      throw new SecurityError(
        `Site "${siteName}": requireSecureAuth is set but the oauth block has no clientId.`
      );
    }
    throw new SecurityError(
      `Site "${siteName}": requireSecureAuth is set but no Bearer apiToken or OAuth2 client ` +
      "credentials are configured (anonymous and basic auth are not permitted). " +
      "Provide apiToken/apiTokenEnv or an oauth block."
    );
  }
}

/** In-memory cache of the parsed config; populated once by loadConfig(). */
let _config = null;

// ---------------------------------------------------------------------------
// Load + validate config
// ---------------------------------------------------------------------------

/**
 * Single-site config built from environment variables, for running the
 * connector or relay agent where mounting a config file is awkward
 * (containers, hosted dev platforms, CI). `DRUPAL_SITE_NAME` names the site
 * (default `default`); a relay edge binds agents by site name, so each
 * agent behind one edge needs its own. With `DRUPAL_OAUTH_CLIENT_ID` the site
 * uses OAuth client credentials, the secret read from
 * `DRUPAL_OAUTH_CLIENT_SECRET` at token time.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {object}
 */
export function configFromEnvironment(env) {
  const name = (env.DRUPAL_SITE_NAME || "").trim() || "default";
  const site = {
    baseUrl:         env.DRUPAL_BASE_URL      || "",
    apiToken:        env.DRUPAL_API_TOKEN     || "",
    username:        env.DRUPAL_USERNAME       || "",
    password:        env.DRUPAL_PASSWORD       || "",
    graphqlEndpoint: env.DRUPAL_GRAPHQL_ENDPOINT || "/graphql",
  };
  const clientId = (env.DRUPAL_OAUTH_CLIENT_ID || "").trim();
  if (clientId) {
    const scopes = (env.DRUPAL_OAUTH_SCOPES || "mcp_read")
      .split(/[\s,]+/)
      .map((scope) => scope.trim())
      .filter(Boolean);
    site.oauth = {
      tokenUrl: (env.DRUPAL_OAUTH_TOKEN_URL || "").trim() || "/oauth/token",
      clientId,
      clientSecretEnv: "DRUPAL_OAUTH_CLIENT_SECRET",
      scopes,
      grant: "client_credentials",
    };
  }
  return { defaultSite: name, sites: { [name]: site } };
}

/**
 * Load and validate the connector config, caching the result for the process
 * lifetime. Reads `MCP_CONFIG_FILE` when set (and fails if it cannot), else
 * config/config.json when present; otherwise falls back to a single-site
 * config built from environment variables (`configFromEnvironment`).
 * @returns {object} The parsed, validated config object.
 * @throws {Error|SecurityError} if validation fails (see validateConfig).
 */
export function loadConfig() {
  if (_config) return _config;

  // An explicit MCP_CONFIG_FILE must load; it never falls back to env vars.
  // Otherwise config/config.json takes priority and env vars are the
  // single-site fallback.
  let config;
  const explicitPath = process.env.MCP_CONFIG_FILE;
  if (explicitPath) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- MCP_CONFIG_FILE is operator-set process environment, not request input
    config = JSON.parse(readFileSync(resolve(process.cwd(), explicitPath), "utf8"));
  } else {
    try {
      const configPath = resolve(process.cwd(), "config", "config.json");
      config = JSON.parse(readFileSync(configPath, "utf8"));
    } catch {
      config = configFromEnvironment(process.env);
    }
  }

  // Keep the config only once it is valid, so every later call fails too.
  validateConfig(config);
  _config = config;
  return _config;
}

/**
 * Validate a config object in place, normalizing each site's baseUrl and warning
 * on weak/ambiguous credential setups.
 * @param {object} cfg Parsed config.
 * @returns {void}
 * @throws {Error} if `sites` is missing/malformed or a site lacks baseUrl.
 * @throws {SecurityError} if a non-localhost baseUrl is not HTTPS (via validateBaseUrl),
 *   or a site uses the `source-governed` preset without `requireGovernance: true`.
 */
function validateConfig(cfg) {
  if (!cfg.sites || typeof cfg.sites !== "object") {
    throw new Error("Config error: 'sites' must be an object.");
  }

  for (const [name, site] of Object.entries(cfg.sites)) {
    if (!site.baseUrl) {
      throw new Error(`Config error: site "${name}" is missing "baseUrl".`);
    }

    // Enforce HTTPS for non-localhost — throws SecurityError for plain HTTP
    site.baseUrl = validateBaseUrl(site.baseUrl, name);

    const presetProblem = sourceGovernedPresetProblem(site);
    if (presetProblem) throw new SecurityError(`Config error: site "${name}": ${presetProblem}`);

    validateSitePkce(site);
    validateTokenExchangeConfig(site, name);
    if (!site.apiToken && !(site.username && site.password) && !site.oauth && !site.pkce) {
      console.warn(
        `[drupal-mcp-connector] Warning: site "${name}" has no apiToken, username/password, or oauth block. ` +
        "Unauthenticated requests will be limited to public content."
      );
    }

    if (site.apiToken && site.username) {
      console.warn(
        `[drupal-mcp-connector] Warning: site "${name}" has both apiToken and username set. ` +
        "apiToken takes priority. Remove the unused credential."
      );
    }
  }

  validateAuthGrantKeyKinds(cfg.auth);
}

const GRANT_KIND_TABLES = Object.freeze(["grants", "tenantGrants", "actors", "policies"]);

/**
 * Typed `sub:` / `client:` keys cannot share a table with a bare key of
 * the same value. Untyped keys still work and log one warning per table.
 *
 * @param {object|null|undefined} auth
 * @returns {void}
 * @throws {Error} when a table mixes a typed key with a bare key of the same value.
 */
function validateAuthGrantKeyKinds(auth) {
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) return;
  const tables = new Map(Object.entries(auth));
  for (const name of GRANT_KIND_TABLES) {
    const table = tables.get(name);
    if (!table || typeof table !== "object" || Array.isArray(table)) continue;
    const path = `auth.${name}`;
    try {
      assertGrantKeyKinds(table, path);
      if (name === "grants") assertSiteGrantRows(table, path);
      else assertNoMembershipGrantKeys(table, path);
    } catch (error) {
      throw new Error(`Config error: ${error instanceof Error ? error.message : String(error)}`);
    }
    warnUntypedGrantKeys(table, path);
  }
}

// ---------------------------------------------------------------------------
// Site resolution
// ---------------------------------------------------------------------------

/**
 * Resolve a named site config, falling back to the default.
 * @param {string|undefined} siteName
 * @param {NodeJS.ProcessEnv} [env] Credential environment.
 * @returns {object} Site config with _name injected.
 * @throws if the site name is unknown.
 */
export function getSiteConfig(siteName, env = process.env) {
  const cfg  = loadConfig();
  const name = siteName || cfg.defaultSite;
  const site = new Map(Object.entries(cfg.sites)).get(name);

  if (!site) {
    const available = Object.keys(cfg.sites).join(", ");
    throw new Error(`Unknown site: "${name}". Configured sites: ${available}`);
  }

  const resolved = resolveOauth(resolveApiToken({ ...site, _name: name }, env), env);
  assertSecureAuth(resolved);
  return resolved;
}

/**
 * List the configured site names.
 * @returns {string[]}
 */
export function listSiteNames() {
  return Object.keys(loadConfig().sites);
}

/**
 * Configured default site name (used only as a hint after entitlement).
 * @returns {string}
 */
export function getDefaultSiteName() {
  return loadConfig().defaultSite;
}

/**
 * Server-resolved inbound site grants keyed by `sub:<value>`,
 * `client:<value>`, `group:<value>`, `role:<value>`, or a bare OAuth
 * `sub` / client id.
 * A missing or empty map means "no grant table": JWT principals then use a
 * `sites` claim if present, otherwise no sites (DEV-848). A present map is
 * fail-closed: unknown clients receive no sites. Local operators are unchanged.
 * @returns {object|null}
 */
export function getInboundGrants() {
  const grants = loadConfig().auth?.grants;
  if (!grants || typeof grants !== "object" || Array.isArray(grants)) return null;
  const table = new Map(Object.entries(grants));
  const entries = liveGrantKeys(grants)
    // A row that is not a list (or { allow, deny, revoked }) denies, so a
    // typo cannot fall back to a broader client row for the same token.
    .map((key) => [key, freezeSiteGrantValue(table.get(key))]);
  return entries.length ? Object.fromEntries(entries) : null;
}

/**
 * Server-resolved inbound tenant grants keyed by `sub:<value>`,
 * `client:<value>`, or a bare OAuth `sub` / client id.
 * When present, the edge routes by tenant agent id, never by caller input.
 * A missing or empty map means tenant is derived from site grants (compat).
 * @returns {object|null}
 */
export function getInboundTenantGrants() {
  const grants = loadConfig().auth?.tenantGrants;
  if (!grants || typeof grants !== "object" || Array.isArray(grants)) return null;
  const table = new Map(Object.entries(grants));
  const entries = liveGrantKeys(grants)
    .map((key) => [key, normalizeGrantIdList(table.get(key))]);
  return entries.length ? Object.fromEntries(entries) : null;
}

/**
 * Server-resolved inbound actor map keyed by `sub:<value>`, `client:<value>`,
 * or a bare OAuth `sub` / client id.
 * When present, write-like tools require a mapped Drupal user UUID.
 * @returns {object|null}
 */
export function getInboundActors() {
  const actors = loadConfig().auth?.actors;
  if (!actors || typeof actors !== "object" || Array.isArray(actors)) return null;
  const entries = Object.entries(actors)
    .map(([key, value]) => [key.trim(), value])
    .filter(([key]) => key && !key.startsWith("_"));
  return entries.length ? Object.fromEntries(entries) : null;
}

/**
 * Server-resolved inbound policy map keyed by `sub:<value>`, `client:<value>`,
 * or a bare OAuth `sub` / client id.
 * When present, non-diagnostic tools/call require a mapped SHA-256 digest.
 * @returns {object|null}
 */
export function getInboundPolicies() {
  const policies = loadConfig().auth?.policies;
  if (!policies || typeof policies !== "object" || Array.isArray(policies)) return null;
  const entries = Object.entries(policies)
    .map(([key, value]) => [key.trim(), value])
    .filter(([key]) => key && !key.startsWith("_"));
  return entries.length ? Object.fromEntries(entries) : null;
}

/**
 * W&L-operated dual-control promotion ledger keyed by SHA-256 digest.
 * When present, the edge fans eligible sealed documents to the tenant agent.
 * @returns {object|null}
 */
export function getInboundPromotions() {
  const promotions = loadConfig().auth?.promotions;
  if (!promotions || typeof promotions !== "object" || Array.isArray(promotions)) {
    return null;
  }
  const entries = Object.entries(promotions)
    .map(([key, value]) => [key.trim(), value])
    .filter(([key]) => key && !key.startsWith("_"));
  return entries.length ? Object.fromEntries(entries) : null;
}

/**
 * Tenant / principal quota table plus abuse lock (`auth.quotas`).
 * When present, the relay edge fails closed: a tenant or principal without
 * a row is refused, exhausted windows and locked principals are refused,
 * and a table the edge cannot read refuses startup. Validation lives in
 * usage.js (`normalizeQuotas`).
 * @returns {object|null|unknown} Null when omitted or comment-only; the
 *   comment-stripped table when it is an object; otherwise the configured
 *   value unchanged (a string, array, number, ...) so `startEdge()` refuses
 *   to start on it instead of running unmetered.
 */
export function getInboundQuotas() {
  const quotas = loadConfig().auth?.quotas;
  if (quotas === undefined || quotas === null) return null;
  // A present value that is not an object is passed through unchanged so
  // the edge refuses to start on it (usage.js normalizeQuotas names it);
  // returning null here would silently run without quotas.
  if (typeof quotas !== "object" || Array.isArray(quotas)) return quotas;
  const entries = Object.entries(quotas)
    .map(([key, value]) => [key.trim(), value])
    .filter(([key]) => key && !key.startsWith("_"));
  return entries.length ? Object.fromEntries(entries) : null;
}

/**
 * Independent evidence notary pin (`auth.evidenceAnchor`).
 * When present, the relay edge fails closed: a table it cannot pin refuses
 * startup. Validation lives in evidence.js (`normalizeEvidenceAnchor`).
 * @returns {object|null|unknown} Null when omitted or comment-only; the
 *   comment-stripped table when it is an object; otherwise the configured
 *   value unchanged so `startEdge()` refuses to start on it instead of
 *   running without an independent anchor.
 */
export function getInboundEvidenceAnchor() {
  const raw = loadConfig().auth?.evidenceAnchor;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return raw;
  const entries = Object.entries(raw)
    .map(([key, value]) => [key.trim(), value])
    .filter(([key]) => key && !key.startsWith("_"));
  return entries.length ? Object.fromEntries(entries) : null;
}

/**
 * Tool names that require a one-use edge approval before fan-down
 * (`auth.approvalRequiredTools`). When present, the relay edge fails
 * closed: a table it cannot read refuses startup. Validation lives in
 * edge.js (`normalizeApprovalRequiredTools`).
 * @returns {string[]|null|unknown}
 */
export function getInboundApprovalRequiredTools() {
  const raw = loadConfig().auth?.approvalRequiredTools;
  if (raw === undefined || raw === null) return null;
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "object") {
    const entries = Object.entries(raw)
      .map(([key, value]) => [key.trim(), value])
      .filter(([key]) => key && !key.startsWith("_"));
    return entries.length ? raw : null;
  }
  return raw;
}

// ---------------------------------------------------------------------------
// Auth headers — never logged, never exposed in tool responses
// ---------------------------------------------------------------------------

/**
 * Build the Authorization header for a site.
 * Bearer token takes priority over Basic auth.
 * @param {object} site
 * @returns {object} Headers object
 */
export function authHeaders(site) {
  validateSitePkce(site);
  if (site.pkce) return { Authorization: `Bearer ${getPkceToken(site)}` };
  if (site.apiToken) {
    return { Authorization: `Bearer ${site.apiToken}` };
  }
  if (site.username && site.password) {
    const creds = Buffer.from(`${site.username}:${site.password}`).toString("base64");
    return { Authorization: `Basic ${creds}` };
  }
  return {};
}

/** Refusal for a Drupal surface the token-exchange grant does not cover. */
export const TOKEN_EXCHANGE_SURFACE_REFUSAL =
  "This site acts as the signed-in caller (token exchange), which covers JSON:API and the " +
  "governance readiness and context endpoints only. GraphQL and Drupal-side MCP tools are not available on it.";

/**
 * Async variant of authHeaders. For OAuth2 sites it resolves a Bearer token
 * from the token manager (acquiring/refreshing as needed); for all other sites
 * it falls back to the synchronous static-credential path.
 *
 * A token-exchange site resolves a token for the signed-in caller. Pass
 * `write: true` for a mutating request so it gets a fresh, write-scoped
 * exchange. Only the JSON:API surface (and the Sentinel readiness and context
 * GETs, which use the default) is covered; any other `surface` is refused
 * rather than sent with a shared credential.
 *
 * @param {object} site
 * @param {{write?: boolean, surface?: "jsonapi"|"graphql"|"mcp"}} [options]
 * @returns {Promise<object>} Headers object
 */
export async function authHeadersAsync(site, options = {}) {
  validateSitePkce(site);
  if (site.pkce) return authHeaders(site);
  if (isTokenExchangeSite(site)) {
    const surface = options.surface ?? "jsonapi";
    if (surface !== "jsonapi") throw new SecurityError(TOKEN_EXCHANGE_SURFACE_REFUSAL);
    return { Authorization: `Bearer ${await getExchangedToken(site, { write: options.write === true })}` };
  }
  if (site.oauth) {
    return { Authorization: `Bearer ${await getAccessToken(site)}` };
  }
  return authHeaders(site);
}

// ---------------------------------------------------------------------------
// TLS config (for HTTP transport mode)
// ---------------------------------------------------------------------------

/** Default HTTPS listen port for the HTTP transport when none is configured. */
const DEFAULT_TLS_PORT = 3443;

/**
 * Returns TLS cert + key paths and listen port from config or environment
 * variables. Used by the HTTP transport to set up HTTPS.
 * @returns {{certPath: string|null, keyPath: string|null, port: number}}
 */
export function getTlsConfig() {
  const cfg = loadConfig();
  return {
    certPath: cfg.tls?.certPath || process.env.TLS_CERT_PATH || null,
    keyPath:  cfg.tls?.keyPath  || process.env.TLS_KEY_PATH  || null,
    port:     Number(cfg.tls?.port || process.env.MCP_PORT || DEFAULT_TLS_PORT),
  };
}
