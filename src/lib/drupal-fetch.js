/**
 * Authenticated HTTP wrappers for Drupal JSON:API and file uploads.
 * Northbound fetch calls share a 30s abort timeout (`DRUPAL_FETCH_TIMEOUT_MS`).
 */

import { createReadStream, statSync } from "node:fs";
import { basename } from "node:path";
import { authHeadersAsync, clientHeaders } from "./config.js";
import { clearToken } from "./oauth.js";
import {
  accountNorthboundBody,
  consumeBudgetIfEnforced,
  isCollectionJsonApiPath,
  northboundHeaders,
  sourceBudgetDenial,
} from "./data-flow.js";
import { combineAbortSignals } from "./abort-signals.js";
import { outboundFetch } from "./http-agents.js";
import { getRequestAbortSignal, getRequestSurface } from "./principal.js";
import { mapPrincipalAbort, throwIfPrincipalAbort } from "./principal-context.js";
import { assertLiveTokenForGovernedWrite } from "./write-introspect.js";
import { graphqlHasMutation } from "./security.js";
import {
  assertUploadPathAllowed,
  sanitizeUploadFilename,
  validateMachineName,
} from "./validate.js";
import { describeErrorBody, cleanGraphqlErrors, ERROR_DOCUMENT_MAX_CHARS } from "./error-body.js";

const JSON_API_CONTENT_TYPE = "application/vnd.api+json";

/** Default northbound Drupal HTTP timeout in milliseconds. Matches `sshDrush`. */
export const DRUPAL_FETCH_TIMEOUT_MS = 30_000;

/** Fetch abort signal for a Response, so a kill during the body read remaps. */
const drupalFetchAbortByResponse = new WeakMap();

/**
 * Native fetch with the shared abort timeout and keep-alive dispatcher.
 * The caller signal, the in-flight kill signal, and the 30s timeout are
 * combined; none replaces another. Callers that need a tighter budget
 * pass their own `signal` (it still remaps a principal kill). Native
 * fetch forwards `AbortSignal.reason` on the rejection.
 * @param {string} url Fully-qualified request URL.
 * @param {object} [options] fetch options (method, body, headers, signal).
 * @returns {Promise<Response>} fetch Response.
 * @throws {Error} when the default timeout fires (`AbortError` remapped).
 */
export async function timedDrupalFetch(url, options = {}) {
  const timeout = AbortSignal.timeout(DRUPAL_FETCH_TIMEOUT_MS);
  const cancel = getRequestAbortSignal();
  const caller = options.signal;
  const signal = combineAbortSignals(timeout, cancel, caller) ?? timeout;
  try {
    const res = await outboundFetch(url, { ...options, signal });
    drupalFetchAbortByResponse.set(res, signal);
    return res;
  } catch (err) {
    throwIfPrincipalAbort(signal, err);
    // Remap only the shared 30s timeout. A caller-owned abort stays AbortError.
    if (timeout.aborted) {
      throw new Error(`Drupal request timed out after ${DRUPAL_FETCH_TIMEOUT_MS / 1000}s`);
    }
    throw err;
  }
}

function isMutatingMethod(method) {
  const verb = String(method || "GET").toUpperCase();
  return verb === "POST" || verb === "PATCH" || verb === "PUT" || verb === "DELETE";
}

/**
 * Read a 2xx body once. Prefers text() so byte accounting can see the payload;
 * falls back to json() for test doubles that only implement that.
 * @param {object} res fetch Response or test double.
 * @returns {Promise<{json: object|null, text: string}>}
 */
async function readOkBody(res) {
  const signal = drupalFetchAbortByResponse.get(res) ?? getRequestAbortSignal();
  return mapPrincipalAbort(signal, async () => {
    if (typeof res.text === "function") {
      const text = await res.text();
      if (!text) return { json: null, text: "" };
      try {
        return { json: JSON.parse(text), text };
      } catch {
        return { json: null, text };
      }
    }
    return { json: await res.json(), text: "" };
  });
}

