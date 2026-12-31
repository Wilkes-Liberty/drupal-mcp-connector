#!/bin/sh
# Launch the Drupal MCP connector for an MCP client.
#
# - cd's into the connector root so config/config.json resolves (the connector
#   reads it relative to the process working directory).
# - Trusts a local mkcert root via NODE_EXTRA_CA_CERTS when present.
# Secret load, mismatch warning, and fail-closed start live in
# src/lib/load-secrets.js (called from src/index.js) so a client that
# spawns `node src/index.js` still applies config/secrets.map and refuses
# to start if every named secret is unset.
set -eu

DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$DIR"

# Trust a locally-generated development root CA (e.g. mkcert) so Node accepts a
# local site's HTTPS certificate. Only set when mkcert and its root exist;
# harmless otherwise. If you also need a private/corporate CA for an internal
# host, concatenate both PEMs into one file and point NODE_EXTRA_CA_CERTS at it.
if command -v mkcert >/dev/null 2>&1; then
  _mkcert_root="$(mkcert -CAROOT 2>/dev/null)/rootCA.pem"
  if [ -f "$_mkcert_root" ]; then
    export NODE_EXTRA_CA_CERTS="$_mkcert_root"
  fi
fi

exec node src/index.js
