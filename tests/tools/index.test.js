import { describe, expect, it } from "vitest";

import { allDefinitions } from "../../src/tools/index.js";
import { toolAnnotations } from "../../src/lib/operations.js";

function byName(name) {
  return allDefinitions.find((def) => def.name === name);
}

describe("built-in MCP catalog hints", () => {
  it("stamps annotations on every built-in tool definition", () => {
    expect(allDefinitions.length).toBeGreaterThan(0);
    for (const def of allDefinitions) {
      expect(def.annotations, def.name).toEqual(toolAnnotations(def.name));
      expect(def.annotations.idempotentHint).toBe(false);
      expect(def.annotations.openWorldHint).toBe(true);
    }
  });

  it("marks reads read-only and writes, deletes, and GraphQL destructive", () => {
    expect(byName("drupal_list_sites").annotations.readOnlyHint).toBe(true);
    expect(byName("drupal_list_sites").annotations.destructiveHint).toBe(false);

    expect(byName("drupal_delete_node").annotations.destructiveHint).toBe(true);
    expect(byName("drupal_delete_node").annotations.readOnlyHint).toBe(false);

    // Prefix inference labels these as reads; isWriteLikeTool corrects the stamp.
    expect(byName("drupal_entity_create").annotations.destructiveHint).toBe(true);
    expect(byName("drupal_entity_update").annotations.destructiveHint).toBe(true);
    expect(byName("drupal_entity_delete").annotations.destructiveHint).toBe(true);
    expect(byName("drupal_entity_delete").annotations.readOnlyHint).toBe(false);

    expect(byName("drupal_graphql").annotations.destructiveHint).toBe(true);
    expect(byName("drupal_graphql").annotations.readOnlyHint).toBe(false);
  });
});
