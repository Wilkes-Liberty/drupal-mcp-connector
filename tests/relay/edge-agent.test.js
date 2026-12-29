/**
 * Edge/agent battery (#232) — the outbound-relay lab patterns upgraded with
 * real denies, run against product code (issue #232, the hosted-edge slice).
 *
 * Every deny this battery names was watched failing before the code that
 * closes it existed: unauthenticated northbound, shared bearer, wrong
 * issuer/audience/expiry, missing scope, revoked jti, missing grant table,
 * unlisted client, cross-principal hint, rogue/revoked channel, credential
 * headers crossing the tunnel, and sessionful northbound traffic.
 */

import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect as netConnect } from "node:net";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { getRequestIdentity } from "../../src/lib/principal.js";
import { attachFramer, writeFrame } from "../../src/lib/relay/frames.js";
import {
  CALLER_CREDENTIAL_HEADERS,
  EDGE_MCP_PROTOCOL,
  EDGE_REVOCATION_BOUND,
  EdgeStartupError,
  createChannelCredentialStore,
  setEdgeWriteReintrospectGuard,
  startEdge,
} from "../../src/lib/relay/edge.js";
import { createLocalPolicyEnforcement } from "../lib/policy-enforcement.js";
import { createRelayAgent } from "../../src/lib/relay/agent.js";
import { createNotary, generateNotaryKeys, verifyInclusion } from "../../src/lib/anchor.js";
import { ABSENT, createEvidenceLedger, EXECUTION_IDS, exportAssessor } from "../../src/lib/evidence.js";
import { createHttpAuditWriter } from "../../src/lib/http-audit.js";
import { createUsageLedger, reconcileUsage } from "../../src/lib/usage.js";
import {
  AUDIENCE,
  ISSUER,
  createChannelFile,
  createConnectionLedger,
  createIssuerFixture,
  resourceServerAuth,
  sha256hex,
  startRecordingStub,
} from "./support.js";

const SITES = [{ _name: "tenant-alpha" }, { _name: "tenant-beta" }];
const GRANTS = { "client-a": ["tenant-alpha"], "client-b": ["tenant-beta"] };
const TENANT_GRANTS = { "client-a": ["tenant-a"], "client-b": ["tenant-b"] };

let issuer;
beforeAll(async () => {
  issuer = await createIssuerFixture();
});

const closers = [];
afterEach(async () => {
  while (closers.length) await closers.pop()();
});

function track(closeable) {
  closers.push(() => closeable.close());
  return closeable;
}

function baseEdgeOptions(overrides = {}) {
  return {
    auth: resourceServerAuth(),
    grants: GRANTS,
    sites: SITES,
    defaultSite: "tenant-alpha",
    channelCredentials: { lookup: () => null },
    allowHttpLoopback: true,
    fetchFn: (...args) => issuer.fetchFn(...args),
    ...overrides,
  };
}

async function startHarness({
  grants = GRANTS,
  requiredScopes,
  revocationFile,
} = {}) {
  const channel = createChannelFile();
  const token = `channel-${randomBytes(24).toString("hex")}`;
  channel.write({ "tenant-a": { tokenSha256: sha256hex(token) } });
  const ledger = createConnectionLedger();
  const edge = await startEdge(baseEdgeOptions({
    auth: resourceServerAuth({
      ...(requiredScopes ? { requiredScopes } : {}),
      ...(revocationFile ? { revocationFile } : {}),
    }),
    grants,
    channelCredentials: createChannelCredentialStore({ filePath: channel.filePath }),
    ledger,
  }));
  closers.push(() => edge.close());
  return { edge, channel, token, ledger };
}

function tenantSurface({ stub = null, siteCredential = "site-credential-tenant-only" } = {}) {
  const calls = [];
  let hold = null;
  const surface = {
    serverInfo: { name: "relay-tenant-test", version: "0.0.0-test" },
    tools: {
      definitions: [{
        name: "drupal_relay_echo",
        description: "Relay battery echo. Not a published connector tool.",
        inputSchema: {
          type: "object",
          properties: { hold: { type: "boolean" }, site: { type: "string" } },
        },
      }],
      call: async (_name, args = {}) => {
        const identity = getRequestIdentity();
        calls.push({ args, identity });
        if (args.hold && hold) {
          hold.startedResolve();
          await hold.waiting;
        }
        let southbound = null;
        if (stub) {
          const res = await fetch(`${stub.url}/jsonapi/relay-probe`, {
            headers: { authorization: `Bearer ${siteCredential}` },
          });
          southbound = res.status;
        }
        return {
          content: [{ type: "text", text: JSON.stringify({ tenant: true, identity, southbound }) }],
        };
      },
    },
    resources: { definitions: [], read: async (uri) => ({ uri }) },
    prompts: { definitions: [], get: () => [] },
  };
  return {
    surface,
    calls,
    siteCredential,
    armHold() {
      let startedResolve = () => {};
      let release = () => {};
      const started = new Promise((resolve) => { startedResolve = resolve; });
      const waiting = new Promise((resolve) => { release = resolve; });
      hold = { started, waiting, startedResolve, release };
      return { started, release };
    },
  };
}

async function startRealAgent(harness, {
  stub = null,
  token = harness.token,
  siteCredential,
  policyEnforcement = null,
} = {}) {
  const tenant = tenantSurface({ stub, ...(siteCredential ? { siteCredential } : {}) });
  const agent = createRelayAgent({
    host: "127.0.0.1",
    port: harness.edge.agentPort,
    token,
    surface: tenant.surface,
    ledger: harness.ledger,
    ...(policyEnforcement ? { policyEnforcement } : {}),
  });
  closers.push(() => agent.close());
  const hello = await agent.dial();
  expect(hello.ok).toBe(true);
  return { agent, tenant };
}

async function startTwoTenantHarness({
  tenantGrants, grants, actors, policies, promotions, quotas, usage,
  evidence, evidenceAnchor, fanDownTimeoutMs, now, auditWriter, fetchFn,
} = {}) {
  const channel = createChannelFile();
  const tokenA = `channel-a-${randomBytes(24).toString("hex")}`;
  const tokenB = `channel-b-${randomBytes(24).toString("hex")}`;
  channel.write({
    "tenant-a": { tokenSha256: sha256hex(tokenA), sites: ["tenant-alpha"] },
    "tenant-b": { tokenSha256: sha256hex(tokenB), sites: ["tenant-beta"] },
  });
  const ledger = createConnectionLedger();
  const edge = await startEdge(baseEdgeOptions({
    channelCredentials: createChannelCredentialStore({ filePath: channel.filePath }),
    ledger,
    ...(grants ? { grants } : {}),
    ...(tenantGrants ? { tenantGrants } : {}),
    ...(actors ? { actors } : {}),
    ...(policies ? { policies } : {}),
    ...(promotions ? { promotions } : {}),
    ...(quotas ? { quotas } : {}),
    ...(usage ? { usage } : {}),
    ...(evidence ? { evidence } : {}),
    ...(evidenceAnchor ? { evidenceAnchor } : {}),
    ...(fanDownTimeoutMs !== undefined ? { fanDownTimeoutMs } : {}),
    ...(now ? { now } : {}),
    ...(auditWriter ? { auditWriter } : {}),
    ...(fetchFn ? { fetchFn } : {}),
  }));
  closers.push(() => edge.close());
  return { edge, channel, tokenA, tokenB, ledger };
}

/** Raw framed channel that verifies/activates policy-bundle frames locally. */
function connectAttestingAgent({ port, token, enforcement }) {
  return new Promise((resolve, reject) => {
    const frames = [];
    const socket = netConnect({ host: "127.0.0.1", port }, () => {
      writeFrame(socket, { type: "hello", token });
    });
    closers.push(() => { socket.destroy(); });
    attachFramer(socket, (frame) => {
      frames.push(frame);
      if (frame.type === "hello-ok") {
        resolve({ socket, frames, denied: null });
      } else if (frame.type === "denied") {
        resolve({ socket, frames, denied: frame.reason });
      } else if (frame.type === "policy-bundle") {
        const result = enforcement.activate(frame.document);
        writeFrame(socket, {
          type: "policy-bundle-ack",
          ok: result?.ok === true,
          digest: typeof result?.digest === "string" ? result.digest : "",
        });
      } else if (frame.type === "mcp-request") {
        writeFrame(socket, {
          type: "mcp-response",
          id: frame.id,
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 0, result: {} }),
        });
      }
    });
    socket.on("error", reject);
  });
}

/** Raw framed channel: captures every frame the edge sends, answers 200. */
function connectRawAgent({ port, token, autoReply = true, revisionId = null }) {
  return new Promise((resolve, reject) => {
    const frames = [];
    const socket = netConnect({ host: "127.0.0.1", port }, () => {
      writeFrame(socket, { type: "hello", token });
    });
    closers.push(() => { socket.destroy(); });
    attachFramer(socket, (frame) => {
      frames.push(frame);
      if (frame.type === "hello-ok") {
        resolve({ socket, frames, denied: null });
      } else if (frame.type === "denied") {
        resolve({ socket, frames, denied: frame.reason });
      } else if (frame.type === "mcp-request" && autoReply) {
        writeFrame(socket, {
          type: "mcp-response",
          id: frame.id,
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 0, result: {} }),
          ...(revisionId ? { revisionId } : {}),
        });
      }
    });
    socket.on("error", reject);
  });
}

/** Modern-shaped POST with fully caller-controlled headers. */
function modernCall(url, jwt, { name = "drupal_relay_echo", args = {}, headers = {}, method = "tools/call" } = {}) {
  const target = new URL(url);
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 7,
    method,
    params: method === "tools/call" ? { name, arguments: args } : {},
  });
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname,
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(jwt ? { authorization: `Bearer ${jwt}` } : {}),
        "MCP-Protocol-Version": EDGE_MCP_PROTOCOL,
        "Mcp-Method": method,
        ...(method === "tools/call" ? { "Mcp-Name": name } : {}),
        ...headers,
      },
    }, (res) => {
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

function settle(ms = 25) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function connectModernClient(url, jwt, traffic) {
  const client = new Client(
    { name: "relay-northbound-test", version: "0.0.0-test" },
    { capabilities: { roots: {} }, versionNegotiation: { mode: "auto" } },
  );
  closers.push(() => client.close());
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    authProvider: { token: async () => jwt },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const body = request.method === "POST" ? await request.clone().json() : null;
      const response = await fetch(input, init);
      traffic.push({
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body,
        status: response.status,
        responseHeaders: Object.fromEntries(response.headers),
      });
      return response;
    },
  });
  return client.connect(transport).then(() => client);
}

function echoPayload(result) {
  const text = result.content.find((part) => part.type === "text")?.text;
  return JSON.parse(text);
}

// ---------------------------------------------------------------------------

describe("edge policy constants", () => {
  it("names the caller credential strip set (#229 parity) and the revocation bound", () => {
    expect([...CALLER_CREDENTIAL_HEADERS].sort()).toEqual([
      "authorization",
      "cookie",
      "proxy-authorization",
    ]);
    expect(EDGE_MCP_PROTOCOL).toBe("2026-07-28");
    expect(EDGE_REVOCATION_BOUND).toMatchObject({
      name: "per-request",
      graceMs: 0,
      appliesTo: ["northbound-principal", "agent-channel"],
    });
  });
});

describe("edge startup refuses (fail closed from birth)", () => {
  it("is fatal without issuer/audience at a loopback bind, shared token present or not", async () => {
    process.env.MCP_AUTH_TOKEN = "legacy-shared-secret";
    try {
      await expect(startEdge(baseEdgeOptions({ auth: {} })))
        .rejects.toThrow(EdgeStartupError);
      await expect(startEdge(baseEdgeOptions({ auth: { issuer: ISSUER } })))
        .rejects.toThrow(/issuer.*audience|audience/i);
      await expect(startEdge(baseEdgeOptions({ auth: { audience: AUDIENCE } })))
        .rejects.toThrow(/issuer/i);
    } finally {
      delete process.env.MCP_AUTH_TOKEN;
    }
  });

  it("refuses to start without a non-empty grant table", async () => {
    await expect(startEdge(baseEdgeOptions({ grants: undefined })))
      .rejects.toThrow(/grant/i);
    await expect(startEdge(baseEdgeOptions({ grants: {} })))
      .rejects.toThrow(/grant/i);
    await expect(startEdge(baseEdgeOptions({ grants: { _comment: ["doc-only"] } })))
      .rejects.toThrow(/grant/i);
  });

  it("refuses to start without a channel credential store", async () => {
    await expect(startEdge(baseEdgeOptions({ channelCredentials: null })))
      .rejects.toThrow(/channel credential/i);
  });

  it("refuses to start when a site descriptor carries credential material", async () => {
    for (const leak of [
      { apiToken: "site-token" },
      { username: "svc", password: "secret" },
      { oauth: { clientIdEnv: "X" } },
      { drushSsh: { host: "127.0.0.1" } },
    ]) {
      await expect(startEdge(baseEdgeOptions({
        sites: [{ _name: "tenant-alpha", ...leak }],
      }))).rejects.toThrow(/credential/i);
    }
  });

  it("refuses a network-facing bind without TLS", async () => {
    await expect(startEdge(baseEdgeOptions({ bindHost: "0.0.0.0" })))
      .rejects.toThrow(/TLS/);
  });

  it("control: starts with a full valid configuration and serves health + metadata", async () => {
    const harness = await startHarness();
    const health = await fetch(new URL("/health", harness.edge.northboundUrl));
    expect(health.status).toBe(200);
    const metadata = await fetch(
      new URL("/.well-known/oauth-protected-resource/mcp", harness.edge.northboundUrl),
    );
    expect(metadata.status).toBe(200);
    expect(await metadata.json()).toMatchObject({ resource: AUDIENCE });
  });
});

