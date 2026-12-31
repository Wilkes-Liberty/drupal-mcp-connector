import { describe, it, expect, vi, beforeEach } from "vitest";

const backend = {
  getEntity: vi.fn(),
  updateEntity: vi.fn(),
  rawQuery: vi.fn(),
  resourcePath: vi.fn((entityType, bundle) => `/jsonapi/${entityType}/${bundle}`),
  toCanonical: vi.fn(toCanonicalEntity),
};
vi.mock("../../src/lib/backends/index.js", () => ({ resolveBackend: vi.fn(async () => backend) }));
vi.mock("../../src/lib/config.js", () => ({
  getSiteConfig: vi.fn((n) => ({ _name: n || "d", baseUrl: "https://x", security: { preset: "development" } })),
}));

import { resolveBackend } from "../../src/lib/backends/index.js";
import { supportsSentinelDraft } from "../../src/lib/sentinel-draft.js";
import { handlers, definitions } from "../../src/tools/translations.js";
import {
  clearTextFormatContextCache,
  rememberTextFormatContext,
} from "../../src/lib/text-format-context.js";

const UUID = "11111111-2222-3333-4444-555555555555";

function inventoryMeta() {
  return {
    meta: {
      defaultLangcode: "en",
      live: {
        vid: "10",
        translations: [{ langcode: "en", default: true, status: true, title: "Hello", moderation_state: "published" }],
      },
      working: {
        vid: "11",
        translations: [
          { langcode: "en", default: true, status: true, title: "Hello", moderation_state: "published" },
          { langcode: "es", default: false, status: false, title: "Hola", moderation_state: "draft" },
        ],
      },
    },
  };
}

function toCanonicalEntity(data) {
  const [entityType, bundle] = String(data.type || "node--article").split("--");
  return {
    id: data.id, entityType, bundle,
    langcode: data.attributes?.langcode, title: data.attributes?.title,
    status: data.attributes?.status ?? false,
    fields: {
      name: data.attributes?.name,
      drupal_internal__vid: data.attributes?.drupal_internal__vid,
    },
  };
}

beforeEach(() => {
  clearTextFormatContextCache();
  backend.getEntity.mockReset();
  backend.updateEntity.mockReset();
  backend.rawQuery.mockReset();
  backend.toCanonical.mockReset();
  backend.toCanonical.mockImplementation(toCanonicalEntity);
  vi.mocked(resolveBackend).mockReset();
  vi.mocked(resolveBackend).mockImplementation(async () => backend);
});

