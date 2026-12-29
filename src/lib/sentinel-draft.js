/**
 * One Sentinel HTTP client and one fail-closed absence policy
 * (d.o #3621022 / GitHub #176).
 *
 * Path builders, If-Match, lang/state headers, missing-endpoint classifiers,
 * validated inventory, and working-revision rewrites live here. Tools call
 * these functions; they must not sniff GraphQL `rawQuery` or copy the
 * missing-endpoint English sentence.
 */

import { entityRevisionId } from "./write-revision.js";
import { httpStatusOf } from "./error-status.js";

const LANGCODE_RE = /^[a-z][a-z0-9_-]{0,11}$/;
const MISSING_DRAFT_ENDPOINT =
  "The site does not provide Sentinel's governed draft endpoint (d.o #3621022). " +
  "Update the server-side module; the draft was not discarded and no canonical fallback was attempted.";
const MISSING_TRANSLATION_ENDPOINT =
  "The site does not provide Sentinel's governed draft-translation endpoint. " +
  "Update MCP Sentinel; no canonical langcode PATCH was attempted.";
const MISSING_DRAFT_RE = /does not provide Sentinel's governed draft endpoint/;
const MISSING_TRANSLATION_RE = /does not provide Sentinel's governed draft-translation endpoint/;

/** Inventory operation that opens a draft over a published translation. */
const REVISE_PUBLISHED_TRANSLATION = "revise_published_translation";

/**
 * First MCP Sentinel release that honors `X-MCP-Draft-Mode: revise`.
 * Older hosts keep the create 409 and have no path in between.
 */
export const MIN_SENTINEL_REVISE_VERSION = "2.24.0";
/** Inventory operation: revise accepts a named working copy (`If-Match: "live:working"`). */
const REVISE_OVER_WORKING_COPY = "revise_over_working_copy";
/** First MCP Sentinel release that revises a published translation over a working copy. */
export const MIN_SENTINEL_REVISE_OVER_WORKING_VERSION = "2.25.0";
/** First Sentinel release that keeps a default-language draft out of translation-write rules (#379). */
export const MIN_SENTINEL_DEFAULT_LANGUAGE_DRAFT_VERSION = "2.24.2";

/**
 * Whether a translation inventory advertises published-translation revise.
 * Absent on Sentinel releases before 2.24.0.
 * @param {object} [meta] Inventory `meta`, or an object with `operations`.
 * @returns {boolean}
 */
export function supportsRevisePublishedTranslation(meta) {
  return Array.isArray(meta?.operations) && meta.operations.includes(REVISE_PUBLISHED_TRANSLATION);
}

/**
 * Whether a translation inventory advertises revise over a named working copy.
 * Absent on Sentinel releases before 2.25.0.
 * @param {object} [meta] Inventory `meta`, or an object with `operations`.
 * @returns {boolean}
 */
export function supportsReviseOverWorkingCopy(meta) {
  return Array.isArray(meta?.operations) && meta.operations.includes(REVISE_OVER_WORKING_COPY);
}

/**
 * Refusal when a working copy exists and the host cannot revise over it.
 * Continuing is not offered: it cannot draft a language that is still
 * published on the working copy.
 * @returns {Error}
 */
export function reviseOverWorkingCapabilityError() {
  return new Error(
    "This node has a working copy, and this Sentinel host cannot revise a published translation over it " +
    `(missing ${REVISE_OVER_WORKING_COPY}). Update MCP Sentinel ${MIN_SENTINEL_REVISE_OVER_WORKING_VERSION} or later, ` +
    "or publish or discard the working copy first. No write was attempted.",
  );
}

/**
 * Refusal when the host cannot revise a published translation.
 * @returns {Error}
 */
export function reviseCapabilityError() {
  return new Error(
    `This Sentinel host cannot revise a published translation (missing ${REVISE_PUBLISHED_TRANSLATION}). ` +
    `Update MCP Sentinel to ${MIN_SENTINEL_REVISE_VERSION} or later. No write was attempted.`,
  );
}

/**
 * Whether a backend can issue Sentinel's JSON:API draft/translation routes.
 * Requires `capabilities().sentinelDraft` when that flag is present.
 * Otherwise requires JSON:API `resourcePath` plus `rawQuery`. GraphQL
 * `rawQuery({ query })` does not count.
 * @param {object} [backend]
 * @returns {boolean}
 */
export function supportsSentinelDraft(backend) {
  if (!backend || typeof backend !== "object") return false;
  if (typeof backend.capabilities === "function") {
    let caps;
    try {
      caps = backend.capabilities();
    } catch {
      caps = undefined;
    }
    if (caps && typeof caps === "object" && Object.hasOwn(caps, "sentinelDraft")) {
      return caps.sentinelDraft === true;
    }
  }
  return typeof backend.rawQuery === "function" && typeof backend.resourcePath === "function";
}