describe("northbound auth is real, through the edge entry point", () => {
  it("denies an unauthenticated request with resource metadata", async () => {
    const harness = await startHarness();
    const denied = await modernCall(harness.edge.northboundUrl, null);
    expect(denied.status).toBe(401);
    expect(denied.headers["www-authenticate"]).toContain("resource_metadata=");
  });

  it("denies the environment's shared bearer even when it is set", async () => {
    process.env.MCP_AUTH_TOKEN = "legacy-shared-secret";
    try {
      const harness = await startHarness();
      const denied = await modernCall(harness.edge.northboundUrl, process.env.MCP_AUTH_TOKEN);
      expect(denied.status).toBe(401);
      expect(denied.headers["www-authenticate"]).toContain("invalid_token");
    } finally {
      delete process.env.MCP_AUTH_TOKEN;
    }
  });

  it("denies wrong issuer, wrong audience, and expired tokens", async () => {
    const harness = await startHarness();
    const wrongIssuer = await issuer.signToken({ issuer: "https://rogue-idp.test" });
    const wrongAudience = await issuer.signToken({ audience: "https://other.test/mcp" });
    const expired = await issuer.signToken({ exp: Math.floor(Date.now() / 1000) - 3600 });
    for (const jwt of [wrongIssuer, wrongAudience, expired]) {
      const denied = await modernCall(harness.edge.northboundUrl, jwt);
      expect(denied.status).toBe(401);
      expect(denied.headers["www-authenticate"]).toContain("invalid_token");
    }
  });

  it("denies a missing required scope with insufficient_scope", async () => {
    const harness = await startHarness({ requiredScopes: ["mcp_read"] });
    const scopeless = await issuer.signToken({ scope: "" });
    const denied = await modernCall(harness.edge.northboundUrl, scopeless);
    expect(denied.status).toBe(403);
    expect(denied.headers["www-authenticate"]).toContain("insufficient_scope");
  });

  it("denies a revoked jti without a restart", async () => {
    const channel = createChannelFile();
    const revocationFile = join(channel.dir, "revoked.json");
    const harness = await startHarness({ revocationFile });
    const { tenant } = await startRealAgent(harness);
    const jwt = await issuer.signToken({ jti: "j-revoked" });

    const traffic = [];
    const client = await connectModernClient(harness.edge.northboundUrl, jwt, traffic);
    const before = echoPayload(await client.callTool({
      name: "drupal_relay_echo",
      arguments: { site: "tenant-alpha" },
    }));
    expect(before.tenant).toBe(true);
    expect(tenant.calls).toHaveLength(1);

    issuer.revokeJti("j-revoked");
    const after = await modernCall(harness.edge.northboundUrl, jwt, {
      args: { site: "tenant-alpha" },
    });
    expect(after.status).toBe(401);
    expect(after.headers["www-authenticate"]).toContain("invalid_token");
  });
});

describe("DEV-877: edge 401s carry resource_metadata", () => {
  function expectEdgeChallenge(denied, metadataUrl, errorDescription) {
    expect(denied.status).toBe(401);
    const challenge = denied.headers["www-authenticate"];
    expect(challenge).toMatch(/^Bearer\b/i);
    if (errorDescription) {
      expect(challenge).toContain("error=\"invalid_token\"");
      expect(challenge).toContain(`error_description="${errorDescription}"`);
    } else {
      expect(challenge).not.toMatch(/\berror(?:_description)?=/);
    }
    expect(challenge).toContain(`resource_metadata="${metadataUrl}"`);
    expect(new URL(metadataUrl).pathname).toBe("/.well-known/oauth-protected-resource/mcp");
  }

  it("denies missing, invalid, expired, and wrong-audience tokens on /mcp with the served metadata URL", async () => {
    const harness = await startHarness();
    const metadata = await fetch(
      new URL("/.well-known/oauth-protected-resource/mcp", harness.edge.northboundUrl),
    );
    expect(metadata.status).toBe(200);
    expect((await metadata.json()).resource).toBe(AUDIENCE);

    const missing = await modernCall(harness.edge.northboundUrl, null);
    expectEdgeChallenge(missing, harness.edge.resourceMetadataUrl);

    const invalid = await modernCall(harness.edge.northboundUrl, "not-a-jwt");
    expectEdgeChallenge(invalid, harness.edge.resourceMetadataUrl, "Token is not active");

    const expired = await modernCall(
      harness.edge.northboundUrl,
      await issuer.signToken({ exp: Math.floor(Date.now() / 1000) - 3600 }),
    );
    expectEdgeChallenge(expired, harness.edge.resourceMetadataUrl, "Token is not active");

    const wrongAudience = await modernCall(
      harness.edge.northboundUrl,
      await issuer.signToken({ audience: "https://other.test/mcp" }),
    );
    expectEdgeChallenge(wrongAudience, harness.edge.resourceMetadataUrl, "Audience mismatch");
  });

  it("returns the same challenge when authenticate throws on /mcp, /usage, and /assessor", async () => {
    const keys = generateNotaryKeys();
    const edge = await startEdge(baseEdgeOptions({
      usage: createUsageLedger(),
      evidence: createEvidenceLedger(),
      evidenceAnchor: { publicKey: keys.publicPin, submit: () => ({ ok: false }) },
      inboundAuthenticate: async () => { throw new Error("corrupt revocation"); },
    }));
    closers.push(() => edge.close());

    const metadata = await fetch(
      new URL("/.well-known/oauth-protected-resource/mcp", edge.northboundUrl),
    );
    expect(metadata.status).toBe(200);

    for (const denied of [
      await modernCall(edge.northboundUrl, "not-a-jwt"),
      await usageGet(edge.northboundUrl, "not-a-jwt"),
      await assessorGet(edge.northboundUrl, "not-a-jwt"),
    ]) {
      expectEdgeChallenge(denied, edge.resourceMetadataUrl, "Token validation failed");
    }
  });

  it("returns the same challenge for an unauthenticated /usage and /assessor read", async () => {
    const keys = generateNotaryKeys();
    const edge = await startEdge(baseEdgeOptions({
      usage: createUsageLedger(),
      evidence: createEvidenceLedger(),
      evidenceAnchor: { publicKey: keys.publicPin, submit: () => ({ ok: false }) },
    }));
    closers.push(() => edge.close());

    expectEdgeChallenge(
      await usageGet(edge.northboundUrl, null),
      edge.resourceMetadataUrl,
    );
    expectEdgeChallenge(
      await assessorGet(edge.northboundUrl, null),
      edge.resourceMetadataUrl,
    );
  });

  it("records the authenticated principal on /usage and /assessor audit rows", async () => {
    const writer = createHttpAuditWriter({ sink: () => {} });
    const keys = generateNotaryKeys();
    const edge = await startEdge(baseEdgeOptions({
      tenantGrants: TENANT_GRANTS,
      usage: createUsageLedger(),
      evidence: createEvidenceLedger(),
      evidenceAnchor: { publicKey: keys.publicPin, submit: () => ({ ok: false }) },
      auditWriter: writer,
    }));
    closers.push(() => edge.close());

    const jwt = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    expect((await usageGet(edge.northboundUrl, jwt)).status).toBe(200);
    expect((await assessorGet(edge.northboundUrl, jwt)).status).toBe(200);
    const unlisted = await issuer.signToken({ clientId: "client-x", sub: "sub-x" });
    expect((await usageGet(edge.northboundUrl, unlisted)).status).toBe(403);

    const usageRow = writer.rows.find((row) => row.route === "/usage" && row.status === 200);
    const assessorRow = writer.rows.find((row) => row.route === "/assessor" && row.status === 200);
    const denied = writer.rows.find((row) => row.route === "/usage" && row.status === 403);
    expect(usageRow).toMatchObject({ code: "ok", principal: "sub-a" });
    expect(assessorRow).toMatchObject({ code: "ok", principal: "sub-a" });
    expect(denied).toMatchObject({ code: "forbidden", principal: "sub-x" });
  });
});

