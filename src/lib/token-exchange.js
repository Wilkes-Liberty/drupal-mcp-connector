/**
 * RFC 8693 token exchange site grant.
 *
 * A site with `oauth.grant: "token-exchange"` reaches Drupal as the signed-in
 * caller instead of as a shared service account. For each Drupal request the
 * connector exchanges the caller's verified inbound access token, at the
 * authorization server, for a token whose audience is the Drupal site.
 *
 * Security notes:
 *   - Fail closed. No inbound caller token (stdio, local operator), a failed
 *     exchange, or a mutating request without a write scope is refused. A
 *     token-exchange site never falls back to client_credentials or any other
 *     shared credential.
 *   - Requested scopes are the inbound token's scopes, intersected with the
 *     site ceiling (`oauth.scopes`). The authorization server may not narrow
 *     to the subject token's scopes on its own, so the connector does it.
 *   - Write-class scopes are requested only for a mutating request, and a
 *     mutating request always gets a fresh exchange, so the resource server
 *     can treat every write token as single-use.
 *   - Read tokens are cached per (site, inbound token, scope) until the
 *     exchanged token or the inbound token expires, whichever is first.
 *   - The client secret, the inbound token and the exchanged token are never
 *     logged or included in thrown errors.
 */

import { createHash } from "node:crypto";
import fetch from "node-fetch";
import { catalogAwareTimeout, catalogShutdownSignal } from "./catalog-signal.js";
import { keepAliveAgentFor } from "./http-agents.js";
import { OAuthError, registerTokenCacheClearer } from "./oauth.js";
import { currentAuthSession } from "./request-context.js";
import { SecurityError } from "./security.js";

/** RFC 8693 grant type URN. */
export const TOKEN_EXCHANGE_GRANT_URN = "urn:ietf:params:oauth:grant-type:token-exchange";

/** Short config spelling accepted for `oauth.grant`. */
export const TOKEN_EXCHANGE_GRANT = "token-exchange";

/** RFC 8693 access-token token type URN. */
const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

/** Scopes that authorize a change. Requested only for a mutating request. */
export const WRITE_CLASS_SCOPES = Object.freeze(["mcp_write", "mcp_config"]);

/** Caller-facing refusal when there is no signed-in caller to act as. */
export const NO_CALLER_REFUSAL =
  "This site acts as the signed-in caller (token exchange); a verified caller token is required. " +
  "No shared credential is used.";

/** Caller-facing refusal for a mutating request without a write scope. */
export const NO_WRITE_SCOPE_REFUSAL =
  "This change needs the mcp_write scope on the signed-in caller's token.";

/** Re-exchange this many ms before the earlier expiry, to absorb clock skew. */
const EXPIRY_SKEW_MS = 30_000;

/** Read-token lifetime assumed when the response carries no expires_in. */
const DEFAULT_LIFETIME_MS = 60_000;

/** Token-endpoint abort timeout. Matches the client_credentials manager. */
const EXCHANGE_TIMEOUT_MS = 30_000;

/** Upper bound on cached read tokens, across all sites and callers. */
const MAX_CACHE_ENTRIES = 512;

/**
 * Read-token cache. Key: site name, inbound token digest and scope string.
 * Value: a resolved `{ token, expiresAt }` or an in-flight Promise of one.
 */
const cache = new Map();

/**
 * Whether the site uses the token-exchange grant.
 * @param {object} site Site config.
 * @returns {boolean}
 */
export function isTokenExchangeSite(site) {
  const grant = site?.oauth?.grant;
  return grant === TOKEN_EXCHANGE_GRANT || grant === TOKEN_EXCHANGE_GRANT_URN;
}

/**
 * Structural validation of a token-exchange oauth block. The client secret is
 * checked later, by the strong-auth requirement, because it comes from the
 * environment.
 *
 * @param {object} site Site config with `_name` or a name passed in.
 * @param {string} [name] Site name for messages.
 * @returns {void}
 * @throws {SecurityError} when the block cannot be used safely.
 */
