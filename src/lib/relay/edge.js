/**
 * Relay northbound edge (#232, #242, #244, #247, #250, #253, #256) — the
 * hosted-edge slice (#232), tenant isolation (#242), tenant routing (#244),
 * actor mapping (#247), policy digest (#250) and W&L-operated bundle
 * promotion (#253), attributable usage, quotas, and abuse signals (#256).
 *
 * Terminates northbound MCP over the OAuth resource server and fans requests
 * down outbound tenant-agent channels. The edge proposes; the tenant-side
 * connector disposes. Policy at this seam, fail-closed from birth:
 *
 *   - `createInboundHttpsAuth` is the ONLY authentication arm. There is no
 *     shared-bearer and no unauthenticated mode in this module; a missing
 *     issuer/audience is fatal at every bind host, loopback included.
 *   - A non-empty `auth.grants` table is mandatory. The library resolves a
 *     JWT principal with no grant entry and no `sites` claim to no sites
 *     (principal.js, DEV-848); this entry point goes further and refuses to
 *     start without explicit grants.
 *   - Caller credential headers (authorization, cookie, proxy-authorization —
 *     the #229 strip set) and caller identity-assertion headers are stripped
 *     before framing. The frame carries the validated identity object only.
 *   - The edge holds no site credentials: a catalog entry carrying credential
 *     material refuses startup. It cannot leak what it does not hold.
 *   - Tunnel identity is the tenant boundary. Agent sessions are keyed by
 *     `agentId`; channel records may bind `sites`. A second unscoped agent
 *     or overlapping site claim is denied at hello. Fan-down selects the
 *     unique bound agent from server-owned grants. Single unscoped agent
 *     remains the #232 single-agent compatibility path.
 *   - Stateless MCP 2026-07-28 northbound: sessionful traffic is refused and
 *     no `Mcp-Session-Id` crosses in either direction.
 *   - Revocation is per-request with no grace window, for both credential
 *     kinds (northbound principal, agent channel).
 *   - Metering is optional and fail-closed. With a `usage` ledger every
 *     decision and receipt is recorded against the grant-resolved tenant and
 *     the validated principal; with `auth.quotas` a tenant or principal
 *     without a row, an exhausted window, or a locked principal is refused
 *     with zero frames. `GET /usage` serves one tenant partition only.
 *   - Independent evidence is optional and fail-closed. With
 *     `auth.evidenceAnchor` a settled receipt is reconciled by stable
 *     identifiers and submitted to an Ed25519 notary whose key the edge
 *     never holds. `GET /assessor` serves one tenant-scoped, data-minimized
 *     export bound to the live policy digest. Omit to keep the prior path
 *     (404 on /assessor).
 *   - Optional `auth.approvalRequiredTools` issues a one-use approval
 *     before fan-down for named tools. Omit keeps the prior path.
 *   - `offboardTenant` exports, then destroys, one grant-resolved tenant.
 *     Omit to keep the prior path. Laboratory offboard, not hosted admission.
 */

import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createNetServer } from "node:net";
import { createServer as createTlsServer } from "node:tls";
import { createAnchorClient } from "../anchor.js";
import { createMemoryApproval } from "../contracts/approval.js";
import { createLocalRelay } from "../contracts/relay.js";
import { digestPayload } from "../contracts/types.js";
import {
  ABSENT,
  approvalId,
  createEvidenceLedger,
  createExecutionChain,
  delegationId,
  digestExecution,
  exportAssessor,
  identityId,
  normalizeEvidenceAnchor,
  obligationId,
} from "../evidence.js";
import {
  createInboundHttpsAuth,
  isLoopbackBind,
  resolveIntrospectionCredentials,
  writeUnauthorized,
  SPOOFABLE_IDENTITY_HEADERS,
} from "../http-auth.js";
import {
  attachHttpAudit,
  markHttpAuditTenant,
  createHttpAuditWriter,
  defaultHttpAuditSink,
} from "../http-audit.js";
import { resolveClientAddress } from "../client-address.js";
import { createLegacySessionHandler, createMcpRequestHandler } from "../http-handler.js";
import { resolveAllowedHosts, resolveAllowedOrigins } from "../http-transport.js";
import { rateLimitAddressKey } from "../rate-limit.js";
import { isWriteLikeCall } from "../operations.js";
import { GENERIC_PRINCIPAL_REFUSAL } from "../principal-context.js";
import { SecurityError } from "../security.js";
import { assertTestOnly } from "../test-only.js";
import { assertLiveTokenForGovernedWrite } from "../write-introspect.js";
import {
  eligiblePromotions,
  POLICY_DIGEST,
  promotionsRequired,
  resolveEligiblePromotion,
} from "../policy-promotion.js";
import {
  assertGrantKeyKinds,
  assertNoMembershipGrantKeys,
  assertSiteGrantRows,
  freezeSiteGrantValue,
  liveGrantKeys,
  normalizeGrantIdList,
  principalGrantKey,
  principalGrantRow,
} from "../grant-row.js";
import { DIAGNOSTIC_TOOLS, resolveActor, resolveGrantedSites, resolvePolicy } from "../principal.js";
import {
  attributedTenant,
  createQuotaGate,
  readUsage,
  reconcileUsage,
  usagePrincipalKey,
} from "../usage.js";
import {
  attachFramer,
  createRequestBroker,
  forwardHeaders,
  writeFrame,
} from "./frames.js";

/** Northbound protocol pin. Stateless; no session ids in either direction. */
export const EDGE_MCP_PROTOCOL = "2026-07-28";

/**
 * Edge write re-introspect before fan-down. Production leaves `required`
 * true. Tests call {@link setEdgeWriteReintrospectGuard} for a red run
 * of that branch only.
 */
const EDGE_WRITE_REINTROSPECT = { required: true };

/**
 * Flip {@link EDGE_WRITE_REINTROSPECT} for a red-run. Restore `true`
 * after the assertion; production code never calls this.
 *
 * @param {boolean} required
 * @returns {void}
 */
export function setEdgeWriteReintrospectGuard(required) {
  assertTestOnly("setEdgeWriteReintrospectGuard");
  EDGE_WRITE_REINTROSPECT.required = Boolean(required);
}

/**
 * Extra northbound routes the edge serves beside `/mcp`. Each is
 * authenticated on the same resource server; omit usage/evidence and the
 * handler still records one audit row (404). This table **is** the
 * router: `northbound()` dispatches by `path` to the server named in
 * `serve`, so a route removed here is removed from the runtime and from
 * the eval coverage pin (a-5) at the same time.
 */
export const EDGE_NORTHBOUND_AUX_ROUTES = Object.freeze([
  Object.freeze({ method: "GET", path: "/usage", serve: "usage" }),
  Object.freeze({ method: "GET", path: "/assessor", serve: "assessor" }),
]);

/**
 * Revocation bound restated from the outbound-relay lab for both credential kinds.
 * The next request after revoke is denied; an in-flight request may finish.
 */
export const EDGE_REVOCATION_BOUND = Object.freeze({
  name: "per-request",
  graceMs: 0,
  appliesTo: Object.freeze(["northbound-principal", "agent-channel"]),
  description:
    "Revocation is checked at the start of each northbound request for the "
    + "principal token and the agent channel credential. The next request "
    + "after revoke is denied. An in-flight request may finish.",
});

/**
 * Caller credential headers (#229 parity). The northbound caller's
 * credentials authenticate the caller to the edge; they must never cross the
 * tunnel toward the tenant.
 */
export const CALLER_CREDENTIAL_HEADERS = new Set([
  "authorization",
  "cookie",
  "proxy-authorization",
]);

/** Site config keys that mean "this catalog entry carries a credential". */
const SITE_CREDENTIAL_KEYS = Object.freeze([
  "apiToken",
  "username",
  "password",
  "oauth",
  "basicAuth",
  "drushSsh",
]);

const DEFAULT_FAN_DOWN_TIMEOUT_MS = 10_000;

/** Post-authentication refusals that count toward a principal's abuse lock. */
const ABUSE_SIGNAL_ERRORS = new Set(["not_entitled", "quota_exceeded"]);

/**
 * Refusal scopes that describe something other than the caller's own
 * behaviour — a shared tenant window, or a table the operator misconfigured.
 * They never feed a principal's abuse lock.
 */
const SHARED_SCOPES = new Set(["tenant", "config"]);