describe("entitlement at the seam", () => {
  it("denies an unlisted client with zero targets before any fan-down or tenant leak", async () => {
    const harness = await startHarness();
    const unlisted = await issuer.signToken({ clientId: "client-unlisted" });

    // No agent connected: an unlisted client still gets 403, not 503 —
    // whether a tenant exists is not revealed beyond the granted surface.
    const withoutAgent = await modernCall(harness.edge.northboundUrl, unlisted);
    expect(withoutAgent.status).toBe(403);
    expect(JSON.parse(withoutAgent.body)).toEqual({ error: "not_entitled" });

    const raw = await connectRawAgent({ port: harness.edge.agentPort, token: harness.token });
    const withAgent = await modernCall(harness.edge.northboundUrl, unlisted);
    expect(withAgent.status).toBe(403);
    await settle();
    expect(raw.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
  });

  it("denies a cross-principal target hint without fan-down", async () => {
    const harness = await startHarness();
    const raw = await connectRawAgent({ port: harness.edge.agentPort, token: harness.token });
    const clientA = await issuer.signToken({ clientId: "client-a" });

    const crossed = await modernCall(harness.edge.northboundUrl, clientA, {
      args: { site: "tenant-beta" },
    });
    expect(crossed.status).toBe(403);
    expect(JSON.parse(crossed.body)).toEqual({ error: "not_entitled" });

    const conflicting = await modernCall(harness.edge.northboundUrl, clientA, {
      args: { site: "tenant-alpha", target: "tenant-beta" },
    });
    expect(conflicting.status).toBe(403);

    await settle();
    expect(raw.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);

    const granted = await modernCall(harness.edge.northboundUrl, clientA, {
      args: { site: "tenant-alpha" },
    });
    expect(granted.status).toBe(200);
    await settle();
    expect(raw.frames.filter((frame) => frame.type === "mcp-request")).toHaveLength(1);
  });
});

describe("agent channel", () => {
  it("denies a rogue agent and answers an entitled caller 503 no_agent without tenant detail", async () => {
    const harness = await startHarness();
    const rogue = await connectRawAgent({
      port: harness.edge.agentPort,
      token: `channel-${"0".repeat(48)}`,
    });
    expect(rogue.denied).toBe("unauthenticated");
    expect(harness.edge.hasAgent).toBe(false);

    const entitled = await issuer.signToken({ clientId: "client-a" });
    const res = await modernCall(harness.edge.northboundUrl, entitled, {
      args: { site: "tenant-alpha" },
    });
    expect(res.status).toBe(503);
    expect(JSON.parse(res.body)).toEqual({ error: "no_agent" });
  });

  it("denies a revoked channel credential at hello", async () => {
    const harness = await startHarness();
    harness.channel.write({
      "tenant-a": { tokenSha256: sha256hex(harness.token), revoked: true },
    });
    const revoked = await connectRawAgent({ port: harness.edge.agentPort, token: harness.token });
    expect(revoked.denied).toBe("revoked");
    expect(harness.edge.hasAgent).toBe(false);
  });

  it("bounds channel revocation per request: in-flight finishes, the next request is denied", async () => {
    const harness = await startHarness();
    const { tenant } = await startRealAgent(harness);
    const jwt = await issuer.signToken({ clientId: "client-a" });
    const traffic = [];
    const client = await connectModernClient(harness.edge.northboundUrl, jwt, traffic);

    const hold = tenant.armHold();
    const inFlight = client.callTool({
      name: "drupal_relay_echo",
      arguments: { hold: true, site: "tenant-alpha" },
    });
    await hold.started;

    harness.channel.write({
      "tenant-a": { tokenSha256: sha256hex(harness.token), revoked: true },
    });
    hold.release();
    const finished = echoPayload(await inFlight);
    expect(finished.tenant).toBe(true);
    expect(tenant.calls).toHaveLength(1);

    const next = await modernCall(harness.edge.northboundUrl, jwt, {
      args: { site: "tenant-alpha" },
    });
    expect(next.status).toBe(403);
    expect(JSON.parse(next.body)).toEqual({
      error: "revoked",
      bound: EDGE_REVOCATION_BOUND.name,
    });
    expect(tenant.calls).toHaveLength(1);
  });

  it("reconnects after a drop with the same channel identity", async () => {
    const harness = await startHarness();
    const { agent } = await startRealAgent(harness);
    expect(harness.edge.agentId).toBe("tenant-a");

    agent.drop();
    await expect.poll(() => harness.edge.hasAgent).toBe(false);

    const hello = await agent.dial();
    expect(hello.ok).toBe(true);
    expect(hello.agent).toEqual({ agentId: "tenant-a" });
    expect(harness.edge.agentId).toBe("tenant-a");
  });
});

describe("stateless MCP 2026-07-28 end to end", () => {
  it("serves the real connector factory through edge and agent with no session ids", async () => {
    const harness = await startHarness();
    const { tenant } = await startRealAgent(harness);
    const jwt = await issuer.signToken({ clientId: "client-a" });
    const traffic = [];
    const client = await connectModernClient(harness.edge.northboundUrl, jwt, traffic);

    expect(client.getNegotiatedProtocolVersion()).toBe(EDGE_MCP_PROTOCOL);
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toEqual(["drupal_relay_echo"]);

    const echoed = echoPayload(await client.callTool({
      name: "drupal_relay_echo",
      arguments: { site: "tenant-alpha" },
    }));
    expect(echoed.tenant).toBe(true);
    expect(echoed.identity).toMatchObject({
      sub: "northbound-agent",
      clientId: "client-a",
      scopes: ["mcp_read"],
    });
    expect(tenant.calls[0].identity).toMatchObject({ clientId: "client-a" });

    expect(traffic.every((row) => row.headers["mcp-session-id"] === undefined)).toBe(true);
    expect(traffic.every((row) => row.responseHeaders["mcp-session-id"] === undefined)).toBe(true);
    expect(String(harness.edge.northboundUrl)).not.toMatch(/wilkesliberty\.com/i);
    expect(harness.token).not.toBe(process.env.MCP_AUTH_TOKEN);
  });

  it("refuses sessionful northbound traffic in both shapes", async () => {
    const harness = await startHarness();
    await startRealAgent(harness);
    const jwt = await issuer.signToken({ clientId: "client-a" });

    const get = await fetch(new URL("/mcp", harness.edge.northboundUrl), {
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(get.status).toBe(405);

    const sessionful = await modernCall(harness.edge.northboundUrl, jwt, {
      args: { site: "tenant-alpha" },
      headers: { "mcp-session-id": "stale-session-1" },
    });
    expect(sessionful.status).toBe(400);
  });
});

describe("token never crosses the tunnel", () => {
  it("proves the capture can detect a token, then shows credentials never cross", async () => {
    const harness = await startHarness();
    const raw = await connectRawAgent({ port: harness.edge.agentPort, token: harness.token });
    const jwt = await issuer.signToken({ clientId: "client-a" });

    // Poison control: a non-credential header carrying the token DOES cross,
    // so the capture is proven able to see a leak before we trust its silence.
    const poisoned = await modernCall(harness.edge.northboundUrl, jwt, {
      args: { site: "tenant-alpha" },
      headers: { "x-relay-probe": jwt },
    });
    expect(poisoned.status).toBe(200);
    await settle();
    const poisonFrames = raw.frames.filter((frame) => frame.type === "mcp-request");
    expect(poisonFrames).toHaveLength(1);
    expect(JSON.stringify(poisonFrames[0])).toContain(jwt);

    // Clean run: credential and identity-assertion headers are stripped; the
    // frame carries the validated identity object only.
    const clean = await modernCall(harness.edge.northboundUrl, jwt, {
      args: { site: "tenant-alpha" },
      headers: {
        cookie: `session=${jwt}`,
        "proxy-authorization": `Bearer ${jwt}`,
        "x-mcp-subject": "spoofed-admin",
      },
    });
    expect(clean.status).toBe(200);
    await settle();
    const frames = raw.frames.filter((frame) => frame.type === "mcp-request");
    expect(frames).toHaveLength(2);
    const cleanFrame = frames[1];
    expect(JSON.stringify(cleanFrame)).not.toContain(jwt);
    const headerNames = Object.keys(cleanFrame.headers).map((name) => name.toLowerCase());
    expect(headerNames).not.toContain("authorization");
    expect(headerNames).not.toContain("cookie");
    expect(headerNames).not.toContain("proxy-authorization");
    expect(headerNames).not.toContain("x-mcp-subject");
    expect(cleanFrame.identity).toMatchObject({ sub: "northbound-agent", clientId: "client-a" });
  });
});

describe("outbound-only and tenant-side southbound egress", () => {
  it("shows the agent dialed, the edge never dialed out, and site credentials stayed tenant-side", async () => {
    const stub = track(await startRecordingStub());
    const harness = await startHarness();
    const { tenant } = await startRealAgent(harness, { stub });
    const jwt = await issuer.signToken({ clientId: "client-a" });
    const traffic = [];
    const client = await connectModernClient(harness.edge.northboundUrl, jwt, traffic);

    const echoed = echoPayload(await client.callTool({
      name: "drupal_relay_echo",
      arguments: { site: "tenant-alpha" },
    }));
    expect(echoed.southbound).toBe(200);

    // Ledger: the agent dialed the edge; nothing dialed the agent; every
    // listener is a loopback edge listener.
    expect(harness.ledger.connects).toEqual([
      { role: "agent", host: "127.0.0.1", port: harness.edge.agentPort },
    ]);
    expect(harness.ledger.connects.filter((row) => row.role === "edge")).toEqual([]);
    expect(harness.ledger.listens.map((row) => row.role).sort()).toEqual([
      "edge-agent-channel",
      "edge-northbound",
    ]);
    expect(harness.ledger.listens.every((row) => row.host === "127.0.0.1")).toBe(true);

    // Southbound egress originated tenant-side with the tenant-held site
    // credential; the northbound token never reached the recording stub.
    expect(stub.hits).toHaveLength(1);
    expect(stub.hits[0].headers.authorization).toBe(`Bearer ${tenant.siteCredential}`);
    expect(JSON.stringify(stub.hits)).not.toContain(jwt);

    // The edge held no site credential to leak: its catalog is names only.
    expect(SITES.every((site) => Object.keys(site).every((key) => key === "_name"))).toBe(true);
  });
});

describe("agent refuses an identity-less request frame", () => {
  it("fails closed instead of dispatching as the local operator", async () => {
    // A hostile or buggy edge that omits the validated identity must not get
    // a dispatch: a null principal downstream means "local operator". Stand
    // up a fake edge speaking the channel protocol and send an mcp-request
    // with no identity.
    const { createServer } = await import("node:net");
    const received = [];
    let helloSeen = null;
    const fakeEdge = createServer((socket) => {
      attachFramer(socket, (frame) => {
        if (frame.type === "hello") {
          helloSeen = frame;
          writeFrame(socket, { type: "hello-ok", agent: { agentId: "tenant-a" } });
          writeFrame(socket, {
            type: "mcp-request",
            id: "no-identity-1",
            method: "POST",
            url: "/mcp",
            headers: { "content-type": "application/json" },
            body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
          });
          return;
        }
        received.push(frame);
      });
    });
    await new Promise((resolve) => fakeEdge.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => fakeEdge.close(resolve)));

    const tenant = tenantSurface();
    const agent = createRelayAgent({
      host: "127.0.0.1",
      port: fakeEdge.address().port,
      token: "channel-fake-edge-test",
      surface: tenant.surface,
    });
    closers.push(() => agent.close());
    const hello = await agent.dial();
    expect(hello.ok).toBe(true);
    expect(helloSeen.token).toBe("channel-fake-edge-test");

    await expect.poll(() => received.length).toBe(1);
    expect(received[0]).toMatchObject({
      type: "mcp-response",
      id: "no-identity-1",
      status: 403,
    });
    expect(JSON.parse(received[0].body)).toEqual({ error: "missing_identity" });
    expect(tenant.calls).toEqual([]);
  });

  it("reports a lost channel through onChannelClose so the entry point can fail loudly", async () => {
    const harness = await startHarness();
    const tenant = tenantSurface();
    let closed = 0;
    const agent = createRelayAgent({
      host: "127.0.0.1",
      port: harness.edge.agentPort,
      token: harness.token,
      surface: tenant.surface,
      onChannelClose: () => { closed += 1; },
    });
    closers.push(() => agent.close());
    const hello = await agent.dial();
    expect(hello.ok).toBe(true);

    await harness.edge.close();
    await expect.poll(() => closed).toBe(1);
  });
});

describe("tenant isolation (#242)", () => {
  it("keeps two scoped agents connected and fans each principal only to its tenant", async () => {
    const harness = await startTwoTenantHarness();
    const { tenant: tenantA } = await startRealAgent(harness, {
      token: harness.tokenA,
      siteCredential: "secret-alpha-only",
    });
    const { tenant: tenantB } = await startRealAgent(harness, {
      token: harness.tokenB,
      siteCredential: "secret-beta-only",
    });
    expect(harness.edge.hasAgent).toBe(true);
    expect(harness.edge.agentId).toBeNull();
    expect([...harness.edge.agentIds].sort()).toEqual(["tenant-a", "tenant-b"]);

    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const jwtB = await issuer.signToken({ clientId: "client-b" });
    const clientA = await connectModernClient(harness.edge.northboundUrl, jwtA, []);
    const clientB = await connectModernClient(harness.edge.northboundUrl, jwtB, []);

    const echoedA = echoPayload(await clientA.callTool({
      name: "drupal_relay_echo",
      arguments: { site: "tenant-alpha" },
    }));
    const echoedB = echoPayload(await clientB.callTool({
      name: "drupal_relay_echo",
      arguments: { site: "tenant-beta" },
    }));
    expect(echoedA.identity.clientId).toBe("client-a");
    expect(echoedB.identity.clientId).toBe("client-b");
    expect(tenantA.calls).toHaveLength(1);
    expect(tenantB.calls).toHaveLength(1);
    expect(tenantA.calls[0].identity.clientId).toBe("client-a");
    expect(tenantB.calls[0].identity.clientId).toBe("client-b");
  });

  it("denies cross-tenant hints and discovery with zero frames on the other tunnel", async () => {
    const harness = await startTwoTenantHarness();
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a" });

    const crossed = await modernCall(harness.edge.northboundUrl, jwtA, {
      args: { site: "tenant-beta" },
    });
    expect(crossed.status).toBe(403);
    expect(JSON.parse(crossed.body)).toEqual({ error: "not_entitled" });

    const listed = await modernCall(harness.edge.northboundUrl, jwtA, { method: "tools/list" });
    expect(listed.status).toBe(200);
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toHaveLength(1);
    expect(rawB.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
  });

  it("keeps each tenant's site credential inside its own process", async () => {
    const stubA = track(await startRecordingStub());
    const stubB = track(await startRecordingStub());
    const harness = await startTwoTenantHarness();
    const { tenant: tenantA } = await startRealAgent(harness, {
      token: harness.tokenA,
      stub: stubA,
      siteCredential: "secret-alpha-only",
    });
    await startRealAgent(harness, {
      token: harness.tokenB,
      stub: stubB,
      siteCredential: "secret-beta-only",
    });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const jwtB = await issuer.signToken({ clientId: "client-b" });
    const clientA = await connectModernClient(harness.edge.northboundUrl, jwtA, []);
    const clientB = await connectModernClient(harness.edge.northboundUrl, jwtB, []);

    await clientA.callTool({ name: "drupal_relay_echo", arguments: { site: "tenant-alpha" } });
    await clientB.callTool({ name: "drupal_relay_echo", arguments: { site: "tenant-beta" } });

    expect(stubA.hits).toHaveLength(1);
    expect(stubB.hits).toHaveLength(1);
    expect(stubA.hits[0].headers.authorization).toBe(`Bearer ${tenantA.siteCredential}`);
    expect(stubB.hits[0].headers.authorization).toBe("Bearer secret-beta-only");
    expect(JSON.stringify(stubA.hits)).not.toContain("secret-beta-only");
    expect(JSON.stringify(stubB.hits)).not.toContain("secret-alpha-only");
    expect(JSON.stringify(stubA.hits)).not.toContain(jwtA);
    expect(JSON.stringify(stubB.hits)).not.toContain(jwtB);
  });

  it("denies a second unscoped agent and an overlapping site bind at hello", async () => {
    const unscoped = await startHarness();
    const scopedJoin = await connectRawAgent({
      port: unscoped.edge.agentPort,
      token: `channel-${"1".repeat(48)}`,
    });
    expect(scopedJoin.denied).toBe("unauthenticated");

    const overlap = createChannelFile();
    const tokenA = `channel-a-${randomBytes(24).toString("hex")}`;
    const tokenB = `channel-b-${randomBytes(24).toString("hex")}`;
    overlap.write({
      "tenant-a": { tokenSha256: sha256hex(tokenA), sites: ["tenant-alpha"] },
      "tenant-b": { tokenSha256: sha256hex(tokenB), sites: ["tenant-alpha"] },
    });
    const edge = await startEdge(baseEdgeOptions({
      channelCredentials: createChannelCredentialStore({ filePath: overlap.filePath }),
    }));
    closers.push(() => edge.close());
    const first = await connectRawAgent({ port: edge.agentPort, token: tokenA });
    expect(first.denied).toBeNull();
    const second = await connectRawAgent({ port: edge.agentPort, token: tokenB });
    expect(second.denied).toBe("overlapping_tenant");
    expect(edge.agentIds).toEqual(["tenant-a"]);

    const mixed = createChannelFile();
    const unscopedToken = `channel-u-${randomBytes(24).toString("hex")}`;
    const scopedToken = `channel-s-${randomBytes(24).toString("hex")}`;
    mixed.write({
      "tenant-a": { tokenSha256: sha256hex(unscopedToken) },
      "tenant-b": { tokenSha256: sha256hex(scopedToken), sites: ["tenant-beta"] },
    });
    const mixedEdge = await startEdge(baseEdgeOptions({
      channelCredentials: createChannelCredentialStore({ filePath: mixed.filePath }),
    }));
    closers.push(() => mixedEdge.close());
    const sole = await connectRawAgent({ port: mixedEdge.agentPort, token: unscopedToken });
    expect(sole.denied).toBeNull();
    const extra = await connectRawAgent({ port: mixedEdge.agentPort, token: scopedToken });
    expect(extra.denied).toBe("unbound_tenant");
  });

  it("does not fail tenant A when tenant B disconnects, in-flight or next request", async () => {
    const harness = await startTwoTenantHarness();
    const { tenant: tenantA } = await startRealAgent(harness, { token: harness.tokenA });
    const { agent: agentB } = await startRealAgent(harness, { token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const jwtB = await issuer.signToken({ clientId: "client-b" });
    const clientA = await connectModernClient(harness.edge.northboundUrl, jwtA, []);

    const hold = tenantA.armHold();
    const inFlight = clientA.callTool({
      name: "drupal_relay_echo",
      arguments: { hold: true, site: "tenant-alpha" },
    });
    await hold.started;
    agentB.drop();
    await expect.poll(() => harness.edge.agentIds).toEqual(["tenant-a"]);
    hold.release();
    const finished = echoPayload(await inFlight);
    expect(finished.tenant).toBe(true);

    const next = echoPayload(await clientA.callTool({
      name: "drupal_relay_echo",
      arguments: { site: "tenant-alpha" },
    }));
    expect(next.tenant).toBe(true);

    const bGone = await modernCall(harness.edge.northboundUrl, jwtB, {
      args: { site: "tenant-beta" },
    });
    expect(bGone.status).toBe(503);
    expect(JSON.parse(bGone.body)).toEqual({ error: "no_agent" });
  });

  it("ignores a cross-tenant mcp-response injection and still completes from the owner", async () => {
    const harness = await startTwoTenantHarness();
    const rawA = await connectRawAgent({
      port: harness.edge.agentPort,
      token: harness.tokenA,
      autoReply: false,
    });
    const rawB = await connectRawAgent({
      port: harness.edge.agentPort,
      token: harness.tokenB,
      autoReply: false,
    });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const pending = modernCall(harness.edge.northboundUrl, jwtA, {
      args: { site: "tenant-alpha" },
    });
    await expect.poll(
      () => rawA.frames.filter((frame) => frame.type === "mcp-request").length,
    ).toBe(1);
    const request = rawA.frames.find((frame) => frame.type === "mcp-request");
    expect(request.correlation).toEqual({
      requestId: request.id,
      tenant: "tenant-a",
      target: "tenant-alpha",
      source: "grant",
    });
    expect(JSON.stringify(request)).not.toContain(harness.tokenA);
    expect(JSON.stringify(request)).not.toContain(harness.tokenB);
    expect(JSON.stringify(request)).not.toContain(jwtA);

    writeFrame(rawB.socket, {
      type: "mcp-response",
      id: request.id,
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ injected: true }),
    });
    await settle();
    writeFrame(rawA.socket, {
      type: "mcp-response",
      id: request.id,
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, result: { from: "tenant-a" } }),
    });
    const res = await pending;
    expect(res.status).toBe(200);
    expect(res.body).toContain("tenant-a");
    expect(res.body).not.toContain("injected");
    expect(rawB.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
  });

  it("fails closed when a connected agent's sites bind is hot-reloaded", async () => {
    const harness = await startTwoTenantHarness();
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const jwtB = await issuer.signToken({ clientId: "client-b" });

    harness.channel.write({
      "tenant-a": { tokenSha256: sha256hex(harness.tokenA), sites: ["tenant-beta"] },
      "tenant-b": { tokenSha256: sha256hex(harness.tokenB), sites: ["tenant-beta"] },
    });
    const stale = await modernCall(harness.edge.northboundUrl, jwtA, {
      args: { site: "tenant-alpha" },
    });
    expect(stale.status).toBe(503);
    expect(JSON.parse(stale.body)).toEqual({ error: "no_agent" });
    await expect.poll(() => [...harness.edge.agentIds]).toEqual(["tenant-b"]);

    const stillB = await modernCall(harness.edge.northboundUrl, jwtB, {
      args: { site: "tenant-beta" },
    });
    expect(stillB.status).toBe(200);
    await settle();
    expect(rawB.frames.filter((frame) => frame.type === "mcp-request")).toHaveLength(1);
  });

  it("destroys a socket that sends mcp-response before hello", async () => {
    const harness = await startTwoTenantHarness();
    const { tenant } = await startRealAgent(harness, { token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const hold = tenant.armHold();
    const client = await connectModernClient(harness.edge.northboundUrl, jwtA, []);
    const inFlight = client.callTool({
      name: "drupal_relay_echo",
      arguments: { hold: true, site: "tenant-alpha" },
    });
    await hold.started;

    const rogue = netConnect({ host: "127.0.0.1", port: harness.edge.agentPort });
    closers.push(() => { rogue.destroy(); });
    await new Promise((resolve, reject) => {
      rogue.once("connect", resolve);
      rogue.once("error", reject);
    });
    writeFrame(rogue, {
      type: "mcp-response",
      id: "guessed-id",
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ injected: true }),
    });
    await expect.poll(() => rogue.destroyed || rogue.readableEnded).toBeTruthy();

    hold.release();
    const finished = echoPayload(await inFlight);
    expect(finished.tenant).toBe(true);
    expect(finished).not.toHaveProperty("injected");
  });

  it("reconnects one tenant without dropping the other", async () => {
    const harness = await startTwoTenantHarness();
    const { agent: agentA } = await startRealAgent(harness, { token: harness.tokenA });
    await startRealAgent(harness, { token: harness.tokenB });
    expect([...harness.edge.agentIds].sort()).toEqual(["tenant-a", "tenant-b"]);

    agentA.drop();
    await expect.poll(() => [...harness.edge.agentIds]).toEqual(["tenant-b"]);

    const hello = await agentA.dial();
    expect(hello.ok).toBe(true);
    expect(hello.agent).toEqual({ agentId: "tenant-a" });
    expect([...harness.edge.agentIds].sort()).toEqual(["tenant-a", "tenant-b"]);
  });
});

describe("authoritative tenant routing (#244)", () => {
  it("routes by tenantGrants without a caller tenant hint and stamps identity.tenant", async () => {
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS });
    const { tenant } = await startRealAgent(harness, { token: harness.tokenA });
    await startRealAgent(harness, { token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const client = await connectModernClient(harness.edge.northboundUrl, jwtA, []);
    const echoed = echoPayload(await client.callTool({
      name: "drupal_relay_echo",
      arguments: { site: "tenant-alpha" },
    }));
    expect(echoed.identity.tenant).toBe("tenant-a");
    expect(echoed.identity.clientId).toBe("client-a");
    expect(tenant.calls[0].identity.tenant).toBe("tenant-a");
  });

  it("rejects a caller tenant hint for another tenant with zero frames on either tunnel", async () => {
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const crossed = await modernCall(harness.edge.northboundUrl, jwtA, {
      args: { tenant: "tenant-b", site: "tenant-alpha" },
    });
    expect(crossed.status).toBe(403);
    expect(JSON.parse(crossed.body)).toEqual({ error: "not_entitled" });
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
    expect(rawB.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
  });

  it("strips the tenant hint from the framed body and records grant correlation", async () => {
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const res = await modernCall(harness.edge.northboundUrl, jwtA, {
      args: { tenant: "tenant-a", site: "tenant-alpha" },
    });
    expect(res.status).toBe(200);
    await settle();
    const request = rawA.frames.find((frame) => frame.type === "mcp-request");
    expect(request.correlation).toEqual({
      requestId: request.id,
      tenant: "tenant-a",
      target: "tenant-alpha",
      source: "grant",
    });
    expect(request.body?.params?.arguments?.tenant).toBeUndefined();
    expect(request.body?.params?.arguments?.site).toBe("tenant-alpha");
    expect(request.identity.tenant).toBe("tenant-a");
  });

  it("does not treat a caller tenant name as a site", async () => {
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const asSite = await modernCall(harness.edge.northboundUrl, jwtA, {
      args: { site: "tenant-a" },
    });
    expect(asSite.status).toBe(403);
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
  });

  it("refuses a client missing from tenantGrants even when site grants would match", async () => {
    const harness = await startTwoTenantHarness({
      tenantGrants: { "client-b": ["tenant-b"] },
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtA, {
      args: { site: "tenant-alpha" },
    });
    expect(denied.status).toBe(403);
    expect(JSON.parse(denied.body)).toEqual({ error: "not_entitled" });
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
    expect(rawB.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
  });

  it("does not let a matching tenant hint reach a site bound to another tenant", async () => {
    const harness = await startTwoTenantHarness({
      grants: {
        "client-a": ["tenant-alpha", "tenant-beta"],
        "client-b": ["tenant-beta"],
      },
      tenantGrants: TENANT_GRANTS,
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const expanded = await modernCall(harness.edge.northboundUrl, jwtA, {
      args: { tenant: "tenant-a", site: "tenant-beta" },
    });
    expect(expanded.status).toBe(403);
    expect(JSON.parse(expanded.body)).toEqual({ error: "not_entitled" });
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
    expect(rawB.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
  });

  it("fans tools/list only to the grant-selected tenant", async () => {
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const listed = await modernCall(harness.edge.northboundUrl, jwtA, { method: "tools/list" });
    expect(listed.status).toBe(200);
    await settle();
    const request = rawA.frames.find((frame) => frame.type === "mcp-request");
    expect(request?.identity?.tenant).toBe("tenant-a");
    expect(rawB.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
  });
});

const ACTOR_A = "11111111-1111-4111-8111-111111111111";
const ACTORS = {
  "client-a": { uuid: ACTOR_A, delegators: ["operator-1"] },
};

describe("principal actor mapping (#247)", () => {
  it("stamps identity.actor from the grant and ignores a caller actor hint", async () => {
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      actors: ACTORS,
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const res = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_create_node",
      args: { site: "tenant-alpha", actor: "99999999-9999-4999-8999-999999999999" },
    });
    expect(res.status).toBe(200);
    await settle();
    const request = rawA.frames.find((frame) => frame.type === "mcp-request");
    expect(request.tokenLive).toBe(true);
    expect(request.identity.actor).toBe(ACTOR_A);
    expect(request.body?.params?.arguments?.actor).toBeUndefined();
    expect(request.correlation.actor).toBe(ACTOR_A);
    expect(JSON.stringify(request)).not.toContain(jwtA);
  });

  it("refuses an unmapped write with 403 even when no agent is connected", async () => {
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      actors: ACTORS,
    });
    const jwtB = await issuer.signToken({ clientId: "client-b" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtB, {
      name: "drupal_create_node",
      args: { site: "tenant-beta" },
    });
    expect(denied.status).toBe(403);
    expect(JSON.parse(denied.body)).toEqual({ error: "not_entitled" });

    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const down = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_create_node",
      args: { site: "tenant-alpha" },
    });
    expect(down.status).toBe(503);
    expect(JSON.parse(down.body)).toEqual({ error: "no_agent" });
  });

  it("refuses an unmapped write with zero frames", async () => {
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      actors: ACTORS,
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtB = await issuer.signToken({ clientId: "client-b" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtB, {
      name: "drupal_create_node",
      args: { site: "tenant-beta" },
    });
    expect(denied.status).toBe(403);
    expect(JSON.parse(denied.body)).toEqual({ error: "not_entitled" });
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
    expect(rawB.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
  });

  it("refuses an unmapped GraphQL mutation with zero frames but allows an unmapped GraphQL query", async () => {
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      actors: ACTORS,
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtB = await issuer.signToken({ clientId: "client-b" });
    const deniedMutation = await modernCall(harness.edge.northboundUrl, jwtB, {
      name: "drupal_graphql",
      args: { site: "tenant-beta", query: "mutation { createNode { id } }" },
    });
    expect(deniedMutation.status).toBe(403);
    expect(JSON.parse(deniedMutation.body)).toEqual({ error: "not_entitled" });
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
    expect(rawB.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);

    const allowedQuery = await modernCall(harness.edge.northboundUrl, jwtB, {
      name: "drupal_graphql",
      args: { site: "tenant-beta", query: "query { node(id: 1) { id } }" },
    });
    expect(allowedQuery.status).toBe(200);
    await settle();
    expect(rawB.frames.some((frame) => frame.type === "mcp-request")).toBe(true);
  });

  it("refuses a disallowed act.sub on writes and stamps an allowlisted delegator", async () => {
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      actors: ACTORS,
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const stranger = await issuer.signToken({
      clientId: "client-a",
      claims: { act: { sub: "stranger" } },
    });
    const crossed = await modernCall(harness.edge.northboundUrl, stranger, {
      name: "drupal_create_node",
      args: { site: "tenant-alpha" },
    });
    expect(crossed.status).toBe(403);
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);

    const delegated = await issuer.signToken({
      clientId: "client-a",
      claims: { act: { sub: "operator-1" } },
    });
    const res = await modernCall(harness.edge.northboundUrl, delegated, {
      name: "drupal_create_node",
      args: { site: "tenant-alpha", delegator: "forged" },
    });
    expect(res.status).toBe(200);
    await settle();
    const request = rawA.frames.find((frame) => frame.type === "mcp-request");
    expect(request.identity.delegator).toBe("operator-1");
    expect(request.body?.params?.arguments?.delegator).toBeUndefined();
  });

  it("does not require an actor when auth.actors is omitted", async () => {
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const res = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_create_node",
      args: { site: "tenant-alpha" },
    });
    expect(res.status).toBe(200);
    await settle();
    const request = rawA.frames.find((frame) => frame.type === "mcp-request");
    expect(request.identity.actor).toBeUndefined();
    expect(request.tokenLive).toBe(true);
    expect(JSON.stringify(request.headers ?? {})).not.toMatch(/authorization/i);
  });
});

describe("DEV-846 relay write re-introspect", () => {
  afterEach(() => {
    setEdgeWriteReintrospectGuard(true);
  });

  it("does not forward a write when the second introspection is a kill", async () => {
    let introspects = 0;
    const fetchFn = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = String(init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (url.split("?")[0].endsWith("/introspect") && method === "POST") {
        introspects += 1;
        if (introspects >= 2) {
          return new Response(JSON.stringify({ active: false, killed: true, sub: "northbound-agent" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
      }
      return issuer.fetchFn(input, init);
    };
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS, fetchFn });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const res = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_create_node",
      args: { site: "tenant-alpha" },
    });
    expect(res.status).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toMatch(/^Access denied:/);
    expect(body.result.content[0].text).not.toMatch(/northbound-agent|killed|tok/i);
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
    expect(introspects).toBeGreaterThanOrEqual(2);
  });

  it("forwards a killed write when the edge re-check is skipped (red evidence)", async () => {
    setEdgeWriteReintrospectGuard(false);
    let introspects = 0;
    const fetchFn = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = String(init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (url.split("?")[0].endsWith("/introspect") && method === "POST") {
        introspects += 1;
        if (introspects >= 2) {
          return new Response(JSON.stringify({ active: false, killed: true, sub: "northbound-agent" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
      }
      return issuer.fetchFn(input, init);
    };
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS, fetchFn });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const res = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_create_node",
      args: { site: "tenant-alpha" },
    });
    expect(res.status).toBe(200);
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request").length).toBeGreaterThan(0);
  });

  it("does not stamp tokenLive on a read", async () => {
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const res = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_relay_echo",
      args: { site: "tenant-alpha" },
    });
    expect(res.status).toBe(200);
    await settle();
    const request = rawA.frames.find((frame) => frame.type === "mcp-request");
    expect(request.tokenLive).toBeUndefined();
  });
});

const POLICY_A = "aa".repeat(32);
const POLICIES = { "client-a": POLICY_A };

describe("principal policy digest (#250)", () => {
  it("stamps identity.policy from the grant and ignores a caller policy hint", async () => {
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: POLICIES,
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const res = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha", policy: "bb".repeat(32), digest: "cc".repeat(32) },
    });
    expect(res.status).toBe(200);
    await settle();
    const request = rawA.frames.find((frame) => frame.type === "mcp-request");
    expect(request.identity.policy).toBe(POLICY_A);
    expect(request.body?.params?.arguments?.policy).toBeUndefined();
    expect(request.body?.params?.arguments?.digest).toBeUndefined();
    expect(request.correlation.policyDigest).toBe(POLICY_A);
    expect(JSON.stringify(request)).not.toContain(jwtA);
  });

  it("refuses an unmapped non-diagnostic call with zero frames, including with no agent", async () => {
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: POLICIES,
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtB = await issuer.signToken({ clientId: "client-b" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtB, {
      name: "drupal_list_nodes",
      args: { site: "tenant-beta" },
    });
    expect(denied.status).toBe(403);
    expect(JSON.parse(denied.body)).toEqual({ error: "not_entitled" });
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);

    const nameless = await modernCall(harness.edge.northboundUrl, jwtB, {
      name: "",
      args: { site: "tenant-beta" },
    });
    expect(nameless.status).toBe(403);

    const noAgent = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: POLICIES,
    });
    const ghost = await issuer.signToken({ clientId: "client-b" });
    const down = await modernCall(noAgent.edge.northboundUrl, ghost, {
      name: "drupal_list_nodes",
      args: { site: "tenant-beta" },
    });
    expect(down.status).toBe(403);
    expect(JSON.parse(down.body)).toEqual({ error: "not_entitled" });
  });

  it("still serves diagnostic tools without a policy mapping", async () => {
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: POLICIES,
    });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtB = await issuer.signToken({ clientId: "client-b" });
    const res = await modernCall(harness.edge.northboundUrl, jwtB, {
      name: "drupal_list_sites",
      args: { site: "tenant-beta" },
    });
    expect(res.status).toBe(200);
    await settle();
    expect(rawB.frames.some((frame) => frame.type === "mcp-request")).toBe(true);
  });

  it("does not require a policy digest when auth.policies is omitted", async () => {
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const res = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(res.status).toBe(200);
    await settle();
    const request = rawA.frames.find((frame) => frame.type === "mcp-request");
    expect(request.identity.policy).toBeUndefined();
    expect(request.correlation.policyDigest).toBeUndefined();
  });
});

