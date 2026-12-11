import { describe, it, expect, vi, beforeEach } from "vitest";

const backend = {
  listEntities: vi.fn(),
  listContentTypes: vi.fn(),
};
vi.mock("../../src/lib/backends/index.js", () => ({ resolveBackend: vi.fn(async () => backend) }));
vi.mock("../../src/lib/config.js", () => ({
  getSiteConfig: vi.fn((n) => ({ _name: n || "d", baseUrl: "https://x", security: {} })),
}));
vi.mock("../../src/lib/security.js", async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    resolveSecurityConfig: vi.fn(() => ({
      readOnly: false, allowedEntityTypes: null, deniedEntityTypes: [], entityRules: {}, globalRedactedFields: [],
    })),
  };
});

import { searchNodesByTitle } from "../../src/lib/title-search.js";

const node = (over = {}) => ({
  id: "n1", entityType: "node", bundle: "article", title: "Hello world",
  langcode: "en", url: "/h", fields: {}, relationships: {}, _backend: "jsonapi", ...over,
});

beforeEach(() => Object.values(backend).forEach((f) => f.mockReset()));

describe("searchNodesByTitle", () => {
  it("lists one bundle with a title CONTAINS filter, newest first", async () => {
    backend.listEntities.mockResolvedValue({ entities: [node()], page: { total: 1 } });
    const out = await searchNodesByTitle({ query: "hello", type: "article", limit: 5 });
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe("n1");
    const desc = backend.listEntities.mock.calls[0][0];
    expect(desc).toMatchObject({ entityType: "node", bundle: "article", page: { limit: 5 } });
    expect(desc.filters).toEqual([{ field: "title", op: "contains", value: "hello" }]);
    expect(desc.sort).toEqual([{ field: "changed", dir: "desc" }]);
    expect(backend.listContentTypes).not.toHaveBeenCalled();
  });

  it("adds a status equality filter only when status is passed", async () => {
    backend.listEntities.mockResolvedValue({ entities: [], page: { total: 0 } });
    await searchNodesByTitle({ query: "hello", type: "article", status: false });
    expect(backend.listEntities.mock.calls[0][0].filters).toEqual([
      { field: "title", op: "contains", value: "hello" },
      { field: "status", op: "eq", value: false },
    ]);
  });

  it("does not refuse an empty query (search_content keeps that pass-through)", async () => {
    backend.listEntities.mockResolvedValue({ entities: [], page: { total: 0 } });
    // Refusal lives in drupal_search, not here, so both tools can share this helper.
    await expect(searchNodesByTitle({ query: "", type: "article" })).resolves.toEqual([]);
    expect(backend.listEntities).toHaveBeenCalledTimes(1);
    expect(backend.listEntities.mock.calls[0][0].filters[0]).toEqual({
      field: "title", op: "contains", value: "",
    });
  });
});