/**
 * Normalize a channel-record `sites` list. Empty / missing means unscoped
 * (legal only as the sole connected agent — the #232 compatibility path).
 *
 * @param {unknown} sites
 * @returns {string[]}
 */
export function boundSiteNames(sites) {
  if (!Array.isArray(sites)) return [];
  return sites.map(String).filter((name) => name && !name.startsWith("_"));
}

/**
 * Decide whether a hello may join the agent-channel session table.
 *
 * @param {object} params
 * @param {{agentId: string, revoked?: boolean, sites?: string[]|null}|null} params.record
 * @param {Array<{agentId: string, sites: string[]|null}>} [params.sessions]
 *   Currently connected agents, excluding a reconnect of the same agentId.
 * @param {Iterable<string>} [params.catalogNames]
 * @returns {{ok: true, sites: string[]|null}|{ok: false, reason: string}}
 */
export function acceptAgentHello({ record, sessions = [], catalogNames = [] } = {}) {
  if (!record || typeof record.agentId !== "string" || !record.agentId) {
    return { ok: false, reason: "unauthenticated" };
  }
  if (record.revoked) return { ok: false, reason: "revoked" };

  const known = new Set([...catalogNames].map(String));
  let incoming = boundSiteNames(record.sites);
  if (incoming.length && known.size) {
    incoming = incoming.filter((name) => known.has(name));
    if (!incoming.length) return { ok: false, reason: "unbound_tenant" };
  }
  const incomingScoped = incoming.length > 0;
  const others = sessions.filter((session) => session.agentId !== record.agentId);

  if (others.length === 0) {
    return { ok: true, sites: incomingScoped ? incoming : null };
  }
  if (!incomingScoped) return { ok: false, reason: "unbound_tenant" };
  if (others.some((session) => !boundSiteNames(session.sites).length)) {
    return { ok: false, reason: "unbound_tenant" };
  }
  const claimed = new Set(others.flatMap((session) => boundSiteNames(session.sites)));
  if (incoming.some((name) => claimed.has(name))) {
    return { ok: false, reason: "overlapping_tenant" };
  }
  return { ok: true, sites: incoming };
}

/**
 * Pick the unique tenant agent this principal may use.
 *
 * @param {object} params
 * @param {string[]} params.grantedSiteNames
 * @param {string|null} [params.targetName]
 * @param {Array<{agentId: string, sites: string[]|null}>} params.sessions
 * @returns {{session: object|null, reason: "not_entitled"|"no_agent"|null}}
 */
export function selectTenantSession({
  grantedSiteNames = [],
  targetName = null,
  sessions = [],
} = {}) {
  if (!grantedSiteNames.length) return { session: null, reason: "not_entitled" };
  if (targetName && !grantedSiteNames.includes(targetName)) {
    return { session: null, reason: "not_entitled" };
  }
  const needed = targetName ? [targetName] : [...grantedSiteNames];
  if (!sessions.length) return { session: null, reason: "no_agent" };

  const scoped = [];
  const unscoped = [];
  for (const session of sessions) {
    if (boundSiteNames(session.sites).length) scoped.push(session);
    else unscoped.push(session);
  }

  if (unscoped.length && scoped.length) {
    return { session: null, reason: "no_agent" };
  }
  if (unscoped.length === 1 && sessions.length === 1) {
    return { session: unscoped[0], reason: null };
  }
  if (unscoped.length > 1) return { session: null, reason: "no_agent" };

  const matches = scoped.filter((session) => {
    const names = new Set(boundSiteNames(session.sites));
    return needed.every((name) => names.has(name));
  });
  if (matches.length === 1) return { session: matches[0], reason: null };
  if (matches.length > 1) return { session: null, reason: "not_entitled" };

  const partial = scoped.filter((session) => {
    const names = new Set(boundSiteNames(session.sites));
    return needed.some((name) => names.has(name));
  });
  if (partial.length > 0 && needed.length > 1) {
    return { session: null, reason: "not_entitled" };
  }
  return { session: null, reason: "no_agent" };
}

/**
 * Resolve tenant and target from server-owned grants. The grant row is a
 * matching `sub:` key, else a matching `client:` key, else a bare inbound
 * `sub`, else the client id. Caller `tenant` is a confirming hint inside
 * the grant, never authority. When `tenantGrants` is omitted, tenant is
 * derived from the unique agent covering the site grant
 * (#242 / #232 compatibility).
 *
 * @param {object} params
 * @param {object|null} params.identity
 * @param {string|null} [params.callerTenant]
 * @param {object|null} [params.tenantGrants]
 * @param {string[]} params.grantedSiteNames
 * @param {string|null} [params.targetName]
 * @param {Array<{agentId: string, sites: string[]|null}>} params.sessions
 * @returns {{session: object|null, tenant: string|null, target: string|null, source: string, reason: "not_entitled"|"no_agent"|null}}
 */
export function resolveTenantRoute({
  identity,
  callerTenant = null,
  tenantGrants = null,
  grantedSiteNames = [],
  targetName = null,
  sessions = [],
} = {}) {
  if (tenantGrants) {
    const grantedTenants = normalizeGrantIdList(principalGrantRow(tenantGrants, identity));
    if (!grantedTenants.length) {
      return {
        session: null, tenant: null, target: targetName, source: "grant", reason: "not_entitled",
      };
    }
    if (callerTenant && !grantedTenants.includes(callerTenant)) {
      return {
        session: null, tenant: null, target: targetName, source: "grant", reason: "not_entitled",
      };
    }
    if (!callerTenant && grantedTenants.length > 1) {
      return {
        session: null, tenant: null, target: targetName, source: "grant", reason: "not_entitled",
      };
    }
    const tenant = callerTenant || grantedTenants[0];
    const session = sessions.find((entry) => entry.agentId === tenant) ?? null;
    if (!session) {
      return {
        session: null, tenant, target: targetName, source: "grant", reason: "no_agent",
      };
    }
    const tenantSites = boundSiteNames(session.sites);
    const allowed = tenantSites.length
      ? grantedSiteNames.filter((name) => tenantSites.includes(name))
      : grantedSiteNames;
    if (targetName && !allowed.includes(targetName)) {
      return {
        session: null, tenant, target: targetName, source: "grant", reason: "not_entitled",
      };
    }
    if (!targetName && grantedSiteNames.length && allowed.length === 0) {
      return {
        session: null, tenant, target: targetName, source: "grant", reason: "not_entitled",
      };
    }
    return { session, tenant, target: targetName, source: "grant", reason: null };
  }

  const selected = selectTenantSession({ grantedSiteNames, targetName, sessions });
  return {
    session: selected.session,
    tenant: selected.session?.agentId ?? null,
    target: targetName,
    source: "grant",
    reason: selected.reason,
  };
}

function callerTenantHint(args = {}) {
  const value = new Map(Object.entries(args ?? {})).get("tenant");
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

const CALLER_HINT_KEYS = Object.freeze([
  "tenant", "actor", "delegator", "policy", "digest", "approvalId",
]);

function callerApprovalHint(args = {}) {
  const value = new Map(Object.entries(args ?? {})).get("approvalId");
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Optional tool names that require a one-use edge approval before fan-down.
 * Omit / comment-only keeps the prior path. Anything else unreadable is
 * invalid and refuses startup.
 *
 * @param {unknown} raw
 * @returns {string[]|{invalid: true, reason: string}}
 */
function normalizeApprovalRequiredTools(raw) {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) {
    return [...new Set(
      raw.map((name) => (typeof name === "string" ? name.trim() : ""))
        .filter((name) => name && !name.startsWith("_")),
    )];
  }
  if (typeof raw === "object") {
    const entries = Object.entries(raw).filter(([key]) => key && !key.startsWith("_"));
    if (!entries.length) return [];
  }
  return { invalid: true, reason: "approvalRequiredTools" };
}

function stripCallerHints(body) {
  const args = body?.params?.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args)) return body;
  const bag = new Map(Object.entries(args));
  let changed = false;
  for (const key of CALLER_HINT_KEYS) {
    if (bag.has(key)) {
      bag.delete(key);
      changed = true;
    }
  }
  if (!changed) return body;
  return { ...body, params: { ...body.params, arguments: Object.fromEntries(bag) } };
}

function identityWithGrant(identity, { tenant, actor = null, delegator = null, policy = null }) {
  const bag = new Map(Object.entries(identity ?? {}));
  for (const key of ["actor", "delegator", "policy", "digest"]) bag.delete(key);
  bag.set("tenant", tenant);
  if (actor) bag.set("actor", actor);
  if (delegator) bag.set("delegator", delegator);
  if (policy) bag.set("policy", policy);
  return Object.freeze(Object.fromEntries(bag));
}