describe("W&L-operated bundle promotion (#253)", () => {
  function sealedLab() {
    const enforcement = createLocalPolicyEnforcement({ signingKey: "lab-sentinel-key" });
    const bundle = enforcement.mint(["delete"], 3600);
    const digest = bundle.digest;
    return {
      enforcement,
      digest,
      document: bundle.toArray(),
      policies: { "client-a": digest },
      promotions: {
        [digest]: {
          document: bundle.toArray(),
          approvals: ["operator-a", "operator-b"],
        },
      },
    };
  }

  it("fans a dual-controlled bundle, attests locally, and stamps the digest", async () => {
    const lab = sealedLab();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: lab.policies,
      promotions: lab.promotions,
    });
    const rawA = await connectAttestingAgent({
      port: harness.edge.agentPort,
      token: harness.tokenA,
      enforcement: lab.enforcement,
    });
    await settle();
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const res = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha", policy: "ff".repeat(32) },
    });
    expect(res.status).toBe(200);
    await settle();
    const request = rawA.frames.find((frame) => frame.type === "mcp-request");
    expect(request.identity.policy).toBe(lab.digest);
    expect(request.correlation.policyDigest).toBe(lab.digest);
    expect(request.body?.params?.arguments?.policy).toBeUndefined();
    expect(lab.enforcement.activeDigest()).toBe(lab.digest);
  });

  it("refuses a single-approval promotion with zero frames", async () => {
    const lab = sealedLab();
    lab.promotions[lab.digest].approvals = ["operator-a"];
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: lab.policies,
      promotions: lab.promotions,
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    expect(rawA.frames.filter((frame) => frame.type === "policy-bundle")).toEqual([]);
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(denied.status).toBe(403);
    expect(JSON.parse(denied.body)).toEqual({ error: "not_entitled" });
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
  });

  it("ignores a hook attestation whose digest is not a SHA-256 hex", async () => {
    const lab = sealedLab();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: lab.policies,
      promotions: lab.promotions,
    });
    await startRealAgent(harness, {
      token: harness.tokenA,
      policyEnforcement: {
        activate: () => ({ ok: true, digest: "not-a-digest".repeat(200), reason: "x".repeat(200) }),
      },
    });
    await settle();
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(denied.status).toBe(403);
  });

  it("ignores an attestation for a digest the edge did not offer", async () => {
    const lab = sealedLab();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: lab.policies,
      promotions: lab.promotions,
    });
    const rawA = await connectAttestingAgent({
      port: harness.edge.agentPort,
      token: harness.tokenA,
      enforcement: {
        activate: () => ({ ok: true, digest: "ff".repeat(32), attested: true }),
      },
    });
    await settle();
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(denied.status).toBe(403);
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
  });

  it("refuses when the attested digest does not match the grant", async () => {
    const lab = sealedLab();
    const other = createLocalPolicyEnforcement({ signingKey: "other-sentinel-key" });
    const otherBundle = other.mint(["view"], 3600);
    lab.promotions[otherBundle.digest] = {
      document: otherBundle.toArray(),
      approvals: ["operator-a", "operator-b"],
    };
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: lab.policies,
      promotions: lab.promotions,
    });
    const rawA = await connectAttestingAgent({
      port: harness.edge.agentPort,
      token: harness.tokenA,
      enforcement: {
        activate: () => ({ ok: true, digest: otherBundle.digest, attested: true }),
      },
    });
    await settle();
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(denied.status).toBe(403);
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
  });

  it("fans the document but refuses when local verify fails", async () => {
    const lab = sealedLab();
    const tampered = { ...lab.document, denials: { operations: [] } };
    lab.promotions[lab.digest].document = tampered;
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: lab.policies,
      promotions: lab.promotions,
    });
    await startRealAgent(harness, {
      token: harness.tokenA,
      policyEnforcement: lab.enforcement,
    });
    await settle();
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_relay_echo",
      args: { site: "tenant-alpha" },
    });
    expect(denied.status).toBe(403);
    expect(lab.enforcement.activeDigest()).toBeNull();
  });

  it("refuses a raw agent that never attests, including with no agent", async () => {
    const lab = sealedLab();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: lab.policies,
      promotions: lab.promotions,
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    expect(rawA.frames.some((frame) => frame.type === "policy-bundle")).toBe(true);
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(denied.status).toBe(403);
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);

    const down = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: lab.policies,
      promotions: lab.promotions,
    });
    const ghost = await issuer.signToken({ clientId: "client-a" });
    const none = await modernCall(down.edge.northboundUrl, ghost, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(none.status).toBe(403);
    expect(JSON.parse(none.body)).toEqual({ error: "not_entitled" });
  });

  it("still serves diagnostic tools without an attestation", async () => {
    const lab = sealedLab();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: lab.policies,
      promotions: lab.promotions,
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const res = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_sites",
      args: { site: "tenant-alpha" },
    });
    expect(res.status).toBe(200);
    await settle();
    expect(rawA.frames.some((frame) => frame.type === "mcp-request")).toBe(true);
  });

  it("does not require attestation when auth.promotions is omitted", async () => {
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: POLICIES,
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    expect(rawA.frames.filter((frame) => frame.type === "policy-bundle")).toEqual([]);
    const jwtA = await issuer.signToken({ clientId: "client-a" });
    const res = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(res.status).toBe(200);
  });
});


