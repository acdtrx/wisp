/**
 * Minimal MCP server — streamable HTTP transport in stateless single-JSON-
 * response mode (the spec allows a plain application/json response per POST;
 * no SSE stream, no session ids, no server-initiated messages). Tools-only:
 * initialize / ping / tools/list / tools/call, notifications accepted with 202.
 * Hand-rolled on purpose (no SDK dependency) — same precedent as the in-house
 * JWT and OIDC implementations.
 *
 * Auth happens BEFORE this layer: the global auth hook admits only bearer API
 * tokens to /mcp and passes the token scope in. Per-tool scope is enforced
 * here (tools/list hides what the token can't call; tools/call double-checks).
 */
import { scopeCovers } from '../apiTokenScopes.js';
import { createAppError, errorBody, schemaValidationError } from '../appErrors.js';
import { compileJsonValidator } from '../schemaValidation.js';
import { getCurrentVersion } from '../wispUpdate.js';
import { allTools } from './tools/index.js';

const PROTOCOL_VERSION = '2025-06-18';

const SERVER_INSTRUCTIONS =
  'Wisp manages virtual machines (KVM/QEMU via libvirt) and OCI containers (containerd) on this single ' +
  'Linux host. Containers sit directly on the host bridge with their own DHCP LAN IPs — there is no NAT ' +
  'or port mapping. A runner is an image run on demand, to its end, any number of times: start_run ' +
  'starts a run, which gets its own LAN IP while it is on, and get_run tells how it ended. Start with ' +
  'get_deployment_overview to map what runs here, then get_container / get_vm / get_runner for detail. ' +
  'App containers (Caddy reverse proxy, zot registry, …) expose their configuration as ' +
  'metadata.appConfig on get_container — read a Caddy container\'s appConfig.hosts to see which ' +
  'subdomains are exposed and where they route. Secret values are always masked.';

/**
 * The instructions' last line: the `wisp` CLI, what it does beyond these
 * tools, and how to install it from this Wisp (docs/specs/MCP.md). `base` is
 * the address the install lines name, or null when the request names none.
 */
function cliInstructions(base) {
  const at = base ?? "<this Wisp's address>";
  return ' To work from a shell, use the wisp CLI: it does what these tools do, and beyond them changes a ' +
    'container\'s settings and env, adds its mounts, uploads files and folders into them, and pushes image ' +
    'archives (docker save) to run with no registry. Install it from this Wisp, of its version: ' +
    `\`curl -fsSL ${at}/api/cli/install.sh | sh\` (macOS, Linux) or \`irm ${at}/api/cli/install.ps1 | iex\` (Windows); ` +
    `then sign in with \`wisp login ${at}\` and an API token, and run \`wisp help\`. ` +
    'Host → App Config → API tokens shows the same lines.';
}

// JSON-RPC 2.0 error codes. Parse errors (-32700) never reach this layer —
// Fastify rejects malformed JSON bodies at the content-type parser.
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

/* A call's arguments are checked against the tool's own inputSchema, as a
   route's body is against its schema: unknown keys and wrong types are refused
   before the handler runs. Compiled once, at load. */
const argumentValidators = new Map(allTools.map((tool) => [tool.name, compileJsonValidator(tool.inputSchema)]));

function toolsForScope(scope) {
  return allTools.filter((t) => scopeCovers(scope, t.scope));
}

function toolResult(id, data) {
  return rpcResult(id, {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  });
}

/** A tool failure: the one error body (`{ error, detail }`), as JSON text and structured. */
export function toolError(id, err) {
  const body = errorBody(err);
  return rpcResult(id, {
    content: [{ type: 'text', text: JSON.stringify(body, null, 2) }],
    structuredContent: body,
    isError: true,
  });
}

/**
 * Handle one MCP message. Returns { status, body } for the HTTP layer;
 * body === null means "no content" (notifications get 202 Accepted).
 * `cliBaseUrl` answers the address the instructions' CLI install lines name.
 */
export async function handleMcpMessage(message, { scope, log, cliBaseUrl = async () => null }) {
  if (Array.isArray(message)) {
    return { status: 200, body: rpcError(null, INVALID_REQUEST, 'JSON-RPC batching is not supported') };
  }
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return { status: 200, body: rpcError(message?.id, INVALID_REQUEST, 'Not a JSON-RPC 2.0 message') };
  }

  const { id, method, params } = message;

  // No id → notification (notifications/initialized, notifications/cancelled, …).
  // Stateless server: acknowledge and move on.
  if (id === undefined || id === null) {
    return { status: 202, body: null };
  }

  switch (method) {
    case 'initialize':
      return {
        status: 200,
        body: rpcResult(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'wisp', title: 'Wisp', version: getCurrentVersion() },
          instructions: SERVER_INSTRUCTIONS + cliInstructions(await cliBaseUrl()),
        }),
      };

    case 'ping':
      return { status: 200, body: rpcResult(id, {}) };

    case 'tools/list':
      return {
        status: 200,
        body: rpcResult(id, {
          tools: toolsForScope(scope).map(({ name, title, description, inputSchema }) => ({
            name, title, description, inputSchema,
          })),
        }),
      };

    case 'tools/call': {
      const name = params?.name;
      const tool = allTools.find((t) => t.name === name);
      if (!tool) {
        return { status: 200, body: rpcError(id, INVALID_PARAMS, `Unknown tool: ${String(name)}`) };
      }
      if (!scopeCovers(scope, tool.scope)) {
        return { status: 200, body: toolError(id, createAppError('SCOPE_INSUFFICIENT', `Tool "${tool.name}" needs an API token whose scope is ${tool.scope} or above; this one is ${scope}-scoped`)) };
      }
      const args = params?.arguments ?? {};
      const invalid = argumentValidators.get(tool.name)(args);
      if (invalid) {
        return { status: 200, body: toolError(id, schemaValidationError('arguments', invalid)) };
      }
      try {
        const data = await tool.handler(args, { log });
        return { status: 200, body: toolResult(id, data) };
      } catch (err) {
        log?.warn({ err: err?.message, code: err?.code, raw: err?.raw, tool: tool.name }, 'MCP tool failed');
        return { status: 200, body: toolError(id, err) };
      }
    }

    default:
      return { status: 200, body: rpcError(id, METHOD_NOT_FOUND, `Method not found: ${method}`) };
  }
}