describe("translations tools", () => {
  it("exposes the two governed tools with correct required params", () => {
    const names = definitions.map((d) => d.name).sort();
    expect(names).toEqual(["drupal_create_translation", "drupal_list_translations"]);

    const list = definitions.find((d) => d.name === "drupal_list_translations");
    expect(list.inputSchema.required).toEqual(expect.arrayContaining(["type", "id"]));

    const create = definitions.find((d) => d.name === "drupal_create_translation");
    expect(create.inputSchema.required).toEqual(expect.arrayContaining(["type", "id", "langcode"]));
    expect(create.description).toMatch(/unpublished non-default draft/);
    expect(create.description).not.toMatch(/replace a translation/);
  });

  it("list_translations prefers Sentinel inventory over a single JSON:API langcode", async () => {
    backend.rawQuery.mockResolvedValue(inventoryMeta());
    const out = await handlers.drupal_list_translations({ type: "article", id: UUID });
    expect(backend.rawQuery.mock.calls[0][0].path).toBe(`/jsonapi/node/article/${UUID}/mcp-translations`);
    expect(out.langcodes).toEqual(["en", "es"]);
    expect(out.working.vid).toBe("11");
    expect(out.live.translations).toHaveLength(1);
  });

  it("list_translations passes through outdated and source when Sentinel sends them", async () => {
    backend.rawQuery.mockResolvedValue({
      meta: {
        defaultLangcode: "en",
        live: {
          vid: "10",
          translations: [{ langcode: "en", default: true, status: true, title: "Hello", moderation_state: "published" }],
        },
        working: {
          vid: "11",
          translations: [
            { langcode: "en", default: true, status: true, title: "Hello", moderation_state: "published" },
            {
              langcode: "es", default: false, status: false, title: "Hola",
              moderation_state: "draft", outdated: true, source: "en",
            },
          ],
        },
      },
    });
    const out = await handlers.drupal_list_translations({ type: "article", id: UUID });
    const es = out.translations.find((row) => row.langcode === "es");
    expect(es.outdated).toBe(true);
    expect(es.source).toBe("en");
    expect(out.translations.find((row) => row.langcode === "en").outdated).toBeUndefined();
  });

  it("list_translations falls back to one observable langcode when Sentinel is absent", async () => {
    backend.rawQuery.mockRejectedValueOnce(
      new Error("Drupal 404 on GET /jsonapi/node/article/x/mcp-translations"),
    );
    backend.getEntity.mockResolvedValue({
      id: UUID, entityType: "node", bundle: "article", langcode: "en", title: "Hello",
    });
    const out = await handlers.drupal_list_translations({ type: "article", id: UUID });
    expect(backend.rawQuery.mock.calls[0][0].path).toBe(`/jsonapi/node/article/${UUID}/mcp-translations`);
    expect(backend.rawQuery.mock.calls.some(([arg]) => arg.path === `/jsonapi/node/article/${UUID}`)).toBe(false);
    expect(backend.getEntity).toHaveBeenCalledWith({ entityType: "node", bundle: "article", id: UUID });
    expect(out.langcodes).toEqual(["en"]);
    expect(out.note).toMatch(/unavailable/);
  });

  it("list_translations GraphQL backend uses getEntity and never a JSON:API path", async () => {
    const graphqlBackend = {
      getEntity: vi.fn(async () => ({
        id: UUID, entityType: "node", bundle: "article", langcode: "en", title: "Hello",
      })),
      rawQuery: vi.fn(async ({ query }) => ({ data: { query } })),
      capabilities: () => ({ read: true, write: false, sentinelDraft: false }),
    };
    expect(supportsSentinelDraft(graphqlBackend)).toBe(false);
    vi.mocked(resolveBackend).mockResolvedValueOnce(graphqlBackend);

    const out = await handlers.drupal_list_translations({ type: "article", id: UUID });

    expect(graphqlBackend.rawQuery.mock.calls.some(([arg]) => arg && Object.hasOwn(arg, "path"))).toBe(false);
    expect(graphqlBackend.getEntity).toHaveBeenCalledWith({
      entityType: "node", bundle: "article", id: UUID,
    });
    expect(out.langcodes).toEqual(["en"]);
    expect(out.defaultLangcode).toBe("en");
    expect(out.note).toMatch(/unavailable/);
    expect(out.note).toMatch(/does not prove other translations are absent/);
  });

  it("create_translation POSTs the translation endpoint instead of PATCHing langcode", async () => {
    const live = {
      id: UUID, entityType: "node", bundle: "article", langcode: "en", status: true,
      fields: { drupal_internal__vid: 10, moderation_state: "published" },
    };
    backend.getEntity.mockImplementation(async ({ resourceVersion }) => (
      resourceVersion === "rel:working-copy" ? null : live
    ));
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return { meta: { defaultLangcode: "en", live: { vid: "10" }, working: { vid: "10" } } };
      }
      return {
        data: {
          type: "node--article", id: UUID,
          attributes: { title: "Hallo", langcode: "de", status: false, drupal_internal__vid: 12 },
        },
      };
    });
    const out = await handlers.drupal_create_translation({
      type: "article",
      id: UUID,
      langcode: "de",
      attributes: { title: "Hallo" },
    });
    expect(backend.updateEntity).not.toHaveBeenCalled();
    const post = backend.rawQuery.mock.calls.find((c) => String(c[0].path).endsWith("/mcp-draft/translations"));
    expect(post).toBeTruthy();
    const call = post[0];
    expect(call.path).toBe(`/jsonapi/node/article/${UUID}/mcp-draft/translations`);
    expect(call.options.method).toBe("POST");
    expect(call.options.headers["X-MCP-Draft-Langcode"]).toBe("de");
    expect(call.options.headers["X-MCP-Draft-Mode"]).toBeUndefined();
    expect(call.options.headers["If-Match"]).toBe("\"10\"");
    const body = JSON.parse(call.options.body);
    expect(body.data.attributes.langcode).toBeUndefined();
    expect(body.data.attributes.title).toBe("Hallo");
    expect(out.langcode).toBe("de");
    expect(out._revisions).toEqual({ live: "10", working: 12 });
  });

  it("refuses a translation field_summary format the context list does not allow (#429)", async () => {
    rememberTextFormatContext(
      { _name: "d", baseUrl: "https://x" },
      {
        content_types: {
          article: {
            fields: { field_summary: { type: "text_long", allowed_formats: ["plain_text"] } },
          },
        },
      },
    );
    backend.getEntity.mockResolvedValue({
      id: UUID, entityType: "node", bundle: "article", langcode: "en", status: true,
      fields: { drupal_internal__vid: 10, moderation_state: "published" },
    });
    await expect(handlers.drupal_create_translation({
      type: "article",
      id: UUID,
      langcode: "de",
      attributes: { field_summary: { value: "Resumen", format: "headless_clean" } },
    })).rejects.toThrow(/field_summary[\s\S]*headless_clean[\s\S]*plain_text/s);
    expect(backend.rawQuery.mock.calls.some((c) => String(c[0].path).endsWith("/mcp-draft/translations"))).toBe(false);
  });

  it("create_translation dryRun sends the real fields to the non-saving preflight and says what it checked (#336)", async () => {
    const live = {
      id: UUID, entityType: "node", bundle: "article", langcode: "en", status: true,
      fields: { drupal_internal__vid: 10, moderation_state: "published" },
    };
    backend.getEntity.mockImplementation(async ({ resourceVersion }) => (
      resourceVersion === "rel:working-copy" ? null : live
    ));
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return { meta: { defaultLangcode: "en", live: { vid: "10" }, working: { vid: "10" } } };
      }
      return { meta: { draft_preflight: true, live: "10" } };
    });
    const out = await handlers.drupal_create_translation({
      type: "article", id: UUID, langcode: "de", attributes: { title: "Hallo" }, dryRun: true,
    });
    const post = backend.rawQuery.mock.calls.find((c) => String(c[0].path).endsWith("/mcp-draft/translations"))[0];
    expect(post.options.headers["X-MCP-Draft-Preflight"]).toBe("1");
    expect(JSON.parse(post.options.body).data.attributes.title).toBe("Hallo");
    expect(out.dryRun).toBe(true);
    expect(out.checks).toMatchObject({ serverPreflight: "sentinel_draft", fieldAccess: "checked", entityValidation: "checked" });
    expect(out).not.toHaveProperty("caveat");
  });

  it("create_translation revise dryRun posts the mode header to the same preflight (#376)", async () => {
    const live = {
      id: UUID, entityType: "node", bundle: "article", langcode: "en", status: true,
      fields: { drupal_internal__vid: 10, moderation_state: "published" },
    };
    backend.getEntity.mockResolvedValue(live);
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return {
          meta: {
            defaultLangcode: "en",
            operations: ["create_translation", "revise_published_translation"],
            live: {
              vid: "10",
              translations: [
                { langcode: "en", status: true },
                { langcode: "es", status: true, title: "Empresa" },
              ],
            },
            working: null,
          },
        };
      }
      return {
        meta: {
          draft_preflight: true,
          live: "10",
          working: "",
          langcode: "es",
          operation: "revise_published_translation",
        },
      };
    });
    const out = await handlers.drupal_create_translation({
      type: "article", id: UUID, langcode: "es", revise: true, dryRun: true,
      attributes: { title: "Acerca de nosotros", moderation_state: "draft" },
    });
    const post = backend.rawQuery.mock.calls.find((c) => String(c[0].path).endsWith("/mcp-draft/translations"))[0];
    expect(post.options.method).toBe("POST");
    expect(post.options.headers["X-MCP-Draft-Mode"]).toBe("revise");
    expect(post.options.headers["X-MCP-Draft-Preflight"]).toBe("1");
    expect(post.options.headers["X-MCP-Draft-Langcode"]).toBe("es");
    expect(post.options.headers["If-Match"]).toBe("\"10\"");
    expect(JSON.parse(post.options.body).data.attributes.title).toBe("Acerca de nosotros");
    expect(out.dryRun).toBe(true);
    expect(out.revise).toBe(true);
    expect(out.operation).toBe("revise_translation");
    expect(out.checks).toMatchObject({
      serverPreflight: "sentinel_draft",
      fieldAccess: "checked",
      entityValidation: "checked",
    });
  });

  it("create_translation revise refuses an older Sentinel before writing (#376)", async () => {
    backend.getEntity.mockResolvedValue({
      id: UUID, status: true, fields: { drupal_internal__vid: 10 },
    });
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return {
          meta: {
            defaultLangcode: "en",
            live: { vid: "10", translations: [{ langcode: "es", status: true }] },
            working: null,
          },
        };
      }
      throw new Error("revise must not POST");
    });
    await expect(handlers.drupal_create_translation({
      type: "article", id: UUID, langcode: "es", revise: true, attributes: { title: "Acerca" },
    })).rejects.toThrow(/MCP Sentinel to 2\.24\.0 or later/);
    expect(backend.rawQuery.mock.calls.some((c) => String(c[0].path).endsWith("/mcp-draft/translations"))).toBe(false);
  });

  it("create_translation without revise points a published language at revise: true (#376)", async () => {
    backend.getEntity.mockResolvedValue({
      id: UUID, status: true, fields: { drupal_internal__vid: 10, moderation_state: "published" },
    });
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return {
          meta: {
            defaultLangcode: "en",
            live: {
              vid: "10",
              translations: [{ langcode: "es", status: true, title: "Empresa" }],
            },
            working: null,
          },
        };
      }
      throw new Error("Drupal 409 on POST /mcp-draft/translations: A translation for this language already exists. Continue it instead of creating it.");
    });
    await expect(handlers.drupal_create_translation({
      type: "article", id: UUID, langcode: "es", attributes: { title: "Acerca" },
    })).rejects.toThrow(/revise: true/);
  });

  it("create_translation revise over a working copy refuses an older Sentinel before writing", async () => {
    backend.getEntity.mockResolvedValue({
      id: UUID, status: true, fields: { drupal_internal__vid: 10 },
    });
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return {
          meta: {
            defaultLangcode: "en",
            operations: ["create_translation", "revise_published_translation"],
            live: { vid: "10", translations: [{ langcode: "es", status: true }] },
            working: { vid: "11", translations: [{ langcode: "es", status: true }] },
          },
        };
      }
      throw new Error("revise must not POST");
    });
    const failure = handlers.drupal_create_translation({
      type: "article", id: UUID, langcode: "es", revise: true, attributes: { title: "Acerca" },
    });
    await expect(failure).rejects.toThrow(/MCP Sentinel 2\.25\.0 or later/);
    // Continuing cannot draft a language that is still published on the
    // working copy, so the refusal must not send the caller there.
    await expect(failure).rejects.not.toThrow(/drupal_update_node|Continue/);
    expect(backend.rawQuery.mock.calls.some((c) => String(c[0].path).endsWith("/mcp-draft/translations"))).toBe(false);
  });

  it("create_translation revise over a working copy sends both revision IDs", async () => {
    backend.getEntity.mockResolvedValue({
      id: UUID, status: true, fields: { drupal_internal__vid: 10 },
    });
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return {
          meta: {
            defaultLangcode: "en",
            operations: ["create_translation", "revise_published_translation", "revise_over_working_copy"],
            live: { vid: "10", translations: [{ langcode: "en", status: true }, { langcode: "es", status: true }] },
            working: {
              vid: "11",
              translations: [{ langcode: "en", status: false }, { langcode: "es", status: true }],
            },
          },
        };
      }
      return {
        meta: {
          draft_preflight: true,
          live: "10",
          working: "11",
          langcode: "es",
          operation: "revise_published_translation",
        },
      };
    });
    const out = await handlers.drupal_create_translation({
      type: "article", id: UUID, langcode: "es", revise: true, dryRun: true,
      attributes: { field_summary: { value: "Resumen", format: "plain_text" } },
    });
    const post = backend.rawQuery.mock.calls.find((c) => String(c[0].path).endsWith("/mcp-draft/translations"))[0];
    expect(post.options.headers["If-Match"]).toBe("\"10:11\"");
    expect(post.options.headers["X-MCP-Draft-Mode"]).toBe("revise");
    expect(out.revise).toBe(true);
  });

  it("create_translation revise does not treat status:false + published moderation as a draft (#400)", async () => {
    backend.getEntity.mockResolvedValue({
      id: UUID, status: true, fields: { drupal_internal__vid: 3141, moderation_state: "published" },
    });
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return {
          meta: {
            defaultLangcode: "en",
            operations: ["create_translation", "revise_published_translation", "revise_over_working_copy"],
            live: {
              vid: "3141",
              translations: [
                { langcode: "en", default: true, status: true, moderation_state: "published" },
                { langcode: "es", default: false, status: true, moderation_state: "published" },
              ],
            },
            working: {
              vid: "3171",
              translations: [
                { langcode: "en", default: true, status: false, moderation_state: "published" },
                { langcode: "es", default: false, status: false, moderation_state: "draft" },
              ],
            },
          },
        };
      }
      throw new Error("revise must not POST for a carried published language");
    });
    await expect(handlers.drupal_create_translation({
      type: "basic_page", id: UUID, langcode: "en", revise: true, dryRun: true,
      attributes: { title: "Federal" },
    })).rejects.toThrow(/3626919|#400|Publish or discard/);
    expect(backend.rawQuery.mock.calls.some((c) => String(c[0].path).endsWith("/mcp-draft/translations"))).toBe(false);
  });

  it("create_translation revise points a language already drafted on the working copy at continue", async () => {
    backend.getEntity.mockResolvedValue({
      id: UUID, status: true, fields: { drupal_internal__vid: 10 },
    });
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return {
          meta: {
            defaultLangcode: "en",
            operations: ["create_translation", "revise_published_translation", "revise_over_working_copy"],
            live: { vid: "10", translations: [{ langcode: "es", status: true }] },
            working: { vid: "11", translations: [{ langcode: "es", status: false }] },
          },
        };
      }
      throw new Error("revise must not POST");
    });
    await expect(handlers.drupal_create_translation({
      type: "article", id: UUID, langcode: "es", revise: true, attributes: { title: "Acerca" },
    })).rejects.toThrow(/already an unpublished draft on the working copy.*drupal_update_node and langcode/);
    expect(backend.rawQuery.mock.calls.some((c) => String(c[0].path).endsWith("/mcp-draft/translations"))).toBe(false);
  });

  it("create_translation revise refuses paragraphs (#376)", async () => {
    await expect(handlers.drupal_create_translation({
      entityType: "paragraph", type: "p_text", id: UUID, langcode: "es", revise: true, revisionId: "9",
      attributes: { field_body: "Texto" },
    })).rejects.toThrow(/Paragraph draft writes continue an unpublished translation/);
  });

  it("create_translation omits computed metatag that still shows live English (#283)", async () => {
    backend.getEntity.mockResolvedValue({
      id: UUID, status: true, fields: { drupal_internal__vid: 10, moderation_state: "published" },
    });
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return { meta: { defaultLangcode: "en", live: { vid: "10" }, working: { vid: "10" } } };
      }
      return {
        data: {
          type: "node--article", id: UUID,
          attributes: {
            title: "Socios", langcode: "es",
            field_metatags: "{\"title\":\"Socios\"}",
            metatag: [{ tag: "meta", attributes: { name: "title", content: "Partners" } }],
          },
        },
      };
    });
    backend.toCanonical.mockImplementation((data) => ({
      id: data.id, entityType: "node", bundle: "article",
      langcode: data.attributes?.langcode, title: data.attributes?.title,
      fields: {
        drupal_internal__vid: data.attributes?.drupal_internal__vid,
        field_metatags: data.attributes?.field_metatags,
        metatag: data.attributes?.metatag,
      },
    }));
    const out = await handlers.drupal_create_translation({
      type: "article", id: UUID, langcode: "es", attributes: { title: "Socios" },
    });
    expect(out.fields.field_metatags).toBe("{\"title\":\"Socios\"}");
    expect(out.fields.metatag).toBeUndefined();
    expect(out._metatagOmitted.reason).toMatch(/#283/);
  });

  it("create_translation uses live:working If-Match from Sentinel inventory even when rel:working-copy is unreadable (#282)", async () => {
    backend.getEntity.mockImplementation(async ({ resourceVersion }) => {
      if (resourceVersion === "rel:working-copy") {
        throw new Error("Drupal 403: No pending revision for moderated entity.");
      }
      return { id: UUID, status: true, fields: { drupal_internal__vid: 1479, moderation_state: "published" } };
    });
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return {
          meta: {
            defaultLangcode: "en",
            live: { vid: "1479" },
            working: { vid: "2063" },
          },
        };
      }
      return {
        data: {
          type: "node--article", id: UUID,
          attributes: { title: "Socios", langcode: "es", drupal_internal__vid: 2100 },
        },
      };
    });
    const out = await handlers.drupal_create_translation({
      type: "article", id: UUID, langcode: "es", attributes: { title: "Socios" },
    });
    const post = backend.rawQuery.mock.calls.find((c) => String(c[0].path).endsWith("/mcp-draft/translations"));
    expect(post[0].options.headers["If-Match"]).toBe("\"1479:2063\"");
    expect(out._revisions).toEqual({ live: "1479", working: 2100 });
  });

  it("create_translation falls back to rel:working-copy when inventory is unavailable", async () => {
    backend.getEntity.mockImplementation(async ({ resourceVersion }) => (
      resourceVersion === "rel:working-copy"
        ? { id: UUID, fields: { drupal_internal__vid: 11 } }
        : { id: UUID, status: true, fields: { drupal_internal__vid: 10, moderation_state: "published" } }
    ));
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        throw new Error("Drupal 404 on GET /jsonapi/node/article/x/mcp-translations");
      }
      return {
        data: { type: "node--article", id: UUID, attributes: { title: "Hallo", langcode: "de" } },
      };
    });
    await handlers.drupal_create_translation({ type: "article", id: UUID, langcode: "de", attributes: { title: "Hallo" } });
    const post = backend.rawQuery.mock.calls.find((c) => String(c[0].path).endsWith("/mcp-draft/translations"));
    expect(post[0].options.headers["If-Match"]).toBe("\"10:11\"");
  });

  it("create_translation fails closed when inventory is a permission error", async () => {
    backend.getEntity.mockResolvedValue({
      id: UUID, status: true, fields: { drupal_internal__vid: 10, moderation_state: "published" },
    });
    backend.rawQuery.mockRejectedValue(new Error("Drupal 403 on GET /jsonapi/node/article/x/mcp-translations"));
    await expect(handlers.drupal_create_translation({
      type: "article", id: UUID, langcode: "de", attributes: { title: "Hallo" },
    })).rejects.toThrow(/403/);
    expect(backend.rawQuery.mock.calls.some((c) => String(c[0].path).endsWith("/mcp-draft/translations"))).toBe(false);
  });

  it("create_translation rejects a missing/blank langcode", async () => {
    await expect(
      handlers.drupal_create_translation({ type: "article", id: UUID, langcode: "", attributes: {} })
    ).rejects.toThrow();
    expect(backend.rawQuery).not.toHaveBeenCalled();
  });

  it("create_translation validates the langcode shape (no path injection)", async () => {
    await expect(
      handlers.drupal_create_translation({ type: "article", id: UUID, langcode: "../../evil", attributes: {} })
    ).rejects.toThrow();
  });

  it("create_translation validates the id (rejects non-UUID)", async () => {
    await expect(
      handlers.drupal_create_translation({ type: "article", id: "nope", langcode: "de", attributes: {} })
    ).rejects.toThrow();
  });

  it("create_translation for a paragraph POSTs the paragraph translation endpoint", async () => {
    backend.getEntity.mockResolvedValue({
      id: UUID, entityType: "paragraph", bundle: "text_block",
      fields: { drupal_internal__revision_id: 3556 },
    });
    backend.rawQuery.mockResolvedValue({
      data: { type: "paragraph--text_block", id: UUID, attributes: { field_text: "Hola hero", langcode: "es" } },
    });
    await handlers.drupal_create_translation({
      entityType: "paragraph", type: "text_block", id: UUID, langcode: "es",
      revisionId: "3556", attributes: { field_text: "Hola hero" },
    });
    expect(backend.updateEntity).not.toHaveBeenCalled();
    const call = backend.rawQuery.mock.calls[0][0];
    expect(call.path).toBe(`/jsonapi/paragraph/text_block/${UUID}/mcp-draft/translations`);
    expect(call.options.method).toBe("POST");
    expect(call.options.headers["If-Match"]).toBe("\"3556\"");
    expect(call.options.headers["X-MCP-Draft-Langcode"]).toBe("es");
  });

  it("create_translation forwards image relationships for alt-only writes", async () => {
    backend.getEntity.mockResolvedValue({
      id: UUID, entityType: "node", bundle: "person", status: true,
      fields: { drupal_internal__vid: 10, moderation_state: "published" },
    });
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return { meta: { defaultLangcode: "en", live: { vid: "10" }, working: { vid: "10" } } };
      }
      return {
        data: { type: "node--person", id: UUID, attributes: { title: "Nombre", langcode: "es" } },
      };
    });
    const fileId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    await handlers.drupal_create_translation({
      type: "person", id: UUID, langcode: "es",
      attributes: { title: "Nombre" },
      relationships: {
        field_photo: { data: { type: "file--file", id: fileId, meta: { alt: "Translated alt" } } },
      },
    });
    const post = backend.rawQuery.mock.calls.find((c) => String(c[0].path).endsWith("/mcp-draft/translations"));
    const body = JSON.parse(post[0].options.body);
    expect(body.data.relationships.field_photo.data.meta.alt).toBe("Translated alt");
    expect(body.data.relationships.field_photo.data.id).toBe(fileId);
  });

  it("create_translation rejects entity types other than node, paragraph, and media", async () => {
    await expect(
      handlers.drupal_create_translation({ entityType: "taxonomy_term", type: "tags", id: UUID, langcode: "es" })
    ).rejects.toThrow(/nodes, paragraphs, and media/);
    expect(backend.rawQuery).not.toHaveBeenCalled();
  });

  it("list_translations queries the media inventory (#296)", async () => {
    backend.rawQuery.mockResolvedValue({
      meta: {
        defaultLangcode: "en",
        live: { vid: "40", translations: [{ langcode: "en", default: true, status: true, name: "Still" }] },
        working: {
          vid: "41",
          translations: [
            { langcode: "en", default: true, status: true, name: "Still" },
            { langcode: "es", default: false, status: false, name: "Imagen" },
          ],
        },
      },
    });
    const out = await handlers.drupal_list_translations({ entityType: "media", type: "image", id: UUID });
    expect(backend.rawQuery.mock.calls[0][0].path).toBe(`/jsonapi/media/image/${UUID}/mcp-translations`);
    expect(out.langcodes).toEqual(["en", "es"]);
    expect(out.entityType).toBe("media");
  });

  it("create_translation for media POSTs /mcp-draft/translations without moderation_state (#296)", async () => {
    backend.getEntity.mockResolvedValue({
      id: UUID, entityType: "media", bundle: "image", status: true,
      fields: { drupal_internal__vid: 40, name: "Aerospace demonstration still" },
    });
    backend.rawQuery.mockImplementation(async ({ path }) => {
      if (String(path).endsWith("/mcp-translations")) {
        return { meta: { defaultLangcode: "en", live: { vid: "40" }, working: { vid: "40" } } };
      }
      return {
        data: {
          type: "media--image", id: UUID,
          attributes: { name: "Imagen aeroespacial", langcode: "es", status: false, drupal_internal__vid: 41 },
        },
      };
    });
    const fileId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const out = await handlers.drupal_create_translation({
      entityType: "media", type: "image", id: UUID, langcode: "es",
      attributes: { name: "Imagen aeroespacial", field_caption: "Demostración" },
      relationships: {
        field_media_image: { data: { type: "file--file", id: fileId, meta: { alt: "Avión" } } },
      },
    });
    expect(backend.updateEntity).not.toHaveBeenCalled();
    const post = backend.rawQuery.mock.calls.find((c) => String(c[0].path).endsWith("/mcp-draft/translations"));
    expect(post[0].path).toBe(`/jsonapi/media/image/${UUID}/mcp-draft/translations`);
    expect(post[0].options.headers["If-Match"]).toBe("\"40\"");
    const body = JSON.parse(post[0].options.body);
    expect(body.data.attributes.moderation_state).toBeUndefined();
    expect(body.data.attributes.name).toBe("Imagen aeroespacial");
    expect(body.data.relationships.field_media_image.data.meta.alt).toBe("Avión");
    expect(out.entityType).toBe("media");
    expect(out._revisions).toEqual({ live: "40", working: 41 });
  });
});
