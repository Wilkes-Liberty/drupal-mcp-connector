---
section: Changed
---

The `source-governed` preset sends `drupal_config_set` on for MCP Sentinel to decide. 5.13.0 refused it in the connector. The `mcp_config` scope is still required, `core.extension` stays refused, and Drush tools do not change. Set `"allowConfigWrite": false` to keep config writes off for a site (#619).
