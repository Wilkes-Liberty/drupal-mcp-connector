/**
 * Typed grant-row keys (DEV-1535) — a user row and a client row cannot
 * collide once keys name their kind.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertGrantKeyKinds,
  principalGrantKey,
  principalGrantRow,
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
    expect(warn.mock.calls[0][0]).toContain('"alice"');
    expect(warn.mock.calls[0][0]).toContain('"desktop-app"');
    expect(warn.mock.calls[0][0]).not.toContain("sub:bob");

    warn.mockClear();
    warnUntypedGrantKeys({ "sub:alice": ["a"], "client:app": ["b"] }, "auth.grants");
    expect(warn).not.toHaveBeenCalled();
  });
});
