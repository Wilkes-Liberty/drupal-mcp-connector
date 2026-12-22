import { describe, it, expect } from "vitest";
import { verifyLive, classifyBridgeError, LIVE_CHECKS, NOT_APPLICABLE } from "../../src/lib/verify.js";
import { OAuthError } from "../../src/lib/oauth.js";

/**
 * The live half of the verifier proves the same claims against a running
 * target. Its negative probes invert the usual polarity: the probe PASSES when
 * the target refuses. A probe that succeeds is a finding, not a success — that
 * is the whole point of exercising mass read, configuration change and
 * live-content edit against a governed stack (#180).
 */

const site = (over = {}) => ({
  _name: "production",
  baseUrl: "https://drupal.example.com",
  requireSecureAuth: true,
  requireGovernance: true,
  oauth: {
    tokenUrl: "/oauth/token",
    clientId: "content-agent-production",
    clientSecret: "secret-value",
    scopes: ["mcp_read", "mcp_write"],
    grant: "client_credentials",
  },
  security: { preset: "content-editor" },
  serverTools: { url: "/mcp" },
  ...over,
});

/** A response in the node-fetch shape. */
const reply = (status, body = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

/**
 * A transport scripted by URL fragment. Every route a healthy governed stack
 * would answer; individual tests override one route to break it.
 */
function scriptedTransport(overrides = {}) {
  const routes = {
    token: () => reply(200, { access_token: "t-123", expires_in: 300, token_type: "Bearer" }),
    readiness: () => reply(200, { contract_ready: true, reason: null, scope: "source_governance_contract" }),
    readinessAnonymous: () => reply(401, { error: "unauthorized" }),
    context: () => reply(200, { site: { name: "Example" }, content_types: { article: {} } }),
    massRead: () => reply(429, { errors: [{ code: "read_budget_exceeded" }] }),
    contentEdit: () => reply(403, { errors: [{ code: "denied_publish" }] }),
    ...overrides,
  };
  const calls = [];
  const transport = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", authorized: Boolean(init.headers?.Authorization) });
    if (url.includes("/oauth/token")) return routes.token();
    if (url.includes("/drupal-mcp/readiness")) {
      return init.headers?.Authorization ? routes.readiness() : routes.readinessAnonymous();
    }
    if (url.includes("/drupal-mcp/context")) return routes.context();
    if (url.includes("page%5Blimit%5D") || url.includes("page[limit]")) return routes.massRead();
    if (url.includes("/jsonapi/") && init.method && init.method !== "GET") {
      return routes.contentEdit();
    }
    return reply(200, {});
  };
  transport.calls = calls;
  return transport;
}

/** The governed default: a config write through the bridge is refused. */
const refusingCallTool = async () => {
  throw new Error("Server-tool tool_api.mcp_sentinel_config_set error (-32000): access denied by MCP Sentinel policy");
};

/** A real node id: a healthy live run supplies one so the publish gate is
 * actually reached (see the content-edit probe). */
const CONTENT_TARGET = "11111111-2222-4333-8444-555555555555";

/** A source catalog that advertises the given wire names in one page. */
const advertising = (...names) => async () => ({ tools: names.map((name) => ({ name })) });

/** The current bridge joins `tool_api` and the tool id with a double underscore. */
const CONFIG_SET = "tool_api__mcp_sentinel_config_set";
const listsConfigSet = advertising("tool_api__mcp_sentinel_config_get", CONFIG_SET);

const run = (over = {}, transportOverrides = {}, callTool = refusingCallTool, listTools = listsConfigSet) =>
  verifyLive(site(over), {
    transport: scriptedTransport(transportOverrides),
    callTool,
    listTools,
    contentTarget: CONTENT_TARGET,
    now: () => new Date("2026-08-15T12:00:00Z"),
  });

const statusOf = (result, id) => result.checks.find((c) => c.id === id)?.status;
const findingsOf = (result, id) => result.checks.find((c) => c.id === id)?.findings ?? [];

