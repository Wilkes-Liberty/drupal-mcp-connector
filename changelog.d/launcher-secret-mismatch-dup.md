---
section: Changed
---
`bin/drupal-mcp-launch.sh` no longer reprints the secret-table / config.json mismatch. `loadLocalSecrets` / `secretTableMismatchMessage` remain the single diagnostic, so a launch via the script no longer prints both `drupal-mcp-launch:` and `[drupal-mcp-connector] WARNING:`. The script still sets `NODE_EXTRA_CA_CERTS` when mkcert is present, cds to the connector root, and execs `node src/index.js`.