/**
 * Canonical form of a tenant site bind. Null and empty both mean unscoped.
 *
 * @param {unknown} sites
 * @returns {string}
 */
export function siteBindingKey(sites) {
  const names = boundSiteNames(sites);
  return names.length ? names.slice().sort().join("\0") : "";
}

/** Startup refusals: configuration that must not become a listener. */
export class EdgeStartupError extends Error {
  constructor(message) {
    super(message);
    this.name = "EdgeStartupError";
  }
}

/**
 * Headers a northbound request may carry down the tunnel: hop-by-hop,
 * caller-credential, and caller identity-assertion headers are stripped
 * before framing.
 *
 * @param {Record<string, string|string[]>} [headers]
 * @returns {Record<string, string>}
 */
function fanDownHeaders(headers = {}) {
  const entries = [];
  for (const [name, value] of Object.entries(forwardHeaders(headers))) {
    const key = String(name).toLowerCase();
    if (CALLER_CREDENTIAL_HEADERS.has(key)) continue;
    if (SPOOFABLE_IDENTITY_HEADERS.includes(key)) continue;
    entries.push([name, value]);
  }
  return Object.fromEntries(entries);
}

/**
 * Hot-reloaded agent channel credential store.
 *
 * File shape: `{ "agents": { "<agentId>": { "tokenSha256": "<hex>",
 * "sites": ["site-name"], "revoked": false } } }`. The edge stores only
 * SHA-256 digests — never a raw channel token. `sites` binds the tunnel to
 * catalog names (the tenant boundary). Omitted `sites` is unscoped and is
 * only accepted as the sole connected agent. A missing or unreadable file
 * denies every lookup (a credential table that cannot be read authorizes
 * nobody), and the file is re-read when its mtime changes so a revoke needs
 * no restart.
 *
 * @param {object} options
 * @param {string} options.filePath
 * @returns {{
 *   lookup: (token: string) => {agentId: string, revoked: boolean, sites: string[]|null}|null,
 *   destroy: (agentId: string) => {ok: boolean, reason?: string},
 * }}
 */
export function createChannelCredentialStore({
  filePath,
  readFile = readFileSync,
  writeFile = writeFileSync,
  stat = statSync,
} = {}) {
  let cache = { mtimeMs: Number.NaN, agents: [], denyAll: true };

  function load() {
    if (!filePath) return cache;
    let info;
    try {
      info = stat(filePath);
    } catch {
      cache = { mtimeMs: Number.NaN, agents: [], denyAll: true };
      return cache;
    }
    if (info.mtimeMs === cache.mtimeMs) return cache;
    try {
      const raw = JSON.parse(readFile(filePath, "utf8"));
      const agents = Object.entries(raw.agents ?? {})
        .filter(([agentId, entry]) => !agentId.startsWith("_")
          && entry && typeof entry === "object"
          && typeof entry.tokenSha256 === "string")
        .map(([agentId, entry]) => ({
          agentId,
          tokenSha256: entry.tokenSha256.toLowerCase(),
          revoked: entry.revoked === true,
          sites: Array.isArray(entry.sites) ? boundSiteNames(entry.sites) : null,
        }));
      cache = { mtimeMs: info.mtimeMs, agents, denyAll: false };
    } catch {
      cache = { mtimeMs: info.mtimeMs, agents: [], denyAll: true };
    }
    return cache;
  }

  return {
    lookup(token) {
      if (typeof token !== "string" || !token) return null;
      const { agents, denyAll } = load();
      if (denyAll) return null;
      const digest = Buffer.from(
        createHash("sha256").update(token).digest("hex"),
        "utf8",
      );
      for (const agent of agents) {
        const expected = Buffer.from(agent.tokenSha256, "utf8");
        if (digest.length === expected.length && timingSafeEqual(digest, expected)) {
          return { agentId: agent.agentId, revoked: agent.revoked, sites: agent.sites };
        }
      }
      return null;
    },

    /**
     * Overwrite-then-remove one agent. The digest is replaced before the
     * row is deleted so a leftover file cannot still match the token.
     *
     * @param {string} agentId
     * @returns {{ok: true}|{ok: false, reason: string}}
     */
    destroy(agentId) {
      const id = typeof agentId === "string" ? agentId.trim() : "";
      if (!filePath) {
        return { ok: false, reason: "unreadable" };
      }
      if (!id || id.startsWith("_")) {
        return { ok: false, reason: "missing_agent" };
      }
      let raw;
      try {
        raw = JSON.parse(readFile(filePath, "utf8"));
      } catch {
        return { ok: false, reason: "unreadable" };
      }
      if (!raw.agents || typeof raw.agents !== "object" || Array.isArray(raw.agents)) {
        return { ok: false, reason: "unreadable" };
      }
      const entry = raw.agents[id];
      if (!entry || typeof entry !== "object") {
        return { ok: false, reason: "missing_agent" };
      }
      try {
        raw.agents[id] = { ...entry, tokenSha256: "0".repeat(64), revoked: true };
        writeFile(filePath, JSON.stringify(raw));
        delete raw.agents[id];
        writeFile(filePath, JSON.stringify(raw));
      } catch {
        return { ok: false, reason: "unreadable" };
      }
      cache = { mtimeMs: Number.NaN, agents: [], denyAll: true };
      load();
      return { ok: true };
    },
  };
}

function isLoopback(host) {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

/**
 * Normalize a site or tenant grant table. Comment keys are dropped; a row
 * that is not a list becomes an empty grant (a denial). Site tables may
 * keep `{ allow, deny, revoked }` rows.
 *
 * @param {object|null} grants
 * @param {{siteRows?: boolean}} [options]
 * @returns {object|null}
 */
export function normalizeGrants(grants, { siteRows = false } = {}) {
  if (!grants || typeof grants !== "object" || Array.isArray(grants)) return null;
  const table = new Map(Object.entries(grants));
  const entries = liveGrantKeys(grants)
    // A row that is not a list denies rather than disappearing (and letting
    // the same token fall back to a broader client row).
    .map((key) => [
      key,
      siteRows
        ? freezeSiteGrantValue(table.get(key))
        : normalizeGrantIdList(table.get(key)),
    ]);
  return entries.length ? Object.fromEntries(entries) : null;
}

function assertNoSiteCredentials(sites) {
  for (const site of sites) {
    for (const key of SITE_CREDENTIAL_KEYS) {
      if (new Map(Object.entries(site)).get(key) !== undefined) {
        throw new EdgeStartupError(
          `Relay edge site "${site._name ?? "?"}" carries credential material (${key}). `
          + "The edge holds no site credentials; they exist only in the tenant agent.",
        );
      }
    }
  }
}

function assertBindAllowed(role, host, hasTls) {
  if (hasTls) return;
  if (!isLoopback(host)) {
    throw new EdgeStartupError(
      `Relay edge ${role} bind ${host} requires TLS. `
      + "Plain listeners are permitted on loopback only, and only when explicitly allowed.",
    );
  }
}

function jsonResponse(res, status, body, headers = {}) {
  res.writeHead(status, { ...headers, "content-type": "application/json" })
    .end(JSON.stringify(body));
}

function byteLength(value) {
  if (value === null || value === undefined) return 0;
  return Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value), "utf8");
}

