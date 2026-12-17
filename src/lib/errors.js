/**
 * MCP CallTool envelopes: toolResult / toolError / toolResultData.
 *
 * Handlers return a payload. callTool wraps once with toolResult (JSON text
 * plus structuredContent). toolResultData unwraps that envelope, preferring
 * structuredContent so resources/read does not depend on content[0].text.
 */

/**
 * Wrap a thrown error into the MCP CallTool error response shape.
 * @param {Error|*} err The caught error (or any thrown value).
 * @returns {{content: Array<{type: string, text: string}>, isError: true}}
 */
export function toolError(err) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    content: [{ type: "text", text: `Error: ${message}` }],
    isError: true,
  };
}

/**
 * Wrap a successful result into the MCP CallTool response shape (JSON-stringified).
 * `structuredContent` is the same payload so clients that understand it skip
 * parse; `content[].text` stays for older clients. Errors stay text-only with
 * `isError` (see {@link toolError} and the envelopes in dispatch.js).
 *
 * @param {*} data Serializable result payload.
 * @returns {{content: Array<{type: string, text: string}>, structuredContent: *}}
 */
export function toolResult(data) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

/**
 * Join text parts from an MCP tool result's `content` array.
 * @param {object} result MCP tools/call result.
 * @returns {string} Joined text content (empty string if none).
 */
function joinTextContent(result) {
  if (!Array.isArray(result?.content)) return "";
  return result.content
    .filter((c) => c?.type === "text" && typeof c.text === "string")
    .map((c) => c.text)
    .join("\n");
}

/**
 * Unwrap a CallTool result to the payload. Prefers `structuredContent` (what
 * {@link toolResult} stamps) so callers such as `resources/read` do not depend
 * on `content[0].text`. Otherwise parses joined text as JSON, and returns the
 * raw text when it isn't JSON.
 *
 * @param {object} result MCP tools/call result.
 * @returns {*} Parsed structured data, raw text, or null when empty.
 */
export function toolResultData(result) {
  if (!result) return null;
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = joinTextContent(result);
  if (!text) return null;
  try { return JSON.parse(text); }
  catch { return text; }
}
