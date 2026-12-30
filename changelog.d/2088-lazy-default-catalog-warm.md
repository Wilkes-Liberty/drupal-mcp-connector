---
section: Fixed
---

Process start and MCP initialize warm only the default site catalog, so a short-lived connector no longer mints an OAuth token for every configured site. Other sites warm when tool discovery or a tool call needs them.
