---
section: Changed
---
Governed draft preflight confirmation is one `assertMcpDraftPreflight` helper, and `writeDraft`'s default `/mcp-draft` PATCH now goes through `mcpDraftPatch`. Paragraph PATCH and translation POST stay on the internal Sentinel client. Refusal wording is unchanged.
