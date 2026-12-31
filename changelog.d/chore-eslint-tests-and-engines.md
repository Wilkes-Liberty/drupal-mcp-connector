---
section: Changed
---
ESLint now lints `tests/**/*.js`, uses Node 22.20 language options, and flags Node APIs outside `engines.node`. Test helpers may spawn processes; tests import Node builtins with the `node:` protocol.
