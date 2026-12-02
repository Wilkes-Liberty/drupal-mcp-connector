---
section: Added
---
`auth.grants` and `auth.tenantGrants` accept the inbound `sub` as a key, looked up before the client id, as `auth.actors` and `auth.policies` already do (#555). One relay edge can now serve many people who sign in through the same MCP client: each person reaches only the agent bound to their own `sub`. Usage attribution, `/usage` and `/assessor` resolve the tenant the same way, so each person reads only their own partition. Without a `sub` row, the client id row applies as before. Tenant offboarding stays keyed by client id.