/**
 * Start the relay edge: an authenticated northbound MCP listener and the
 * agent channel listener the tenant dials into.
 *
 * @param {object} options
 * @param {{issuer: string, audience: string}} options.auth Inbound
 *   resource-server config (`resolveInboundAuthConfig` shape). Mandatory.
 * @param {object} options.grants Non-empty site-name grant table keyed by
 *   inbound `sub`, client id, group, or role (`sub` allow list overrides
 *   group/role/client allows; deny wins).
 * @param {object|null} [options.tenantGrants] Optional tenant agent-id table
 *   keyed by inbound `sub` or client id (`sub` row first). When present,
 *   tenant routing is grant-authoritative.
 * @param {object|null} [options.actors] Optional principal → Drupal actor
 *   table (`sub` / `azp` → `{ uuid, delegators? }`). When present, write-like
 *   tools/call require a mapping.
 * @param {object|null} [options.policies] Optional principal → SHA-256 digest.
 * @param {object|null} [options.promotions] Optional W&L-operated dual-control
 *   ledger (digest → sealed document + two operator ids). When present,
 *   non-diagnostic tools/call require a matching agent attestation.
 * @param {Array<{_name: string}>} options.sites Credential-free catalog.
 * @param {string} [options.defaultSite]
 * @param {{lookup: Function}} options.channelCredentials Agent channel store.
 * @param {string} [options.bindHost] Northbound bind (default loopback).
 * @param {string} [options.agentBindHost] Agent channel bind (default loopback).
 * @param {number} [options.port] Northbound port (0 = ephemeral).
 * @param {number} [options.agentPort] Agent channel port (0 = ephemeral).
 * @param {{cert: string|Buffer, key: string|Buffer}} [options.tls]
 * @param {boolean} [options.allowHttpLoopback] Permit plain listeners on loopback.
 * @param {object|null} [options.quotas] Optional `auth.quotas` (tenant /
 *   principal windows plus an abuse lock). When present, a tenant or
 *   principal without a row is refused; exhausted windows and locked
 *   principals are refused with `Retry-After`. Zero frames on any refusal.
 * @param {?object} [options.usage] Optional usage ledger (usage.js). When
 *   present, every decision and receipt is recorded and `GET /usage` serves
 *   the caller's tenant partition. Omit to record nothing (404 on /usage).
 * @param {object|null} [options.evidenceAnchor] Optional `auth.evidenceAnchor`
 *   (`url` + pinned `publicKey`, or a test `submit`). When present, every
 *   decision/receipt is reconciled and submitted to the notary; `GET /assessor`
 *   serves the caller's tenant pack. A table the edge cannot pin refuses
 *   startup. Omit to keep the prior path (404 on /assessor).
 * @param {?object} [options.evidence] Optional evidence ledger (evidence.js).
 *   Injected by tests; created automatically when `evidenceAnchor` is set.
 * @param {string[]|null} [options.approvalRequiredTools] Optional
 *   `auth.approvalRequiredTools`. Named tools receive a one-use
 *   `require_approval` challenge before fan-down. Omit keeps the prior path.
 *   An unreadable table refuses startup.
 * @param {?object} [options.approvals] Optional approval ledger
 *   (`createMemoryApproval`). Injected by tests; created automatically when
 *   the tool list is non-empty.
 * @param {() => number} [options.now] Clock for quotas and cost signals.
 * @param {?object} [options.rateLimiter] Optional address rate limiter (rate-limit.js).
 * @param {?object} [options.principalLimiter] Optional post-auth principal limiter.
 *   `undefined` reuses `rateLimiter`; `null` disables the principal gate.
 * @param {readonly string[]} [options.trustedProxies] Peers allowed to set
 *   `X-Forwarded-For` (default: none).
 * @param {number} [options.fanDownTimeoutMs]
 * @param {typeof fetch} [options.fetchFn] Issuer discovery/JWKS fetch.
 * @param {Function} [options.inboundAuthenticate] Test seam that replaces
 *   the resource-server authenticator after inbound metadata is built.
 * @param {?{recordListen: Function, recordConnect: Function}} [options.ledger]
 * @param {{write: Function}|null} [options.auditWriter] Hosted HTTP audit
 *   writer (DEV-858). Default: stderr JSONL (silent under Vitest). `null`
 *   disables. One finish-time row per northbound response, refusals included.
 * @returns {Promise<object>}
 */