/**
 * Whether an error is Sentinel's missing governed draft endpoint (404/405).
 * @param {unknown} error
 * @returns {boolean}
 */
export function isMissingDraftEndpoint(error) {
  return MISSING_DRAFT_RE.test(String(error?.message ?? ""));
}

/**
 * Whether an error is Sentinel's missing governed draft-translation endpoint
 * (404/405). Permission, transport, and malformed inventory are not absence.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isMissingTranslationEndpoint(error) {
  return MISSING_TRANSLATION_RE.test(String(error?.message ?? ""));
}

/**
 * @param {unknown} error
 * @param {string} message
 * @returns {Error}
 */
function missingEndpointError(error, message) {
  const status = httpStatusOf(error);
  if (status === 404 || status === 405) {
    return new Error(message, { cause: error });
  }
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * @param {string} langcode
 * @returns {string}
 */
export function assertDraftLangcode(langcode) {
  const value = String(langcode || "").trim();
  if (!LANGCODE_RE.test(value)) {
    throw new Error("A valid target langcode is required (for example 'es' or 'pt-br').");
  }
  return value;
}

/**
 * @param {object} [draftRevision]
 * @returns {{live: string, working: string}}
 */
function requireWorkingPair(draftRevision) {
  const live = String(draftRevision?.liveVid ?? "");
  const working = String(draftRevision?.workingVid ?? "");
  if (!/^[1-9]\d*$/.test(live) || !/^[1-9]\d*$/.test(working) || live === working) {
    throw new Error("Draft continuation requires distinct, verified live and working revision IDs.");
  }
  return { live, working };
}

/**
 * @param {object} [draftRevision]
 * @returns {string}
 */
function requireParagraphRevisionId(draftRevision) {
  const revisionId = String(draftRevision?.revisionId ?? draftRevision?.workingVid ?? "");
  if (!/^[1-9]\d*$/.test(revisionId)) {
    throw new Error("Paragraph translation requires a verified paragraph revision ID.");
  }
  return revisionId;
}

/**
 * @param {object} backend
 * @param {string} entityType
 * @param {string} bundle
 * @param {string} id
 * @returns {string}
 */
function draftResource(backend, entityType, bundle, id) {
  if (entityType !== "node" && entityType !== "paragraph" && entityType !== "media"
    && entityType !== "paragraphs_library_item" && entityType !== "block_content") {
    throw new Error(
      "Governed draft is implemented for nodes, paragraphs, media, library items, and custom blocks."
    );
  }
  if (!supportsSentinelDraft(backend)) {
    throw new Error("This backend does not support governed draft continuation.");
  }
  return `${backend.resourcePath(entityType, bundle)}/${encodeURIComponent(id)}`;
}

/**
 * One Sentinel HTTP request. Node/media vs paragraph differ only in the
 * If-Match value and optional `X-MCP-Draft-State` — callers build those.
 * Optional `body` is the JSON:API document; optional `meta` is merged onto it.
 * Callers must not copy the missing-endpoint English sentence.
 * @param {object} backend
 * @param {object} spec
 * @param {string} spec.entityType
 * @param {string} spec.bundle
 * @param {string} spec.id
 * @param {string} spec.suffix Path after the entity UUID (`mcp-draft`,
 *   `mcp-draft/translations`, `mcp-translations`).
 * @param {object} [spec.options] Passed to JSON:API `rawQuery`.
 * @param {object|string} [spec.body] JSON:API document, or a JSON string.
 * @param {object} [spec.meta] Merged onto the document as `meta`.
 * @param {string} [spec.missingMessage] Absence rewrite for Drupal 404/405.
 * @returns {Promise<*>}
 */
async function sentinelDraftRequest(backend, {
  entityType, bundle, id, suffix, options, missingMessage = MISSING_DRAFT_ENDPOINT,
  meta, body,
}) {
  const base = draftResource(backend, entityType, bundle, id);
  let nextOptions = options;
  if (body !== undefined || meta !== undefined) {
    const document = body !== undefined
      ? (typeof body === "string" ? JSON.parse(body) : { ...body })
      : (typeof options?.body === "string" ? JSON.parse(options.body) : {});
    if (meta !== undefined) document.meta = meta;
    nextOptions = { ...options, body: JSON.stringify(document) };
  }
  try {
    return await backend.rawQuery({
      path: `${base}/${suffix}`,
      options: nextOptions,
    });
  } catch (error) {
    throw missingEndpointError(error, missingMessage);
  }
}

/**
 * Headers for a Sentinel draft PATCH. If-Match is `"live:working"` when a
 * working copy exists, otherwise `"live"`. Langcode is omitted when absent.
 * @param {{live: string, working?: string, langcode?: ?string, preflight?: boolean}} spec
 * @returns {Record<string, string>}
 */
export function draftPatchHeaders({ live, working, langcode, preflight }) {
  const headers = {
    "If-Match": working ? `"${live}:${working}"` : `"${live}"`,
    "X-MCP-Draft-Preflight": preflight ? "1" : "0",
  };
  if (langcode) headers["X-MCP-Draft-Langcode"] = langcode;
  return headers;
}

/**
 * PATCH `/mcp-draft` with the shared If-Match / X-MCP-Draft-* headers.
 *
 * Component, canonical, nested-host, nested-atomic, and writeDraft's default
 * `{ data }` body all use this shape; they differ only in `data` and optional
 * document `meta`. GET, POST `/mcp-draft/translations`, writeDraft's optional
 * body override, and paragraph writes that carry `X-MCP-Draft-State` stay on
 * `sentinelDraftRequest` — those are not this PATCH.
 *
 * @param {object} backend
 * @param {object} spec
 * @param {string} spec.entityType
 * @param {string} spec.bundle
 * @param {string} spec.id
 * @param {object} spec.data JSON:API resource (`type`, `id`, `attributes`,
 *   optional `relationships`).
 * @param {object} [spec.meta] Document `meta` (`mcp_components`,
 *   `mcp_nested_replacement`). Omitted from the body when absent.
 * @param {string} spec.live Live revision id for If-Match.
 * @param {string} [spec.working] Working revision id; empty or omitted is
 *   live-only If-Match.
 * @param {string} [spec.langcode]
 * @param {boolean} [spec.preflight]
 * @returns {Promise<*>}
 */
export async function mcpDraftPatch(backend, {
  entityType, bundle, id, data, meta, live, working, langcode, preflight,
}) {
  return sentinelDraftRequest(backend, {
    entityType, bundle, id, suffix: "mcp-draft",
    options: {
      method: "PATCH",
      headers: draftPatchHeaders({ live, working, langcode, preflight }),
    },
    body: { data },
    ...(meta !== undefined ? { meta } : {}),
  });
}

/**
 * Confirm Sentinel's non-saving `/mcp-draft` preflight.
 *
 * Fail closed unless `meta.draft_preflight` is true and `live` matches.
 * When `working` is passed (including `""`), it must match `meta.working`.
 * When `operation` is passed, `meta.operation` must equal it. Callers that
 * only require `open_draft` on a first draft omit `operation` when a working
 * copy already exists. Wording stays per-caller via `message`.
 *
 * @param {object} [meta] Response `meta` from a preflight PATCH.
 * @param {object} spec
 * @param {string|number} spec.live Expected live revision id.
 * @param {string|number} [spec.working] Expected working revision id.
 *   Omit to skip the working check (translation create, paragraph paths).
 * @param {string} [spec.operation] Required `meta.operation` when the caller
 *   needs a specific inventory operation (`open_draft`, `nested_replacement`).
 * @param {string} spec.message Refusal text. Callers keep their own wording.
 * @returns {void}
 * @throws {Error} When the site did not prove a non-saving preflight.
 */
export function assertMcpDraftPreflight(meta, { live, working, operation, message }) {
  const liveOk = String(meta?.live) === String(live);
  // `?? ""` matches open-draft callers: Sentinel may omit working when none exists.
  const workingOk = working === undefined || String(meta?.working ?? "") === String(working);
  const operationOk = operation === undefined || meta?.operation === operation;
  if (meta?.draft_preflight !== true || !liveOk || !workingOk || !operationOk) {
    throw new Error(message);
  }
}

/**
 * Validate or continue a draft, using the same payload and revision precondition.
 * No canonical fallback: an absent endpoint or refused precondition stops work.
 * @param {object} backend JSON:API backend.
 * @param {object} input Canonical update input plus draftRevision.
 * @param {boolean} preflight Validate without saving.
 * @returns {Promise<object>} Preflight metadata or the written canonical entity.
 */
export async function writeDraft(backend, input, preflight = false) {
  const { entityType, bundle, id, attributes = {}, relationships, draftRevision, langcode, meta, body } = input;
  if (entityType === "paragraph") {
    return writeParagraphDraft(backend, input, preflight);
  }
  const { live, working } = requireWorkingPair(draftRevision);
  const data = { type: `${entityType}--${bundle}`, id, attributes };
  if (relationships) data.relationships = relationships;
  const requestedLang = langcode ?? draftRevision?.langcode;
  const targetLang = requestedLang ? assertDraftLangcode(requestedLang) : null;
  // Default `{ data }` PATCH is the shared mcpDraftPatch shape. An explicit
  // body override is not that shape, so it stays on sentinelDraftRequest.
  // Paragraph PATCH keeps X-MCP-Draft-State on writeParagraphDraft.
  const result = body === undefined
    ? await mcpDraftPatch(backend, {
      entityType, bundle, id, data, meta, live, working, langcode: targetLang, preflight,
    })
    : await sentinelDraftRequest(backend, {
      entityType, bundle, id, suffix: "mcp-draft", missingMessage: MISSING_DRAFT_ENDPOINT,
      options: {
        method: "PATCH",
        headers: draftPatchHeaders({ live, working, langcode: targetLang, preflight }),
      },
      body,
      ...(meta !== undefined ? { meta } : {}),
    });
  if (preflight) {
    assertMcpDraftPreflight(result?.meta, {
      live, working,
      message: "The site did not confirm a non-saving draft preflight. Refusing to continue.",
    });
    if (targetLang && result.meta.langcode && String(result.meta.langcode) !== targetLang) {
      throw new Error("The site did not confirm the requested translation language. Refusing to continue.");
    }
    return result;
  }
  if (!result?.data || result.data.id !== id || result.data.type !== data.type) {
    throw new Error("Draft write response did not identify the requested entity. The write outcome is uncertain; re-read before retrying.");
  }
  return backend.toCanonical(result.data);
}

/**
 * Create a target-language translation as an unpublished forward revision.
 * If-Match is `"live"` when there is no working copy, or `"live:working"` when
 * adding the language onto an existing unpublished English draft.
 * @param {object} backend
 * @param {object} input
 * @param {boolean} [preflight]
 * @returns {Promise<object>}
 */
export async function createTranslationDraft(backend, input, preflight = false) {
  const { entityType, bundle, id, attributes = {}, relationships, draftRevision } = input;
  const revise = input.revise === true;
  const langcode = assertDraftLangcode(input.langcode);
  if (entityType === "paragraph") {
    return createParagraphTranslationDraft(backend, {
      entityType, bundle, id, attributes, relationships, draftRevision, langcode,
    }, preflight);
  }
  const live = String(draftRevision?.liveVid ?? "");
  const workingRaw = draftRevision?.workingVid;
  const working = workingRaw === undefined || workingRaw === null || workingRaw === ""
    ? ""
    : String(workingRaw);
  if ((entityType !== "node" && entityType !== "media") || !/^[1-9]\d*$/.test(live)) {
    throw new Error("Translation create requires a verified live revision ID.");
  }
  if (working && (!/^[1-9]\d*$/.test(working) || working === live)) {
    throw new Error("Translation create requires distinct live and working revision IDs when a working copy exists.");
  }
  const safeAttributes = { ...attributes };
  delete safeAttributes.langcode;
  const data = { type: `${entityType}--${bundle}`, id, attributes: safeAttributes };
  if (relationships) data.relationships = relationships;
  const ifMatch = working ? `"${live}:${working}"` : `"${live}"`;
  const headers = {
    "If-Match": ifMatch,
    "X-MCP-Draft-Preflight": preflight ? "1" : "0",
    "X-MCP-Draft-Langcode": langcode,
  };
  if (revise) headers["X-MCP-Draft-Mode"] = "revise";
  let result;
  try {
    result = await sentinelDraftRequest(backend, {
      entityType, bundle, id, suffix: "mcp-draft/translations",
      missingMessage: MISSING_TRANSLATION_ENDPOINT,
      options: {
        method: "POST",
        headers,
        body: JSON.stringify({ data }),
      },
    });
  } catch (error) {
    throw rewriteTranslationWorkingRevisionError(error);
  }
  if (preflight) {
    assertMcpDraftPreflight(result?.meta, {
      live,
      message: "The site did not confirm a non-saving translation preflight. Refusing to continue.",
    });
    if (revise && result.meta.operation !== REVISE_PUBLISHED_TRANSLATION) {
      throw reviseCapabilityError();
    }
    return result;
  }
  if (!result?.data || result.data.id !== id || result.data.type !== data.type) {
    throw new Error("Translation create response did not identify the requested entity. The write outcome is uncertain; re-read before retrying.");
  }
  return backend.toCanonical(result.data);
}

/**
 * Live + working revision ids for a node translation create.
 * Prefers Sentinel's mcp-translations inventory over JSON:API
 * `rel:working-copy`, which 403s on some unpublished drafts even when a
 * working revision exists (#282).
 *
 * Missing 404/405 inventory is absence and may fall back to the working-copy
 * alias. Permission, 5xx, and malformed inventory are not absence — they throw.
 * @param {object} backend
 * @param {{entityType: string, bundle: string, id: string, existing?: ?object}} ref
 * @returns {Promise<{liveVid: ?(number|string), workingVid: ?(number|string), operations: string[], inventory: ?object}>}
 */
export async function resolveNodeTranslationPair(backend, { entityType, bundle, id, existing }) {
  const fromEntity = existing ? entityRevisionId(existing) : null;
  let meta;
  try {
    meta = await readTranslationInventory(backend, { entityType, bundle, id });
  } catch (error) {
    if (!isMissingTranslationEndpoint(error)) throw error;
    if (typeof backend.getEntity !== "function") {
      return { liveVid: fromEntity, workingVid: undefined, operations: [], inventory: null };
    }
    let workingCopy = null;
    try {
      workingCopy = await backend.getEntity({
        entityType, bundle, id, resourceVersion: "rel:working-copy",
      });
    } catch {
      workingCopy = null;
    }
    const workingVid = workingCopy ? entityRevisionId(workingCopy) : null;
    const distinct = workingVid !== null && fromEntity !== null && String(workingVid) !== String(fromEntity);
    return {
      liveVid: fromEntity,
      workingVid: distinct ? workingVid : undefined,
      operations: [],
      inventory: null,
    };
  }
  const liveVid = meta.live?.vid ?? fromEntity;
  const workingVid = meta.working?.vid;
  const distinct = workingVid !== undefined && workingVid !== null && workingVid !== ""
    && liveVid !== undefined && liveVid !== null
    && String(workingVid) !== String(liveVid);
  return {
    liveVid,
    workingVid: distinct ? workingVid : undefined,
    operations: Array.isArray(meta.operations) ? meta.operations : [],
    inventory: meta,
  };
}

/**
 * Turn Sentinel's create-conflict 409 into the next step that can succeed.
 * Revise on a host that still says "already exists" did not honor the mode.
 * @param {unknown} error
 * @param {{revise?: boolean, inventory?: object|null, langcode?: string, entityType?: string}} [context]
 * @returns {Error}
 */
export function explainExistingTranslation(error, { revise = false, inventory = null, langcode, entityType = "node" } = {}) {
  const current = error instanceof Error ? error : new Error(String(error));
  // The create conflict only. "A working copy already exists" is a different 409.
  if (!/translation for this language already exists/i.test(current.message)) return current;
  if (revise) {
    return new Error(
      "Sentinel did not revise the published translation; it still reports that the language already exists. " +
      `Update MCP Sentinel to ${MIN_SENTINEL_REVISE_VERSION} or later. No draft was opened.`,
      { cause: current },
    );
  }
  const continuer = entityType === "media"
    ? "drupal_update_media"
    : entityType === "paragraph"
      ? "drupal_update_paragraph"
      : "drupal_update_node";
  const liveRow = (inventory?.live?.translations ?? []).find((row) => row?.langcode === langcode);
  const workingDistinct = inventory?.working?.vid && inventory?.live?.vid
    && String(inventory.working.vid) !== String(inventory.live.vid);
  const workingRow = (inventory?.working?.translations ?? []).find((row) => row?.langcode === langcode);
  const defaultLang = inventory?.defaultLangcode;
  if (liveRow && liveRow.status === true && !workingDistinct && langcode !== defaultLang && liveRow.default !== true) {
    return new Error(
      "A published translation for this language already exists and there is no working copy. " +
      "Pass revise: true to drupal_create_translation to open an unpublished draft over it. " +
      `${continuer} cannot open that draft.`,
      { cause: current },
    );
  }
  if (workingDistinct && workingRow && isUnpublishedWorkingDraft(workingRow)) {
    return new Error(
      "An unpublished working translation for this language already exists. " +
      `Continue it with ${continuer} and langcode. ` +
      "Do not create it again.",
      { cause: current },
    );
  }
  if (workingDistinct && workingRow && isCarriedPublishedLanguage(workingRow)) {
    return carriedPublishedLanguageError(langcode);
  }
  return current;
}

/**
 * Rewrite Sentinel's live-only 409 into an actionable connector error.
 * @param {unknown} error
 * @returns {Error}
 */
export function rewriteTranslationWorkingRevisionError(error) {
  if (/A working revision exists\. Reload and send both revision IDs/i.test(String(error?.message || ""))) {
    return new Error(
      "Translation create sent only the live revision, but a working draft exists. " +
      "The connector should have sent both live and working revision IDs (If-Match). " +
      "Reload with drupal_list_translations and retry. See connector #282.",
      { cause: error instanceof Error ? error : undefined },
    );
  }
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Read live/working translation inventory from Sentinel.
 * @param {object} backend
 * @param {{entityType: string, bundle: string, id: string, revisionId?: string|number}} ref
 * @returns {Promise<object>}
 */
export async function readTranslationInventory(backend, { entityType, bundle, id, revisionId }) {
  const headers = {};
  if (revisionId !== undefined && revisionId !== null && revisionId !== "") {
    headers["If-Match"] = `"${requireParagraphRevisionId({ revisionId })}"`;
  }
  const result = await sentinelDraftRequest(backend, {
    entityType, bundle, id, suffix: "mcp-translations",
    missingMessage: MISSING_TRANSLATION_ENDPOINT,
    options: Object.keys(headers).length ? { method: "GET", headers } : undefined,
  });
  if (!result?.meta?.live) {
    throw new Error("The site did not return a translation inventory.");
  }
  return result.meta;
}

/**
 * Type-agnostic optional inventory GET. A Drupal 404 or 405 is absence
 * (the missing translation-endpoint sentence, not the missing-draft
 * sentence). Permission, transport, and other failures are not absence.
 * @param {object} backend
 * @param {{entityType: string, bundle: string, id: string, revisionId?: string|number}} ref
 * @returns {Promise<object|null>} Inventory `meta`, or `null` when the endpoint is unsupported.
 */
export async function readOptionalDraftInventory(backend, { entityType, bundle, id, revisionId }) {
  if (!supportsSentinelDraft(backend)) return null;
  const headers = {};
  if (revisionId !== undefined && revisionId !== null && revisionId !== "") {
    headers["If-Match"] = `"${requireParagraphRevisionId({ revisionId })}"`;
  }
  let result;
  try {
    result = await sentinelDraftRequest(backend, {
      entityType, bundle, id, suffix: "mcp-translations",
      missingMessage: MISSING_TRANSLATION_ENDPOINT,
      options: Object.keys(headers).length ? { method: "GET", headers } : undefined,
    });
  } catch (error) {
    if (isMissingTranslationEndpoint(error)) return null;
    throw error;
  }
  return result?.meta;
}

/**
 * Read optional inventory, falling back only when the endpoint is unsupported.
 * Permission, transport and malformed-response failures are not absence.
 * @param {object} backend
 * @param {{entityType: string, bundle: string, id: string}} ref
 * @returns {Promise<object|null>}
 */
export async function readNodeDraftInventory(backend, ref) {
  if ((ref.entityType !== "node" && ref.entityType !== "media")
    || !supportsSentinelDraft(backend)) return null;
  let inventory;
  try {
    inventory = await readTranslationInventory(backend, ref);
  } catch (error) {
    if (isMissingTranslationEndpoint(error)) return null;
    throw error;
  }
  const validVid = (vid) => /^[1-9]\d*$/.test(String(vid ?? "")) && Number.isSafeInteger(Number(vid));
  if (!validVid(inventory.live?.vid)
    || (inventory.working && (!validVid(inventory.working.vid)
      || !Array.isArray(inventory.working.translations)
      || inventory.working.translations.some((row) => !row || typeof row.langcode !== "string"
        || typeof row.status !== "boolean")))) {
    throw new Error("Sentinel returned an invalid revision inventory. Re-read before updating.");
  }
  return inventory;
}

/**
 * Whether an inventory row is an unpublished working draft (#400).
 *
 * Decide from `moderation_state` when present: `status: false` alone is not
 * a draft. Sentinel copies the live published moderation record onto a
 * carried default language (drupal.org #3626610), so that row is unpublished
 * in status and still `published` in workflow.
 * @param {?object} row Inventory translation row.
 * @returns {boolean}
 */
export function isUnpublishedWorkingDraft(row) {
  if (!row || typeof row !== "object") return false;
  const state = typeof row.moderation_state === "string" ? row.moderation_state.trim().toLowerCase() : "";
  if (state) return state !== "published";
  return row.status === false;
}

/**
 * Whether a working-copy row is a carried published language, not a draft.
 * `status: false` + `moderation_state: published` — Sentinel copied live
 * workflow onto the language. Neither continue nor revise can open a draft
 * of it while another translation draft exists (drupal.org #3626919 / #400).
 * @param {?object} row Inventory translation row.
 * @returns {boolean}
 */
export function isCarriedPublishedLanguage(row) {
  if (!row || typeof row !== "object") return false;
  const state = typeof row.moderation_state === "string" ? row.moderation_state.trim().toLowerCase() : "";
  return row.status === false && state === "published";
}

/**
 * Refusal when neither update_node nor revise can draft a carried language.
 * @param {string} [langcode]
 * @returns {Error}
 */
export function carriedPublishedLanguageError(langcode) {
  const named = langcode ? ` (${langcode})` : "";
  return new Error(
    `This language${named} is on the working copy with published moderation and unpublished status ` +
    "(Sentinel copied the live moderation record; it is not a working draft). " +
    "Neither drupal_update_node nor drupal_create_translation revise can open a draft of it " +
    "while another translation draft exists (drupal.org #3626919). " +
    "Publish or discard the translation draft first, or edit in the Drupal UI. " +
    "See connector #400."
  );
}

/**
 * The language to name when continuing a multilingual working revision
 * without an explicit langcode (#379).
 *
 * Sentinel requires X-MCP-Draft-Langcode whenever the working revision holds
 * more than one language, even for the default language. Infer it only when
 * the default language is the unpublished draft in that revision; a
 * translation-only draft over published default copy stays explicit.
 * A carried published language (`status: false` + published moderation) is
 * not a draft (#400).
 * @param {object|null|undefined} inventory Sentinel translation inventory.
 * @returns {string|undefined}
 */
export function inferDefaultDraftLangcode(inventory) {
  const rows = inventory?.working?.translations ?? [];
  if (rows.length < 2) return undefined;
  const fallback = rows.find((row) => row?.default === true)?.langcode;
  const defaultLang = typeof inventory.defaultLangcode === "string" ? inventory.defaultLangcode : fallback;
  if (typeof defaultLang !== "string" || defaultLang === "") return undefined;
  const row = rows.find((item) => item?.langcode === defaultLang);
  return row && isUnpublishedWorkingDraft(row) ? defaultLang : undefined;
}

/**
 * Refuse when the default language on the working copy is not an unpublished
 * draft. Callers pass `errorFactory` so each path keeps its error type and
 * message.
 *
 * This is the shared continue-default-language check, not
 * `isUnpublishedWorkingDraft`: a missing `status` still continues, and
 * `moderation_state` is compared as stored (no trim or lowercase).
 *
 * @param {object} inventory Sentinel translation inventory.
 * @param {string} defaultLang Default language code.
 * @param {() => Error} errorFactory Builds the caller's refusal.
 * @returns {void}
 * @throws {Error} The error from `errorFactory`.
 */
export function assertWorkingDefaultLanguageDraft(inventory, defaultLang, errorFactory) {
  const row = (inventory.working?.translations ?? []).find((item) => item?.langcode === defaultLang);
  const state = typeof row?.moderation_state === "string" ? row.moderation_state : "";
  if (!row || row.status === true || state === "published") {
    throw errorFactory();
  }
}

/**
 * Ensure inventory discovery does not turn a published language into a draft.
 * Sentinel still validates the revision pair and language on every request.
 * @param {object} inventory
 * @param {string|undefined} langcode
 */
export function assertInventoryDraftLanguage(inventory, langcode) {
  const rows = inventory.working?.translations ?? [];
  if (!langcode && rows.length !== 1) {
    throw new Error("This working revision contains translations. Pass an explicit langcode for an existing unpublished language; no draft was created.");
  }
  const row = langcode ? rows.find((item) => item.langcode === langcode) : rows[0];
  if (row && isCarriedPublishedLanguage(row)) {
    throw carriedPublishedLanguageError(langcode || row.langcode);
  }
  if (row && row.status === true && langcode && langcode !== inventory.defaultLangcode && row.default !== true) {
    throw new Error(
      "This language is still published on the working copy, so it cannot be continued. " +
      "Open a draft of it with drupal_create_translation and revise: true. Published languages and other drafts were left unchanged.",
    );
  }
  if (!row || !isUnpublishedWorkingDraft(row)) {
    throw new Error("The requested language is not an existing unpublished working draft. Published languages and other drafts were left unchanged.");
  }
}

/**
 * Read one unpublished working translation.
 * @param {object} backend
 * @param {object} input
 * @returns {Promise<object>}
 */
export async function readDraftTranslation(backend, input) {
  const { entityType, bundle, id, draftRevision } = input;
  const langcode = assertDraftLangcode(input.langcode);
  if (entityType === "paragraph") {
    return readParagraphDraftTranslation(backend, input);
  }
  const { live, working } = requireWorkingPair(draftRevision);
  const result = await sentinelDraftRequest(backend, {
    entityType, bundle, id, suffix: "mcp-draft",
    missingMessage: MISSING_TRANSLATION_ENDPOINT,
    options: {
      method: "GET",
      headers: {
        "If-Match": `"${live}:${working}"`,
        "X-MCP-Draft-Langcode": langcode,
      },
    },
  });
  if (!result?.data || result.data.id !== id) {
    throw new Error("Draft translation read did not identify the requested entity.");
  }
  return backend.toCanonical(result.data);
}

/**
 * Continue an unpublished paragraph translation on a pinned revision.
 * @param {object} backend
 * @param {object} input
 * @param {boolean} [preflight]
 * @returns {Promise<object>}
 */
async function writeParagraphDraft(backend, input, preflight = false) {
  const { entityType, bundle, id, attributes = {}, relationships, draftRevision, meta, body } = input;
  const langcode = assertDraftLangcode(input.langcode);
  const revisionId = requireParagraphRevisionId(draftRevision);
  const draftState = input.draftState;
  if (typeof draftState !== "string" || !/^[a-f0-9]{64}$/.test(draftState)) {
    throw new Error("Paragraph translation update requires draftState from the previous draft read. Re-read the draft; do not retry old copy with a refreshed token.");
  }
  const data = { type: `${entityType}--${bundle}`, id, attributes };
  if (relationships) data.relationships = relationships;
  const result = await sentinelDraftRequest(backend, {
    entityType, bundle, id, suffix: "mcp-draft", missingMessage: MISSING_DRAFT_ENDPOINT,
    options: {
      method: "PATCH",
      headers: {
        "If-Match": `"${revisionId}"`,
        "X-MCP-Draft-Preflight": preflight ? "1" : "0",
        "X-MCP-Draft-Langcode": langcode,
        "X-MCP-Draft-State": draftState,
      },
    },
    body: body !== undefined ? body : { data },
    ...(meta !== undefined ? { meta } : {}),
  });
  if (preflight) {
    const message = "The site did not confirm a non-saving paragraph translation preflight. Refusing to continue.";
    assertMcpDraftPreflight(result?.meta, { live: revisionId, message });
    // Paragraph If-Match is the pinned revision, not live:working. Langcode
    // is still required to match when Sentinel echoes it.
    if (result.meta.langcode && String(result.meta.langcode) !== langcode) {
      throw new Error(message);
    }
    return result;
  }
  if (!result?.data || result.data.id !== id || result.data.type !== data.type) {
    throw new Error("Paragraph translation write did not identify the requested entity. The write outcome is uncertain; re-read before retrying.");
  }
  return { ...backend.toCanonical(result.data), draftState: result.meta?.draft_state };
}

/**
 * Create an unpublished paragraph translation on a pinned revision.
 * @param {object} backend
 * @param {object} input
 * @param {boolean} [preflight]
 * @returns {Promise<object>}
 */
async function createParagraphTranslationDraft(backend, input, preflight = false) {
  const { entityType, bundle, id, attributes = {}, relationships, draftRevision, langcode } = input;
  const revisionId = requireParagraphRevisionId(draftRevision);
  const safeAttributes = { ...attributes };
  delete safeAttributes.langcode;
  const data = { type: `${entityType}--${bundle}`, id, attributes: safeAttributes };
  if (relationships) data.relationships = relationships;
  const result = await sentinelDraftRequest(backend, {
    entityType, bundle, id, suffix: "mcp-draft/translations",
    missingMessage: MISSING_TRANSLATION_ENDPOINT,
    options: {
      method: "POST",
      headers: {
        "If-Match": `"${revisionId}"`,
        "X-MCP-Draft-Preflight": preflight ? "1" : "0",
        "X-MCP-Draft-Langcode": langcode,
      },
      body: JSON.stringify({ data }),
    },
  });
  if (preflight) {
    assertMcpDraftPreflight(result?.meta, {
      live: revisionId,
      message: "The site did not confirm a non-saving paragraph translation preflight. Refusing to continue.",
    });
    return result;
  }
  if (!result?.data || result.data.id !== id || result.data.type !== data.type) {
    throw new Error("Paragraph translation create did not identify the requested entity. The write outcome is uncertain; re-read before retrying.");
  }
  return { ...backend.toCanonical(result.data), draftState: result.meta?.draft_state };
}

/**
 * Read one unpublished paragraph translation of a pinned revision.
 * @param {object} backend
 * @param {object} input
 * @returns {Promise<object>}
 */
async function readParagraphDraftTranslation(backend, input) {
  const { entityType, bundle, id, draftRevision } = input;
  const langcode = assertDraftLangcode(input.langcode);
  const revisionId = requireParagraphRevisionId(draftRevision);
  const result = await sentinelDraftRequest(backend, {
    entityType, bundle, id, suffix: "mcp-draft",
    missingMessage: MISSING_TRANSLATION_ENDPOINT,
    options: {
      method: "GET",
      headers: {
        "If-Match": `"${revisionId}"`,
        "X-MCP-Draft-Langcode": langcode,
      },
    },
  });
  if (!result?.data || result.data.id !== id) {
    throw new Error("Paragraph draft translation read did not identify the requested entity.");
  }
  return { ...backend.toCanonical(result.data), draftState: result.meta?.draft_state };
}