// ---------------------------------------------------------------------------

/** Authenticated northbound GET against the edge's usage surface. */
function usageGet(url, jwt, query = {}) {
  return northboundGet(url, "/usage", jwt, query);
}

/** Authenticated northbound GET against the edge's assessor surface. */
function assessorGet(url, jwt, query = {}) {
  return northboundGet(url, "/assessor", jwt, query);
}

function northboundGet(url, path, jwt, query = {}) {
  const target = new URL(url);
  const search = new URLSearchParams(query).toString();
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: target.hostname,
      port: target.port,
      path: `${path}${search ? `?${search}` : ""}`,
      method: "GET",
      headers: jwt ? { authorization: `Bearer ${jwt}` } : {},
    }, (res) => {
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("attributable usage, quotas, and abuse signals (#256)", () => {
  function mcpRequests(raw) {
    return raw.frames.filter((frame) => frame.type === "mcp-request");
  }

  it("records a decision and receipt chain that matches the framed correlation", async () => {
    const usage = createUsageLedger();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: POLICIES,
      usage,
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const res = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(res.status).toBe(200);
    await settle();
    const frame = mcpRequests(rawA)[0];
    const records = usage.records();
    expect(records.map((row) => row.phase)).toEqual(["decision", "receipt"]);
    const [decision, receipt] = records;
    expect(decision).toMatchObject({
      decision: "allow",
      reason: null,
      requestId: frame.correlation.requestId,
      tenant: "tenant-a",
      principal: { clientId: "client-a", sub: "sub-a" },
      principalKey: "sub-a",
      method: "tools/call",
      tool: "drupal_list_nodes",
      policyDigest: POLICIES["client-a"],
      units: 1,
    });
    expect(decision.bytesIn).toBeGreaterThan(0);
    expect(receipt).toMatchObject({
      requestId: frame.correlation.requestId,
      decisionId: decision.decisionId,
      tenant: "tenant-a",
      principalKey: "sub-a",
      outcome: "ok",
      status: 200,
    });
    expect(receipt.bytesOut).toBeGreaterThan(0);
    expect(receipt.durationMs).toBeGreaterThanOrEqual(0);
    expect(reconcileUsage(records).summary).toMatchObject({
      settled: 1, denied: 0, missing: 0, duplicate: 0, uncertain: 0, truncated: false,
    });
  });

  it("records a cross-tenant denial against the principal's granted tenant with zero frames", async () => {
    const usage = createUsageLedger();
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS, usage });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha", tenant: "tenant-b" },
    });
    expect(denied.status).toBe(403);
    await settle();
    expect(mcpRequests(rawA)).toEqual([]);
    expect(mcpRequests(rawB)).toEqual([]);
    const records = usage.records();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      phase: "decision",
      decision: "deny",
      reason: "not_entitled",
      requestId: null,
      tenant: "tenant-a",
      principalKey: "sub-a",
      tool: "drupal_list_nodes",
    });
    expect(usage.query({ tenant: "tenant-b" })).toEqual([]);
  });

  it("exhausts a tenant quota with 429 and Retry-After and zero frames on either tunnel", async () => {
    const usage = createUsageLedger();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      usage,
      quotas: {
        tenants: { "tenant-a": { requests: 2, windowSec: 60 }, "tenant-b": { requests: 5 } },
      },
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const call = () => modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    const third = await call();
    expect(third.status).toBe(429);
    expect(JSON.parse(third.body)).toEqual({ error: "quota_exceeded", scope: "tenant" });
    expect(Number(third.headers["retry-after"])).toBeGreaterThan(0);
    expect(Number(third.headers["retry-after"])).toBeLessThanOrEqual(60);
    await settle();
    expect(mcpRequests(rawA)).toHaveLength(2);
    expect(mcpRequests(rawB)).toEqual([]);

    const jwtB = await issuer.signToken({ clientId: "client-b", sub: "sub-b" });
    const other = await modernCall(harness.edge.northboundUrl, jwtB, {
      name: "drupal_list_nodes",
      args: { site: "tenant-beta" },
    });
    expect(other.status).toBe(200);

    const denials = usage.query({ tenant: "tenant-a" })
      .filter((row) => row.phase === "decision" && row.decision === "deny");
    expect(denials).toHaveLength(1);
    expect(denials[0]).toMatchObject({ reason: "quota_exceeded", principalKey: "sub-a" });
  });

  it("refuses a tenant without a quota row when the tenants table is present", async () => {
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      quotas: { tenants: { "tenant-b": { requests: 5 } } },
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(denied.status).toBe(403);
    expect(JSON.parse(denied.body)).toEqual({ error: "not_entitled" });
    await settle();
    expect(mcpRequests(rawA)).toEqual([]);
    const jwtB = await issuer.signToken({ clientId: "client-b", sub: "sub-b" });
    const ok = await modernCall(harness.edge.northboundUrl, jwtB, {
      name: "drupal_list_nodes",
      args: { site: "tenant-beta" },
    });
    expect(ok.status).toBe(200);
    await settle();
    expect(mcpRequests(rawB)).toHaveLength(1);
  });

  it("keeps principal quotas apart inside one tenant", async () => {
    const usage = createUsageLedger();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      usage,
      quotas: { principals: { "sub-a1": { requests: 1 }, "sub-a2": { requests: 1 } } },
    });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA1 = await issuer.signToken({ clientId: "client-a", sub: "sub-a1" });
    const jwtA2 = await issuer.signToken({ clientId: "client-a", sub: "sub-a2" });
    const call = (jwt) => modernCall(harness.edge.northboundUrl, jwt, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect((await call(jwtA1)).status).toBe(200);
    const second = await call(jwtA1);
    expect(second.status).toBe(429);
    expect(JSON.parse(second.body)).toEqual({ error: "quota_exceeded", scope: "principal" });
    expect((await call(jwtA2)).status).toBe(200);
    await settle();
    expect(usage.query({ tenant: "tenant-a", principalKey: "sub-a1" }).map((row) => row.phase))
      .toEqual(["decision", "receipt", "decision"]);
    expect(usage.query({ tenant: "tenant-a", principalKey: "sub-a2" }).map((row) => row.phase))
      .toEqual(["decision", "receipt"]);
  });

  it("locks a principal after repeated denials and releases when the lock expires", async () => {
    let t = Date.now();
    const usage = createUsageLedger({ now: () => t });
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      usage,
      quotas: { abuse: { denials: 2, windowSec: 60, lockSec: 30 } },
      now: () => t,
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const crossTenant = () => modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha", tenant: "tenant-b" },
    });
    const valid = () => modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect((await crossTenant()).status).toBe(403);
    expect((await crossTenant()).status).toBe(403);
    const locked = await valid();
    expect(locked.status).toBe(429);
    expect(JSON.parse(locked.body)).toEqual({ error: "abuse_locked", scope: "abuse" });
    expect(locked.headers["retry-after"]).toBe("30");
    await settle();
    expect(mcpRequests(rawA)).toEqual([]);

    const jwtB = await issuer.signToken({ clientId: "client-b", sub: "sub-b" });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const unaffected = await modernCall(harness.edge.northboundUrl, jwtB, {
      name: "drupal_list_nodes",
      args: { site: "tenant-beta" },
    });
    expect(unaffected.status).toBe(200);
    await settle();
    expect(mcpRequests(rawB)).toHaveLength(1);

    t += 30_000;
    expect((await valid()).status).toBe(200);
    await settle();
    expect(mcpRequests(rawA)).toHaveLength(1);
    const reasons = usage.query({ tenant: "tenant-a", principalKey: "sub-a" })
      .filter((row) => row.phase === "decision")
      .map((row) => row.reason);
    expect(reasons).toEqual(["not_entitled", "not_entitled", "abuse_locked", null]);
  });

  it("does not count a shared tenant-quota exhaustion toward the caller's abuse lock", async () => {
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      quotas: {
        tenants: { "tenant-a": { requests: 1, windowSec: 60 } },
        abuse: { denials: 1, windowSec: 60, lockSec: 60 },
      },
    });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const call = () => modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect((await call()).status).toBe(200);
    for (let i = 0; i < 2; i += 1) {
      const denied = await call();
      expect(denied.status).toBe(429);
      expect(JSON.parse(denied.body)).toEqual({ error: "quota_exceeded", scope: "tenant" });
    }
    const crossTenant = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha", tenant: "tenant-b" },
    });
    expect(crossTenant.status).toBe(403);
    const locked = await call();
    expect(JSON.parse(locked.body)).toEqual({ error: "abuse_locked", scope: "abuse" });
  });

  it("routes colliding sub and client-id values to their own rows and usage partitions", async () => {
    const usage = createUsageLedger();
    const shared = "shared-id";
    const harness = await startTwoTenantHarness({
      grants: {
        [`sub:${shared}`]: ["tenant-alpha"],
        [`client:${shared}`]: ["tenant-beta"],
      },
      tenantGrants: {
        [`sub:${shared}`]: ["tenant-a"],
        [`client:${shared}`]: ["tenant-b"],
      },
      usage,
    });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const asUser = await issuer.signToken({ clientId: "desktop-app", sub: shared });
    const asClient = await issuer.signToken({ clientId: shared, sub: "other-user" });

    expect((await modernCall(harness.edge.northboundUrl, asUser, {
      name: "drupal_list_nodes", args: { site: "tenant-alpha" },
    })).status).toBe(200);
    expect((await modernCall(harness.edge.northboundUrl, asUser, {
      name: "drupal_list_nodes", args: { site: "tenant-beta" },
    })).status).toBe(403);
    expect((await modernCall(harness.edge.northboundUrl, asClient, {
      name: "drupal_list_nodes", args: { site: "tenant-beta" },
    })).status).toBe(200);
    expect((await modernCall(harness.edge.northboundUrl, asClient, {
      name: "drupal_list_nodes", args: { site: "tenant-alpha" },
    })).status).toBe(403);
    await settle();

    const userUsage = JSON.parse((await usageGet(harness.edge.northboundUrl, asUser)).body);
    expect(userUsage.tenant).toBe("tenant-a");
    expect(userUsage.records.every((row) => row.tenant === "tenant-a")).toBe(true);
    const clientUsage = JSON.parse((await usageGet(harness.edge.northboundUrl, asClient)).body);
    expect(clientUsage.tenant).toBe("tenant-b");
    expect(clientUsage.records.every((row) => row.tenant === "tenant-b")).toBe(true);
    expect((await usageGet(harness.edge.northboundUrl, asClient, { tenant: "tenant-a" })).status)
      .toBe(403);
  });

  it("denies a sub allow when the matching client row is revoked (DEV-2441)", async () => {
    const harness = await startTwoTenantHarness({
      grants: {
        "sub:alice": ["tenant-alpha"],
        "client:desktop-app": { revoked: true },
      },
      tenantGrants: {
        "sub:alice": ["tenant-a"],
        "client:desktop-app": ["tenant-a"],
      },
    });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwt = await issuer.signToken({ clientId: "desktop-app", sub: "alice" });
    const denied = await modernCall(harness.edge.northboundUrl, jwt, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(denied.status).toBe(403);
    expect(JSON.parse(denied.body)).toEqual({ error: "not_entitled" });
    await settle();
    expect(rawA.frames.filter((frame) => frame.type === "mcp-request")).toEqual([]);
  });

  it("denies cross-tenant usage reads and serves only the caller's partition", async () => {
    const usage = createUsageLedger();
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS, usage });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const jwtB = await issuer.signToken({ clientId: "client-b", sub: "sub-b" });
    expect((await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes", args: { site: "tenant-alpha" },
    })).status).toBe(200);
    expect((await modernCall(harness.edge.northboundUrl, jwtB, {
      name: "drupal_list_nodes", args: { site: "tenant-beta" },
    })).status).toBe(200);
    await settle();

    const crossed = await usageGet(harness.edge.northboundUrl, jwtB, { tenant: "tenant-a" });
    expect(crossed.status).toBe(403);
    expect(JSON.parse(crossed.body)).toEqual({ error: "not_entitled" });
    expect(crossed.body).not.toContain("records");

    const own = await usageGet(harness.edge.northboundUrl, jwtB);
    expect(own.status).toBe(200);
    const payload = JSON.parse(own.body);
    expect(payload.tenant).toBe("tenant-b");
    expect(payload.records.map((row) => row.phase)).toEqual(["decision", "receipt"]);
    expect(payload.records.every((row) => row.tenant === "tenant-b")).toBe(true);
    expect(own.body).not.toContain("tenant-a");
    expect(own.body).not.toContain("sub-a");
    expect(payload.reconciliation.summary).toMatchObject({ settled: 1, total: 1 });

    const anonymous = await usageGet(harness.edge.northboundUrl, null);
    expect(anonymous.status).toBe(401);
    const unlisted = await usageGet(
      harness.edge.northboundUrl,
      await issuer.signToken({ clientId: "client-x", sub: "sub-x" }),
    );
    expect(unlisted.status).toBe(403);
    expect(JSON.parse(unlisted.body)).toEqual({ error: "not_entitled" });
  });

  it("names uncertain, duplicate, and orphan chains in the tenant's reconciliation", async () => {
    const usage = createUsageLedger();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      usage,
      fanDownTimeoutMs: 200,
    });
    const silent = await connectRawAgent({
      port: harness.edge.agentPort, token: harness.tokenA, autoReply: false,
    });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const call = () => modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    const timedOut = await call();
    expect(timedOut.status).toBe(502);
    expect(JSON.parse(timedOut.body)).toEqual({ error: "fan_down_failed" });
    const lostId = mcpRequests(silent)[0].id;
    silent.socket.destroy();
    await settle();

    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const rawB = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    expect((await call()).status).toBe(200);
    await settle();
    const settledId = mcpRequests(rawA)[0].id;
    // A late duplicate for the settled request, an orphan for a request that
    // never existed, and a cross-tenant injection from tenant-b's tunnel.
    writeFrame(rawA.socket, { type: "mcp-response", id: settledId, status: 200, headers: {}, body: "{}" });
    writeFrame(rawA.socket, { type: "mcp-response", id: "ghost-request", status: 200, headers: {}, body: "{}" });
    writeFrame(rawB.socket, { type: "mcp-response", id: settledId, status: 200, headers: {}, body: "{}" });
    await settle();

    const own = await usageGet(harness.edge.northboundUrl, jwtA);
    expect(own.status).toBe(200);
    const payload = JSON.parse(own.body);
    const states = Object.fromEntries(
      payload.reconciliation.findings.map((finding) => [finding.requestId, finding]),
    );
    expect(states[lostId]).toMatchObject({ state: "uncertain", reason: "fan_down_failed" });
    expect(states[settledId]).toMatchObject({ state: "duplicate", reason: "duplicate_receipt" });
    expect(states["ghost-request"]).toMatchObject({ state: "missing", reason: "decision_missing" });
    expect(payload.reconciliation.summary).toMatchObject({
      uncertain: 1, duplicate: 1, missing: 1, settled: 0, truncated: false,
    });

    const jwtB = await issuer.signToken({ clientId: "client-b", sub: "sub-b" });
    const other = JSON.parse((await usageGet(harness.edge.northboundUrl, jwtB)).body);
    expect(other.records.map((row) => [row.phase, row.reason])).toEqual([
      ["receipt", "unmatched_receipt"],
    ]);
    expect(other.reconciliation.findings).toEqual([
      { requestId: settledId, decisionId: null, state: "missing", reason: "decision_missing" },
    ]);
  });

  it("refuses to start when a grant table mixes a typed key with a bare key of the same value", async () => {
    const failure = await startEdge(baseEdgeOptions({
      grants: { "sub:alice": ["tenant-alpha"], alice: ["tenant-alpha"] },
    })).then(() => null, (error) => error);
    expect(failure).toBeInstanceOf(EdgeStartupError);
    expect(failure.message).toContain("auth.grants has both a typed key and a bare key for \"alice\"");
  });

  it("refuses to start when a site grant revoked value is not a boolean (DEV-2348)", async () => {
    const failure = await startEdge(baseEdgeOptions({
      grants: { "sub:alice": { revoked: "true" } },
    })).then(() => null, (error) => error);
    expect(failure).toBeInstanceOf(EdgeStartupError);
    expect(failure.message).toContain("revoked must be a boolean");
  });

  it("refuses to start when a site grant deny is not a list (DEV-2348)", async () => {
    const failure = await startEdge(baseEdgeOptions({
      grants: { "sub:alice": { allow: ["tenant-alpha"], deny: "tenant-alpha" } },
    })).then(() => null, (error) => error);
    expect(failure).toBeInstanceOf(EdgeStartupError);
    expect(failure.message).toContain("is not a site list");
  });

  it("refuses to start when a site grant row has an unknown key (DEV-2348)", async () => {
    const failure = await startEdge(baseEdgeOptions({
      grants: { "sub:alice": { uuid: "not-a-grant" } },
    })).then(() => null, (error) => error);
    expect(failure).toBeInstanceOf(EdgeStartupError);
    expect(failure.message).toContain("is not a site list");
  });

  it("refuses to start when a site grant allow list has a non-string entry (DEV-2348)", async () => {
    const failure = await startEdge(baseEdgeOptions({
      grants: { "sub:alice": ["tenant-alpha", 1] },
    })).then(() => null, (error) => error);
    expect(failure).toBeInstanceOf(EdgeStartupError);
    expect(failure.message).toContain("is not a site list");
  });

  it("refuses to start on a quota table it cannot read, naming the defect", async () => {
    for (const [quotas, reason] of [
      ["oops", "quotas"],
      [[{ tenants: { "tenant-a": { requests: 10 } } }], "quotas"],
      [{ tenant: { "tenant-a": { requests: 10 } } }, "tenant"],
      [{ tenants: "oops" }, "tenants"],
      [{ tenants: { "tenant-a": { requests: "10" } } }, "tenants.tenant-a.requests"],
      [{ abuse: {} }, "abuse.denials"],
    ]) {
      const failure = await startEdge(baseEdgeOptions({ quotas })).then(() => null, (error) => error);
      expect(failure).toBeInstanceOf(EdgeStartupError);
      expect(failure.message).toContain("auth.quotas");
      expect(failure.message).toContain(`"${reason}"`);
    }
  });

  it("refuses to start with a usage ledger that lacks the record / query / stats surface", async () => {
    for (const usage of [{}, { record() {} }, { record() {}, query() {} }, "ledger"]) {
      await expect(startEdge(baseEdgeOptions({ usage }))).rejects.toBeInstanceOf(EdgeStartupError);
    }
  });

  it("stamps the quota scope on the deny record even when the wire omits it", async () => {
    const usage = createUsageLedger();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      usage,
      quotas: { tenants: { "tenant-b": { requests: 5 } } },
    });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(JSON.parse(denied.body)).toEqual({ error: "not_entitled" });
    const record = usage.query({ tenant: "tenant-a" })[0];
    expect(record).toMatchObject({ decision: "deny", reason: "not_entitled", scope: "tenant" });
  });

  it("answers no_agent before the quota boundary on the site-derived path", async () => {
    const usage = createUsageLedger();
    const harness = await startTwoTenantHarness({
      usage,
      quotas: { tenants: { "tenant-a": { requests: 5 } }, abuse: { denials: 1, lockSec: 60 } },
    });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const call = () => modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    const down = await call();
    expect(down.status).toBe(503);
    expect(JSON.parse(down.body)).toEqual({ error: "no_agent" });
    // No abuse tick for an outage: the retry is still no_agent, not abuse_locked.
    const retry = await call();
    expect(retry.status).toBe(503);
    expect(usage.records().map((row) => row.reason)).toEqual(["no_agent", "no_agent"]);

    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    expect((await call()).status).toBe(200);
    await settle();
    expect(mcpRequests(rawA)).toHaveLength(1);
  });

  it("records a failed receipt and answers 502 when the agent's response cannot be relayed", async () => {
    const usage = createUsageLedger();
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS, usage });
    const rawA = await connectRawAgent({
      port: harness.edge.agentPort, token: harness.tokenA, autoReply: false,
    });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const call = () => modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    const answered = new Promise((resolve) => {
      let seen = 0;
      const timer = setInterval(() => {
        const frame = mcpRequests(rawA)[seen];
        if (!frame) return;
        seen += 1;
        writeFrame(rawA.socket, {
          type: "mcp-response",
          id: frame.id,
          status: seen === 1 ? 42 : 200,
          headers: seen === 1 ? {} : { "x-bad header": "v" },
          body: "{}",
        });
        if (seen === 2) {
          clearInterval(timer);
          resolve();
        }
      }, 10);
    });
    const badStatus = await call();
    expect(badStatus.status).toBe(502);
    expect(JSON.parse(badStatus.body)).toEqual({ error: "fan_down_failed" });
    const badHeader = await call();
    expect(badHeader.status).toBe(502);
    expect(JSON.parse(badHeader.body)).toEqual({ error: "fan_down_failed" });
    await answered;
    await settle();
    const receipts = usage.query({ tenant: "tenant-a" }).filter((row) => row.phase === "receipt");
    expect(receipts.map((row) => [row.outcome, row.reason])).toEqual([
      ["failed", "invalid_status"],
      ["failed", "relay_write_failed"],
    ]);
    const payload = JSON.parse((await usageGet(harness.edge.northboundUrl, jwtA)).body);
    expect(payload.reconciliation.summary).toMatchObject({ settled: 2, missing: 0, uncertain: 0 });
  });

  it("keeps the verdict when the ledger throws, and says so", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    closers.push(() => errors.mockRestore());
    const usage = {
      record() { throw new Error("disk full"); },
      query() { return []; },
      stats() { return { size: 0, dropped: 0, maxRecords: 1 }; },
    };
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS, usage });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const denied = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha", tenant: "tenant-b" },
    });
    expect(denied.status).toBe(403);
    expect(JSON.parse(denied.body)).toEqual({ error: "not_entitled" });
    const allowed = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(allowed.status).toBe(200);
    // An unmatched response frame must not crash the process either.
    writeFrame(rawA.socket, { type: "mcp-response", id: "ghost", status: 200, headers: {}, body: "{}" });
    await settle();
    expect(harness.edge.agentIds).toEqual(["tenant-a"]);
    expect(errors.mock.calls.some(([line]) => String(line).includes("usage record failed"))).toBe(true);
    expect(errors.mock.calls.every(([line]) => !String(line).includes("disk full"))).toBe(true);
  });

  it("answers 500 instead of crashing when the usage read surface fails", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    closers.push(() => errors.mockRestore());
    const usage = {
      record() {},
      query() { return []; },
      stats() { throw new Error("stats broke"); },
    };
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS, usage });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const res = await usageGet(harness.edge.northboundUrl, jwtA);
    expect(res.status).toBe(500);
    expect(res.body).not.toContain("stats broke");
    expect((await usageGet(harness.edge.northboundUrl, jwtA)).status).toBe(500);
  });

  it("keeps the v2.12.0 path when quotas and usage are omitted", async () => {
    const harness = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS });
    const rawA = await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    for (let i = 0; i < 3; i += 1) {
      expect((await modernCall(harness.edge.northboundUrl, jwtA, {
        name: "drupal_list_nodes", args: { site: "tenant-alpha" },
      })).status).toBe(200);
    }
    await settle();
    expect(mcpRequests(rawA)).toHaveLength(3);
    expect((await usageGet(harness.edge.northboundUrl, jwtA)).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------

describe("independently verifiable evidence (#261)", () => {
  async function waitForEvidence(ledger, predicate, ms = 250) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (predicate(ledger.records())) return ledger.records();
      await settle(10);
    }
    return ledger.records();
  }

  it("audits /usage and /assessor reads with the authenticated principal and tenant (DEV-858)", async () => {
    const rows = [];
    const keys = generateNotaryKeys();
    const notary = createNotary(keys);
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: POLICIES,
      usage: createUsageLedger(),
      evidence: createEvidenceLedger(),
      evidenceAnchor: { publicKey: keys.publicPin, submit: (digest) => notary.include(digest) },
      auditWriter: { write: (row) => { rows.push(row); } },
    });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const usage = await usageGet(harness.edge.northboundUrl, jwtA);
    expect(usage.status).toBe(200);
    const assessor = await assessorGet(harness.edge.northboundUrl, jwtA);
    expect(assessor.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const usageRow = rows.find((row) => row.route === "/usage");
    const assessorRow = rows.find((row) => row.route === "/assessor");
    expect(usageRow).toMatchObject({ status: 200, code: "ok", principal: "sub-a", tenant: "tenant-a" });
    expect(assessorRow).toMatchObject({ status: 200, code: "ok", principal: "sub-a", tenant: "tenant-a" });
  });

  it("reconciles one governed execution, anchors it, and cites it from /assessor", async () => {
    const keys = generateNotaryKeys();
    const notary = createNotary(keys);
    const evidence = createEvidenceLedger();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: POLICIES,
      usage: createUsageLedger(),
      evidence,
      evidenceAnchor: {
        publicKey: keys.publicPin,
        submit: (digest) => notary.include(digest),
      },
    });
    await connectRawAgent({
      port: harness.edge.agentPort,
      token: harness.tokenA,
      revisionId: "rev-lab-1",
    });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const res = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(res.status).toBe(200);
    const rows = await waitForEvidence(evidence, (list) => list.some((row) => row.anchored));
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.reconciliation.state).toBe("settled");
    expect(row.anchored).toBe(true);
    expect(row.tenant).toBe("tenant-a");
    expect(row.targetRevision).toBe("rev-lab-1");
    expect(row.delegationId).toBe(ABSENT.delegation);
    expect(row.obligationId).toBe(ABSENT.obligations);
    expect(row.approvalId).toBe(ABSENT.approval);
    expect(row.policyDigest).toBe(POLICY_A);
    for (const id of EXECUTION_IDS) {
      expect(row[id]).toBeTruthy();
    }
    expect(verifyInclusion(keys.publicPin, row.inclusion)).toEqual({ ok: true });

    const packRes = await assessorGet(harness.edge.northboundUrl, jwtA);
    expect(packRes.status).toBe(200);
    const pack = JSON.parse(packRes.body);
    expect(pack.tenant).toBe("tenant-a");
    expect(pack.policyDigest).toBe(POLICY_A);
    expect(JSON.stringify(pack)).not.toMatch(/passed/i);
    expect(pack.body).toBeUndefined();
    expect(pack.executions[0]).toMatchObject({
      decisionId: row.decisionId,
      receiptId: row.receiptId,
      localExecutionId: row.localExecutionId,
      targetRevision: "rev-lab-1",
      anchored: true,
      reconcileState: "settled",
    });
    const byId = new Map(pack.controls.map((control) => [control.id, control]));
    expect(byId.get("P8.7")).toMatchObject({
      state: "evidenced",
      policyDigest: POLICY_A,
      evidence: { receiptId: row.receiptId, digest: row.digest, anchorId: row.inclusion.anchorId },
    });
    expect(byId.get("P5.3")).toMatchObject({ state: "residual", evidence: null });
  });

  it("denies a cross-tenant assessor read and keeps the 2.13.0 path when omitted", async () => {
    const keys = generateNotaryKeys();
    const notary = createNotary(keys);
    const evidence = createEvidenceLedger();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: POLICIES,
      evidence,
      evidenceAnchor: {
        publicKey: keys.publicPin,
        submit: (digest) => notary.include(digest),
      },
    });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenB });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const jwtB = await issuer.signToken({ clientId: "client-b", sub: "sub-b" });
    expect((await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes", args: { site: "tenant-alpha" },
    })).status).toBe(200);
    await waitForEvidence(evidence, (list) => list.length > 0);

    const crossed = await assessorGet(harness.edge.northboundUrl, jwtB, { tenant: "tenant-a" });
    expect(crossed.status).toBe(403);
    expect(JSON.parse(crossed.body)).toEqual({ error: "not_entitled" });
    expect(crossed.body).not.toContain("executions");
    expect(crossed.body).not.toContain("tenant-a");

    const own = await assessorGet(harness.edge.northboundUrl, jwtB);
    expect(own.status).toBe(200);
    expect(JSON.parse(own.body).tenant).toBe("tenant-b");
    expect(JSON.parse(own.body).executions).toEqual([]);

    expect((await assessorGet(harness.edge.northboundUrl, null)).status).toBe(401);

    const omitted = await startTwoTenantHarness({ tenantGrants: TENANT_GRANTS });
    const jwtOmit = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    expect((await assessorGet(omitted.edge.northboundUrl, jwtOmit)).status).toBe(404);
  });

  it("refuses to start on an unreadable pin or a ledger with no pin", async () => {
    const keys = generateNotaryKeys();
    for (const evidenceAnchor of [
      "oops",
      { url: "https://anchor.test" },
      { url: "http://anchor.test", publicKey: keys.publicPin },
    ]) {
      const failure = await startEdge(baseEdgeOptions({ evidenceAnchor }))
        .then(() => null, (error) => error);
      expect(failure).toBeInstanceOf(EdgeStartupError);
      expect(failure.message).toContain("auth.evidenceAnchor");
    }
    await expect(startEdge(baseEdgeOptions({
      evidence: createEvidenceLedger(),
    }))).rejects.toBeInstanceOf(EdgeStartupError);
  });

  it("does not treat a foreign-key inclusion as independently anchored", async () => {
    const keys = generateNotaryKeys();
    const stranger = createNotary(generateNotaryKeys());
    const evidence = createEvidenceLedger();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      policies: POLICIES,
      evidence,
      evidenceAnchor: {
        publicKey: keys.publicPin,
        submit: (digest) => stranger.include(digest),
      },
    });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    expect((await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes", args: { site: "tenant-alpha" },
    })).status).toBe(200);
    const rows = await waitForEvidence(evidence, (list) => list.length > 0);
    expect(rows[0].anchored).toBe(false);
    const pack = JSON.parse((await assessorGet(harness.edge.northboundUrl, jwtA)).body);
    expect(pack.controls.every((control) => control.state === "residual")).toBe(true);
    expect(JSON.stringify(pack)).not.toMatch(/passed/i);
  });

  it("keeps the northbound verdict when the notary throws", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    closers.push(() => errors.mockRestore());
    const keys = generateNotaryKeys();
    const harness = await startTwoTenantHarness({
      tenantGrants: TENANT_GRANTS,
      evidenceAnchor: {
        publicKey: keys.publicPin,
        submit() { throw new Error("notary down"); },
      },
    });
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.tokenA });
    const jwtA = await issuer.signToken({ clientId: "client-a", sub: "sub-a" });
    const allowed = await modernCall(harness.edge.northboundUrl, jwtA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(allowed.status).toBe(200);
    await settle();
    expect(errors.mock.calls.some(([line]) => String(line).includes("evidence record failed"))).toBe(true);
    expect(errors.mock.calls.every(([line]) => !String(line).includes("notary down"))).toBe(true);
  });
});

