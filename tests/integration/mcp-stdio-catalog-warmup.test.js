/**
 * Startup catalog warm-up must mint a token only for the default site.
 * Other OAuth sites stay cold until tools/list or a tool call needs them.
 */
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SITE_NAMES = ["alpha", "bravo", "charlie"];
const DEFAULT_SITE = "alpha";
const SITE_DEADLINE_MS = 4_000;
const SCHEMA = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "integer", minimum: 1 } },
};

const closers = [];

afterEach(async () => {
  while (closers.length) await closers.pop()();
});

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * One loopback Drupal stand-in with its own token endpoint.
 *
 * @param {string} name
 * @returns {Promise<{
 *   name: string,
 *   baseUrl: string,
 *   counts: { token: number, readiness: number },
 *   close: () => Promise<void>,
 * }>}
 */
async function startOauthSite(name) {
  const counts = { token: 0, readiness: 0 };
  const server = createServer(async (req, res) => {
    const url = String(req.url || "");
    try {
      if (url.includes("/oauth/token")) {
        counts.token += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ access_token: `tok-${name}`, expires_in: 3600 }));
        return;
      }
      if (url.includes("/drupal-mcp/readiness")) {
        counts.readiness += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ contract_ready: true }));
        return;
      }
      if (url.includes("/mcp")) {
        const raw = await readBody(req);
        const body = raw ? JSON.parse(raw) : {};
        if (body.method === "initialize") {
          res.writeHead(200, {
            "content-type": "application/json",
            "mcp-session-id": `sess-${name}`,
          });
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2025-06-18", capabilities: {} },
          }));
          return;
        }
        if (body.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
          return;
        }
        if (body.method === "tools/list") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { tools: [{ name: "tool_api.item", inputSchema: SCHEMA, outputSchema: SCHEMA }] },
          }));
          return;
        }
        if (body.method === "prompts/list") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { prompts: [] } }));
          return;
        }
      }
      res.writeHead(404);
      res.end();
    } catch {
      res.writeHead(500);
      res.end();
    }
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();
  return {
    name,
    counts,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolveClose) => {
      server.close(() => resolveClose());
      server.closeAllConnections?.();
    }),
  };
}

function moduleSiteConfig(baseUrl, namespace) {
  return {
    baseUrl,
    api: "jsonapi",
    requireGovernance: true,
    security: { preset: "development", readOnly: false },
    oauth: {
      tokenUrl: "/oauth/token",
      clientId: "c",
      clientSecret: "s",
      grant: "client_credentials",
      scopes: ["mcp_config"],
    },
    serverTools: {
      url: "/mcp",
      modules: {
        namespace,
        tools: {
          item: {
            name: "tool_api.item",
            operation: "read",
            scope: "module_access",
            capabilities: [],
          },
        },
      },
    },
  };
}

function writeWarmupConfig(root, sites) {
  mkdirSync(join(root, "config"), { recursive: true });
  const cfgSites = {};
  for (const site of sites) {
    cfgSites[site.name] = moduleSiteConfig(site.baseUrl, site.name);
  }
  writeFileSync(join(root, "config", "config.json"), JSON.stringify({
    defaultSite: DEFAULT_SITE,
    catalogDiscovery: {
      siteDeadlineMs: SITE_DEADLINE_MS,
      unnotifiedListWaitMs: 20_000,
      cacheTtlMs: 600_000,
      negativeTtlMs: 5_000,
      concurrency: 16,
    },
    sites: cfgSites,
  }, null, 2));
}

function tokenSnapshot(sites) {
  return Object.fromEntries(sites.map((site) => [site.name, site.counts.token]));
}

async function waitFor(predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await delay(25);
  }
  return predicate();
}