export function validateTokenExchangeConfig(site, name = site?._name ?? "") {
  if (!isTokenExchangeSite(site)) return;
  const oauth = site.oauth;
  const tokenUrl = String(oauth.tokenUrl ?? "").trim();
  let parsed = null;
  try {
    parsed = new URL(tokenUrl);
  } catch {
    parsed = null;
  }
  const loopback = parsed && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (!parsed || (parsed.protocol !== "https:" && !(loopback && parsed.protocol === "http:"))) {
    throw new SecurityError(
      `Site "${name}": a token-exchange oauth block needs an absolute HTTPS tokenUrl at the authorization server.`
    );
  }
  if (typeof oauth.audience !== "string" || oauth.audience.trim() === "") {
    throw new SecurityError(`Site "${name}": a token-exchange oauth block needs an audience.`);
  }
  if (typeof oauth.clientId !== "string" || oauth.clientId.trim() === "") {
    throw new SecurityError(`Site "${name}": a token-exchange oauth block needs a clientId.`);
  }
  if (oauth.audienceScope !== undefined
    && (typeof oauth.audienceScope !== "string" || !/^[A-Za-z0-9._:-]+$/.test(oauth.audienceScope.trim()))) {
    throw new SecurityError(`Site "${name}": oauth.audienceScope must be a single scope name.`);
  }
  if (!Array.isArray(oauth.scopes) || oauth.scopes.length === 0) {
    throw new SecurityError(`Site "${name}": a token-exchange oauth block needs a scopes ceiling.`);
  }
  const apis = Array.isArray(site.api) ? site.api : [site.api ?? "jsonapi"];
  if (!apis.includes("jsonapi") || apis.some((api) => api !== "jsonapi" && api !== "auto")) {
    throw new SecurityError(`Site "${name}": a token-exchange site covers JSON:API only; set "api": "jsonapi".`);
  }
  if (site.serverTools) {
    throw new SecurityError(`Site "${name}": Drupal-side MCP tools (serverTools) are not available on a token-exchange site.`);
  }
  if (site.apiToken || site.apiTokenEnv || site.username || site.password || site.pkce) {
    throw new SecurityError(
      `Site "${name}": a token-exchange site cannot also carry an API token, basic auth or browser sign-in.`
    );
  }
}

/**
 * Scopes to request for this call: inbound ∩ ceiling, without write-class
 * scopes, plus mcp_write when the request mutates.
 *
 * @param {string[]} ceiling Site `oauth.scopes`.
 * @param {readonly string[]} inbound Inbound token scopes.
 * @param {boolean} write Whether the request mutates.
 * @returns {string[]}
 * @throws {SecurityError} for a mutating request without `mcp_write`.
 */
export function exchangeScopes(ceiling, inbound, write) {
  const held = new Set((inbound ?? []).map(String));
  // A content write needs mcp_write only. mcp_config is never requested:
  // config is not written through this grant.
  const scopes = [...new Set((ceiling ?? []).map(String))]
    .filter((scope) => held.has(scope))
    .filter((scope) => (write && scope === "mcp_write") || !WRITE_CLASS_SCOPES.includes(scope));
  if (write && !scopes.includes("mcp_write")) {
    throw new SecurityError(NO_WRITE_SCOPE_REFUSAL);
  }
  if (scopes.length === 0) {
    throw new SecurityError(
      "The signed-in caller's token holds none of the scopes this site accepts."
    );
  }
  return scopes;
}

/**
 * The verified inbound caller for this request, or a refusal.
 * @returns {{bearer: string, identity: object}}
 * @throws {SecurityError} when there is no network caller token.
 */
function inboundCaller() {
  const session = currentAuthSession();
  const identity = session?.identity ?? null;
  const bearer = typeof session?.bearer === "string" ? session.bearer.trim() : "";
  // Stdio (null) and the loopback local operator are not signed-in callers.
  if (!bearer || identity === null || identity.localOperator === true) {
    throw new SecurityError(NO_CALLER_REFUSAL);
  }
  return { bearer, identity };
}

/**
 * One exchange at the authorization server.
 * @param {object} site Resolved site with a token-exchange oauth block.
 * @param {string} subjectToken Inbound access token.
 * @param {string[]} scopes Scopes to request.
 * @returns {Promise<{token: string, expiresAt: number}>}
 * @throws {OAuthError} on a non-2xx response, a missing token, or a timeout.
 */
async function requestExchange(site, subjectToken, scopes) {
  const { oauth } = site;
  const url = String(oauth.tokenUrl).trim();
  if (typeof oauth.clientSecret !== "string" || oauth.clientSecret === "") {
    throw new OAuthError(`Token exchange for ${site._name} has no client secret configured.`);
  }
  // An authorization server may add the audience through a client scope the
  // requester must ask for (Keycloak's optional audience scope). It names an
  // audience, not a permission, so it is not intersected with the caller.
  const audienceScope = typeof oauth.audienceScope === "string" ? oauth.audienceScope.trim() : "";
  const body = new URLSearchParams({
    grant_type: TOKEN_EXCHANGE_GRANT_URN,
    subject_token: subjectToken,
    subject_token_type: ACCESS_TOKEN_TYPE,
    requested_token_type: ACCESS_TOKEN_TYPE,
    audience: oauth.audience.trim(),
    scope: (audienceScope ? [audienceScope, ...scopes] : scopes).join(" "),
    client_id: oauth.clientId,
    client_secret: oauth.clientSecret,
  });

  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: body.toString(),
      agent: keepAliveAgentFor(url),
      signal: catalogAwareTimeout(EXCHANGE_TIMEOUT_MS),
    });
  } catch (err) {
    if (err?.name === "AbortError" || err?.name === "TimeoutError") {
      if (catalogShutdownSignal().aborted) throw err;
      throw new OAuthError(
        `Token exchange for ${site._name} timed out after ${EXCHANGE_TIMEOUT_MS / 1000}s.`
      );
    }
    throw new OAuthError(`Token exchange for ${site._name} could not reach the authorization server.`);
  }

  if (!res.ok) {
    throw new OAuthError(`Token exchange for ${site._name} failed with status ${res.status}.`, res.status);
  }
  let data;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!data || typeof data.access_token !== "string" || data.access_token === "") {
    throw new OAuthError(`Token exchange response for ${site._name} is missing access_token.`, res.status);
  }
  if (data.issued_token_type !== undefined && data.issued_token_type !== ACCESS_TOKEN_TYPE) {
    throw new OAuthError(`Token exchange for ${site._name} returned an unexpected token type.`, res.status);
  }
  if (typeof data.scope === "string") {
    const requested = new Set(scopes);
    const granted = data.scope.split(/\s+/).filter(Boolean);
    const writeRequested = scopes.some((scope) => WRITE_CLASS_SCOPES.includes(scope));
    const extra = granted.filter((scope) => WRITE_CLASS_SCOPES.includes(scope) && (!writeRequested || !requested.has(scope)));
    if (extra.length > 0) {
      // A write scope the connector did not ask for (for example a default
      // client scope on the requester) would make a cached read token a
      // write token. Refuse instead.
      throw new OAuthError(`Token exchange for ${site._name} returned unrequested write scopes.`, res.status);
    }
  }
  const expiresIn = Number(data.expires_in);
  const lifetimeMs = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : DEFAULT_LIFETIME_MS;
  return { token: data.access_token, expiresAt: Date.now() + lifetimeMs };
}

