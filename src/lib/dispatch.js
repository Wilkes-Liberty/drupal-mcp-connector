/**
 * Tool dispatch — the security middleware and the tools/call entry point.
 *
 * Lives outside src/index.js (which boots a transport on import) so the
 * gate order — source governance first, then per-site security assertions,
 * then the handler — is testable per tool and per backend. Every tool call,
 * whichever backend or bridge it ends up on, flows through here: denial in
 * this module is denial on every path, with no ungoverned fallback below it.
 */

import { markHttpAuditToolOutcome } from "./http-audit.js";
import { getSiteConfig, listSiteNames } from "./config.js";
import { resolveSecurityConfig, assertNotReadOnly,
  assertDestructiveAllowed, assertGraphqlMutationAllowed,
  SecurityError } from "./security.js";
import { toolError, toolResult, toolResultData } from "./errors.js";
import { BackendCapabilityError, BackendResolutionError } from "./backends/errors.js";
import { inferOperation, isWriteLikeCall } from "./operations.js";
import {
  assertFrozenPrincipal,
  GENERIC_PRINCIPAL_REFUSAL,
} from "./principal-context.js";
import { assertLiveTokenForGovernedWrite } from "./write-introspect.js";
import {
  activeInFlightRegistry,
  inFlightKeysFromIdentity,
} from "./in-flight.js";
import { ensureTextFormatContext, toolNeedsTextFormatContext } from "./text-format-context.js";
import { assertSourceGovernance, GovernanceError } from "./governance.js";
import {
  assertPrincipalEntitlement, callerTargetHints, DIAGNOSTIC_TOOLS,
  getRequestAuthSession, getRequestIdentity, getRequestPrincipalContext,
  getRequestSurface, principalHasScope, resolveAuthoritativeTarget,
  runWithIdentity,
} from "./principal.js";
import { networkToolScopeDenial } from "./tool-scopes.js";
import { assertExplicitSiteForWrite, withResolvedTarget } from "./site-target.js";
import { buildDataFlowContext, consumeBudgetIfEnforced, runWithDataFlow } from "./data-flow.js";
import { allHandlers } from "../tools/index.js";

/** Caller fields that may influence dispatch. SDK context is not on this list. */
const DISPATCH_CONTEXT_KEYS = Object.freeze([
  "identity", "sites", "grants", "defaultSite", "siteNames", "headers", "moduleTool", "surface",
]);

/**
 * Copy only allowlisted dispatch fields. SDK `mcpReq` / `principalContext`
 * never become principal authority.
 *
 * @param {object} [context]
 * @returns {object}
 */
function pickDispatchContext(context = {}) {
  const bag = new Map(Object.entries(context ?? {}));
  return Object.fromEntries(
    DISPATCH_CONTEXT_KEYS
      .filter((key) => bag.has(key) && bag.get(key) !== undefined)
      .map((key) => [key, bag.get(key)]),
  );
}

/**
 * ALS identity wins when a request session exists. Tests without a session
 * may still pass `context.identity`.
 *
 * @param {object} [context]
 * @returns {object|null}
 */
function resolveDispatchIdentity(context = {}) {
  const session = getRequestAuthSession();
  if (session) return session.identity;
  if (Object.hasOwn(context, "identity")) return context.identity;
  return getRequestIdentity();
}

/**
 * @param {object} [context]
 * @returns {"network"|null}
 */
function resolveDispatchSurface(context = {}) {
  const session = getRequestAuthSession();
  if (session?.surface) return session.surface;
  if (Object.hasOwn(context, "surface")) return context.surface;
  if (session) return session.surface;
  return getRequestSurface();
}

/**
 * Track this tool call so a kill can abort it. Local operator / unkeyed
 * identities are not registered (nothing to cancel).
 *
 * @param {object|null} identity
 * @returns {{end: () => void, signal?: AbortSignal}}
 */
function beginToolFlight(identity) {
  const keys = inFlightKeysFromIdentity(identity);
  if (!keys) return { end() {} };
  return activeInFlightRegistry().begin(keys);
}

