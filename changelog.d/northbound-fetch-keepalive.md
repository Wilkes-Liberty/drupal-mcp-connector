---
section: Changed
---
JSON:API, GraphQL, upload, and Sentinel context fetches now reuse the shared keep-alive HTTP(S) agent so multi-site listing does not open a TLS session per hop. Context fetch still uses an 8s budget and remaps a principal kill to the generic deny.
