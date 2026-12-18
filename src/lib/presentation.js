/**
 * Product name and Drupal drop shown when a client adds the connector by URL.
 *
 * The drop geometry is Drupal core's 2024 logo (`core/misc/logo/drupal-logo.svg`).
 * The fill is Drupal blue (#009CDE). Drupal and the drop are trademarks of
 * Dries Buytaert; the mark identifies a connector for Drupal.
 *
 * `MCP_RESOURCE_NAME` is the name on the consent-adjacent card and the MCP
 * handshake. Unset, the product title stays "Drupal MCP Connector" (stdio).
 * Hosted processes set Drupal, Drupal staging, or Drupal dev. The value is a
 * product name: letters, numbers, spaces, and . ' - only.
 */

import { readFileSync } from "node:fs";

// eslint-disable-next-line security/detect-non-literal-fs-filename -- package asset, not a caller path
const DROP_SVG = readFileSync(new URL("../brand/drupal-logo.svg", import.meta.url), "utf8");

/** Product title when MCP_RESOURCE_NAME is unset. */
export const DEFAULT_RESOURCE_NAME = "Drupal MCP Connector";

/** Unauthenticated SVG. Clients that follow an icon URL fetch this. */
export const BRAND_ICON_PATH = "/icon.svg";

/** Same drop. Many URL-add UIs probe this path before sign-in. */
export const BRAND_FAVICON_PATH = "/favicon.ico";

const DISPLAY_NAME = /^(?=.{1,64}$)[A-Za-z0-9][A-Za-z0-9 .'-]*$/;

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function resourceDisplayName(env = process.env) {
  const raw = env.MCP_RESOURCE_NAME;
  if (raw === undefined || raw === "") return DEFAULT_RESOURCE_NAME;
  const name = String(raw).trim();
  if (!DISPLAY_NAME.test(name)) {
    throw new Error(
      "MCP_RESOURCE_NAME must be 1–64 letters, numbers, spaces, or . ' -",
    );
  }
  return name;
}

/**
 * Official drop bytes. Static; no caller data.
 * @returns {string}
 */
export function drupalDropSvg() {
  return DROP_SVG;
}

/**
 * MCP `Implementation.icons` entry. A data URI so the handshake shows the
 * drop without a second request that might be unauthenticated-only.
 * @returns {{src: string, mimeType: string, sizes: string[]}}
 */
export function brandIcon() {
  return {
    src: `data:image/svg+xml,${encodeURIComponent(DROP_SVG)}`,
    mimeType: "image/svg+xml",
    sizes: ["any"],
  };
}