/**
 * True when the throw is the generic principal deny, including an abort
 * whose reason is that deny.
 *
 * @param {*} err
 * @returns {boolean}
 */
function isPrincipalDenial(err) {
  if (!err) return false;
  if (err instanceof SecurityError && err.message === GENERIC_PRINCIPAL_REFUSAL) return true;
  if (err.message === GENERIC_PRINCIPAL_REFUSAL) return true;
  const reason = err.cause ?? err.reason;
  if (reason instanceof SecurityError && reason.message === GENERIC_PRINCIPAL_REFUSAL) return true;
  if (reason === GENERIC_PRINCIPAL_REFUSAL) return true;
  return false;
}

/**
 * Resolve every configured site that CAN resolve, skipping the ones that
 * throw. A site can legitimately be unresolvable on purpose — the break-glass
 * tier keeps its credential absent to stay inert — and discovery must treat
 * such a site as simply unable to serve tools, never let it kill tools/list
 * for everyone (the 2.4.0 regression). Execution against an unresolvable
 * site still surfaces its own descriptive error at call time.
 *
 * @returns {Array<object>} Resolved site configs.
 */
export function listResolvableSiteConfigs() {
  return listSiteNames().flatMap((name) => {
    try {
      return [getSiteConfig(name)];
    } catch {
      return [];
    }
  });
}

/**
 * Resolve which site this call addresses and how that name was chosen.
 * Returns null for tools that do not address a single site (`list_sites`,
 * unscoped `governance_status`).
 *
 * @param {string} toolName
 * @param {object} rawArgs Caller arguments before any rewrite.
 * @param {object} [context]
 * @returns {?{site: object, source: string, name: string}}
 * @throws {SecurityError}
 */
function resolveCallTarget(toolName, rawArgs, context = {}) {
  if (toolName === "drupal_list_sites") return null;
  if (toolName === "drupal_governance_status" && callerTargetHints(rawArgs).length === 0) {
    return null;
  }

  const identity = resolveDispatchIdentity(context);
  if (identity) {
    if (context.moduleTool) {
      if (!principalHasScope(identity, context.moduleTool.scope)) {
        throw new SecurityError("Not entitled to invoke this module tool.");
      }
      return resolveAuthoritativeTarget(rawArgs, identity,
        context.sites ?? listResolvableSiteConfigs(), {
          grants: context.grants, defaultSite: context.defaultSite,
        });
    }
    return assertPrincipalEntitlement({
      toolName,
      args: rawArgs,
      identity,
      sites: context.sites ?? listResolvableSiteConfigs(),
      grants: context.grants,
      defaultSite: context.defaultSite,
    });
  }

  const hints = callerTargetHints(rawArgs);
  const unique = [...new Set(hints.map((hint) => hint.value))];
  if (unique.length > 1) {
    throw new SecurityError(
      "Conflicting caller target hints do not select a single target.",
    );
  }
  const source = unique.length === 1 ? "hint" : "default";
  const site = getSiteConfig(unique[0]);
  return { site, source, name: site._name };
}

/**
 * Derive the entity type a tool acts on, for destructive-allow assertions.
 *
 * @param {string} toolName - The MCP tool name.
 * @param {object} args     - The tool arguments.
 * @returns {string} Explicit args.entityType when present, else the suffix
 *   parsed from the tool name (e.g. "node" from "drupal_delete_node"),
 *   falling back to "entity".
 */
function extractEntityType(toolName, args) {
  if (args?.entityType) return args.entityType;
  const m = toolName.match(/^drupal_(?:delete|create|update|get|list)_(.+)$/);
  return m ? m[1] : "entity";
}

/**
 * Apply per-site governance and security assertions before dispatching.
 *
 * @param {string}   toolName - The MCP tool name.
 * @param {object}   args     - Tool arguments (may carry `site`, `id`, etc.).
 * @param {Function} handler  - The resolved tool handler.
 * @param {object}   [context] Optional inbound identity / grant overrides (tests).
 * @returns {Promise<*>} The handler's result.
 * @throws {GovernanceError} If the site requires source governance and the
 *   contract is not verified — checked FIRST, so no assertion below can be
 *   read as an ungoverned fallback verdict.
 * @throws {SecurityError} If the resolved policy forbids the inferred operation.
 */
