---
section: Changed
---
`invokeReadTool` (used by `resources/read`) prefers `structuredContent` over parsing `content[0].text`. Built-in handlers return the payload; `callTool` wraps once. The Adding a Tool example matches that contract.