describe("laboratory tenant onboarding (#265)", () => {
  function sealedOnboardLab() {
    const enforcement = createLocalPolicyEnforcement({ signingKey: "lab-sentinel-key" });
    const bundle = enforcement.mint(["delete"], 3600);
    const digest = bundle.digest;
    return {
      enforcement,
      digest,
      policies: { "mcp-edge-alpha": digest },
      promotions: {
        [digest]: {
          document: bundle.toArray(),
          approvals: ["operator-a", "operator-b"],
        },
      },
    };
  }

  async function startOnboardHarness({
    policies, promotions, evidence, evidenceAnchor, approvalRequiredTools, revocationFile, usage,
    grants, tenantGrants,
  } = {}) {
    const channel = createChannelFile();
    const token = `channel-alpha-${randomBytes(24).toString("hex")}`;
    channel.write({
      "mcp-edge-alpha": { tokenSha256: sha256hex(token), sites: ["tenant-alpha"] },
    });
    const ledger = createConnectionLedger();
    const edge = await startEdge(baseEdgeOptions({
      auth: resourceServerAuth({
        ...(revocationFile ? { revocationFile } : {}),
      }),
      grants: grants ?? { "mcp-edge-alpha": ["tenant-alpha"] },
      tenantGrants: tenantGrants ?? { "mcp-edge-alpha": ["mcp-edge-alpha"] },
      channelCredentials: createChannelCredentialStore({ filePath: channel.filePath }),
      ledger,
      ...(policies ? { policies } : {}),
      ...(promotions ? { promotions } : {}),
      ...(evidence ? { evidence } : {}),
      ...(evidenceAnchor ? { evidenceAnchor } : {}),
      ...(approvalRequiredTools ? { approvalRequiredTools } : {}),
      ...(usage ? { usage } : {}),
    }));
    closers.push(() => edge.close());
    return { edge, channel, token, ledger };
  }

  async function waitForEvidence(ledger, predicate, ms = 250) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (predicate(ledger.records())) return ledger.records();
      await settle(10);
    }
    return ledger.records();
  }

  it("onboards mcp-edge-alpha through allow, deny, approval-gated, assessor, and next-request revoke", async () => {
    const lab = sealedOnboardLab();
    const keys = generateNotaryKeys();
    const notary = createNotary(keys);
    const evidence = createEvidenceLedger();
    const usage = createUsageLedger();
    const revocationFile = join(createChannelFile().dir, "revoked.json");
    writeFileSync(revocationFile, JSON.stringify({ jti: [] }));
    const harness = await startOnboardHarness({
      policies: lab.policies,
      promotions: lab.promotions,
      evidence,
      usage,
      evidenceAnchor: {
        publicKey: keys.publicPin,
        submit: (digest) => notary.include(digest),
      },
      approvalRequiredTools: ["drupal_create_node"],
      revocationFile,
    });
    await connectAttestingAgent({
      port: harness.edge.agentPort,
      token: harness.token,
      enforcement: lab.enforcement,
    });
    const jwt = await issuer.signToken({
      clientId: "mcp-edge-alpha",
      sub: "lab-operator",
      jti: "j-lab-onboard",
    });
    const call = (name, args = {}) => modernCall(harness.edge.northboundUrl, jwt, { name, args });

    const allowed = await call("drupal_list_nodes", { site: "tenant-alpha" });
    expect(allowed.status).toBe(200);

    const denied = await call("drupal_list_nodes", {
      site: "tenant-alpha",
      tenant: "not-this-tenant",
    });
    expect(denied.status).toBe(403);
    expect(JSON.parse(denied.body)).toEqual({ error: "not_entitled" });

    const gated = await call("drupal_create_node", { site: "tenant-alpha" });
    expect(gated.status).toBe(403);
    const challenge = JSON.parse(gated.body);
    expect(challenge.error).toBe("require_approval");
    expect(challenge.approvalId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(usage.records().filter((row) => (
      row.phase === "decision" && row.decision === "deny" && row.reason === "require_approval"
    ))).toHaveLength(1);

    const completed = await call("drupal_create_node", {
      site: "tenant-alpha",
      approvalId: challenge.approvalId,
    });
    expect(completed.status).toBe(200);

    const rows = await waitForEvidence(
      evidence,
      (list) => list.filter((row) => row.anchored && row.reconciliation.state === "settled").length >= 3,
    );
    expect(rows.some((row) => row.outcome === "ok" && row.approvalId === ABSENT.approval)).toBe(true);
    expect(rows.some((row) => row.outcome === "denied")).toBe(true);
    expect(rows.some((row) => row.outcome === "require_approval")).toBe(true);

    const packRes = await assessorGet(harness.edge.northboundUrl, jwt);
    expect(packRes.status).toBe(200);
    const pack = JSON.parse(packRes.body);
    expect(pack.tenant).toBe("mcp-edge-alpha");
    expect(pack.policyDigest).toBe(lab.digest);
    expect(pack.attested).toBe(true);
    expect(JSON.stringify(pack)).not.toMatch(/passed/i);
    const byId = new Map(pack.controls.map((control) => [control.id, control]));
    expect(byId.get("P9.8")).toMatchObject({
      state: "evidenced",
      policyDigest: lab.digest,
    });
    expect(byId.get("P9.8").evidence.allowed.receiptId).toBeTruthy();
    expect(byId.get("P9.8").evidence.denied.receiptId).toBeTruthy();
    expect(byId.get("P9.8").evidence.approvalGated.receiptId).toBeTruthy();
    expect(byId.get("P8.7").state).toBe("evidenced");

    issuer.revokeJti("j-lab-onboard");
    const principalRevoked = await call("drupal_list_nodes", { site: "tenant-alpha" });
    expect(principalRevoked.status).toBe(401);

    const fresh = await issuer.signToken({ clientId: "mcp-edge-alpha", sub: "lab-operator" });
    harness.channel.write({
      "mcp-edge-alpha": { tokenSha256: sha256hex(harness.token), sites: ["tenant-alpha"], revoked: true },
    });
    const tenantRevoked = await modernCall(harness.edge.northboundUrl, fresh, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(tenantRevoked.status).toBe(403);
    expect(JSON.parse(tenantRevoked.body)).toEqual({
      error: "revoked",
      bound: EDGE_REVOCATION_BOUND.name,
    });
  });

  it("keeps the prior path when approvalRequiredTools is omitted", async () => {
    const harness = await startOnboardHarness();
    await connectRawAgent({ port: harness.edge.agentPort, token: harness.token });
    const jwt = await issuer.signToken({ clientId: "mcp-edge-alpha" });
    const res = await modernCall(harness.edge.northboundUrl, jwt, {
      name: "drupal_create_node",
      args: { site: "tenant-alpha" },
    });
    expect(res.status).toBe(200);
  });

  it("refuses to start on an unreadable approvalRequiredTools table", async () => {
    const failure = await startEdge(baseEdgeOptions({ approvalRequiredTools: "create-everything" }))
      .then(() => null, (error) => error);
    expect(failure).toBeInstanceOf(EdgeStartupError);
    expect(failure.message).toContain("approvalRequiredTools");
  });
});

