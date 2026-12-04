---
section: Security
---
Grant tables accept typed `sub:<value>` and `client:<value>` keys so a user row and a client row cannot collide (DEV-1535). Bare keys still work and log one startup warning per table. A table that mixes a typed key with a bare key of the same value refuses to start.
