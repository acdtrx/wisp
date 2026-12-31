# MCP endpoint

Wisp serves the Model Context Protocol at **`POST /mcp`**, so that a coding agent can
inspect the deployment (what runs, at which addresses and names, how apps are configured,
what the host looks like) and deploy to it with no API docs in context. The tools, their
descriptions and their inputs are in `lib/mcp/tools/`, which `tools/list` serves; this
file holds what they share.

## Transport

- Streamable HTTP, stateless, one JSON answer per message: no SSE stream, no session, no
  message from the server. There is nothing to resume, and a client does not notice a
  restart. A `GET` or a `DELETE` is refused.
- The methods are `initialize`, `ping`, `tools/list` and `tools/call`; a notification is
  accepted and ignored.
- `initialize` answers with instructions that describe the host's model, and how to
  install the `wisp` CLI from this Wisp for what the tools do not do ([CLI.md](CLI.md)).
- A tool's result is `structuredContent`, with the same JSON as text. A tool's failure is
  `isError: true` with the [error body](ERROR-HANDLING.md) in both places; a JSON-RPC
  error is only for a message that is not one JSON-RPC 2.0 request (a batch included), an
  unknown method and an unknown tool.
- **Arguments are checked against the tool's own `inputSchema`** by the validator the REST
  routes use: an unknown key is refused, nothing is coerced, and a default fills what was
  left out. A handler keeps only the checks a schema cannot say.

## Authentication

- `/mcp` takes **API tokens only** ([AUTH.md](AUTH.md)). Cookies are ignored, which leaves
  nothing for a cross-site request to use. A 401 carries `WWW-Authenticate: Bearer
  realm="wisp"`.
- **The scope is checked per tool**, not on the route: MCP is JSON-RPC over `POST`, so the
  HTTP method says nothing about a change. Each tool declares the scope it needs, `read`
  or `agent`; `tools/list` leaves out what the token may not call, and `tools/call`
  refuses it with `SCOPE_INSUFFICIENT`.
- **A `read` token can never recover a secret, on either surface it reaches.** Tool output
  is masked. On the REST API a route is `read` only when its response carries no secret:
  one that could, such as a mount file's content or a run's output, is `agent` or above.

## Tools

- **A tool calls what the REST route calls**: the same facades and operations, with their
  masking, locks and follow-ups. A busy workload is refused at once, with the same code.
- **A tool that starts a job** answers its checks at once, then returns the job's ack;
  `get_job` reads any job until it is done. The other commands answer with their result,
  because an agent has no stream to follow.
- `get_deployment_overview` is where to start; `get_container`, `get_vm` and `get_runner`
  give one workload in full.
- **No app-specific tools.** Several instances of an app can exist, so every tool takes a
  container's name and none assumes there is one. An app's configuration is read as the
  masked `appConfig` of `get_container` (a Caddy's `hosts` is the map of what is exposed).
- **`update_app_config` writes only the fields the app marks agent-writable**
  (`agentWritableAppConfigFields`, [CUSTOM-APPS.md](CUSTOM-APPS.md)), so an agent can
  extend an app's config without being able to break it: today Caddy's `hosts`. Each field
  given replaces the stored one whole; a list is read, changed and sent back. A running
  app takes the change live when it can; the answer's `requiresRestart: true` says that
  the change is saved and `restart_container` applies it.
- **The tools do less than the REST API on purpose**: what an agent could break by
  accident stays in the UI. There is no delete, no console, no mount, device or root, no
  env edit on an existing container, no change to a VM but its start, stop, force stop and
  restart, no change to the host, its settings or its tokens. A mount's content is not
  read or written. A secret goes in through `deploy_container`'s `secretEnv` alone, and
  never comes out.
- A tool call carries no file, so a run started here has its folders empty.

## Client registration

```bash
claude mcp add --scope user --transport http wisp \
  https://<wisp-host>/mcp \
  --header "Authorization: Bearer wisp_agent_…"
```

Any streamable-HTTP client works the same way, with the address and the `Authorization`
header. The token comes from **Host → App Config → API tokens**: `read` to inspect,
`agent` to also use the tools that change something. TLS comes from the reverse proxy in
front of Wisp; on the LAN `http://<host>:8080/mcp` works too.
