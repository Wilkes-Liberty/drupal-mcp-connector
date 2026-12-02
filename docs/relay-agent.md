# Running the relay agent in any environment

`drupal-mcp-agent` connects one Drupal site to a relay edge (`drupal-mcp-edge`).
It dials out to the edge and never listens. It needs:

- outbound TLS to the edge's agent channel (`MCP_EDGE_HOST`, `MCP_EDGE_AGENT_PORT`);
- HTTPS to the Drupal site it serves, with that site's OAuth consumer;
- a channel credential issued by the edge operator (`MCP_CHANNEL_TOKEN` or
  `MCP_CHANNEL_TOKEN_FILE`).

It works the same way for local DDEV or Lando, a shared hosted dev site,
Pantheon or Acquia, or AWS. Only where the process runs changes.

## Configuration

Use a config file (`MCP_CONFIG_FILE=/path/to/config.json`) or, for one site,
environment variables:

| Variable | Meaning |
|----------|---------|
| `DRUPAL_BASE_URL` | Site URL. HTTPS unless it is localhost. |
| `DRUPAL_SITE_NAME` | Site name the edge routes to. Each agent behind one edge needs its own, for example `dev-alice`. Default `default`. |
| `DRUPAL_OAUTH_CLIENT_ID` | OAuth consumer (client credentials) on the site. |
| `DRUPAL_OAUTH_CLIENT_SECRET` | Its secret. Read at token time, never written to config. |
| `DRUPAL_OAUTH_SCOPES` | Space- or comma-separated scopes. Default `mcp_read`. |
| `DRUPAL_OAUTH_TOKEN_URL` | Token path. Default `/oauth/token`. |

When `MCP_CONFIG_FILE` is set and cannot be read, the agent exits. It does not
fall back to the environment.

Keep the channel credential and the OAuth secret out of the project repository.
Use the environment's secret store, or a local file that git ignores.

## Where to run it

**Local development (DDEV, Lando, any local stack).** Run it on the same
machine, pointed at the local site URL:

```sh
export MCP_EDGE_HOST=relay.example.org MCP_EDGE_AGENT_PORT=443
export MCP_CHANNEL_TOKEN_FILE="$HOME/.config/drupal-mcp/channel-token"
export DRUPAL_SITE_NAME=dev-alice DRUPAL_BASE_URL=https://mysite.ddev.site
export DRUPAL_OAUTH_CLIENT_ID=dev-agent DRUPAL_OAUTH_SCOPES="mcp_read mcp_write mcp_config"
export DRUPAL_OAUTH_CLIENT_SECRET=...   # from your secret store
NODE_EXTRA_CA_CERTS="$(mkcert -CAROOT)/rootCA.pem" npx -y -p drupal-mcp-connector drupal-mcp-agent
```

`NODE_EXTRA_CA_CERTS` trusts the local mkcert root that DDEV and Lando use for
HTTPS. Running the agent as a container service inside the DDEV or Lando
network is possible, but not documented yet.

**Hosted platforms (Pantheon, Acquia, shared hosted dev).** These platforms do
not run a long-lived side process. Run the agent next to them instead, on a
small container host, a CI runner or a workstation, pointed at the
environment's public URL:

```sh
docker run --rm \
  -e MCP_EDGE_HOST -e MCP_EDGE_AGENT_PORT -e MCP_CHANNEL_TOKEN \
  -e DRUPAL_SITE_NAME -e DRUPAL_BASE_URL \
  -e DRUPAL_OAUTH_CLIENT_ID -e DRUPAL_OAUTH_CLIENT_SECRET -e DRUPAL_OAUTH_SCOPES \
  ghcr.io/wilkes-liberty/drupal-mcp-connector:latest \
  node bin/drupal-mcp-agent.js
```

Pin the image by the digest on its GitHub Release for anything long-lived.

**AWS or any container platform.** Run the same image as a task or service with
those variables from the platform's secret store. Give it outbound access to the
edge and the site only. It needs no inbound rule.

## Behaviour

- When the channel drops, the agent exits non-zero. Run it under a supervisor
  (systemd, launchd, a container restart policy) that restarts it.
- When the agent is stopped, the edge answers `no_agent` for its site. Nothing
  else is affected.
- The edge decides who may reach this agent. See `auth.grants` and
  `auth.tenantGrants` in [deployment](deployment.md#relay-edge-and-tenant-agent-outbound-path).
