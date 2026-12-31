/**
 * ESLint flat config with security plugin.
 * Run: npm run lint
 *
 * languageOptions and n/no-unsupported-features/* track engines.node
 * (>=22.20.0). Tests are included. Security-plugin carve-outs in tests:
 * spawn/exec (detect-child-process) and fixture-path I/O
 * (detect-non-literal-fs-filename).
 */

import securityPlugin from "eslint-plugin-security";
import nodePlugin      from "eslint-plugin-n";
import globals         from "globals";

export default [
  // Apply to all JS source files and the test tree
  {
    files: ["src/**/*.js", "bin/**/*.js", "scripts/**/*.js", "tests/**/*.js"],
    languageOptions: {
      ecmaVersion:  2025,
      sourceType:   "module",
      globals: {
        ...globals.node,
        ...globals.es2025,
      },
    },
    plugins: {
      security: securityPlugin,
      n:        nodePlugin,
    },
    rules: {
      // --- Security (eslint-plugin-security) --------------------------------
      "security/detect-eval-with-expression":         "error",
      "security/detect-non-literal-fs-filename":      "error",
      "security/detect-non-literal-regexp":           "warn",
      "security/detect-object-injection":             "warn",
      "security/detect-possible-timing-attacks":      "error",
      "security/detect-pseudoRandomBytes":            "error",
      "security/detect-unsafe-regex":                 "error",
      "security/detect-buffer-noassert":              "error",
      "security/detect-child-process":                "error",  // flag exec/spawn
      "security/detect-disable-mustache-escape":      "error",
      "security/detect-new-buffer":                   "error",
      "security/detect-no-csrf-before-method-override": "error",

      // --- Node (eslint-plugin-n) --------------------------------------------
      // n/no-unsupported-features/* reads engines.node (>=22.20.0).
      "n/no-process-exit":           "off",   // we use process.exit intentionally
      "n/no-unsupported-features/es-syntax": "error",
      "n/no-unsupported-features/node-builtins": ["error", {
        // Stable on 22.17+ and 24+; the plugin still treats 23.x (inside
        // >=22.20.0) as experimental. The wizard import is node:readline/promises.
        ignores: ["readline/promises"],
      }],
      "n/prefer-node-protocol":      "error",

      // --- General best practices -------------------------------------------
      "no-eval":                     "error",
      "no-implied-eval":             "error",
      "no-new-func":                 "error",
      "no-proto":                    "error",
      "no-script-url":               "error",
      "no-var":                      "error",
      "prefer-const":                "error",
      "eqeqeq":                      ["error", "always"],
      "no-console":                  ["warn", { allow: ["error", "warn"] }],
      "no-unused-vars":              ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "prefer-promise-reject-errors": "error",

      // --- Code style -------------------------------------------------------
      "semi":                        ["error", "always"],
      "quotes":                      ["error", "double"],
      "indent":                      ["error", 2, { SwitchCase: 1 }],
      "no-trailing-spaces":          "error",
      "eol-last":                    "error",
    },
  },

  // Test helpers spawn the connector, doctor, wizard, and eval runners.
  // Fixture I/O uses tmpdir and workspace paths, not untrusted filenames.
  {
    files: ["tests/**/*.js"],
    rules: {
      "security/detect-child-process": "off",
      "security/detect-non-literal-fs-filename": "off",
    },
  },

  // Ignore test fixtures and generated files
  {
    ignores: ["node_modules/**", "coverage/**", "dist/**"],
  },
];