export async function securityMiddleware(toolName, args, handler, context = {}) {
  const rawArgs = args ?? {};
  const identity = resolveDispatchIdentity(context);
  const surface = resolveDispatchSurface(context);
  const sealed = assertFrozenPrincipal({
    identity,
    surface,
    args: rawArgs,
    headers: context.headers,
    principalContext: getRequestPrincipalContext(),
  });
  if (context && typeof context === "object") {
    context.principalContext = sealed;
  }
  // Forward the verified principal unchanged. Never merge caller fields.
  let nextArgs = rawArgs;

  const resolved = resolveCallTarget(toolName, rawArgs, { ...context, identity });
  if (context && typeof context === "object") {
    context.resolvedTarget = resolved;
  }
  assertExplicitSiteForWrite(
    toolName,
    rawArgs,
    resolved,
    context.siteNames ?? listSiteNames(),
  );

  if (resolved) {
    // Authoritative name plus the real source. Injecting `site` alone would
    // make whoami report source:"hint" for a defaulted call (#167 / identity path).
    nextArgs = { ...rawArgs, site: resolved.name, _resolvedSource: resolved.source };
  }

  // Tools with no site context skip per-site checks. governance_status
  // without a hint reports every granted/configured site and must not
  // resolve (or fail on) the configured default first.
  if (toolName === "drupal_list_sites") return handler(nextArgs);
  if (toolName === "drupal_governance_status" && !nextArgs.site) {
    return handler(nextArgs);
  }

  const site = getSiteConfig(nextArgs.site);

  const assertCallAllowed = async () => {
    // Source-governance gate (#176). The diagnostic tools stay callable while
    // governance fails — they are how an operator learns which condition failed.
    if (!DIAGNOSTIC_TOOLS.has(toolName)) {
      await assertSourceGovernance(site);
    }

    const sec  = resolveSecurityConfig(site);
    const op   = inferOperation(toolName);

    if (op === "delete") {
      assertDestructiveAllowed(sec, extractEntityType(toolName, nextArgs), nextArgs?.id ?? "?");
      assertNotReadOnly(sec, toolName);
    } else if (op === "write") {
      assertNotReadOnly(sec, toolName);
    } else if (op === "graphql" && nextArgs?.query) {
      assertGraphqlMutationAllowed(sec, nextArgs.query);
    }
  };

  if (!resolved) {
    await assertCallAllowed();
    return handler(nextArgs);
  }

  const flow = buildDataFlowContext({
    identity,
    target: { name: resolved.name, baseUrl: site.baseUrl, source: resolved.source },
    site,
  });
  return runWithDataFlow(flow, async () => {
    await assertCallAllowed();
    // Content-tier tokens cannot read field_config. Load Sentinel's schema
    // before a handler that resolves text formats (#429). Other writes do
    // not wait. A miss leaves the historical unknown-list path in place.
    if (toolNeedsTextFormatContext(toolName)) {
      await ensureTextFormatContext(site);
    }
    // Charge only after governance and policy gates pass, so an outage or a
    // local deny cannot exhaust the window. Diagnostics do not consume.
    if (!DIAGNOSTIC_TOOLS.has(toolName)) {
      consumeBudgetIfEnforced("chained_action");
    }
    if (isWriteLikeCall(toolName, nextArgs)) {
      await assertLiveTokenForGovernedWrite({ identity, surface });
    }
    return handler(nextArgs);
  });
}

function principalDenyEnvelope() {
  markHttpAuditToolOutcome("denied");
  return { content: [{ type: "text", text: `Access denied: ${GENERIC_PRINCIPAL_REFUSAL}` }], isError: true };
}