export async function startEdge({
  auth,
  grants,
  tenantGrants = null,
  actors = null,
  policies = null,
  promotions = null,
  sites,
  defaultSite,
  channelCredentials,
  bindHost = "127.0.0.1",
  agentBindHost = "127.0.0.1",
  port = 0,
  agentPort = 0,
  tls = null,
  allowHttpLoopback = false,
  quotas = null,
  usage = null,
  evidenceAnchor = null,
  evidence = null,
  approvalRequiredTools = null,
  approvals = null,
  now = () => Date.now(),
  rateLimiter = null,
  principalLimiter,
  trustedProxies = [],
  fanDownTimeoutMs = DEFAULT_FAN_DOWN_TIMEOUT_MS,
  fetchFn = fetch,
  inboundAuthenticate = null,
  ledger = null,
  auditWriter,
} = {}) {
  if (!auth?.issuer || !auth?.audience) {
    throw new EdgeStartupError(
      "Relay edge requires an inbound OAuth resource server: set auth.issuer and "
      + "auth.audience. There is no shared-bearer or unauthenticated mode on this "
      + "entry point, at any bind host including loopback.",
    );
  }
  const introspectCreds = resolveIntrospectionCredentials(auth);
  if (!auth.introspectionUrl || !introspectCreds.clientId || !introspectCreds.clientSecret) {
    throw new EdgeStartupError(
      "Relay edge requires RFC 7662 introspection: set auth.introspectionUrl and "
      + "introspection client credentials. The revocation file is not an authority "
      + "on this network surface.",
    );
  }
  // Validate the raw table before freeze. normalizeGrants used to drop a
  // non-boolean revoked, a non-list deny, or an unknown key, after which
  // assertSiteGrantRows saw an empty row that denied nothing.
  try {
    if (grants && typeof grants === "object" && !Array.isArray(grants)) {
      assertGrantKeyKinds(grants, "auth.grants");
      assertSiteGrantRows(grants, "auth.grants");
    }
  } catch (error) {
    throw new EdgeStartupError(error instanceof Error ? error.message : String(error));
  }
  const grantTable = normalizeGrants(grants, { siteRows: true });
  if (!grantTable) {
    throw new EdgeStartupError(
      "Relay edge refuses to start without a non-empty auth.grants table. "
      + "A JWT principal without a grant entry is entitled to no sites, and this entry point "
      + "does not start without the table.",
    );
  }
  const tenantGrantTable = normalizeGrants(tenantGrants);
  const actorTable = actors && typeof actors === "object" && !Array.isArray(actors)
    ? actors
    : null;
  const policyTable = policies && typeof policies === "object" && !Array.isArray(policies)
    ? policies
    : null;
  try {
    assertGrantKeyKinds(grantTable, "auth.grants");
    assertSiteGrantRows(grantTable, "auth.grants");
    if (tenantGrantTable) {
      assertGrantKeyKinds(tenantGrantTable, "auth.tenantGrants");
      assertNoMembershipGrantKeys(tenantGrantTable, "auth.tenantGrants");
    }
    if (actorTable) {
      assertGrantKeyKinds(actorTable, "auth.actors");
      assertNoMembershipGrantKeys(actorTable, "auth.actors");
    }
    if (policyTable) {
      assertGrantKeyKinds(policyTable, "auth.policies");
      assertNoMembershipGrantKeys(policyTable, "auth.policies");
    }
  } catch (error) {
    throw new EdgeStartupError(error instanceof Error ? error.message : String(error));
  }
  const promotionTable = promotions && typeof promotions === "object" && !Array.isArray(promotions)
    ? promotions
    : null;
  const promoRequired = promotionsRequired(promotionTable);
  const quotaGate = createQuotaGate({ quotas, now });
  if (quotaGate.invalid) {
    throw new EdgeStartupError(
      `Relay edge refuses to start: auth.quotas is not readable at "${quotaGate.reason}". `
      + "A quota table that cannot be read authorizes nobody; fix the row or remove the table.",
    );
  }
  const usageLedger = usage === null || usage === undefined ? null : usage;
  if (usageLedger !== null && (
    typeof usageLedger !== "object"
    || typeof usageLedger.record !== "function"
    || typeof usageLedger.query !== "function"
    || typeof usageLedger.stats !== "function"
  )) {
    throw new EdgeStartupError(
      "Relay edge usage ledger must expose record(), query(), and stats() "
      + "(see createUsageLedger in usage.js), or be omitted.",
    );
  }
  const anchorCfg = normalizeEvidenceAnchor(evidenceAnchor);
  if (anchorCfg?.invalid) {
    throw new EdgeStartupError(
      `Relay edge refuses to start: auth.evidenceAnchor is not readable at "${anchorCfg.reason}". `
      + "An evidence anchor the edge cannot pin is not independently verifiable; "
      + "fix the row or remove the table.",
    );
  }
  let evidenceLedger = evidence === null || evidence === undefined ? null : evidence;
  if (evidenceLedger !== null && (
    typeof evidenceLedger !== "object"
    || typeof evidenceLedger.record !== "function"
    || typeof evidenceLedger.query !== "function"
  )) {
    throw new EdgeStartupError(
      "Relay edge evidence ledger must expose record() and query() "
      + "(see createEvidenceLedger in evidence.js), or be omitted.",
    );
  }
  let anchorClient = null;
  if (anchorCfg) {
    try {
      anchorClient = createAnchorClient(anchorCfg);
    } catch {
      throw new EdgeStartupError(
        "Relay edge refuses to start: auth.evidenceAnchor.publicKey is not a pinned Ed25519 key.",
      );
    }
    evidenceLedger = evidenceLedger ?? createEvidenceLedger();
  } else if (evidenceLedger) {
    throw new EdgeStartupError(
      "Relay edge refuses to start with an evidence ledger and no auth.evidenceAnchor. "
      + "Unanchored evidence is not independently verifiable; omit both to keep the prior path.",
    );
  }
  const requiredTools = normalizeApprovalRequiredTools(approvalRequiredTools);
  if (requiredTools?.invalid) {
    throw new EdgeStartupError(
      `Relay edge refuses to start: auth.approvalRequiredTools is not readable at "${requiredTools.reason}". `
      + "A gate the edge cannot name authorizes nobody; fix the list or remove it.",
    );
  }
  const approvalRequired = new Set(requiredTools);
  if (approvals !== null && approvals !== undefined && (
    typeof approvals !== "object"
    || typeof approvals.issue !== "function"
    || typeof approvals.consume !== "function"
  )) {
    throw new EdgeStartupError(
      "Relay edge approvals ledger must expose issue() and consume() "
      + "(see createMemoryApproval), or be omitted.",
    );
  }
  const approvalLedger = approvalRequired.size
    ? (approvals ?? createMemoryApproval())
    : null;

  /**
   * Record without ever changing the verdict: a metering failure is logged
   * (without the error detail) and the request proceeds as decided.
   */
  function meter(entry) {
    if (!usageLedger) return null;
    try {
      return usageLedger.record(entry) ?? null;
    } catch {
      console.error("[drupal-mcp-edge] usage record failed; the decision stands and is unmetered.");
      return null;
    }
  }

  /**
   * Reconcile and (when the notary answers) independently anchor.
   *
   * @param {object} fields
   * @returns {Promise<object|null>}
   */
  async function rememberNow(fields) {
    if (!evidenceLedger) return null;
    const decisionId = fields.decisionId || randomUUID();
    const receiptId = fields.receiptId || decisionId;
    const built = createExecutionChain({
      tenant: fields.tenant,
      identityId: identityId({
        iss: auth.issuer,
        sub: fields.sub,
        clientId: fields.clientId,
      }),
      delegationId: delegationId(fields.delegator),
      decisionId,
      obligationId: obligationId(fields.obligations),
      approvalId: approvalId(fields.approvalId),
      localExecutionId: fields.requestId || ABSENT.localExecution,
      targetRevision: fields.targetRevision,
      receiptId,
      policyDigest: fields.policyDigest,
      outcome: fields.outcome,
      requestId: fields.requestId,
      receiptDecisionId: decisionId,
      receiptTenant: fields.tenant,
    });
    const digest = digestExecution(built);
    let inclusion = null;
    if (anchorClient) {
      const result = await anchorClient.submit(digest);
      inclusion = result.ok ? result.inclusion : null;
    }
    return evidenceLedger.record(built, inclusion, anchorClient?.publicPin ?? null);
  }

  /**
   * Fire-and-forget remember. Failures never change a northbound verdict.
   *
   * @param {object} fields
   * @returns {void}
   */
  function remember(fields) {
    void rememberNow(fields).catch(() => {
      console.error("[drupal-mcp-edge] evidence record failed; the decision stands.");
    });
  }

  /** clientId → { tenant, at }. Former principals see `offboarded`, not never-existed. */
  const tombstones = new Map();

  /**
   * Offboarded when the caller's own `sub` row was offboarded, or when the
   * client row was offboarded and the caller has no live `sub` row of their
   * own. Offboarding one person never locks out other users of a shared
   * client, and an offboarded person cannot fall back to the client row.
   *
   * @param {object|null} identity
   * @returns {boolean}
   */
  function isOffboarded(identity) {
    const sub = typeof identity?.sub === "string" ? identity.sub : "";
    if (sub && tombstones.has(sub)) return true;
    const clientId = typeof identity?.clientId === "string" ? identity.clientId : "";
    if (!clientId || !tombstones.has(clientId)) return false;
    const ownRow = sub && (
      (tenantGrantTable && Object.hasOwn(tenantGrantTable, sub))
      || Object.hasOwn(grantTable, sub)
    );
    return !ownRow;
  }
  if (typeof channelCredentials?.lookup !== "function") {
    throw new EdgeStartupError(
      "Relay edge requires an agent channel credential store; without one no "
      + "tenant channel could ever be authorized.",
    );
  }
  const catalog = Array.isArray(sites) ? sites : [];
  if (!catalog.length) {
    throw new EdgeStartupError("Relay edge requires a non-empty site catalog.");
  }
  assertNoSiteCredentials(catalog);
  const hasTls = Boolean(tls?.cert && tls?.key);
  if (!hasTls && !allowHttpLoopback) {
    throw new EdgeStartupError(
      "Relay edge requires TLS (tls.cert and tls.key), or an explicit "
      + "loopback-only plain-listener opt-in.",
    );
  }
  assertBindAllowed("northbound", bindHost, hasTls);
  assertBindAllowed("agent-channel", agentBindHost, hasTls);

  const inbound = await createInboundHttpsAuth({ inboundCfg: auth, fetchFn });
  const authenticate = inboundAuthenticate ?? ((req) => inbound.authenticate(req));
  const hostedAudit = auditWriter === undefined
    ? createHttpAuditWriter({ sink: defaultHttpAuditSink })
    : auditWriter;
  const targetRelay = createLocalRelay({ sites: catalog, grants: grantTable, defaultSite });
  const broker = createRequestBroker({ timeoutMs: fanDownTimeoutMs });

  /** @type {Map<string, {socket: object, token: string, agentId: string, sites: string[]|null, attestedDigests: Set<string>, offeredDigests: Set<string>}>} */
  const sessions = new Map();
  const catalogNames = catalog.map((site) => site._name);

  // Pass operator cert/key through unchanged. Do not add ecdhCurve or a
  // ciphers list. Node 22.20+ / 24.5+ default groups include
  // X25519MLKEM768 (DEV-1543).
  const channelServer = (hasTls ? createTlsServer(tls) : createNetServer())
    .on("connection", handleChannelSocket)
    .on("secureConnection", handleChannelSocket);

  function handleChannelSocket(socket) {
    // Plain server emits "connection"; the TLS server emits both "connection"
    // (raw) and "secureConnection" (cleartext). Attach once, post-handshake.
    if (hasTls && !socket.encrypted) return;
    let agentId = null;
    attachFramer(socket, (frame) => {
      if (frame.type === "hello") {
        const record = channelCredentials.lookup(frame.token);
        const others = [...sessions.values()].filter((entry) => entry.socket !== socket);
        const decision = acceptAgentHello({
          record,
          sessions: others,
          catalogNames,
        });
        if (!decision.ok) {
          writeFrame(socket, { type: "denied", reason: decision.reason });
          socket.end();
          return;
        }
        const existing = sessions.get(record.agentId);
        if (existing && existing.socket !== socket) existing.socket.destroy();
        agentId = record.agentId;
        const offeredDigests = new Set();
        sessions.set(agentId, {
          socket,
          token: frame.token,
          agentId,
          sites: decision.sites,
          attestedDigests: new Set(),
          offeredDigests,
        });
        try {
          for (const row of eligiblePromotions(promotionTable)) {
            const wrote = writeFrame(socket, { type: "policy-bundle", document: row.document });
            if (!wrote) throw new Error("policy-bundle write failed");
            offeredDigests.add(row.digest);
          }
          writeFrame(socket, { type: "hello-ok", agent: { agentId } });
        } catch {
          sessions.delete(agentId);
          agentId = null;
          socket.destroy();
        }
        return;
      }
      if (!agentId) {
        socket.destroy();
        return;
      }
      if (frame.type === "policy-bundle-ack") {
        const session = sessions.get(agentId);
        const digest = typeof frame.digest === "string"
          ? frame.digest.trim().toLowerCase()
          : "";
        if (
          session && frame.ok === true && POLICY_DIGEST.test(digest)
          && session.offeredDigests.has(digest)
        ) {
          session.attestedDigests.add(digest);
        }
        return;
      }
      if (frame.type === "mcp-response") {
        const settled = broker.settle(frame, { owner: agentId });
        if (!settled && usageLedger) {
          // A response nobody is waiting for: late, repeated, fabricated, or
          // injected from another tenant's tunnel. Recorded against the
          // sending tunnel so reconciliation and abuse signals can see it.
          meter({
            phase: "receipt",
            requestId: typeof frame.id === "string" && frame.id ? frame.id : null,
            decisionId: null,
            tenant: agentId,
            principalKey: null,
            outcome: "unknown",
            reason: "unmatched_receipt",
            status: Number.isInteger(frame.status) ? frame.status : null,
            bytesOut: byteLength(frame.body),
            durationMs: null,
          });
        }
        return;
      }
      // Any other frame type on the agent channel is a protocol violation.
      socket.destroy();
    });
    socket.on("close", () => {
      const current = agentId ? sessions.get(agentId) : null;
      if (current?.socket === socket) {
        sessions.delete(agentId);
        broker.rejectByOwner(agentId, new Error("Relay agent channel closed."));
      }
    });
  }

  async function fanDown(req, res, body) {
    const identity = req.mcpIdentity ?? null;
    if (!identity) {
      // The authenticate arm always sets an identity; a missing one means
      // this handler was reached outside that arm. Refuse.
      jsonResponse(res, 403, { error: "not_entitled" });
      return;
    }

    // Attribution context (#256): who this is, which tenant the grant names,
    // and what it cost. Stamped on every decision, allow or deny. Caller
    // fields never reach it — the identity object and grant tables do.
    const startedAt = now();
    const isCall = body?.method === "tools/call";
    const toolName = isCall && typeof body?.params?.name === "string" && body.params.name.trim()
      ? body.params.name.trim()
      : null;
    const principalKey = usagePrincipalKey(identity);
    const principal = Object.freeze({
      clientId: identity.clientId ?? null,
      sub: identity.sub ?? null,
    });
    const bytesIn = byteLength(body);
    let usageTenant = attributedTenant(identity, tenantGrantTable);
    let policyDigest = null;

    function refuse(status, error, {
      scope = null, exposeScope = true, retryAfterSec = 0, extra = {},
    } = {}) {
      if (ABUSE_SIGNAL_ERRORS.has(error) && !SHARED_SCOPES.has(scope)) {
        quotaGate.noteDenial(principalKey);
      }
      const denied = meter({
        phase: "decision",
        decision: "deny",
        reason: error,
        scope,
        requestId: null,
        tenant: usageTenant,
        principal,
        principalKey,
        method: body?.method ?? null,
        tool: toolName,
        policyDigest,
        units: 1,
        bytesIn,
      });
      remember({
        tenant: usageTenant,
        sub: identity.sub,
        clientId: identity.clientId,
        delegator: null,
        decisionId: denied?.decisionId ?? null,
        receiptId: denied?.decisionId ?? null,
        requestId: null,
        policyDigest,
        outcome: "denied",
      });
      jsonResponse(
        res,
        status,
        { error, ...(scope && exposeScope ? { scope } : {}), ...extra },
        retryAfterSec > 0 ? { "Retry-After": String(retryAfterSec) } : {},
      );
    }

    if (isOffboarded(identity)) {
      refuse(403, "offboarded");
      return;
    }

    // Entitlement at the seam, before anything about the tenant is revealed:
    // an unlisted client learns nothing, not even whether an agent exists.
    const granted = resolveGrantedSites(identity, catalog, grantTable);
    if (!granted.length) {
      refuse(403, "not_entitled");
      return;
    }
    const args = body?.params?.arguments ?? {};
    const callerTenant = callerTenantHint(args);
    const siteArgs = { ...args };
    delete siteArgs.tenant;
    let targetName = null;
    if (isCall) {
      try {
        targetName = targetRelay.resolve(identity, siteArgs).name;
      } catch {
        refuse(403, "not_entitled");
        return;
      }
    }

    const mapped = resolveActor({ identity, actors: actorTable });
    const boundPolicy = resolvePolicy({ identity, policies: policyTable });
    policyDigest = boundPolicy.policy ?? null;
    if (mapped.required && mapped.reason && isCall && (!toolName || isWriteLikeCall(toolName, args))) {
      refuse(403, "not_entitled");
      return;
    }
    const policyCall = isCall && (!toolName || !DIAGNOSTIC_TOOLS.has(toolName));
    if (
      boundPolicy.required && boundPolicy.reason && policyCall
    ) {
      refuse(403, "not_entitled");
      return;
    }
    if (promoRequired && policyCall && !boundPolicy.policy) {
      refuse(403, "not_entitled");
      return;
    }

    const selected = resolveTenantRoute({
      identity,
      callerTenant,
      tenantGrants: tenantGrantTable,
      grantedSiteNames: granted.map((site) => site._name),
      targetName,
      sessions: [...sessions.values()],
    });
    if (selected.tenant) {
      usageTenant = selected.tenant;
      markHttpAuditTenant(req, selected.tenant);
    }
    if (!selected.session && selected.reason === "not_entitled") {
      refuse(403, "not_entitled");
      return;
    }
    if (!selected.session && !selected.tenant) {
      // Site-derived path with no agent: there is no tenant to meter against,
      // so this is an outage answer, not a quota or abuse signal.
      refuse(503, "no_agent");
      return;
    }
    // Quota boundary (#256): the tenant is now grant-resolved. Every request
    // reaching this line counts; a tenant or principal without a row, an
    // exhausted window, or a locked principal is refused with zero frames.
    const verdict = quotaGate.check({ tenant: selected.tenant, principalKey });
    if (!verdict.allowed) {
      const unassigned = verdict.reason === "not_entitled";
      refuse(unassigned ? 403 : 429, verdict.reason, {
        scope: verdict.scope,
        exposeScope: !unassigned,
        retryAfterSec: verdict.retryAfterSec,
      });
      return;
    }
    if (promoRequired && policyCall) {
      const promo = resolveEligiblePromotion({
        digest: boundPolicy.policy,
        promotions: promotionTable,
      });
      const attested = selected.session?.attestedDigests;
      if (!promo.eligible || !attested || !attested.has(boundPolicy.policy)) {
        refuse(403, "not_entitled");
        return;
      }
    }
    if (!selected.session) {
      refuse(503, "no_agent");
      return;
    }
    const record = channelCredentials.lookup(selected.session.token);
    if (!record || record.revoked) {
      refuse(403, "revoked", { extra: { bound: EDGE_REVOCATION_BOUND.name } });
      return;
    }
    if (siteBindingKey(record.sites) !== siteBindingKey(selected.session.sites)) {
      selected.session.socket.destroy();
      refuse(503, "no_agent");
      return;
    }

    // Inbound bearer never crosses the tunnel. Re-introspect write-like
    // calls here, then stamp tokenLive so the agent does not fail open.
    let tokenLive = false;
    if (EDGE_WRITE_REINTROSPECT.required && isCall && toolName && isWriteLikeCall(toolName, args)) {
      try {
        await assertLiveTokenForGovernedWrite({ identity, surface: "network" });
        tokenLive = true;
      } catch (err) {
        if (err instanceof SecurityError && err.message === GENERIC_PRINCIPAL_REFUSAL) {
          const denied = meter({
            phase: "decision",
            decision: "deny",
            reason: "not_entitled",
            requestId: null,
            tenant: selected.tenant,
            principal,
            principalKey,
            method: body?.method ?? null,
            tool: toolName,
            policyDigest,
            units: 1,
            bytesIn,
          });
          remember({
            tenant: selected.tenant,
            sub: identity.sub,
            clientId: identity.clientId,
            delegator: mapped.delegator,
            decisionId: denied?.decisionId ?? null,
            receiptId: denied?.decisionId ?? null,
            requestId: null,
            policyDigest,
            outcome: "denied",
          });
          jsonResponse(res, 200, {
            jsonrpc: "2.0",
            id: body?.id ?? null,
            result: {
              content: [{ type: "text", text: `Access denied: ${GENERIC_PRINCIPAL_REFUSAL}` }],
              isError: true,
            },
          });
          return;
        }
        throw err;
      }
    }

    const callerApproval = callerApprovalHint(args);
    let consumedApprovalId = null;
    if (approvalLedger && isCall && toolName && approvalRequired.has(toolName)) {
      const manifest = {
        digest: digestPayload({
          tool: toolName,
          tenant: selected.tenant,
          policyDigest: policyDigest || "",
        }),
      };
      if (!callerApproval) {
        const issued = approvalLedger.issue(manifest, principalKey);
        // Usage stays allow/deny (#256). A challenge is not dispatched, so
        // it meters as deny; evidence still records outcome require_approval.
        const challenged = meter({
          phase: "decision",
          decision: "deny",
          reason: "require_approval",
          requestId: null,
          tenant: selected.tenant,
          principal,
          principalKey,
          method: body?.method ?? null,
          tool: toolName,
          policyDigest,
          units: 1,
          bytesIn,
        });
        remember({
          tenant: selected.tenant,
          sub: identity.sub,
          clientId: identity.clientId,
          delegator: mapped.delegator,
          decisionId: challenged?.decisionId ?? null,
          receiptId: challenged?.decisionId ?? null,
          requestId: null,
          policyDigest,
          approvalId: issued.approvalId,
          outcome: "require_approval",
        });
        jsonResponse(res, 403, {
          error: "require_approval",
          approvalId: issued.approvalId,
        });
        return;
      }
      try {
        approvalLedger.consume(callerApproval, manifest.digest, principalKey);
        consumedApprovalId = callerApproval;
      } catch {
        refuse(403, "not_entitled");
        return;
      }
    }

    const routedIdentity = identityWithGrant(identity, {
      tenant: selected.tenant,
      actor: mapped.actor,
      delegator: mapped.delegator,
      policy: boundPolicy.policy,
    });
    const id = randomUUID();
    const waited = broker.track(id, { owner: selected.session.agentId });
    const wrote = writeFrame(selected.session.socket, {
      type: "mcp-request",
      id,
      method: req.method,
      url: "/mcp",
      headers: fanDownHeaders(req.headers),
      identity: routedIdentity,
      body: stripCallerHints(body),
      ...(tokenLive ? { tokenLive: true } : {}),
      correlation: {
        requestId: id,
        tenant: selected.tenant,
        target: selected.target,
        source: selected.source,
        ...(mapped.actor ? { actor: mapped.actor } : {}),
        ...(mapped.delegator ? { delegator: mapped.delegator } : {}),
        ...(boundPolicy.policy ? { policyDigest: boundPolicy.policy } : {}),
      },
    });
    if (!wrote) {
      broker.settle({ id, status: 503 }, { owner: selected.session.agentId });
      refuse(503, "no_agent");
      return;
    }
    const decisionRecord = meter({
      phase: "decision",
      decision: "allow",
      reason: null,
      requestId: id,
      tenant: selected.tenant,
      principal,
      principalKey,
      method: body?.method ?? null,
      tool: toolName,
      target: selected.target ?? null,
      actor: mapped.actor ?? null,
      policyDigest,
      units: 1,
      bytesIn,
    });

    function receipt(fields) {
      const usageRow = meter({
        phase: "receipt",
        requestId: id,
        decisionId: decisionRecord?.decisionId ?? null,
        tenant: selected.tenant,
        principalKey,
        durationMs: Math.max(0, now() - startedAt),
        ...fields,
      });
      remember({
        tenant: selected.tenant,
        sub: identity.sub,
        clientId: identity.clientId,
        delegator: mapped.delegator,
        decisionId: decisionRecord?.decisionId ?? null,
        receiptId: usageRow?.receiptId ?? null,
        requestId: id,
        targetRevision: fields.revisionId || fields.targetRevision,
        policyDigest,
        approvalId: consumedApprovalId,
        outcome: fields.outcome,
      });
    }

    let result;
    try {
      result = await waited;
    } catch {
      // The frame crossed; no settled response came back. The tenant may
      // have executed it — reconciliation names this chain uncertain.
      receipt({ outcome: "unknown", reason: "fan_down_failed", status: null, bytesOut: 0 });
      jsonResponse(res, 502, { error: "fan_down_failed" });
      return;
    }
    // The agent frame is unvalidated input. A status the northbound
    // listener cannot emit, or a header it refuses, is a failed receipt and
    // a 502 — never an "ok" receipt for a response nobody received.
    const status = result.status;
    const bytesOut = byteLength(result.body);
    if (!Number.isInteger(status) || status < 100 || status > 999) {
      receipt({ outcome: "failed", reason: "invalid_status", status: null, bytesOut });
      jsonResponse(res, 502, { error: "fan_down_failed" });
      return;
    }
    const headers = Object.fromEntries(
      Object.entries(forwardHeaders(result.headers ?? {}))
        .filter(([name]) => String(name).toLowerCase() !== "mcp-session-id"),
    );
    try {
      res.writeHead(status, headers);
    } catch {
      receipt({ outcome: "failed", reason: "relay_write_failed", status, bytesOut });
      if (!res.headersSent) {
        for (const name of res.getHeaderNames()) res.removeHeader(name);
        jsonResponse(res, 502, { error: "fan_down_failed" });
      } else {
        res.destroy();
      }
      return;
    }
    res.end(result.body ?? "");
    const revision = typeof result.revisionId === "string" && result.revisionId.trim()
      ? result.revisionId.trim()
      : undefined;
    receipt({
      outcome: status >= 500 ? "failed" : "ok",
      reason: null,
      status,
      bytesOut,
      ...(revision ? { revisionId: revision } : {}),
    });
  }

  /**
   * `GET /usage` — the caller's own tenant partition (#256). Authenticated
   * on the same resource server as `/mcp`; the tenant comes from
   * `auth.tenantGrants`, a `tenant` query value is a confirming hint, and
   * any other tenant is `not_entitled` with no records. 404 without a ledger.
   */
  async function serveUsage(req, res) {
    if (!usageLedger) {
      res.writeHead(404).end("Not found");
      return;
    }
    if (req.method !== "GET") {
      res.writeHead(405, { Allow: "GET" }).end("Method Not Allowed");
      return;
    }
    if (rateLimiter) {
      const verdict = rateLimiter.check(rateLimitAddressKey(resolveClientAddress(req, trustedProxies)));
      if (!verdict.allowed) {
        res.writeHead(429, { "Retry-After": String(verdict.retryAfterSec) }).end("Too Many Requests");
        return;
      }
    }
    let auth;
    try {
      auth = await authenticate(req);
    } catch {
      writeUnauthorized(res, {
        error: "invalid_token",
        errorDescription: "Token validation failed",
        resourceMetadata: inbound.resourceMetadataUrl,
      });
      return;
    }
    if (!auth.ok) {
      res.writeHead(auth.status, auth.headers).end(auth.body);
      return;
    }
    req.mcpIdentity = auth.identity;
    if (isOffboarded(auth.identity)) {
      jsonResponse(res, 403, { error: "offboarded" });
      return;
    }
    try {
      const query = new URL(String(req.url || "/usage"), "http://edge.invalid").searchParams;
      const read = readUsage({
        identity: auth.identity,
        tenantGrants: tenantGrantTable,
        tenant: query.get("tenant"),
        principalKey: query.get("principal"),
        ledger: usageLedger,
      });
      if (!read.ok) {
        jsonResponse(res, 403, { error: "not_entitled" });
        return;
      }
      markHttpAuditTenant(req, read.tenant);
      jsonResponse(res, 200, {
        tenant: read.tenant,
        records: read.records,
        reconciliation: reconcileUsage(read.records, { dropped: usageLedger.stats().dropped }),
      });
    } catch {
      console.error("[drupal-mcp-edge] usage read failed.");
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.writeHead(500).end("Internal Server Error");
    }
  }

  /**
   * `GET /assessor` — the caller's own tenant pack (#261). Authenticated
   * on the same resource server as `/mcp`; the tenant comes from
   * `auth.tenantGrants`. Controls cite the live policy digest and
   * independently anchored evidence ids; they never write `passed`.
   * 404 without an evidence ledger.
   */
  async function serveAssessor(req, res) {
    if (!evidenceLedger) {
      res.writeHead(404).end("Not found");
      return;
    }
    if (req.method !== "GET") {
      res.writeHead(405, { Allow: "GET" }).end("Method Not Allowed");
      return;
    }
    if (rateLimiter) {
      const verdict = rateLimiter.check(rateLimitAddressKey(resolveClientAddress(req, trustedProxies)));
      if (!verdict.allowed) {
        res.writeHead(429, { "Retry-After": String(verdict.retryAfterSec) }).end("Too Many Requests");
        return;
      }
    }
    let authResult;
    try {
      authResult = await authenticate(req);
    } catch {
      writeUnauthorized(res, {
        error: "invalid_token",
        errorDescription: "Token validation failed",
        resourceMetadata: inbound.resourceMetadataUrl,
      });
      return;
    }
    if (!authResult.ok) {
      res.writeHead(authResult.status, authResult.headers).end(authResult.body);
      return;
    }
    req.mcpIdentity = authResult.identity;
    if (isOffboarded(authResult.identity)) {
      jsonResponse(res, 403, { error: "offboarded" });
      return;
    }
    try {
      const query = new URL(String(req.url || "/assessor"), "http://edge.invalid").searchParams;
      const bound = resolvePolicy({ identity: authResult.identity, policies: policyTable });
      const digest = bound.policy ?? null;
      let attested = false;
      if (digest) {
        for (const session of sessions.values()) {
          if (session.attestedDigests?.has(digest)) {
            attested = true;
            break;
          }
        }
      }
      const pack = exportAssessor({
        identity: authResult.identity,
        tenantGrants: tenantGrantTable,
        tenant: query.get("tenant"),
        ledger: evidenceLedger,
        policyDigest: digest,
        attested,
      });
      if (!pack.ok) {
        jsonResponse(res, 403, { error: "not_entitled" });
        return;
      }
      markHttpAuditTenant(req, pack.tenant);
      jsonResponse(res, 200, pack);
    } catch {
      console.error("[drupal-mcp-edge] assessor export failed.");
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.writeHead(500).end("Internal Server Error");
    }
  }

  const requestHandler = createMcpRequestHandler({
    authenticate,
    ...(typeof inbound.introspect === "function" ? { introspect: inbound.introspect } : {}),
    protectedResource: inbound.protectedResource,
    resourceMetadataUrl: inbound.resourceMetadataUrl,
    auditWriter: hostedAudit,
    modernHandler: fanDown,
    // Northbound is stateless 2026-07-28 only: sessionful legacy traffic is
    // refused, so no Mcp-Session-Id ever exists in either direction.
    legacyHandler: createLegacySessionHandler({
      buildServer: () => {
        throw new Error("unreachable: legacy transport is rejected at the edge");
      },
      mode: "reject",
    }),
    rateLimiter,
    principalLimiter,
    trustedProxies,
    allowedOrigins: resolveAllowedOrigins({
      allowedOrigins: auth.allowedOrigins,
      resource: auth.resource,
      audience: auth.audience,
    }),
    allowedHosts: resolveAllowedHosts({
      allowedHosts: auth.allowedHosts,
      resource: auth.resource,
      audience: auth.audience,
      loopbackBind: isLoopbackBind(bindHost),
    }),
  });

  const auxServers = { usage: serveUsage, assessor: serveAssessor };
  function northbound(req, res) {
    if (hostedAudit) attachHttpAudit(req, res, hostedAudit);
    const path = String(req.url || "").split("?")[0];
    const aux = EDGE_NORTHBOUND_AUX_ROUTES.find((route) => route.path === path);
    if (aux) {
      void auxServers[aux.serve](req, res);
      return;
    }
    void requestHandler(req, res);
  }
  const northServer = hasTls
    ? createHttpsServer(tls, northbound) // same tls object; no extra group options
    : createHttpServer(northbound);

  const channelAddr = await listen(channelServer, agentBindHost, agentPort, "edge-agent-channel");
  const northAddr = await listen(northServer, bindHost, port, "edge-northbound");

  function listen(server, host, wantedPort, role) {
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(wantedPort, host, () => {
        const address = server.address();
        const bound = { host: address.address, port: address.port };
        ledger?.recordListen(role, bound);
        resolve(bound);
      });
    });
  }

  /**
   * Destroy one grant-resolved tenant after a fail-closed export probe.
   * Revoke and destroy rows are anchored only after teardown succeeds.
   * Laboratory offboard, not hosted admission.
   *
   * @param {object} params
   * @param {string} [params.tenant] Confirming hint only. Authority is the
   *   unique grant. A hint that does not match, or more than one grant,
   *   is `not_entitled`.
   * @param {{clientId?: string, sub?: string, jti?: string}} params.identity
   * @returns {Promise<{ok: true, export: object}|{ok: true, already: true}|{ok: false, reason: string}>}
   */
  async function offboardTenant({ tenant, identity } = {}) {
    if (isOffboarded(identity)) {
      return { ok: true, already: true };
    }
    // The row this caller routes by: their `sub` row, else the client row.
    const grantKey = principalGrantKey(tenantGrantTable, identity);
    if (!grantKey) {
      return { ok: false, reason: "not_entitled" };
    }
    if (!evidenceLedger || !anchorClient) {
      return { ok: false, reason: "export_unavailable" };
    }
    const granted = normalizeGrantIdList(principalGrantRow(tenantGrantTable, identity));
    if (granted.length !== 1) {
      return { ok: false, reason: "not_entitled" };
    }
    const tenantId = granted[0];
    const hint = typeof tenant === "string" ? tenant.trim() : "";
    if (hint && hint !== tenantId) {
      return { ok: false, reason: "not_entitled" };
    }

    const bound = resolvePolicy({ identity, policies: policyTable });
    const digest = bound.policy ?? null;
    let attested = false;
    if (digest) {
      for (const session of sessions.values()) {
        if (session.attestedDigests?.has(digest)) {
          attested = true;
          break;
        }
      }
    }

    try {
      const probe = exportAssessor({
        identity,
        tenantGrants: tenantGrantTable,
        tenant: tenantId,
        ledger: evidenceLedger,
        policyDigest: digest,
        attested,
      });
      if (!probe?.ok) {
        return { ok: false, reason: "export_unavailable" };
      }
    } catch {
      return { ok: false, reason: "export_unavailable" };
    }

    if (identity.jti && typeof inbound.revoke === "function") {
      const revoked = inbound.revoke(identity.jti);
      if (!revoked?.ok) {
        return { ok: false, reason: "destroy_failed" };
      }
    }

    if (typeof channelCredentials.destroy !== "function") {
      return { ok: false, reason: "destroy_failed" };
    }
    const destroyed = channelCredentials.destroy(tenantId);
    if (!destroyed.ok && destroyed.reason !== "missing_agent") {
      return { ok: false, reason: destroyed.reason || "destroy_failed" };
    }

    const session = sessions.get(tenantId);
    if (session) {
      broker.rejectByOwner(tenantId, new Error("Tenant offboarded."));
      session.socket.destroy();
      sessions.delete(tenantId);
    }
    if (typeof approvalLedger?.purge === "function") {
      approvalLedger.purge();
    }

    try {
      await rememberNow({
        tenant: tenantId,
        sub: identity.sub,
        clientId: identity.clientId,
        decisionId: randomUUID(),
        requestId: null,
        policyDigest: digest,
        outcome: "revoked",
      });
      await rememberNow({
        tenant: tenantId,
        sub: identity.sub,
        clientId: identity.clientId,
        decisionId: randomUUID(),
        requestId: null,
        policyDigest: digest,
        outcome: "destroyed",
      });
    } catch {
      return { ok: false, reason: "export_unavailable" };
    }

    let snapshot;
    try {
      snapshot = exportAssessor({
        identity,
        tenantGrants: tenantGrantTable,
        tenant: tenantId,
        ledger: evidenceLedger,
        policyDigest: digest,
        attested,
      });
    } catch {
      return { ok: false, reason: "export_unavailable" };
    }
    if (!snapshot?.ok) {
      return { ok: false, reason: "export_unavailable" };
    }

    delete tenantGrantTable[grantKey];
    delete grantTable[grantKey];
    tombstones.set(grantKey, { tenant: tenantId, at: now() });
    return { ok: true, export: snapshot };
  }

  const scheme = hasTls ? "https" : "http";
  let closed = false;
  return {
    northboundUrl: `${scheme}://${northAddr.host}:${northAddr.port}/mcp`,
    port: northAddr.port,
    agentPort: channelAddr.port,
    resourceMetadataUrl: inbound.resourceMetadataUrl,
    offboardTenant,
    get hasAgent() {
      return sessions.size > 0;
    },
    get agentId() {
      if (sessions.size !== 1) return null;
      return sessions.keys().next().value;
    },
    get agentIds() {
      return [...sessions.keys()];
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const entry of sessions.values()) entry.socket.destroy();
      sessions.clear();
      broker.rejectAll(new Error("Relay edge closed."));
      await closeServer(channelServer);
      await closeServer(northServer);
    },
  };
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
