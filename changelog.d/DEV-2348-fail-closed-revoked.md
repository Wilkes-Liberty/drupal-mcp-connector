---
section: Security
---
Site-grant rows whose `revoked` value is not a boolean are refused at config load and relay-edge startup instead of being dropped. A mistyped revoke (`"true"`, `1`) can no longer keep group or role site access. `{ revoked: false }` remains not a revocation. Malformed `deny` lists and unknown row keys are also refused before freeze on the relay edge.