/**
 * Serve one MCP tools/call request: resolve the handler, run the middleware,
 * translate known error classes into clear, non-leaky isError envelopes.
 *
 * @param {string} name - The MCP tool name.
 * @param {object} args - The tool arguments.
 * @param {object} [context] Optional inbound identity / grant overrides.
 * @returns {Promise<object>} An MCP tool result payload.
 */
export async function callTool(name, args, context = {}) {
  // eslint-disable-next-line security/detect-object-injection -- name is an MCP tool name from validated schema; allHandlers is a closed dispatch table built at startup
  const handler = allHandlers[name];
  const identity = resolveDispatchIdentity(context);
  let flight;
  try {
    flight = beginToolFlight(identity);
  } catch (err) {
    if (isPrincipalDenial(err)) {
      return principalDenyEnvelope();
    }
    throw err;
  }
  const session = getRequestAuthSession();

  const invoke = async () => {
    try {
      if (getRequestSurface() === "network" && getRequestIdentity() === null) {
        throw new SecurityError("Unauthenticated network request.");
      }
      if (getRequestSurface() === "network") {
        const denial = networkToolScopeDenial(name);
        if (denial) throw new SecurityError(denial);
      }
      if (!handler) {
        return toolError(new Error(
          `Unknown tool "${name}". Call drupal_list_entity_types to discover available resources.`
        ));
      }
      const ctx = pickDispatchContext(context);
      ctx.identity = identity;
      ctx.surface = resolveDispatchSurface(context);
      const result = await securityMiddleware(name, args ?? {}, handler, ctx);
      return toolResult(withResolvedTarget(result, ctx.resolvedTarget));
    } catch (err) {
      if (isPrincipalDenial(err)) {
        return principalDenyEnvelope();
      }
      // Translate known error classes into clear, non-leaky isError responses;
      // anything else falls through to toolError for a generic envelope.
      if (err instanceof GovernanceError) {
        return { content: [{ type: "text", text: `Source governance unavailable: ${err.message}` }], isError: true };
      }
      if (err instanceof SecurityError) {
        if (isPrincipalDenial(err)) return principalDenyEnvelope();
        markHttpAuditToolOutcome("denied");
        return { content: [{ type: "text", text: `Access denied: ${err.message}` }], isError: true };
      }
      if (err instanceof BackendCapabilityError) {
        return { content: [{ type: "text", text: `Not supported by this site's backend: ${err.message}` }], isError: true };
      }
      if (err instanceof BackendResolutionError) {
        return { content: [{ type: "text", text: `Backend resolution failed: ${err.message}` }], isError: true };
      }
      return toolError(err);
    }
  };

  try {
    if (flight.signal) {
      return await runWithIdentity(identity, invoke, {
        surface: resolveDispatchSurface(context) ?? session?.surface ?? null,
        bearer: session?.bearer ?? null,
        introspect: session?.introspect ?? null,
        principalContext: session?.principalContext ?? null,
        abortSignal: flight.signal,
        tokenLive: session?.tokenLive === true,
      });
    }
    return await invoke();
  } finally {
    flight.end();
  }
}

/**
 * Run a read tool through {@link callTool} and unwrap the MCP envelope.
 * `resources/read` uses this so those URIs cannot skip middleware.
 * Success prefers `structuredContent` via {@link toolResultData}; isError
 * still unwraps the text envelope (deny paths have no structuredContent).
 *
 * @param {string} name Tool name.
 * @param {object} args Tool arguments.
 * @param {object} [context] Optional inbound identity / grant overrides.
 * @returns {Promise<*>} The tool payload.
 * @throws {Error} When the tool is missing, denied, or returns isError.
 */
export async function invokeReadTool(name, args, context = {}) {
  const result = await callTool(name, args, context);
  if (result?.isError) {
    throw new Error(result.content?.[0]?.text ?? `Tool "${name}" failed`);
  }
  const data = toolResultData(result);
  // structuredContent: null is a valid payload (e.g. get-by-id miss).
  // toolResultData returns null (never undefined) when both are absent.
  if (result?.structuredContent === undefined && data === null) {
    throw new Error(`Tool "${name}" returned no payload`);
  }
  return data;
}
