---
section: Changed
---
Outbound HTTP no longer strips leftover node-fetch `agent`/`size` options. Native `fetch` uses the undici keep-alive dispatcher; server-tool response bodies stay capped in `readBoundedText`.
