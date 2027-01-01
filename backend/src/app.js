/**
 * The app: every hook, plugin and route registered (docs/ARCHITECTURE.md, Run
 * shape). `index.js` builds it once the stored state is migrated and checked;
 * the route report and the unit tests build it too.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, existsSync } from 'node:fs';

import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';

import { createAuthHook, createRouteAccessRegistry, refuseAgentKeys } from './lib/auth.js';
import { createCliVersionHook } from './lib/cliVersionCheck.js';
import { createAppError, handleRequestError } from './lib/appErrors.js';
import { getConfigSync } from './lib/config.js';
import { compileRouteValidator } from './lib/schemaValidation.js';
import { completeRouteSchema } from './routes/schemas.js';
import authRoutes from './routes/auth.js';
import cliRoutes from './routes/cli.js';
import hostRoutes from './routes/host.js';
import eventsRoutes from './routes/events.js';
import libraryRoutes from './routes/library.js';
import vmsRoutes from './routes/vms.js';
import cloudInitRoutes from './routes/cloudinit.js';
import consoleRoutes from './routes/console.js';
import containerConsoleRoutes from './routes/containerConsole.js';
import settingsRoutes from './routes/settings.js';
import mountsRoutes from './routes/mounts.js';
import sshKeysRoutes from './routes/sshKeys.js';
import certificateRoutes from './routes/certificate.js';
import sectionsRoutes from './routes/sections.js';
import homepageRoutes from './routes/homepage.js';
import backupsRoutes from './routes/backups.js';
import containerRoutes from './routes/containers.js';
import runnerRoutes from './routes/runners.js';
import jobsRoutes from './routes/jobs.js';
import updatesRoutes from './routes/updates.js';
import mcpRoutes from './routes/mcp.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..', '..');

const isDev = process.env.NODE_ENV === 'development';

const distPath = resolve(projectRoot, 'frontend/dist');
const indexHtmlPath = resolve(distPath, 'index.html');

// The security headers of every response in prod (buildApp). `style-src
// 'unsafe-inline'`: xterm.js and noVNC inject inline style attributes. `img-src
// data:`: favicons and icons. No HSTS: Wisp often runs on plain HTTP on a LAN,
// and the proxy that terminates TLS sets it.
// The hash is the theme script's in frontend/index.html, inline because it has
// to run before first paint. Refresh it when that script changes: a stale hash
// blocks the script, and dark devices flash light on load. The page served is the
// built one: the hash holds because the build copies the script through unchanged.
//   node -e "const m=require('fs').readFileSync('frontend/index.html','utf8').match(/<script>([\s\S]*?)<\/script>/);console.log('sha256-'+require('crypto').createHash('sha256').update(m[1]).digest('base64'))"
const THEME_INIT_SCRIPT_HASH = "'sha256-j2zDGxDR0XLnp4WwmvJ+mV1TOkaJklFtKEh668AC76A='";

const CSP =
  "default-src 'self'; " +
  `script-src 'self' ${THEME_INIT_SCRIPT_HASH}; ` +
  "style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; " +
  "font-src 'self' data:; " +
  "connect-src 'self'; " +
  "frame-ancestors 'none'; " +
  "base-uri 'self'; " +
  "form-action 'self'";

/**
 * The path the 404 / SPA-shell handler and the cache policy key on; neither is
 * an auth decision (lib/auth.js). The router decodes before it matches, so the
 * raw URL can disagree with the route that runs (`/%61pi/vms`): a matched
 * request is its route's pattern, and any other its decoded path without the
 * query, so `/%61pi/nope` is the `/api` miss it reads as, not a client-side route.
 */
function routePath(request) {
  const matched = request.routeOptions?.url;
  if (matched) return matched;
  const raw = request.url.split('?')[0];
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw; // a malformed escape is logged as the client sent it
  }
}

/**
 * Cache policy for the SPA shell and its assets (docs/specs/UPDATES.md, Service
 * worker interaction). Not `@fastify/static`'s `setHeaders`: the plugin's own
 * `reply.headers()` call overwrites what that hook writes, and it never runs for
 * the deep-link shell setNotFoundHandler serves. A miss under /assets/ (a chunk a
 * page from before an update still asks for) must not be cached, or the URL would
 * stay broken for a year if the file ever appeared.
 */