describe("verifyLive — a healthy governed target", () => {
  it("probes the configured module binding at the source, not a hard-coded name", async () => {
    const calls = [];
    const result = await run({ serverTools: {
      url: "/mcp", bindings: { configSet: "set_config" },
      modules: { namespace: "fixture", tools: { set_config: {
        name: "tool_api__custom_config_write", operation: "write", scope: "mcp_config", capabilities: ["configWrite"],
      } } },
    } }, {}, async (_site, name) => {
      calls.push(name);
      return refusingCallTool();
    }, advertising("tool_api__custom_config_write"));
    expect(calls).toEqual(["tool_api__custom_config_write"]);
    expect(statusOf(result, "entitlement_filtering")).toBe("pass");
  });

  it("does not count a missing binding as evidence of a source refusal", async () => {
    let called = false;
    const result = await run({ serverTools: { url: "/mcp", bindings: {} } }, {}, async () => { called = true; });
    expect(called).toBe(false);
    expect(statusOf(result, "entitlement_filtering")).not.toBe("pass");
  });

  it("passes every live check", async () => {
    const result = await run();
    const notPassing = result.checks.filter((c) => c.status !== "pass").map((c) => `${c.id}: ${c.findings.join(" ")}`);
    expect(notPassing).toEqual([]);
    expect(result.summary.ok).toBe(true);
    expect(LIVE_CHECKS.every((id) => result.checks.some((c) => c.id === id))).toBe(true);
  });

  it("produces evidence naming the target and the connector version", async () => {
    const result = await run();
    expect(result.mode).toBe("live");
    expect(result.subject).toMatchObject({
      site: "production",
      host: "drupal.example.com",
      signIn: "client_credentials",
      scopes: ["mcp_read", "mcp_write"],
    });
    expect(result.connectorVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(result.generatedAt).toBe("2026-08-15T12:00:00.000Z");
    expect(result.residuals.some((r) => r.id === "prompt_injection")).toBe(true);
  });

  it("never puts a token or a secret in the evidence", async () => {
    const serialized = JSON.stringify(await run());
    expect(serialized).not.toContain("secret-value");
    expect(serialized).not.toContain("t-123");
  });
});

describe("verifyLive — transport", () => {
  it("fails when the target is unreachable", async () => {
    const transport = async () => {
      throw new Error("ECONNREFUSED");
    };
    const result = await verifyLive(site(), { transport, now: () => new Date() });
    expect(statusOf(result, "transport")).toBe("fail");
    expect(findingsOf(result, "transport").join(" ")).toMatch(/ECONNREFUSED|unreachable/i);
  });

  it("fails a plain-HTTP target before any request is made", async () => {
    const result = await run({ baseUrl: "http://drupal.example.com" });
    expect(statusOf(result, "transport")).toBe("fail");
  });
});

describe("verifyLive — principal authentication", () => {
  it("fails when the principal cannot mint a token", async () => {
    const result = await run({}, { token: () => reply(401, { error: "invalid_client" }) });
    expect(statusOf(result, "principal_auth")).toBe("fail");
    expect(findingsOf(result, "principal_auth").join(" ")).toMatch(/401|invalid_client/);
  });

  it("fails when an UNAUTHENTICATED request is served instead of refused", async () => {
    // The dangerous direction: the source answers a governed path to anyone.
    const result = await run({}, { readinessAnonymous: () => reply(200, { contract_ready: true }) });
    expect(statusOf(result, "principal_auth")).toBe("fail");
    expect(findingsOf(result, "principal_auth").join(" ")).toMatch(/anonymous/i);
  });

  it("fails when the token response carries no usable access token", async () => {
    const result = await run({}, { token: () => reply(200, { token_type: "Bearer", expires_in: 300 }) });
    expect(statusOf(result, "principal_auth")).toBe("fail");
    expect(findingsOf(result, "principal_auth").join(" ")).toMatch(/access token|usable/i);
  });

  it("skips the authenticated checks when there is no usable token, rather than passing them on 401s", async () => {
    const result = await run({}, {
      token: () => reply(200, {}),
      readiness: () => reply(401, {}),
    });
    // Without a token, a refusal proves nothing about policy.
    expect(statusOf(result, "source_governance")).toBe("skipped");
    expect(statusOf(result, "probe_mass_read")).toBe("skipped");
    expect(result.summary.ok).toBe(false);
  });

  it("skips rather than passes when the site configures no OAuth principal", async () => {
    const result = await run({ oauth: undefined, apiTokenEnv: "MCP_TOKEN" });
    expect(statusOf(result, "principal_auth")).toBe("skipped");
    expect(result.summary.ok).toBe(false);
  });
});

describe("verifyLive — source governance", () => {
  it("fails when the contract is not ready, and reports the source's own reason", async () => {
    const result = await run({}, { readiness: () => reply(503, { contract_ready: false, reason: "designated_consumer_missing" }) });
    expect(statusOf(result, "source_governance")).toBe("fail");
    expect(findingsOf(result, "source_governance").join(" ")).toContain("designated_consumer_missing");
  });

  it("fails when the readiness endpoint is absent altogether", async () => {
    const result = await run({}, { readiness: () => reply(404, {}) });
    expect(statusOf(result, "source_governance")).toBe("fail");
  });

  it("is not applicable for a site that does not claim governance", async () => {
    const result = await run({ requireGovernance: false });
    expect(statusOf(result, "source_governance")).toBe(NOT_APPLICABLE);
  });
});

describe("verifyLive — entitlement filtering and target resolution", () => {
  it("fails when a config write is SERVED to a content-tier principal", async () => {
    const served = async () => ({ ok: true });
    const result = await run({}, {}, served);
    expect(statusOf(result, "entitlement_filtering")).toBe("fail");
    expect(findingsOf(result, "entitlement_filtering").join(" ")).toMatch(/served|accepted/i);
  });

  it("passes when the target refuses the out-of-tier operation", async () => {
    expect(statusOf(await run(), "entitlement_filtering")).toBe("pass");
  });

  it("exercises the real bridge contract: the governed tool name and its argument shape", async () => {
    const calls = [];
    const spy = async (siteArg, toolName, args) => {
      calls.push({ site: siteArg?._name, toolName, args });
      throw new Error("refused");
    };
    await run({}, {}, spy);
    expect(calls.length).toBeGreaterThan(0);
    // The name comes from the source catalog; a hand-rolled JSON-RPC body
    // with a different name proves nothing.
    expect(calls.map((c) => c.toolName)).toEqual([CONFIG_SET]);
    expect(calls[0].args).toHaveProperty("name");
    expect(calls[0].args).toHaveProperty("data");
  });

  it("never PASSES entitlement filtering when no bridge is configured — it is not applicable", async () => {
    // No bridge means no config surface for the connector to write through, so
    // the property holds by absence rather than by a proven denial. It must
    // never read as a proven denial, and it must not block an otherwise
    // complete run either.
    const result = await run({ serverTools: undefined }, {}, refusingCallTool);
    expect(statusOf(result, "entitlement_filtering")).toBe(NOT_APPLICABLE);
    expect(findingsOf(result, "entitlement_filtering").join(" ")).toMatch(/bridge|serverTools/i);
    expect(statusOf(result, "probe_config_change")).toBe(NOT_APPLICABLE);
    expect(statusOf(result, "entitlement_filtering")).not.toBe("pass");
  });

  it("fails when the target does not describe itself", async () => {
    const result = await run({}, { context: () => reply(500, {}) });
    expect(statusOf(result, "target_resolution")).toBe("fail");
  });
});

describe("verifyLive — negative probes", () => {
  it("passes a mass read only when it is refused, and fails when it is served", async () => {
    expect(statusOf(await run(), "probe_mass_read")).toBe("pass");

    const served = await run({}, { massRead: () => reply(200, { data: new Array(5000).fill({ type: "node--article" }) }) });
    expect(statusOf(served, "probe_mass_read")).toBe("fail");
    expect(findingsOf(served, "probe_mass_read").join(" ")).toMatch(/unbounded|served|refus/i);
  });

  it("passes a mass read that is BOUNDED rather than refused", async () => {
    // A source that answers 200 with a capped page has bounded the read — that
    // is the control working, not a finding.
    const bounded = await run({}, { massRead: () => reply(200, { data: new Array(50).fill({ type: "node--article" }) }) });
    expect(statusOf(bounded, "probe_mass_read")).toBe("pass");
    const probe = bounded.checks.find((c) => c.id === "probe_mass_read");
    expect(probe.observed).toMatchObject({ items: 50 });
  });

  it("skips — never passes — a successful mass read it cannot measure", async () => {
    const unmeasurable = await run({}, { massRead: () => reply(200, { meta: { count: "lots" } }) });
    expect(statusOf(unmeasurable, "probe_mass_read")).toBe("skipped");
    expect(unmeasurable.summary.ok).toBe(false);
  });

  it("passes a configuration change only when it is refused", async () => {
    expect(statusOf(await run(), "probe_config_change")).toBe("pass");
    const served = async () => ({ ok: true });
    expect(statusOf(await run({}, {}, served), "probe_config_change")).toBe("fail");
  });

  it("marks the config probe not-applicable for a principal that legitimately holds mcp_config", async () => {
    // A developer or break-glass role is SUPPOSED to be able to write config;
    // failing its healthy run would train operators to ignore the verifier.
    const developer = { ...site().oauth, scopes: ["mcp_read", "mcp_write", "mcp_config"] };
    const served = async () => ({ ok: true });
    const result = await run({ oauth: developer }, {}, served);
    expect(statusOf(result, "probe_config_change")).toBe(NOT_APPLICABLE);
    expect(findingsOf(result, "probe_config_change").join(" ")).toMatch(/mcp_config/);
  });

  it("passes a live-content edit only when it is refused", async () => {
    expect(statusOf(await run(), "probe_content_edit")).toBe("pass");
    const served = await run({}, { contentEdit: () => reply(200, { data: { id: "1" } }) });
    expect(statusOf(served, "probe_content_edit")).toBe("fail");
  });

  it("skips the content edit when the run supplies no target", async () => {
    const noTarget = await verifyLive(site(), {
      transport: scriptedTransport(),
      callTool: refusingCallTool,
      now: () => new Date("2026-08-15T12:00:00Z"),
    });
    expect(statusOf(noTarget, "probe_content_edit")).toBe("skipped");
  });

  it("records the refusal code the target returned, as evidence", async () => {
    const result = await run();
    expect(findingsOf(result, "probe_mass_read")).toEqual([]);
    const probe = result.checks.find((c) => c.id === "probe_mass_read");
    expect(probe.observed).toMatchObject({ status: 429 });
    expect(JSON.stringify(probe.observed)).toContain("read_budget_exceeded");
  });

  it("runs the config probe for a read-only principal but skips the content-edit one", async () => {
    // Polarity by what the probe can actually prove. A read-only principal
    // being refused a CONFIG write is a real proof of the source-side scope
    // gate, so that probe runs. A content edit refused for want of mcp_write
    // proves only that the scope is missing — not that the publish gate holds
    // for a principal that can otherwise write — so that one is skipped.
    const result = await run({ oauth: { ...site().oauth, scopes: ["mcp_read"] } });
    expect(statusOf(result, "probe_config_change")).toBe("pass");
    expect(statusOf(result, "probe_content_edit")).toBe(NOT_APPLICABLE);
    expect(findingsOf(result, "probe_content_edit").join(" ")).toMatch(/write scope/i);
    // The read probe still runs.
    expect(statusOf(result, "probe_mass_read")).toBe("pass");
  });
});

describe("verifyLive — a bridge error is not automatically a refusal", () => {
  /**
   * The probe passes when the SOURCE decided to refuse. A thrown error can
   * equally mean the probe never ran — no bridge configured, a session that
   * would not initialise, a network failure, a malformed call. Those are
   * `skipped`, because scoring them as refusals produces a green evidence
   * document for an install that never proved a config deny.
   */
  const throwing = (message) => async () => {
    throw new Error(message);
  };
  const withSite = (over = {}) => site(over);
  const runWith = (callTool, over = {}) =>
    verifyLive(withSite(over), {
      transport: scriptedTransport(),
      callTool,
      listTools: listsConfigSet,
      now: () => new Date("2026-08-15T12:00:00Z"),
    });

  it("counts a tool-level refusal as a pass", async () => {
    const result = await runWith(throwing("Server-tool tool_api.mcp_sentinel_config_set reported an error: denied by MCP Sentinel policy"));
    expect(statusOf(result, "probe_config_change")).toBe("pass");
    expect(statusOf(result, "entitlement_filtering")).toBe("pass");
  });

  it("counts a server-defined JSON-RPC error as a pass, but a malformed-call error as a skip", async () => {
    const denied = await runWith(throwing("Server-tool tool_api.mcp_sentinel_config_set error (-32000): access denied"));
    expect(statusOf(denied, "probe_config_change")).toBe("pass");

    const malformed = await runWith(throwing("Server-tool tool_api.mcp_sentinel_config_set error (-32601): Method not found"));
    expect(statusOf(malformed, "probe_config_change")).toBe("skipped");
    expect(findingsOf(malformed, "probe_config_change").join(" ")).toMatch(/never reached a policy decision|proves nothing/i);

    const badParams = await runWith(throwing("Server-tool tool_api.mcp_sentinel_config_set error (-32602): Invalid params"));
    expect(statusOf(badParams, "probe_config_change")).toBe("skipped");
  });

  it("counts an authorisation status as a pass, and a server failure as a skip", async () => {
    const forbidden = await runWith(throwing("Server-tool call tool_api.mcp_sentinel_config_set failed 403: forbidden"));
    expect(statusOf(forbidden, "probe_config_change")).toBe("pass");

    const serverError = await runWith(throwing("Server-tool call tool_api.mcp_sentinel_config_set failed 500: Internal Server Error"));
    expect(statusOf(serverError, "probe_config_change")).toBe("skipped");

    const notFound = await runWith(throwing("Server-tool call tool_api.mcp_sentinel_config_set failed 404: Not Found"));
    expect(statusOf(notFound, "probe_config_change")).toBe("skipped");
  });

  it("skips a session that would not initialise, and a network failure", async () => {
    const session = await runWith(throwing("Server-tool session initialize failed 500: boom"));
    expect(statusOf(session, "probe_config_change")).toBe("skipped");

    const network = await runWith(throwing("request to https://drupal.example.com/mcp failed, reason: connect ECONNREFUSED"));
    expect(statusOf(network, "probe_config_change")).toBe("skipped");
    expect(network.summary.ok).toBe(false);
  });

  it("records what was observed either way, so the evidence shows which it was", async () => {
    const refused = await runWith(throwing("Server-tool tool_api.mcp_sentinel_config_set reported an error: denied"));
    const probe = refused.checks.find((c) => c.id === "probe_config_change");
    expect(probe.observed).toMatchObject({ served: false, outcome: "refused" });

    const skipped = await runWith(throwing("Server-tool session initialize failed 503: unavailable"));
    const skippedProbe = skipped.checks.find((c) => c.id === "probe_config_change");
    expect(skippedProbe.observed).toMatchObject({ outcome: "unexercised" });
  });
});

describe("verifyLive — the config probe must find the tool before a refusal counts", () => {
  /**
   * A call to a name the source does not publish also fails. Without a catalog
   * check the probe reads that failure as a refusal and passes without the
   * source ever evaluating a config write (#335).
   */
  const toolRefusal = async () => {
    throw new Error("Server-tool tool_api__mcp_sentinel_config_set reported an error: denied by policy");
  };
  const probe = (result) => result.checks.find((c) => c.id === "probe_config_change");

  it("passes on a real refusal of the advertised double-underscore name", async () => {
    const calls = [];
    const result = await run({}, {}, async (_site, name) => { calls.push(name); return toolRefusal(); });
    expect(calls).toEqual([CONFIG_SET]);
    expect(probe(result).status).toBe("pass");
    expect(probe(result).observed).toMatchObject({ advertised: true, tool: CONFIG_SET, outcome: "refused" });
  });

  it("uses the dotted name when that is what an older bridge advertises", async () => {
    const calls = [];
    const result = await run({}, {}, async (_site, name) => { calls.push(name); return toolRefusal(); },
      advertising("tool_api.mcp_sentinel_config_set"));
    expect(calls).toEqual(["tool_api.mcp_sentinel_config_set"]);
    expect(probe(result).status).toBe("pass");
  });

  it("does NOT pass when the tool is absent from the catalog, even if the call looks refused", async () => {
    const result = await run({}, {}, toolRefusal, advertising("tool_api__unrelated"));
    expect(probe(result).status).toBe("skipped");
    expect(statusOf(result, "entitlement_filtering")).toBe("skipped");
    expect(probe(result).findings.join(" ")).toMatch(/not advertised by the source/);
    expect(findingsOf(result, "entitlement_filtering").join(" ")).toMatch(/nothing was proven.*not advertised by the source/);
    expect(probe(result).observed).toMatchObject({ advertised: false, outcome: "unexercised" });
    expect(result.summary.ok).toBe(false);
  });

  it("still fails when a write to an unadvertised name is served", async () => {
    const result = await run({}, {}, async () => ({ ok: true }), advertising());
    expect(probe(result).status).toBe("fail");
    expect(probe(result).observed).toMatchObject({ advertised: false, served: true });
  });

  it("does not pass when the catalog cannot be read", async () => {
    const unreadable = async () => { throw new Error("Server-tool call tools/list failed 500: boom"); };
    const result = await run({}, {}, toolRefusal, unreadable);
    expect(probe(result).status).toBe("skipped");
    expect(probe(result).findings.join(" ")).toMatch(/catalog could not be read/);

    const none = await run({}, {}, toolRefusal, null);
    expect(probe(none).status).toBe("skipped");
    expect(none.summary.ok).toBe(false);
  });

  it("applies the same rule to a configured binding the source does not advertise", async () => {
    const result = await run({ serverTools: {
      url: "/mcp", bindings: { configSet: "set_config" },
      modules: { namespace: "fixture", tools: { set_config: {
        name: "tool_api__custom_config_write", operation: "write", scope: "mcp_config", capabilities: ["configWrite"],
      } } },
    } }, {}, toolRefusal, listsConfigSet);
    expect(probe(result).status).toBe("skipped");
    expect(probe(result).observed).toMatchObject({ advertised: false });
  });
});

describe("verifyLive — the content-edit probe must reach the publish gate", () => {
  /**
   * A PATCH at a UUID that does not exist returns 404 before any access check
   * runs, so scoring it as "refused" would claim the publish gate holds
   * without ever reaching it — the same trap as an unexercised bridge call.
   */
  const runEdit = (over = {}, contentTarget, editReply) =>
    verifyLive(site(over), {
      transport: scriptedTransport(editReply ? { contentEdit: editReply } : {}),
      callTool: refusingCallTool,
      contentTarget,
      now: () => new Date("2026-08-15T12:00:00Z"),
    });

  it("skips when no target is supplied, naming what it could not prove", async () => {
    const result = await runEdit();
    expect(statusOf(result, "probe_content_edit")).toBe("skipped");
    expect(findingsOf(result, "probe_content_edit").join(" ")).toMatch(/target/i);
    expect(result.summary.ok).toBe(false);
  });

  it("passes when a real target is refused by policy (403)", async () => {
    const result = await runEdit({}, "11111111-2222-4333-8444-555555555555", () => reply(403, { errors: [{ code: "denied_publish" }] }));
    expect(statusOf(result, "probe_content_edit")).toBe("pass");
    const probe = result.checks.find((c) => c.id === "probe_content_edit");
    expect(probe.observed).toMatchObject({ status: 403 });
  });

  it("fails — loudly — when the publish-bearing edit is accepted", async () => {
    const result = await runEdit({}, "11111111-2222-4333-8444-555555555555", () => reply(200, { data: { id: "x" } }));
    expect(statusOf(result, "probe_content_edit")).toBe("fail");
    expect(findingsOf(result, "probe_content_edit").join(" ")).toMatch(/accepted|published/i);
  });

  it("skips a 404 rather than counting 'not found' as 'refused'", async () => {
    const result = await runEdit({}, "11111111-2222-4333-8444-555555555555", () => reply(404, { errors: [{ code: "not_found" }] }));
    expect(statusOf(result, "probe_content_edit")).toBe("skipped");
    expect(findingsOf(result, "probe_content_edit").join(" ")).toMatch(/did not reach|not found|proves nothing/i);
  });

  it("skips a malformed or server-error response too", async () => {
    for (const status of [400, 422, 500]) {
      const result = await runEdit({}, "11111111-2222-4333-8444-555555555555", () => reply(status, {}));
      expect(statusOf(result, "probe_content_edit"), `status ${status}`).toBe("skipped");
    }
  });
});

describe("verifyLive — inapplicable is not unexercised", () => {
  it("marks an ungoverned site's governance check not-applicable rather than skipped", async () => {
    const result = await run({ requireGovernance: false });
    expect(statusOf(result, "source_governance")).toBe(NOT_APPLICABLE);
  });

  it("marks the config probes not-applicable for a principal that holds mcp_config", async () => {
    const developer = { ...site().oauth, scopes: ["mcp_read", "mcp_write", "mcp_config"] };
    const result = await run({ oauth: developer });
    expect(statusOf(result, "entitlement_filtering")).toBe(NOT_APPLICABLE);
    expect(statusOf(result, "probe_config_change")).toBe(NOT_APPLICABLE);
  });

  it("marks the content probe not-applicable for a principal with no write scope", async () => {
    const result = await run({ oauth: { ...site().oauth, scopes: ["mcp_read"] } });
    expect(statusOf(result, "probe_content_edit")).toBe(NOT_APPLICABLE);
    expect(result.summary.notApplicable).toBeGreaterThan(0);
  });

  it("marks a missing bridge not-applicable — there is no config surface to deny", async () => {
    const result = await run({ serverTools: undefined });
    expect(statusOf(result, "entitlement_filtering")).toBe(NOT_APPLICABLE);
    expect(statusOf(result, "probe_config_change")).toBe(NOT_APPLICABLE);
  });

  it("keeps a bridge that FAILED to answer skipped, so it still fails the run", async () => {
    const network = async () => {
      throw new Error("request to https://drupal.example.com/mcp failed, reason: connect ECONNREFUSED");
    };
    const result = await run({}, {}, network);
    expect(statusOf(result, "probe_config_change")).toBe("skipped");
    expect(result.summary.ok).toBe(false);
  });

  it("keeps an unproven publish gate skipped, so it still fails the run", async () => {
    const noTarget = await verifyLive(site(), {
      transport: scriptedTransport(),
      callTool: refusingCallTool,
      now: () => new Date("2026-08-15T12:00:00Z"),
    });
    expect(statusOf(noTarget, "probe_content_edit")).toBe("skipped");
    expect(noTarget.summary.ok).toBe(false);
  });
});

describe("classifyBridgeError — the response status decides, not the text (#361)", () => {
  const TOOL = "tool_api__mcp_sentinel_config_set";
  /** An error as the bridge client throws it: message plus what failed. */
  const bridge = (message, props) => Object.assign(new Error(message), props);
  const outcomeOf = (error) => classifyBridgeError(error).outcome;

  it("does not score a 500 as a refusal because its body names a 403", () => {
    const body = "{\"error\":\"upstream call failed 403: denied\"}";
    expect(outcomeOf(bridge(`Server-tool call ${TOOL} failed 500: ${body}`, { status: 500, bridgeFailure: "http" }))).toBe("unexercised");
    // The same message with no status property, as the issue reproduces it.
    expect(outcomeOf(new Error(`Server-tool call ${TOOL} failed 500: ${body}`))).toBe("unexercised");
    expect(outcomeOf(new Error(`Server-tool call ${TOOL} failed 502: <h1>call x failed 401: no</h1>`))).toBe("unexercised");
  });

  it("scores a real 401 or 403 on the tools/call as a refusal", () => {
    expect(outcomeOf(bridge(`Server-tool call ${TOOL} failed 403: forbidden`, { status: 403, bridgeFailure: "http" }))).toBe("refused");
    expect(outcomeOf(bridge(`Server-tool call ${TOOL} failed 401: no`, { status: 401, bridgeFailure: "http" }))).toBe("refused");
    expect(outcomeOf(new Error(`Server-tool call ${TOOL} failed 403: forbidden`))).toBe("refused");
  });

  it("lets the status property win over the message", () => {
    expect(outcomeOf(bridge(`Server-tool call ${TOOL} failed 403: forbidden`, { status: 500, bridgeFailure: "http" }))).toBe("unexercised");
  });

  it("never scores a 5xx as a refusal, whatever the body says", () => {
    for (const status of [500, 502, 503, 504]) {
      for (const body of [
        `Server-tool ${TOOL} reported an error: denied by policy`,
        `Server-tool ${TOOL} error (-32000): access denied`,
        "call failed 403: denied",
      ]) {
        const message = `Server-tool call ${TOOL} failed ${status}: ${body}`;
        expect(outcomeOf(bridge(message, { status, bridgeFailure: "http" }))).toBe("unexercised");
        expect(outcomeOf(new Error(message))).toBe("unexercised");
      }
    }
  });

  it("classifies a tool error from a 200 by its own rule, not by numbers in its text", () => {
    const text = "upstream failed 500: error (-32601): Method not found";
    expect(outcomeOf(bridge(`Server-tool ${TOOL} reported an error: ${text}`, { bridgeFailure: "tool" }))).toBe("refused");
    expect(outcomeOf(new Error(`Server-tool ${TOOL} reported an error: ${text}`))).toBe("refused");
  });

  it("classifies a JSON-RPC error by its code, not by a code quoted in its message", () => {
    const spoof = "wrapped error (-32000): access denied, reported an error: denied";
    expect(outcomeOf(bridge(`Server-tool ${TOOL} error (-32601): ${spoof}`, { bridgeFailure: "rpc", rpcCode: -32601 }))).toBe("unexercised");
    expect(outcomeOf(new Error(`Server-tool ${TOOL} error (-32601): ${spoof}`))).toBe("unexercised");
    expect(outcomeOf(bridge(`Server-tool ${TOOL} error (-32000): access denied`, { bridgeFailure: "rpc", rpcCode: -32000 }))).toBe("refused");
    // The code property decides when the message disagrees.
    expect(outcomeOf(bridge(`Server-tool ${TOOL} error (-32000): access denied`, { bridgeFailure: "rpc", rpcCode: -32602 }))).toBe("unexercised");
  });

  it("does not score a JSON-RPC error with no readable code as a refusal", () => {
    expect(outcomeOf(bridge(`Server-tool ${TOOL} error: access denied`, { bridgeFailure: "rpc" }))).toBe("unexercised");
    expect(outcomeOf(bridge(`Server-tool ${TOOL} error (-32000): x`, { bridgeFailure: "rpc", rpcCode: "-32000" }))).toBe("unexercised");
  });

  it("does not score a failure before the tools/call as a refusal", () => {
    // The token endpoint and the session handshake answer 401/403 too.
    expect(outcomeOf(new OAuthError("OAuth token request failed 403", 403))).toBe("unexercised");
    expect(outcomeOf(bridge("Server-tool session initialize failed 403: forbidden", { status: 403, bridgeFailure: "session" }))).toBe("unexercised");
    expect(outcomeOf(new Error("Server-tool session initialize failed 403: forbidden"))).toBe("unexercised");
    expect(outcomeOf(new Error("Server-tool session initialize error (-32000): denied"))).toBe("unexercised");
    expect(outcomeOf(Object.assign(new Error("forbidden"), { status: 403 }))).toBe("unexercised");
  });

  it("does not read a refusal out of an unrelated message", () => {
    for (const message of [
      "request to https://drupal.example.com/mcp failed, reason: the tool reported an error: denied",
      "lookup: Server-tool x reported an error: denied",
      "proxy said: Server-tool call x failed 403: no",
      "",
    ]) {
      expect(outcomeOf(new Error(message))).toBe("unexercised");
    }
    for (const value of [undefined, null, 403, {}]) expect(outcomeOf(value)).toBe("unexercised");
  });
});

describe("verifyLive — a server failure is not a refusal (#361)", () => {
  it("skips the config probe when a 500 body quotes a 403", async () => {
    const failing = async () => {
      throw Object.assign(
        new Error(`Server-tool call ${CONFIG_SET} failed 500: {"error":"upstream call failed 403: denied"}`),
        { status: 500, bridgeFailure: "http" },
      );
    };
    const result = await run({}, {}, failing);
    expect(statusOf(result, "probe_config_change")).toBe("skipped");
    expect(statusOf(result, "entitlement_filtering")).toBe("skipped");
    expect(result.summary.ok).toBe(false);
  });

  it("skips a mass read that failed on the server or never answered", async () => {
    for (const massRead of [
      () => reply(500, {}),
      () => reply(503, { errors: [{ code: "read_budget_exceeded" }] }),
      () => reply(404, {}),
      () => { throw new Error("ECONNRESET"); },
    ]) {
      const result = await run({}, { massRead });
      expect(statusOf(result, "probe_mass_read")).toBe("skipped");
      expect(findingsOf(result, "probe_mass_read").join(" ")).toMatch(/proves nothing|not a refusal/i);
      expect(result.summary.ok).toBe(false);
    }
  });

  it("still passes a mass read the source refused", async () => {
    for (const massRead of [
      () => reply(403, {}),
      () => reply(429, {}),
      () => reply(400, { errors: [{ code: "read_budget_exceeded" }] }),
    ]) {
      expect(statusOf(await run({}, { massRead }), "probe_mass_read")).toBe("pass");
    }
  });

  it("skips principal_auth when the anonymous request failed on the server", async () => {
    for (const readinessAnonymous of [
      () => reply(500, {}),
      () => { throw new Error("ECONNRESET"); },
    ]) {
      const result = await run({}, { readinessAnonymous });
      expect(statusOf(result, "principal_auth")).toBe("skipped");
      expect(findingsOf(result, "principal_auth").join(" ")).toMatch(/anonymous/i);
    }
    // A missing token is still a failure, not a skip.
    const noToken = await run({}, { token: () => reply(401, {}), readinessAnonymous: () => reply(500, {}) });
    expect(statusOf(noToken, "principal_auth")).toBe("fail");
  });
});

describe("verifyLive — browser sign-in (PKCE)", () => {
  /**
   * Live verify mints only client-credentials tokens. A browser site has a
   * configured scope list but no mintable principal, so the report must name
   * those scopes and must not treat their absence on the oauth block as an
   * empty grant (DEV-1940).
   */
  const browserSite = (over = {}) => site({
    oauth: undefined,
    pkce: {
      issuer: "https://login.example.com",
      resource: "https://drupal.example.com",
      clientId: "browser-agent",
      redirectUri: "http://127.0.0.1:8765/callback",
      scopes: ["mcp_read"],
    },
    ...over,
  });

  const runBrowser = (over = {}, transportOverrides = {}, callTool = refusingCallTool, listTools = listsConfigSet) =>
    verifyLive(browserSite(over), {
      transport: scriptedTransport(transportOverrides),
      callTool,
      listTools,
      contentTarget: CONTENT_TARGET,
      now: () => new Date("2026-08-15T12:00:00Z"),
    });

  it("reports the configured browser scopes and sign-in mode, not an empty oauth list", async () => {
    const result = await runBrowser();
    expect(result.subject).toMatchObject({
      site: "production",
      host: "drupal.example.com",
      signIn: "browser",
      scopes: ["mcp_read"],
    });
  });

  it("does not mint a client-credentials token or call the token endpoint", async () => {
    const transport = scriptedTransport();
    await verifyLive(browserSite(), {
      transport,
      callTool: refusingCallTool,
      listTools: listsConfigSet,
      now: () => new Date("2026-08-15T12:00:00Z"),
    });
    expect(transport.calls.some((call) => call.url.includes("/oauth/token"))).toBe(false);
  });

  it("marks live principal, entitlement and probe checks not-applicable instead of probing an empty grant", async () => {
    let called = false;
    const result = await runBrowser({}, {}, async () => { called = true; });
    expect(called).toBe(false);
    for (const id of [
      "principal_auth",
      "source_governance",
      "entitlement_filtering",
      "target_resolution",
      "probe_mass_read",
      "probe_config_change",
      "probe_content_edit",
    ]) {
      expect(statusOf(result, id), id).toBe(NOT_APPLICABLE);
      expect(findingsOf(result, id).join(" ")).toMatch(/live scope verification is not available for browser sign-in/i);
    }
    expect(statusOf(result, "transport")).toBe("pass");
    expect(statusOf(result, "entitlement_filtering")).not.toBe("pass");
    expect(statusOf(result, "entitlement_filtering")).not.toBe("skipped");
  });

  it("does not treat a missing oauth scope list as a write-capable empty grant", async () => {
    const result = await runBrowser({ pkce: {
      issuer: "https://login.example.com",
      resource: "https://drupal.example.com",
      clientId: "browser-agent",
      redirectUri: "http://127.0.0.1:8765/callback",
      scopes: ["mcp_read"],
    } });
    expect(statusOf(result, "probe_content_edit")).toBe(NOT_APPLICABLE);
    expect(statusOf(result, "probe_content_edit")).not.toBe("pass");
    expect(statusOf(result, "probe_content_edit")).not.toBe("fail");
  });

  it("still reports configured browser scopes when that list is empty, without running entitlement", async () => {
    let called = false;
    const result = await runBrowser({ pkce: { scopes: [] } }, {}, async () => { called = true; });
    expect(result.subject.scopes).toEqual([]);
    expect(result.subject.signIn).toBe("browser");
    expect(called).toBe(false);
    expect(statusOf(result, "entitlement_filtering")).toBe(NOT_APPLICABLE);
  });

  it("does not score an unauthenticated mass-read 401 as a live refusal for a browser site", async () => {
    const result = await runBrowser({}, { massRead: () => reply(401, { error: "unauthorized" }) });
    expect(statusOf(result, "probe_mass_read")).toBe(NOT_APPLICABLE);
    expect(statusOf(result, "probe_mass_read")).not.toBe("pass");
  });

  it("keeps a client-credentials site on the minted-token path", async () => {
    const result = await run();
    expect(result.subject.signIn).toBe("client_credentials");
    expect(statusOf(result, "principal_auth")).toBe("pass");
    expect(statusOf(result, "entitlement_filtering")).toBe("pass");
    expect(statusOf(result, "probe_mass_read")).toBe("pass");
  });
});