/**
 * Build the error for a non-2xx response.
 *
 * The body is untrusted: it may be an HTML error page from Drupal, PHP or a
 * proxy, or carry a server path, another user's filename or a backtrace. Only a
 * cleaned, bounded detail is surfaced (see `describeErrorBody`); the prefix,
 * which holds the HTTP status, is always kept because callers match on it
 * (#343, #345).
 * @param {object} res fetch Response with `ok === false`.
 * @param {string} prefix Message start, e.g. "Drupal 404 on GET /jsonapi/x".
 * @param {object} [options] Passed to `describeErrorBody`.
 * @returns {Promise<Error>} A source budget denial, or the described failure
 *   with the HTTP status on its `status` property. Callers that branch on the
 *   status read it with `httpStatusOf()`, never from the message text (#355).
 */
async function failedResponseError(res, prefix, options) {
  let body;
  try {
    const signal = drupalFetchAbortByResponse.get(res) ?? getRequestAbortSignal();
    body = await mapPrincipalAbort(signal, () => res.text());
  } catch (err) {
    throwIfPrincipalAbort(drupalFetchAbortByResponse.get(res) ?? getRequestAbortSignal(), err);
    if (err?.name === "AbortError") throw err;
    return withStatus(new Error(`${prefix} (response body could not be read)`), res.status);
  }
  const mapped = sourceBudgetDenial(body);
  if (mapped) return mapped;
  const detail = describeErrorBody(body, res.headers?.get?.("content-type") ?? null, options);
  return withStatus(new Error(detail ? `${prefix}: ${detail}` : `${prefix} (empty response body)`), res.status);
}

/**
 * Set the HTTP status on an error.
 * @param {Error} error Error to mark.
 * @param {number} status HTTP status of the response.
 * @returns {Error} The same error.
 */
function withStatus(error, status) {
  error.status = status;
  return error;
}

/**
 * Standard JSON:API request against a site.
 *
 * For OAuth2 sites, a 401 triggers a single retry: the cached token is cleared,
 * re-acquired, and the request is replayed once before the error surfaces.
 * @param {object} site Resolved site config (provides baseUrl + auth).
 * @param {string} path Path appended to site.baseUrl (e.g. "/jsonapi/node/article").
 * @param {object} [options] fetch options (method, body, extra headers).
 * @returns {Promise<object|null>} Parsed JSON body, or null for a 204 No Content.
 * @throws {Error} on any non-2xx response. The message is
 *   `Drupal <status> on <method> <path>: <detail>`, where the detail is the
 *   cleaned, bounded `errors[].detail` text (see `describeErrorBody`). The raw
 *   body and any HTML page are never included.
 */
export async function drupalFetch(site, path, options = {}) {
  if (isMutatingMethod(options.method)) {
    await assertLiveTokenForGovernedWrite({ surface: getRequestSurface() });
  }
  const url = `${site.baseUrl}${path}`;
  const collection = isCollectionJsonApiPath(path);
  let paid = false;

  async function attempt(isRetry = false) {
    consumeBudgetIfEnforced("request", 1, { retry: isRetry || paid });
    if (collection) consumeBudgetIfEnforced("page", 1, { retry: isRetry || paid });
    paid = true;
    return timedDrupalFetch(url, {
      ...options,
      headers: {
        "Content-Type": JSON_API_CONTENT_TYPE,
        Accept: JSON_API_CONTENT_TYPE,
        ...clientHeaders(),
        ...(options.headers || {}),
        ...northboundHeaders(),
        ...(await authHeadersAsync(site, { write: isMutatingMethod(options.method) })),
      },
    });
  }

  let res = await attempt(false);

  // OAuth sites: a 401 may mean the token expired server-side. Refresh once.
  if (res.status === 401 && site.oauth) {
    clearToken(site);
    res = await attempt(true);
  }

  if (!res.ok) {
    throw await failedResponseError(
      res,
      `Drupal ${res.status} on ${options.method || "GET"} ${path}`,
      { maxChars: ERROR_DOCUMENT_MAX_CHARS },
    );
  }

  if (res.status === 204) return null; // No Content (e.g. DELETE success)
  const { json, text } = await readOkBody(res);
  accountNorthboundBody(json, text);
  return json;
}