async function spawnWarmupClient() {
  const sites = await Promise.all(SITE_NAMES.map((name) => startOauthSite(name)));
  for (const site of sites) closers.push(() => site.close());
  const root = mkdtempSync(join(tmpdir(), `drupal-mcp-warmup-${process.pid}-`));
  closers.push(async () => { rmSync(root, { recursive: true, force: true }); });
  writeWarmupConfig(root, sites);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(repoRoot, "src/index.js")],
    cwd: root,
    env: {
      PATH: process.env.PATH,
      MCP_TRANSPORT: "stdio",
      HOME: root,
    },
    stderr: "pipe",
  });
  const client = new Client(
    { name: "catalog-warmup-test", version: "1.0.0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  closers.push(async () => { await client.close(); });
  const started = performance.now();
  await client.connect(transport);
  const connectMs = performance.now() - started;
  return { client, sites, connectMs };
}

function moduleToolNames(tools) {
  return tools
    .map((tool) => tool.name)
    .filter((name) => /^drupal_module_read_(alpha|bravo|charlie)__item$/.test(name))
    .sort();
}

describe("startup catalog warm-up tokens", () => {
  it("mints a token only for the default site before the first tool call", async () => {
    const { client, sites, connectMs } = await spawnWarmupClient();
    expect(connectMs).toBeLessThan(5_000);

    const warmed = await waitFor(
      () => sites.find((site) => site.name === DEFAULT_SITE).counts.token >= 1,
      5_000,
    );
    expect(warmed).toBe(true);
    await delay(300);
    expect(sites.find((site) => site.name === DEFAULT_SITE).counts.token).toBeGreaterThanOrEqual(1);
    expect(sites.find((site) => site.name === "bravo").counts.token).toBe(0);
    expect(sites.find((site) => site.name === "charlie").counts.token).toBe(0);

    const firstCall = await client.callTool({ name: "drupal_list_sites", arguments: {} });
    expect(firstCall.isError).not.toBe(true);
    expect(sites.find((site) => site.name === "bravo").counts.token).toBe(0);
    expect(sites.find((site) => site.name === "charlie").counts.token).toBe(0);

    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name);
    expect(names).toContain("drupal_list_sites");
    expect(names).toContain("drupal_governance_status");
    expect(names).toContain("drupal_get_node");
    expect(moduleToolNames(listed.tools)).toEqual([
      "drupal_module_read_alpha__item",
      "drupal_module_read_bravo__item",
      "drupal_module_read_charlie__item",
    ]);

    const listedAt = performance.now();
    const listedAgain = await client.listTools();
    expect(performance.now() - listedAt).toBeLessThan(SITE_DEADLINE_MS);
    expect(moduleToolNames(listedAgain.tools)).toEqual([
      "drupal_module_read_alpha__item",
      "drupal_module_read_bravo__item",
      "drupal_module_read_charlie__item",
    ]);

    const beforeCall = tokenSnapshot(sites);
    expect(beforeCall.bravo).toBeGreaterThanOrEqual(1);
    expect(beforeCall.charlie).toBeGreaterThanOrEqual(1);

    const onDemandStarted = performance.now();
    const status = await client.callTool({
      name: "drupal_governance_status",
      arguments: { site: "bravo" },
    });
    expect(performance.now() - onDemandStarted).toBeLessThan(SITE_DEADLINE_MS);
    expect(status.isError).not.toBe(true);
    expect(sites.find((site) => site.name === "bravo").counts.token).toBeGreaterThanOrEqual(1);
  }, 40_000);

  it("warms a non-default site on the first tool call that needs it", async () => {
    const { client, sites } = await spawnWarmupClient();
    const warmed = await waitFor(
      () => sites.find((site) => site.name === DEFAULT_SITE).counts.token >= 1,
      5_000,
    );
    expect(warmed).toBe(true);
    await delay(300);
    expect(sites.find((site) => site.name === "bravo").counts.token).toBe(0);
    expect(sites.find((site) => site.name === "charlie").counts.token).toBe(0);

    const started = performance.now();
    const status = await client.callTool({
      name: "drupal_governance_status",
      arguments: { site: "bravo" },
    });
    expect(performance.now() - started).toBeLessThan(SITE_DEADLINE_MS);
    expect(status.isError).not.toBe(true);
    expect(sites.find((site) => site.name === "bravo").counts.token).toBeGreaterThanOrEqual(1);
    expect(sites.find((site) => site.name === "charlie").counts.token).toBe(0);
  }, 20_000);
});