/**
 * Cache key for a read token. The inbound token is stored only as a digest.
 * @param {object} site
 * @param {string} bearer
 * @param {string[]} scopes
 * @returns {string}
 */
function cacheKey(site, bearer, scopes) {
  const digest = createHash("sha256").update(bearer).digest("hex");
  return `${site._name}\u0000${digest}\u0000${scopes.join(" ")}`;
}

/** Drop expired read tokens and keep the cache bounded. */
function pruneCache() {
  const now = Date.now();
  for (const [key, value] of cache) {
    if (!(value instanceof Promise) && now >= value.expiresAt - EXPIRY_SKEW_MS) cache.delete(key);
  }
  while (cache.size > MAX_CACHE_ENTRIES) {
    cache.delete(cache.keys().next().value);
  }
}

/**
 * Return a Drupal access token for the signed-in caller.
 *
 * @param {object} site Resolved site with a token-exchange oauth block.
 * @param {{write?: boolean}} [options] `write` for a mutating request.
 * @returns {Promise<string>}
 * @throws {SecurityError} with no caller or no write scope.
 * @throws {OAuthError} when the exchange fails.
 */
export async function getExchangedToken(site, { write = false } = {}) {
  const { bearer, identity } = inboundCaller();
  const scopes = exchangeScopes(site.oauth.scopes, identity?.scopes ?? [], write);
  const inboundExpiresAt = typeof identity?.exp === "number" ? identity.exp * 1000 : Infinity;

  if (write) {
    const entry = await requestExchange(site, bearer, scopes);
    return entry.token;
  }

  const key = cacheKey(site, bearer, scopes);
  const cached = cache.get(key);
  if (cached) {
    const resolved = await Promise.resolve(cached).catch(() => null);
    if (resolved && Date.now() < resolved.expiresAt - EXPIRY_SKEW_MS) return resolved.token;
  }

  const pending = requestExchange(site, bearer, scopes)
    .then((entry) => {
      const bounded = { token: entry.token, expiresAt: Math.min(entry.expiresAt, inboundExpiresAt) };
      // A clear that ran while this exchange was in flight wins.
      if (cache.get(key) === pending) cache.set(key, bounded);
      return bounded;
    })
    .catch((err) => {
      if (cache.get(key) === pending) cache.delete(key);
      throw err;
    });
  cache.set(key, pending);
  pruneCache();
  return (await pending).token;
}

/**
 * Per-caller cache partition for site-level caches (governance readiness,
 * text-format context). Empty for a site that does not act as the caller, so
 * those caches stay per site. For a token-exchange site, the digest of the
 * inbound token, so one caller's result (or a caller-less startup failure)
 * is never served to another caller.
 *
 * @param {object} site
 * @returns {string}
 */
export function callerCacheScope(site) {
  if (!isTokenExchangeSite(site)) return "";
  const bearer = currentAuthSession()?.bearer;
  if (typeof bearer !== "string" || bearer.trim() === "") return "no-caller";
  return createHash("sha256").update(bearer.trim()).digest("hex");
}

/**
 * Drop every cached read token for the site (401 retry path).
 * @param {object} site
 * @returns {void}
 */
export function clearExchangedTokens(site) {
  // Inside a request, drop only this caller's tokens: one caller's 401 must
  // not flush every other caller's cache. Outside a request, drop the site.
  const bearer = currentAuthSession()?.bearer;
  const caller = typeof bearer === "string" && bearer.trim() !== ""
    ? `${createHash("sha256").update(bearer.trim()).digest("hex")}\u0000`
    : "";
  const prefix = `${site._name}\u0000${caller}`;
  for (const key of [...cache.keys()]) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}

registerTokenCacheClearer(clearExchangedTokens);