function applyShellCachePolicy(request, reply) {
  const path = routePath(request);
  if (path.startsWith('/api') || path.startsWith('/ws')) return;

  if (path === '/sw.js') {
    reply.header('Cache-Control', 'no-cache');
    return;
  }
  if (path.startsWith('/assets/')) {
    reply.header('Cache-Control', reply.statusCode >= 400 ? 'no-store' : 'public, max-age=31536000, immutable');
    return;
  }
  // The shell is the only HTML Wisp serves, from both fastify-static and the
  // deep-link fallback. Without this it has no Cache-Control and browsers apply
  // heuristic freshness, which can outlive an update.
  const contentType = reply.getHeader('content-type');
  if (typeof contentType === 'string' && contentType.startsWith('text/html')) {
    reply.header('Cache-Control', 'no-cache');
  }
}

// In prod, 404s outside the API and the static-file prefixes serve the SPA shell
// so client-side routing works on deep-link refresh. /api and /ws keep the JSON
// 404, and so do misses under /assets/ and /vendor/: those URLs name files, and
// answering a missing script with the HTML shell hands the browser a page it
// can't run (and, under /assets/, one it would cache). In dev, vite serves the
// SPA on :5173 and the backend stays a pure JSON API.
const NO_SHELL_FALLBACK_PREFIXES = ['/api', '/ws', '/assets/', '/vendor/'];

/**
 * The app with every hook, plugin and route registered, and ready: routing is
 * final when it returns. It reads the config (trustedProxies) and the SPA shell,
 * so the start calls it once the stored state is migrated and checked.
 */
