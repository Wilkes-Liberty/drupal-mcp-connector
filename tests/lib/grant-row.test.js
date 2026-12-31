/**
 * Typed grant-row keys (DEV-1535) — a user row and a client row cannot
 * collide once keys name their kind.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertGrantKeyKinds,
  assertNoMembershipGrantKeys,
  assertSiteGrantRows,
  freezeSiteGrantValue,
  liveGrantKeys,
  membershipFromClaims,
  mergeMembershipClaims,
  normalizeGrantIdList,
  principalGrantKey,
  principalGrantRow,
  resolveSiteGrantNames,
  untypedGrantKeys,
  warnUntypedGrantKeys,
} from "../../src/lib/grant-row.js";

const SHARED = "shared-id";

describe("principalGrantKey typed keys", () => {
  it("matches a typed sub key only against identity.sub", () => {
    const table = { [`sub:${SHARED}`]: ["user-sites"], "client:desktop-app": ["client-sites"] };
    expect(principalGrantKey(table, { sub: SHARED, clientId: "desktop-app" }))
      .toBe(`sub:${SHARED}`);
    expect(principalGrantRow(table, { sub: SHARED, clientId: "desktop-app" }))
      .toEqual(["user-sites"]);
  });

  it("matches a typed client key only against identity.clientId", () => {
    const table = { "client:desktop-app": ["client-sites"] };
    expect(principalGrantKey(table, { sub: "user-a", clientId: "desktop-app" }))
      .toBe("client:desktop-app");
    expect(principalGrantRow(table, { clientId: "desktop-app" }))
      .toEqual(["client-sites"]);
  });

  it("does not give a client the row keyed by another user's sub", () => {
    const table = { [`sub:${SHARED}`]: ["user-sites"] };
    expect(principalGrantKey(table, { sub: "other-user", clientId: SHARED })).toBeNull();
    expect(principalGrantRow(table, { clientId: SHARED })).toBeUndefined();
  });

  it("does not give a user the row keyed by a client of the same value", () => {
    const table = { [`client:${SHARED}`]: ["client-sites"] };
    expect(principalGrantKey(table, { sub: SHARED, clientId: "desktop-app" })).toBeNull();
    expect(principalGrantRow(table, { sub: SHARED })).toBeUndefined();
  });

  it("prefers a matching sub: row over a matching client: row", () => {
    const table = {
      "sub:alice": ["from-sub"],
      "client:desktop-app": ["from-client"],
    };
    expect(principalGrantRow(table, { sub: "alice", clientId: "desktop-app" }))
      .toEqual(["from-sub"]);
  });

  it("falls back to a bare key the same way as before", () => {
    const table = { alice: ["from-bare-sub"], "desktop-app": ["from-bare-client"] };
    expect(principalGrantKey(table, { sub: "alice", clientId: "desktop-app" })).toBe("alice");
    expect(principalGrantKey(table, { sub: "carol", clientId: "desktop-app" }))
      .toBe("desktop-app");
    expect(principalGrantRow(table, { sub: "alice", clientId: "desktop-app" }))
      .toEqual(["from-bare-sub"]);
  });

  it("does not treat a typed key as a bare fallback for the other kind", () => {
    // identity.sub equal to "client:app" must not pick up the typed client row.
    const table = { "client:app": ["client-sites"] };
    expect(principalGrantKey(table, { sub: "client:app", clientId: "other" })).toBeNull();
    expect(principalGrantKey(table, { sub: "other", clientId: "sub:alice" })).toBeNull();
  });

  it("never matches a comment key", () => {
    const table = { _note: ["hidden"], "client:desktop-app": ["client-sites"] };
    expect(principalGrantKey(table, { sub: "_note", clientId: "desktop-app" }))
      .toBe("client:desktop-app");
    expect(principalGrantKey(table, { sub: "_note" })).toBeNull();
  });

  it("returns null for a missing table or identity", () => {
    expect(principalGrantKey(null, { sub: "alice" })).toBeNull();
    expect(principalGrantKey(["alice"], { sub: "alice" })).toBeNull();
    expect(principalGrantKey({ alice: ["sites"] }, null)).toBeNull();
    expect(principalGrantKey({ alice: ["sites"] }, { sub: "", clientId: "" })).toBeNull();
  });
});

describe("assertGrantKeyKinds", () => {
  it("refuses a table that has both a typed key and a bare key for the same value", () => {
    expect(() => assertGrantKeyKinds(
      { "sub:alice": ["typed"], alice: ["bare"] },
      "auth.grants",
    )).toThrow(/auth\.grants has both a typed key and a bare key for "alice"/);
    expect(() => assertGrantKeyKinds(
      { "group:mcp-access": ["typed"], "mcp-access": ["bare"] },
      "auth.grants",
    )).toThrow(/auth\.grants has both a typed key and a bare key for "mcp-access"/);
    expect(() => assertGrantKeyKinds(
      { "group:": ["sites"] },
      "auth.grants",
    )).toThrow(/auth\.grants key "group:" has an empty name/);
    expect(() => assertGrantKeyKinds(
      { "client:desktop-app": ["typed"], "desktop-app": ["bare"] },
      "auth.tenantGrants",
    )).toThrow(/auth\.tenantGrants has both a typed key and a bare key for "desktop-app"/);
  });

  it("allows sub: and client: rows that share a value, and typed-only tables", () => {
    expect(() => assertGrantKeyKinds({
      [`sub:${SHARED}`]: ["user-sites"],
      [`client:${SHARED}`]: ["client-sites"],
    }, "auth.grants")).not.toThrow();
    expect(() => assertGrantKeyKinds({
      "sub:alice": ["a"],
      "client:desktop-app": ["b"],
    }, "auth.actors")).not.toThrow();
  });

  it("allows a bare-only table and ignores comment keys", () => {
    expect(() => assertGrantKeyKinds({
      _comment: "lab",
      alice: ["sites"],
    }, "auth.grants")).not.toThrow();
    expect(untypedGrantKeys({ _comment: "lab", alice: ["sites"], "sub:bob": ["x"] }))
      .toEqual(["alice"]);
  });
});

describe("warnUntypedGrantKeys", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs one warning naming the untyped keys and stays quiet for typed-only tables", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    warnUntypedGrantKeys({
      _comment: "lab",
      alice: ["a"],
      "desktop-app": ["b"],
      "sub:bob": ["c"],
    }, "auth.grants");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("auth.grants");
    expect(warn.mock.calls[0][0]).toContain("\"alice\"");
    expect(warn.mock.calls[0][0]).toContain("\"desktop-app\"");
    expect(warn.mock.calls[0][0]).not.toContain("sub:bob");

    warn.mockClear();
    warnUntypedGrantKeys({ "sub:alice": ["a"], "client:app": ["b"] }, "auth.grants");
    expect(warn).not.toHaveBeenCalled();

    warn.mockClear();
    warnUntypedGrantKeys({
      "group:mcp-access": ["production"],
      "role:content-editor": ["staging"],
    }, "auth.grants");
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("membershipFromClaims", () => {
  it("reads groups, roles, and realm_access.roles as string lists", () => {
    expect(membershipFromClaims({
      groups: ["mcp-access", "/ops"],
      roles: "editor reviewer",
      realm_access: { roles: ["offline_access", "editor"] },
    })).toEqual({
      groups: ["mcp-access", "/ops"],
      roles: ["editor", "reviewer", "offline_access"],
      malformed: false,
    });
  });

  it("treats missing claims as empty membership, not malformed", () => {
    expect(membershipFromClaims({ sub: "alice" })).toEqual({
      groups: [], roles: [], malformed: false,
    });
  });

  it("fails closed on a present claim that is not a string list", () => {
    expect(membershipFromClaims({ groups: { name: "mcp-access" } }).malformed).toBe(true);
    expect(membershipFromClaims({ groups: [1] }).malformed).toBe(true);
    expect(membershipFromClaims({ groups: [{}] }).malformed).toBe(true);
    expect(membershipFromClaims({ roles: true }).malformed).toBe(true);
    expect(membershipFromClaims({ realm_access: "staff" }).malformed).toBe(true);
    expect(membershipFromClaims({ realm_access: { roles: { editor: true } } }).malformed).toBe(true);
  });
});

describe("mergeMembershipClaims", () => {
  it("copies introspection membership when the JWT omitted it", () => {
    const merged = mergeMembershipClaims(
      { sub: "alice", aud: "https://mcp.example.com/mcp" },
      { active: true, sub: "alice", groups: ["mcp-access"] },
    );
    expect(merged.groups).toEqual(["mcp-access"]);
    expect(merged.sub).toBe("alice");
  });

  it("keeps signed membership when both sides agree", () => {
    const jwt = { sub: "alice", groups: ["mcp-access"] };
    expect(mergeMembershipClaims(jwt, { groups: ["mcp-access"] }).groups)
      .toEqual(["mcp-access"]);
  });

  it("fails closed when JWT and introspection membership disagree", () => {
    const merged = mergeMembershipClaims(
      { sub: "alice", groups: ["mcp-access"] },
      { groups: ["other-group"] },
    );
    expect(merged.groups).toBe(0);
  });
});

describe("resolveSiteGrantNames group and role grants", () => {
  const table = {
    "group:mcp-access": ["production", "staging"],
    "group:ops": ["development"],
    "role:content-editor": ["staging"],
    "sub:alice": ["development"],
    "sub:blocked": [],
    "sub:narrow": { deny: ["production"] },
    "client:desktop-app": ["production"],
  };

  it("allows sites from a matching group claim", () => {
    expect(resolveSiteGrantNames(table, {
      sub: "carol", clientId: "other", groups: ["mcp-access"],
    })).toEqual(["production", "staging"]);
  });

  it("matches a Keycloak path-style group to group:mcp-access", () => {
    expect(resolveSiteGrantNames(table, { groups: ["/mcp-access"] }))
      .toEqual(["production", "staging"]);
  });

  it("revokes access when the principal is no longer in the group", () => {
    expect(resolveSiteGrantNames(table, {
      sub: "carol", clientId: "other", groups: [],
    })).toEqual([]);
    expect(resolveSiteGrantNames(table, {
      sub: "carol", groups: ["unrelated"],
    })).toEqual([]);
  });

  it("unions sites from multiple matching groups", () => {
    expect(resolveSiteGrantNames(table, {
      groups: ["mcp-access", "ops"],
    }).sort()).toEqual(["development", "production", "staging"]);
  });

  it("allows sites from a matching role claim", () => {
    expect(resolveSiteGrantNames(table, {
      sub: "dana", roles: ["content-editor"],
    })).toEqual(["staging"]);
  });

  it("uses a per-sub allow list as an explicit override of group allows", () => {
    expect(resolveSiteGrantNames(table, {
      sub: "alice", groups: ["mcp-access"],
    })).toEqual(["development"]);
  });

  it("grants a per-sub allow when the principal is not in any group", () => {
    expect(resolveSiteGrantNames(table, { sub: "alice", groups: [] }))
      .toEqual(["development"]);
  });

  it("denies every site when a per-sub row is an empty list, even with a group allow", () => {
    expect(resolveSiteGrantNames(table, {
      sub: "blocked", groups: ["mcp-access"],
    })).toEqual([]);
  });

  it("lets a per-sub deny win over a group allow", () => {
    expect(resolveSiteGrantNames(table, {
      sub: "narrow", groups: ["mcp-access"],
    })).toEqual(["staging"]);
  });

  it("lets a group deny win over another group's allow", () => {
    expect(resolveSiteGrantNames({
      "group:mcp-access": ["production", "staging"],
      "group:blocked": { deny: ["production"] },
    }, { groups: ["mcp-access", "blocked"] })).toEqual(["staging"]);
  });

  it("does not fall through to a client row when a matching sub row exists", () => {
    expect(resolveSiteGrantNames(table, {
      sub: "blocked", clientId: "desktop-app", groups: [],
    })).toEqual([]);
  });

  it("keeps a client row when there is no sub row, unioned with groups", () => {
    expect(resolveSiteGrantNames(table, {
      sub: "nobody", clientId: "desktop-app", groups: ["ops"],
    }).sort()).toEqual(["development", "production"]);
  });

  it("fails closed when membership claims are malformed and the table has group keys", () => {
    expect(resolveSiteGrantNames(table, {
      sub: "alice", membershipMalformed: true,
    })).toEqual([]);
    expect(resolveSiteGrantNames(table, {
      sub: "alice", groups: { spoof: true },
    })).toEqual([]);
    expect(resolveSiteGrantNames(table, {
      sub: "alice", groups: [1],
    })).toEqual([]);
  });

  it("fails closed when a matching row is an unknown object shape", () => {
    expect(resolveSiteGrantNames({
      "group:mcp-access": { uuid: "not-a-grant" },
    }, { groups: ["mcp-access"] })).toEqual([]);
  });

  it("does not consult membership when the table has only sub/client keys", () => {
    expect(resolveSiteGrantNames({
      "sub:alice": ["production"],
    }, { sub: "alice", groups: { spoof: true } })).toEqual(["production"]);
  });
});

describe("resolveSiteGrantNames client deny under a matching sub row (DEV-2441)", () => {
  const alice = { sub: "alice", clientId: "desktop-app" };

  function freezeTable(table) {
    return Object.fromEntries(
      Object.entries(table).map(([key, value]) => [key, freezeSiteGrantValue(value)]),
    );
  }

  function expectSites(table, identity, sites) {
    expect(resolveSiteGrantNames(table, identity)).toEqual(sites);
    expect(resolveSiteGrantNames(freezeTable(table), identity)).toEqual(sites);
  }

  it("denies every site when the client row is revoked", () => {
    expectSites({
      "sub:alice": ["production", "staging"],
      "client:desktop-app": { revoked: true },
    }, alice, []);
  });

  it("denies every site when the client row is an empty list", () => {
    expectSites({
      "sub:alice": ["production", "staging"],
      "client:desktop-app": [],
    }, alice, []);
  });

  it("denies every site when the client row is malformed", () => {
    const table = {
      "sub:alice": ["production", "staging"],
      "client:desktop-app": { uuid: "not-a-grant" },
    };
    expect(resolveSiteGrantNames(table, alice)).toEqual([]);
  });

  it("applies a client site-specific deny against a sub allow list", () => {
    expectSites({
      "sub:alice": ["production", "staging"],
      "client:desktop-app": { deny: ["production"] },
    }, alice, ["staging"]);
  });

  it("does not union a client allow into a matching sub allow list", () => {
    expectSites({
      "sub:alice": ["staging"],
      "client:desktop-app": ["production", "staging"],
    }, alice, ["staging"]);
  });

  it("lets a sub deny win over a client allow", () => {
    expectSites({
      "sub:alice": { deny: ["production"] },
      "client:desktop-app": ["production"],
    }, alice, []);
  });

  it("lets a sub empty list deny a client allow", () => {
    expectSites({
      "sub:alice": [],
      "client:desktop-app": ["production"],
    }, alice, []);
  });

  it("still narrows a group allow with a sub deny-only row", () => {
    expectSites({
      "group:mcp-access": ["production", "staging"],
      "sub:alice": { deny: ["production"] },
      "client:desktop-app": ["development"],
    }, { ...alice, groups: ["mcp-access"] }, ["staging"]);
  });

  it("revokes a group allow when the client row is revoked even with a sub deny-only row", () => {
    expectSites({
      "group:ops": ["production"],
      "sub:alice": { deny: ["staging"] },
      "client:desktop-app": { revoked: true },
    }, { ...alice, groups: ["ops"] }, []);
  });

  it("covers the same revoked-client case with bare keys", () => {
    expectSites({
      alice: ["production"],
      "desktop-app": { revoked: true },
    }, alice, []);
  });

  it("still entitles nothing when there is no sub row and the client is revoked", () => {
    expectSites({
      "client:desktop-app": { revoked: true },
    }, alice, []);
  });

  it("keeps the client row when there is no matching sub row", () => {
    expectSites({
      "client:desktop-app": ["production"],
    }, { sub: "carol", clientId: "desktop-app" }, ["production"]);
  });
});

describe("assertSiteGrantRows / assertNoMembershipGrantKeys", () => {
  it("refuses an unknown object key on a site grant row", () => {
    expect(() => assertSiteGrantRows({
      "group:mcp-access": { uuid: "nope" },
    }, "auth.grants")).toThrow(/auth\.grants "group:mcp-access" is not a site list/);
  });

  it("accepts allow/deny/revoked objects on site grants", () => {
    expect(() => assertSiteGrantRows({
      "group:mcp-access": { allow: ["production"], deny: ["staging"] },
      "sub:alice": { revoked: true },
    }, "auth.grants")).not.toThrow();
  });

  it("refuses group keys on tenant grant tables", () => {
    expect(() => assertNoMembershipGrantKeys({
      "group:mcp-access": ["tenant-a"],
    }, "auth.tenantGrants")).toThrow(/auth\.tenantGrants does not accept group: or role: keys/);
  });
});

describe("non-boolean revoked site-grant rows (DEV-2348)", () => {
  const alice = { sub: "alice", clientId: "desktop-app", groups: ["mcp-access"] };

  function freezeTable(table) {
    return Object.fromEntries(
      Object.entries(table).map(([key, value]) => [key, freezeSiteGrantValue(value)]),
    );
  }

  it("refuses revoked \"true\", 1, and \"yes\" at assertSiteGrantRows", () => {
    for (const revoked of ["true", 1, "yes"]) {
      expect(() => assertSiteGrantRows({
        "sub:alice": { revoked },
      }, "auth.grants")).toThrow(/auth\.grants "sub:alice" revoked must be a boolean/);
    }
  });

  it("denies every site when revoked is the boolean true, including over a group allow", () => {
    expect(resolveSiteGrantNames({
      "group:mcp-access": ["production"],
      "sub:alice": { revoked: true },
    }, alice)).toEqual([]);
  });

  it("treats revoked: false as not revoked and still accepts the row", () => {
    expect(() => assertSiteGrantRows({
      "sub:alice": { revoked: false, allow: ["staging"] },
    }, "auth.grants")).not.toThrow();
    expect(resolveSiteGrantNames({
      "group:mcp-access": ["production"],
      "sub:alice": { revoked: false },
    }, alice)).toEqual(["production"]);
  });

  it("entitles nothing when a sub: row has a non-boolean revoked and a group allows sites", () => {
    const table = {
      "group:mcp-access": ["production", "staging"],
      "sub:alice": { revoked: "true" },
    };
    expect(resolveSiteGrantNames(table, alice)).toEqual([]);
    expect(resolveSiteGrantNames(freezeTable(table), alice)).toEqual([]);
  });

  it("entitles nothing when a client: row has a non-boolean revoked and a group allows sites", () => {
    const table = {
      "group:ops": ["development"],
      "client:desktop-app": { revoked: 1 },
    };
    const identity = { clientId: "desktop-app", groups: ["ops"] };
    expect(resolveSiteGrantNames(table, identity)).toEqual([]);
    expect(resolveSiteGrantNames(freezeTable(table), identity)).toEqual([]);
  });

  it("keeps a non-boolean revoked after freeze so later validation still refuses it", () => {
    const frozen = freezeSiteGrantValue({ revoked: "true" });
    expect(frozen).toEqual({ revoked: "true" });
    expect(() => assertSiteGrantRows({
      "sub:alice": frozen,
    }, "auth.grants")).toThrow(/revoked must be a boolean/);
  });

  it("keeps a non-list deny after freeze so later validation still refuses it", () => {
    const frozen = freezeSiteGrantValue({
      allow: ["production", "staging"],
      deny: "production",
    });
    expect(frozen.deny).toBe("production");
    expect(resolveSiteGrantNames({
      "sub:alice": frozen,
    }, { sub: "alice" })).toEqual([]);
    expect(() => assertSiteGrantRows({
      "sub:alice": frozen,
    }, "auth.grants")).toThrow(/is not a site list/);
  });
});

describe("normalizeGrantIdList and liveGrantKeys", () => {
  it("trims, drops comments, and dedupes grant ids", () => {
    expect(normalizeGrantIdList([" tenant-a ", "", "  ", "_comment", "tenant-a"]))
      .toEqual(["tenant-a"]);
    expect(normalizeGrantIdList(null)).toEqual([]);
    expect(normalizeGrantIdList("tenant-a")).toEqual([]);
  });

  it("drops comment keys including whitespace-prefixed ones", () => {
    expect(liveGrantKeys({
      _comment: "x",
      " _also": "y",
      alice: ["sites"],
    })).toEqual(["alice"]);
    expect(liveGrantKeys(null)).toEqual([]);
    expect(liveGrantKeys(["not-a-table"])).toEqual([]);
  });
});