/**
 * GraphQL request — posts a JSON body to the site's GraphQL endpoint.
 * @param {object} site Resolved site config (provides baseUrl + auth).
 * @param {object} body GraphQL request body, e.g. { query, variables }.
 * @returns {Promise<object>} Parsed GraphQL JSON response. `data` is returned
 *   as received. GraphQL reports a failed query as HTTP 200 with an `errors`
 *   array; that array is replaced by its cleaned, bounded form (see
 *   `cleanGraphqlErrors`): `message`, `path`, `locations` and the machine
 *   values of `extensions` only (#356).
 * @throws {Error} on any non-2xx response (clears the OAuth token cache on 401).
 *   The message is `GraphQL request failed <status>: <detail>`, where the detail
 *   is the cleaned, bounded `errors[].message` text (see `describeErrorBody`).
 *   The raw body and any HTML page are never included.
 */
export async function drupalGraphqlFetch(site, body) {
  if (typeof body?.query === "string" && graphqlHasMutation(body.query)) {
    await assertLiveTokenForGovernedWrite({ surface: getRequestSurface() });
  }
  const endpoint = site.graphqlEndpoint || "/graphql";
  const url = `${site.baseUrl}${endpoint}`;

  consumeBudgetIfEnforced("request");
  const res = await timedDrupalFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...clientHeaders(),
      ...northboundHeaders(),
      ...(await authHeadersAsync(site, { surface: "graphql" })),
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    // OAuth sites: a 401 likely means the token expired server-side. Clear the
    // cached token so the next request re-acquires, then surface the error.
    if (res.status === 401 && site.oauth) clearToken(site);
    throw await failedResponseError(
      res,
      `GraphQL request failed ${res.status}`,
      { maxChars: ERROR_DOCUMENT_MAX_CHARS },
    );
  }

  const { json, text } = await readOkBody(res);
  accountNorthboundBody(json, text);
  if (json && typeof json === "object" && !Array.isArray(json) && "errors" in json) {
    json.errors = cleanGraphqlErrors(json.errors);
    // An empty list is not an error; consumers test `json.errors` for truth.
    if (!json.errors.length) delete json.errors;
  }
  return json;
}

/**
 * File upload via Drupal's JSON:API file upload endpoint.
 *
 * Endpoint pattern:
 *   POST /jsonapi/{entity_type}/{bundle}/{field_name}
 *
 * With headers:
 *   Content-Type: application/octet-stream
 *   Content-Disposition: file; filename="foo.jpg"
 *
 * Returns a File entity (not a Media entity — call createMedia next).
 * @param {object} site Resolved site config (provides baseUrl + auth).
 * @param {string} entityType Target entity type (e.g. "media").
 * @param {string} bundle Target bundle (e.g. "image").
 * @param {string} fieldName File field on the bundle (e.g. "field_media_image").
 * @param {string} filePath Local path to the file to upload.
 * @returns {Promise<object>} Parsed JSON:API File entity response.
 * @throws {Error} on any non-2xx response. The message keeps the HTTP status and a
 *   cleaned, bounded detail from the body (see `describeErrorBody`); the raw body
 *   and any HTML page are never included.
 */
export async function drupalUploadFile(site, entityType, bundle, fieldName, filePath) {
  // #137: machine-name segments + path allowlist before any FS or network I/O.
  validateMachineName(entityType, "entityType");
  validateMachineName(bundle, "bundle");
  validateMachineName(fieldName, "fieldName");
  const safePath = assertUploadPathAllowed(filePath);
  const filename = sanitizeUploadFilename(basename(safePath));
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- path allowlisted via assertUploadPathAllowed
  const stat = statSync(safePath);
  const url = `${site.baseUrl}/jsonapi/${encodeURIComponent(entityType)}/${encodeURIComponent(bundle)}/${encodeURIComponent(fieldName)}`;

  consumeBudgetIfEnforced("request");
  await assertLiveTokenForGovernedWrite({ surface: getRequestSurface() });
  const res = await timedDrupalFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `file; filename="${filename}"`,
      "Content-Length": String(stat.size),
      Accept: JSON_API_CONTENT_TYPE,
      ...clientHeaders(),
      ...northboundHeaders(),
      ...(await authHeadersAsync(site, { write: true })),
    },
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- path allowlisted via assertUploadPathAllowed
    body: createReadStream(safePath),
    // Native fetch requires duplex for a Node stream body.
    duplex: "half",
  });

  if (!res.ok) {
    throw await failedResponseError(res, `File upload failed ${res.status}`);
  }

  const { json, text } = await readOkBody(res);
  accountNorthboundBody(json, text);
  return json;
}