describe("laboratory tenant offboarding (#267)", () => {
  it("overwrites then removes a channel digest", () => {
    const channel = createChannelFile();
    const token = `channel-offboard-${randomBytes(24).toString("hex")}`;
    const digest = sha256hex(token);
    channel.write({
      "mcp-edge-alpha": { tokenSha256: digest, sites: ["tenant-alpha"] },
    });
    const store = createChannelCredentialStore({ filePath: channel.filePath });
    expect(store.lookup(token)?.agentId).toBe("mcp-edge-alpha");
    expect(store.destroy("mcp-edge-alpha")).toEqual({ ok: true });
    expect(store.lookup(token)).toBeNull();
    const raw = JSON.parse(readFileSync(channel.filePath, "utf8"));
    expect(raw.agents["mcp-edge-alpha"]).toBeUndefined();
    expect(JSON.stringify(raw)).not.toContain(digest);
    expect(createChannelCredentialStore({}).destroy("mcp-edge-alpha")).toEqual({
      ok: false,
      reason: "unreadable",
    });
  });

  it("offboards mcp-edge-alpha: export, destroy, held pack verifies, live reports offboarded", async () => {
    const lab = sealedOnboardLab();
    const keys = generateNotaryKeys();
    const notary = createNotary(keys);
    const evidence = createEvidenceLedger();
    const revocationFile = join(createChannelFile().dir, "revoked.json");
    writeFileSync(revocationFile, JSON.stringify({ jti: [] }));
    const harness = await startOnboardHarness({
      policies: lab.policies,
      promotions: lab.promotions,
      evidence,
      evidenceAnchor: {
        publicKey: keys.publicPin,
        submit: (digest) => notary.include(digest),
      },
      approvalRequiredTools: ["drupal_create_node"],
      revocationFile,
    });
    await connectAttestingAgent({
      port: harness.edge.agentPort,
      token: harness.token,
      enforcement: lab.enforcement,
    });
    const jwt = await issuer.signToken({
      clientId: "mcp-edge-alpha",
      sub: "lab-operator",
      jti: "j-lab-offboard",
    });
    const allowed = await modernCall(harness.edge.northboundUrl, jwt, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(allowed.status).toBe(200);

    const result = await harness.edge.offboardTenant({
      identity: {
        clientId: "mcp-edge-alpha",
        sub: "lab-operator",
        jti: "j-lab-offboard",
      },
    });
    expect(result.ok).toBe(true);
    expect(result.export.tenant).toBe("mcp-edge-alpha");
    expect(JSON.stringify(result.export)).not.toMatch(/passed/i);
    const byId = new Map(result.export.controls.map((control) => [control.id, control]));
    expect(byId.get("P9.9")).toMatchObject({
      state: "evidenced",
      policyDigest: lab.digest,
    });
    expect(byId.get("P9.9").evidence.revoked.receiptId).toBeTruthy();
    expect(byId.get("P9.9").evidence.destroyed.receiptId).toBeTruthy();
    const revokedRow = result.export.executions.find((row) => row.outcome === "revoked");
    const destroyedRow = result.export.executions.find((row) => row.outcome === "destroyed");
    expect(verifyInclusion(keys.publicPin, revokedRow.inclusion).ok).toBe(true);
    expect(verifyInclusion(keys.publicPin, destroyedRow.inclusion).ok).toBe(true);

    const stale = await modernCall(harness.edge.northboundUrl, jwt, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(stale.status).toBe(403);
    expect(JSON.parse(stale.body)).toEqual({ error: "offboarded" });

    const fresh = await issuer.signToken({
      clientId: "mcp-edge-alpha",
      sub: "lab-operator",
    });
    const after = await modernCall(harness.edge.northboundUrl, fresh, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(after.status).toBe(403);
    expect(JSON.parse(after.body)).toEqual({ error: "offboarded" });

    const packRes = await assessorGet(harness.edge.northboundUrl, fresh);
    expect(packRes.status).toBe(403);
    expect(JSON.parse(packRes.body)).toEqual({ error: "offboarded" });

    const stranger = await issuer.signToken({ clientId: "client-b", sub: "stranger" });
    const strangerRes = await modernCall(harness.edge.northboundUrl, stranger, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(strangerRes.status).toBe(403);
    expect(JSON.parse(strangerRes.body)).toEqual({ error: "not_entitled" });

    const reconnect = await connectRawAgent({
      port: harness.edge.agentPort,
      token: harness.token,
    });
    expect(reconnect.denied).toBe("unauthenticated");
    expect(harness.edge.hasAgent).toBe(false);
    expect(storeLookupGone(harness.channel.filePath, harness.token)).toBe(true);
  });

  it("offboards one user of a shared client without locking out the client", async () => {
    const lab = sealedOnboardLab();
    const keys = generateNotaryKeys();
    const notary = createNotary(keys);
    const harness = await startOnboardHarness({
      policies: { ...lab.policies, "user-a": lab.digest, "user-c": lab.digest },
      promotions: lab.promotions,
      evidence: createEvidenceLedger(),
      evidenceAnchor: { publicKey: keys.publicPin, submit: (digest) => notary.include(digest) },
      grants: { "user-a": ["tenant-alpha"], "desktop-app": ["tenant-alpha"] },
      tenantGrants: { "user-a": ["mcp-edge-alpha"], "desktop-app": ["mcp-edge-alpha"] },
    });
    await connectAttestingAgent({
      port: harness.edge.agentPort,
      token: harness.token,
      enforcement: lab.enforcement,
    });

    // A user with only a sub row can be offboarded.
    const result = await harness.edge.offboardTenant({
      identity: { clientId: "desktop-app", sub: "user-a" },
    });
    expect(result.ok).toBe(true);
    expect(result.export.tenant).toBe("mcp-edge-alpha");

    // The offboarded user cannot fall back to the shared client row.
    const asA = await issuer.signToken({ clientId: "desktop-app", sub: "user-a" });
    const aRes = await modernCall(harness.edge.northboundUrl, asA, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(aRes.status).toBe(403);
    expect(JSON.parse(aRes.body)).toEqual({ error: "offboarded" });

    // Another user of the same client is not marked offboarded.
    const asC = await issuer.signToken({ clientId: "desktop-app", sub: "user-c" });
    const cRes = await modernCall(harness.edge.northboundUrl, asC, {
      name: "drupal_list_nodes",
      args: { site: "tenant-alpha" },
    });
    expect(cRes.body).not.toMatch(/offboarded/);
  });

  it("refuses offboard when the assessor cannot be exported", async () => {
    const harness = await startOnboardHarness();
    await connectRawAgent({
      port: harness.edge.agentPort,
      token: harness.token,
    });
    const result = await harness.edge.offboardTenant({
      tenant: "mcp-edge-alpha",
      identity: { clientId: "mcp-edge-alpha", sub: "lab-operator" },
    });
    expect(result).toEqual({ ok: false, reason: "export_unavailable" });
    expect(harness.edge.hasAgent).toBe(true);
    expect(storeLookupGone(harness.channel.filePath, harness.token)).toBe(false);
  });

  it("does not cite P9.9 when channel destroy is unavailable", async () => {
    const { harness, evidence, lab } = await startOffboardLab({
      wrapCredentials: (store) => ({ lookup: (token) => store.lookup(token) }),
    });
    await connectAttestingAgent({
      port: harness.edge.agentPort,
      token: harness.token,
      enforcement: lab.enforcement,
    });
    const result = await harness.edge.offboardTenant({
      tenant: "mcp-edge-alpha",
      identity: { clientId: "mcp-edge-alpha", sub: "lab-operator" },
    });
    expect(result).toEqual({ ok: false, reason: "destroy_failed" });
    expect(harness.edge.hasAgent).toBe(true);
    expect(p9State(evidence, lab.digest)).toBe("residual");
  });

  it("does not cite P9.9 when channel destroy fails", async () => {
    const { harness, evidence, lab } = await startOffboardLab({
      wrapCredentials: (store) => ({
        lookup: (token) => store.lookup(token),
        destroy: () => ({ ok: false, reason: "unreadable" }),
      }),
    });
    await connectAttestingAgent({
      port: harness.edge.agentPort,
      token: harness.token,
      enforcement: lab.enforcement,
    });
    const result = await harness.edge.offboardTenant({
      tenant: "mcp-edge-alpha",
      identity: { clientId: "mcp-edge-alpha", sub: "lab-operator" },
    });
    expect(result).toEqual({ ok: false, reason: "unreadable" });
    expect(harness.edge.hasAgent).toBe(true);
    expect(p9State(evidence, lab.digest)).toBe("residual");
  });

  it("does not let a caller tenant hint choose among grants", async () => {
    const { harness, lab } = await startOffboardLab({
      tenantGrants: { "mcp-edge-alpha": ["mcp-edge-alpha", "other-tenant"] },
    });
    await connectAttestingAgent({
      port: harness.edge.agentPort,
      token: harness.token,
      enforcement: lab.enforcement,
    });
    const denied = await harness.edge.offboardTenant({
      tenant: "mcp-edge-alpha",
      identity: { clientId: "mcp-edge-alpha", sub: "lab-operator" },
    });
    expect(denied).toEqual({ ok: false, reason: "not_entitled" });
    expect(harness.edge.hasAgent).toBe(true);
  });
});

function storeLookupGone(filePath, token) {
  const store = createChannelCredentialStore({ filePath });
  return store.lookup(token) === null;
}

function sealedOnboardLab() {
  const enforcement = createLocalPolicyEnforcement({ signingKey: "lab-sentinel-key" });
  const bundle = enforcement.mint(["delete"], 3600);
  const digest = bundle.digest;
  return {
    enforcement,
    digest,
    policies: { "mcp-edge-alpha": digest },
    promotions: {
      [digest]: {
        document: bundle.toArray(),
        approvals: ["operator-a", "operator-b"],
      },
    },
  };
}

async function startOnboardHarness({
  policies, promotions, evidence, evidenceAnchor, approvalRequiredTools, revocationFile, usage,
  wrapCredentials, tenantGrants,
} = {}) {
  const channel = createChannelFile();
  const token = `channel-alpha-${randomBytes(24).toString("hex")}`;
  channel.write({
    "mcp-edge-alpha": { tokenSha256: sha256hex(token), sites: ["tenant-alpha"] },
  });
  const ledger = createConnectionLedger();
  const store = createChannelCredentialStore({ filePath: channel.filePath });
  const edge = await startEdge(baseEdgeOptions({
    auth: resourceServerAuth({
      ...(revocationFile ? { revocationFile } : {}),
    }),
    grants: { "mcp-edge-alpha": ["tenant-alpha"] },
    tenantGrants: tenantGrants ?? { "mcp-edge-alpha": ["mcp-edge-alpha"] },
    channelCredentials: wrapCredentials ? wrapCredentials(store) : store,
    ledger,
    ...(policies ? { policies } : {}),
    ...(promotions ? { promotions } : {}),
    ...(evidence ? { evidence } : {}),
    ...(evidenceAnchor ? { evidenceAnchor } : {}),
    ...(approvalRequiredTools ? { approvalRequiredTools } : {}),
    ...(usage ? { usage } : {}),
  }));
  closers.push(() => edge.close());
  return { edge, channel, token, ledger };
}

async function startOffboardLab(overrides = {}) {
  const lab = sealedOnboardLab();
  const keys = generateNotaryKeys();
  const notary = createNotary(keys);
  const evidence = createEvidenceLedger();
  const harness = await startOnboardHarness({
    policies: lab.policies,
    promotions: lab.promotions,
    evidence,
    evidenceAnchor: {
      publicKey: keys.publicPin,
      submit: (digest) => notary.include(digest),
    },
    ...overrides,
  });
  return { harness, evidence, lab, keys };
}

function p9State(ledger, digest) {
  const pack = exportAssessor({
    identity: { clientId: "mcp-edge-alpha" },
    tenantGrants: { "mcp-edge-alpha": ["mcp-edge-alpha"] },
    tenant: "mcp-edge-alpha",
    ledger,
    policyDigest: digest,
  });
  return new Map(pack.controls.map((control) => [control.id, control])).get("P9.9")?.state;
}
