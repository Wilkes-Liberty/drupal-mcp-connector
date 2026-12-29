/**
 * Hosted HTTP site grants keyed by verified group / role membership.
 *
 * Per-sub rows stay an explicit override. Deny wins. Missing or malformed
 * membership claims fail closed.
 */
import { afterEach, describe, expect, it } from "vitest";
import { buildHarness } from "../evals/http/harness/build.js";
import { modernPost } from "../evals/http/harness/requests.js";

let h;
afterEach(async () => { await h?.close(); h = undefined; });

const GROUP_GRANTS = {
  "group:mcp-access": ["site-a"],
  "group:ops": ["site-b"],
  "sub:denied-user": [],
  "sub:narrow-user": { deny: ["site-a"] },
  "sub:override-user": ["site-b"],
};

async function listAndCall(token) {
  const list = await h.send(modernPost("tools/list"), { token });
  const names = JSON.parse(list.text).result.tools.map((tool) => tool.name);
  const call = await h.send(modernPost(
    "tools/call",
    { name: "drupal_list_nodes", arguments: {} },
    { name: "drupal_list_nodes" },
  ), { token });
  const body = JSON.parse(call.text);
  return { list, names, call, body };
}

describe("group site grants over HTTP", () => {
  it("allows a valid token whose groups claim matches a group grant", async () => {
    h = await buildHarness({ grants: GROUP_GRANTS });
    const token = await h.tokenFor("A", undefined, { groups: ["mcp-access"] });
    const { list, names, body } = await listAndCall(token);
    expect(list.status).toBe(200);
    expect(names).toContain("drupal_list_nodes");
    expect(body.result?.isError).not.toBe(true);
    expect(h.fake.count("A")).toBeGreaterThan(0);
    expect(h.fake.count("B")).toBe(0);
  });

  it("revokes the grant on the next call after the principal leaves the group", async () => {
    h = await buildHarness({ grants: GROUP_GRANTS });
    const inGroup = await h.tokenFor("A", undefined, { groups: ["mcp-access"], jti: "group-in" });
    const left = await h.tokenFor("A", undefined, { groups: [], jti: "group-out" });
    const allowed = await listAndCall(inGroup);
    expect(allowed.names).toContain("drupal_list_nodes");
    const denied = await listAndCall(left);
    expect(denied.names).toEqual([]);
    expect(denied.body.result?.isError).toBe(true);
    expect(denied.body.result?.content?.[0]?.text).toMatch(/Not entitled/i);
  });

  it("unions sites from multiple matching groups", async () => {
    h = await buildHarness({ grants: GROUP_GRANTS });
    const token = await h.tokenFor("A", undefined, {
      groups: ["mcp-access", "ops"],
      jti: "multi-group",
    });
    const { names, body } = await listAndCall(token);
    expect(names).toContain("drupal_list_nodes");
    expect(body.result?.isError).not.toBe(true);
  });

  it("lets a per-sub empty list deny a group allow", async () => {
    h = await buildHarness({ grants: GROUP_GRANTS });
    const token = await h.issuer.mint({
      sub: "denied-user",
      azp: "client-a",
      scope: "mcp_connect mcp_read",
      jti: "sub-deny-all",
      groups: ["mcp-access"],
    });
    const { names, body } = await listAndCall(token);
    expect(names).toEqual([]);
    expect(body.result?.isError).toBe(true);
    expect(h.fake.count("A")).toBe(0);
  });

  it("lets a per-sub deny win over a group allow", async () => {
    h = await buildHarness({ grants: GROUP_GRANTS });
    const token = await h.issuer.mint({
      sub: "narrow-user",
      azp: "client-a",
      scope: "mcp_connect mcp_read",
      jti: "sub-deny-site",
      groups: ["mcp-access"],
    });
    const { names, body } = await listAndCall(token);
    expect(names).toEqual([]);
    expect(body.result?.isError).toBe(true);
    expect(h.fake.count("A")).toBe(0);
  });

  it("uses a per-sub allow list as an override when the principal is not in a group", async () => {
    h = await buildHarness({ grants: GROUP_GRANTS });
    const token = await h.issuer.mint({
      sub: "override-user",
      azp: "client-a",
      scope: "mcp_connect mcp_read",
      jti: "sub-allow",
    });
    const { names, body } = await listAndCall(token);
    expect(names).toContain("drupal_list_nodes");
    expect(body.result?.isError).not.toBe(true);
    expect(h.fake.count("B")).toBeGreaterThan(0);
    expect(h.fake.count("A")).toBe(0);
  });

  it("fails closed when the groups claim is missing from a group-keyed table", async () => {
    h = await buildHarness({ grants: { "group:mcp-access": ["site-a"] } });
    const token = await h.tokenFor("A");
    const { names, body } = await listAndCall(token);
    expect(names).toEqual([]);
    expect(body.result?.isError).toBe(true);
    expect(h.fake.count("A")).toBe(0);
  });

  it("fails closed when the groups claim is not a string list", async () => {
    h = await buildHarness({ grants: GROUP_GRANTS });
    const token = await h.tokenFor("A", undefined, { groups: { name: "mcp-access" } });
    const { names, body } = await listAndCall(token);
    expect(names).toEqual([]);
    expect(body.result?.isError).toBe(true);
    expect(h.fake.count("A")).toBe(0);
  });

  it("lets a revoked client row deny a matching sub allow (DEV-2441)", async () => {
    h = await buildHarness({
      grants: {
        "sub:alice": ["site-a"],
        "client:client-a": { revoked: true },
      },
    });
    const token = await h.issuer.mint({
      sub: "alice",
      azp: "client-a",
      scope: "mcp_connect mcp_read",
      jti: "revoked-client-sub-allow",
    });
    const { names, body } = await listAndCall(token);
    expect(names).toEqual([]);
    expect(body.result?.isError).toBe(true);
    expect(h.fake.count("A")).toBe(0);
  });
});