export async function buildApp(log) {
  // trustProxy decides whose X-Forwarded-Proto / X-Forwarded-For are honored —
  // which drives request.protocol (https redirects + the cookie `Secure` flag) and
  // request.ip (login rate-limit key). Loopback is always trusted (an optional
  // same-host TLS proxy). When the reverse proxy (Caddy/nginx/Traefik) runs on a
  // DIFFERENT host or container, add its IP/subnet to `trustedProxies` in
  // wisp-config.json so the browser's real https scheme survives the hop.
  // Never `true` — that would trust forged headers from anyone on the network.
  const trustedProxies = getConfigSync().trustedProxies || [];
  const app = Fastify({
    loggerInstance: log,
    forceCloseConnections: true,
    trustProxy: ['127.0.0.1', '::1', ...trustedProxies],
    // Errors Fastify raises before routing (bad percent-encoding, an over-long
    // parameter, a failed async constraint) skip setErrorHandler; this sends
    // them through the same handler, in the same { error, detail } shape.
    frameworkErrors: handleRequestError,
  });

  // The SPA shell, read once so the SPA-fallback notFoundHandler doesn't hit
  // disk on every miss. In dev the file may not exist (no build); the fallback
  // is gated on isDev so this is only required in prod.
  const indexHtml = !isDev && existsSync(indexHtmlPath) ? readFileSync(indexHtmlPath, 'utf-8') : null;

  if (!isDev) {
    app.addHook('onSend', async (request, reply, payload) => {
      reply.header('Content-Security-Policy', CSP);
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('X-Frame-Options', 'DENY');
      reply.header('Referrer-Policy', 'same-origin');
      applyShellCachePolicy(request, reply);
      return payload;
    });
  }

  app.setNotFoundHandler((request, reply) => {
    const path = routePath(request);
    if (indexHtml && !NO_SHELL_FALLBACK_PREFIXES.some((p) => path.startsWith(p))) {
      reply.type('text/html').send(indexHtml);
      return;
    }
    request.log.info({ method: request.method, url: request.url }, 'Route not found');
    throw createAppError('ROUTE_NOT_FOUND', `No route for ${request.method} ${request.url.split('?')[0]}`);
  });

  // Routes and hooks throw; framework refusals (schema validation, body
  // parsing) land here too: one handler answers every error.
  app.setErrorHandler(handleRequestError);

  // Input is checked by one validator: JSON bodies uncoerced, the string parts
  // (querystring, params) coerced, unknown keys refused (lib/schemaValidation.js).
  app.setValidatorCompiler(compileRouteValidator);

  // Every route declares its access level (`config: { auth }`, lib/auth.js) and
  // its schemas. The registry sees each route as it is added, before the hooks
  // below change it; main() checks the access levels once routing is final, and
  // the route report (`npm run route-access`, run by `npm run check`) the schemas.
  const routeAccess = createRouteAccessRegistry();
  app.addHook('onRoute', routeAccess.onRoute);

  // Third-party plugins that add routes of their own (the CORS preflight, static
  // assets) can't carry a per-route declaration, so the routes such a plugin
  // registers while it loads are marked public, and as the plugin's. Pending
  // plugins are flushed first so the window holds only that plugin's routes; a
  // route it added later would stay undeclared and fail closed.
  let markingPluginRoutesPublic = false;
  app.addHook('onRoute', (routeOptions) => {
    if (markingPluginRoutesPublic) routeOptions.config = { ...routeOptions.config, auth: 'public', pluginRoute: true };
  });

  // What every route of Wisp's own gets: an undeclared querystring or body
  // takes nothing, and every error answers the one error body.
  app.addHook('onRoute', completeRouteSchema);

  // The body keys an agent route refuses from an agent token: the last
  // preHandler of the route that declares them, so the schema and the
  // route's own checks of the request's shape answer their 400 first.
  app.addHook('onRoute', (routeOptions) => {
    if (!routeOptions.config?.agentRefuses) return;
    routeOptions.preHandler = [...[].concat(routeOptions.preHandler ?? []), refuseAgentKeys];
  });
  async function registerPluginWithPublicRoutes(plugin, opts) {
    await app.after();
    markingPluginRoutesPublic = true;
    try {
      await app.register(plugin, opts);
    } finally {
      markingPluginRoutesPublic = false;
    }
  }

  if (isDev) {
    await registerPluginWithPublicRoutes(cors, { origin: 'http://localhost:5173' });
  }

  await app.register(multipart, { limits: { fileSize: 50 * 1024 * 1024 * 1024 } });

  // Before the auth hook: the plugin closes the connection of an upgrade that was
  // refused only for a request its own onRequest hook has seen, and a hook that
  // refuses ends the chain.
  await app.register(fastifyWebsocket);

  app.addHook('onRequest', createAuthHook());
  // After the auth hook, before parsing and validation: a CLI of another
  // version is refused whatever its request holds.
  app.addHook('onRequest', createCliVersionHook());

  app.register(authRoutes, { prefix: '/api/auth' });
  app.register(cliRoutes, { prefix: '/api' });
  app.register(hostRoutes, { prefix: '/api' });
  app.register(eventsRoutes, { prefix: '/api' });
  app.register(libraryRoutes, { prefix: '/api' });
  app.register(vmsRoutes, { prefix: '/api' });
  app.register(cloudInitRoutes, { prefix: '/api' });
  app.register(settingsRoutes, { prefix: '/api' });
  app.register(mountsRoutes, { prefix: '/api' });
  app.register(sshKeysRoutes, { prefix: '/api' });
  app.register(certificateRoutes, { prefix: '/api' });
  app.register(sectionsRoutes, { prefix: '/api' });
  app.register(homepageRoutes, { prefix: '/api' });
  app.register(backupsRoutes, { prefix: '/api' });
  app.register(containerRoutes, { prefix: '/api' });
  app.register(runnerRoutes, { prefix: '/api' });
  app.register(jobsRoutes, { prefix: '/api' });
  app.register(updatesRoutes, { prefix: '/api' });
  app.register(mcpRoutes); // /mcp — bearer-token-only MCP endpoint (see docs/specs/MCP.md)
  app.register(consoleRoutes, { prefix: '/ws' });
  app.register(containerConsoleRoutes, { prefix: '/ws' });

  // SPA static serving — only in prod; dev hits vite on :5173. The built tree
  // holds noVNC too (vendor/). wildcard:false, so unmatched paths fall through to
  // setNotFoundHandler (which returns index.html for client-side routing).
  // Dotfiles (noVNC's `.pinned` record) are build bookkeeping, never served.
  if (!isDev && existsSync(distPath)) {
    await registerPluginWithPublicRoutes(fastifyStatic, {
      root: distPath,
      wildcard: false,
      dotfiles: 'ignore',
    });
  }

  await app.ready();
  return { app, routeAccess };
}
