import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import Fastify from 'fastify';

// First project import: runtime.env must be in process.env before config.js loads.
import { runtimeEnvWarnings } from './lib/bootRuntimeEnv.js';
import { buildApp } from './app.js';
import { routeSchemaProblems, routeSchemaSummary } from './routes/schemas.js';
import { checkRouteAccess, AUTH_LEVELS } from './lib/auth.js';
import { loadPassword } from './lib/password.js';
import { loadSessions } from './lib/sessions.js';
import { createAppError } from './lib/appErrors.js';
import { configPathOverrideProblem, getConfigSync, isInstalledTree } from './lib/config.js';
import { configureManagers, connectManagers, disconnectManagers } from './lib/managerBootstrap.js';
import { setLog } from './lib/log.js';
import { checkRuntimeEnvFile } from './lib/loadRuntimeEnv.js';
import { migrateState } from './lib/stateMigrations.js';
import { notifySystemdReady, takeNotifySocket } from './lib/systemdReady.js';
import { DEV_LOG_TRANSPORT } from './lib/logFormat.js';
import { removeImageImportFilesAtBackendBoot } from './lib/containerManager/index.js';
import { runContainerBootSteps } from './lib/containerBootSteps.js';
import {
  startContainerBackupScheduler,
  stopContainerBackupScheduler,
} from './lib/containerBackupScheduler.js';
import { ensureMounts, installMountHotplugHandlers, startAutoMountRetry } from './lib/mountsAutoMount.js';
import { cleanPartialJsonArtifacts } from './lib/bootCleanup.js';
import { start as startUsbMonitor, stop as stopUsbMonitor } from './lib/host/index.js';
import { startHourlyUpdateChecks, stopHourlyUpdateChecks } from './lib/updateChecks.js';
import { startCertificateChecks, stopCertificateChecks } from './lib/hostCertificate.js';
import { checkCertificateStore } from './lib/hostCertificateStore.js';
import { cancelInterruptibleJobs, refuseNewJobs } from './lib/jobs/index.js';
import {
  removeCutDownloads, startUpdateChecker as startWispUpdateChecker, stopUpdateChecker as stopWispUpdateChecker,
} from './lib/wispUpdate.js';
import { endAllSSE } from './lib/sse.js';
import { start as startDiskMonitor, stop as stopDiskMonitor } from './lib/storage/index.js';
import { connect as connectMdns, disconnect as disconnectMdns } from './lib/mdns/index.js';
import { checkDefaultBridgeOverride, getDefaultBridge } from './lib/networking/index.js';
import { startContainerMdnsReconciler, stopContainerMdnsReconciler } from './lib/containerMdnsReconciler.js';
import { takeUpRunsAtBoot, detachRuns } from './lib/runners/index.js';
import { startMdnsProbeRecovery, stopMdnsProbeRecovery } from './lib/mdnsProbeRecovery.js';
import { startWispDiscovery, stopWispDiscovery } from './lib/wispDiscovery.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..', '..');

const PORT = process.env.WISP_PORT ? Number(process.env.WISP_PORT) : 8080;

const isDev = process.env.NODE_ENV === 'development';

const loggerConfig = {
  serializers: {
    req(req) {
      return {
        method: req.method,
        url: req.url,
        remoteAddress: req.ip,
        remotePort: req.socket?.remotePort,
      };
    },
  },
  ...(isDev
    ? {
        transport: DEV_LOG_TRANSPORT,
      }
    : {}),
};

/* pino is Fastify's dependency, not the backend's: the start takes its logger
   from a Fastify instance that never listens, so the migrations log exactly as
   the app does, and the app is handed the same logger. */
function createStartLogger() {
  return Fastify({ logger: loggerConfig }).log;
}


/**
 * `npm run route-access`: print every route with the level the auth hook
 * enforces for it and the schemas it declares, then exit without listening.
 * Exits 1 when a route lacks a valid access declaration or a schema it needs
 * (routes/schemas.js, `routeSchemaProblems`). The HEAD mirror of a GET shares
 * its GET's line; the routes a third-party plugin adds are counted, not listed.
 */
function printRouteAccessReport(routes) {
  const rows = new Map();
  for (const route of routes) {
    const key = `${route.url}\0${route.auth}\0${route.declared}\0${route.method === 'HEAD' ? 'GET' : route.method}`;
    if (!rows.has(key)) rows.set(key, { ...route, methods: [] });
    const row = rows.get(key);
    row.methods.push(...route.method.split(','));
    if (route.method !== 'HEAD') Object.assign(row, { declaredSchema: route.declaredSchema, config: route.config, websocket: route.websocket });
  }
  const sorted = [...rows.values()].sort((a, b) => a.url.localeCompare(b.url) || a.method.localeCompare(b.method));
  const counts = Object.fromEntries(AUTH_LEVELS.map((level) => [level, 0]));
  let undeclared = 0;
  let lackingSchemas = 0;
  let pluginRoutes = 0;
  for (const row of sorted) {
    const methods = [...new Set(row.methods)].join(',');
    const endpoints = new Set(row.methods.filter((m) => m !== 'HEAD')).size || 1;
    // The static files and the CORS preflight: public by construction, one line in the summary.
    if (row.config?.pluginRoute) {
      counts.public += endpoints;
      pluginRoutes += endpoints;
      continue;
    }
    const level = row.declared ? row.auth : `${row.auth} (UNDECLARED)`;
    process.stdout.write(`${level.padEnd(18)} ${methods.padEnd(14)} ${routeSchemaSummary(row).padEnd(40)} ${row.url}\n`);
    if (row.config?.agentRefuses) {
      process.stdout.write(`${''.padEnd(18)} an agent token may not send: ${row.config.agentRefuses.map((key) => `body/${key}`).join(', ')}\n`);
    }
    const problems = routeSchemaProblems(row);
    for (const problem of problems) process.stdout.write(`${''.padEnd(18)} SCHEMA: ${problem}\n`);
    if (row.declared) counts[row.auth] += endpoints;
    else undeclared += endpoints;
    if (problems.length > 0) lackingSchemas += endpoints;
  }
  const summary = AUTH_LEVELS.map((level) => `${level} ${counts[level]}`).join(', ');
  process.stdout.write(`\n${pluginRoutes} plugin routes (static files, CORS preflight) not listed: public, no schema check.\n`);
  process.stdout.write(`Endpoints (HEAD mirrors of GET not counted): ${summary}, undeclared ${undeclared}; lacking a schema ${lackingSchemas}\n`);
  return undeclared > 0 || lackingSchemas > 0 ? 1 : 0;
}

/**
 * WISP_CONFIG_PATH is for development and tests: an installed Wisp refuses it
 * before the migrations, which read and write beside the config file.
 */
function checkConfigLocation() {
  const problem = configPathOverrideProblem({ installed: isInstalledTree(), env: process.env });
  if (problem) throw createAppError('CONFIG_PATH_NOT_ALLOWED', problem);
}

/**
 * The checks stored state must pass once the migrations have run:
 * runtime.env strictly, retired keys included; wisp-config.json through
 * the strict schema; certificate.json; WISP_DEFAULT_BRIDGE naming a host
 * bridge. Throws the first problem, naming it.
 */
async function checkStoredConfig() {
  checkRuntimeEnvFile(projectRoot);
  getConfigSync();
  await checkCertificateStore();
  const bridgeProblem = await checkDefaultBridgeOverride();
  if (bridgeProblem) throw createAppError('DEFAULT_BRIDGE_INVALID', bridgeProblem);
}

/** Set once the app is built; until then a signal has nothing to close. */
let app = null;

/**
 * The start, in order (docs/ARCHITECTURE.md, Run shape). No module reads stored
 * state or connects when it loads, so nothing has read it before this runs:
 * migrations first, then the strict checks, then the managers, the app and the
 * boot work, and the port opens last.
 */
async function main() {
  takeNotifySocket();
  const log = createStartLogger();
  setLog(log);
  for (const warning of runtimeEnvWarnings) log.warn(warning);

  // `npm run route-access`: every route with the level the auth hook enforces
  // for it, then exit without migrating, connecting or listening.
  if (process.env.WISP_ROUTE_ACCESS_REPORT === '1') {
    configureManagers({ logger: log });
    const { routeAccess } = await buildApp(log);
    process.exit(printRouteAccessReport(routeAccess.list()));
  }

  checkConfigLocation();
  await migrateState(log);
  await checkStoredConfig();
  loadPassword(); // one that is there and can't be used stops the start
  loadSessions();
  // Before any route registers or any manager-internal code runs
  // (lib/managerBootstrap.js), now with the strict config.
  configureManagers({ logger: log });

  const built = await buildApp(log);
  app = built.app;
  // Development refuses to boot on a route without an access declaration;
  // production enforces it as admin.
  checkRouteAccess(built.routeAccess.list(), { strict: isDev, log: app.log });

  await cleanPartialJsonArtifacts(app.log);
  await removeCutDownloads(app.log);

  await connectManagers(app.log);
  // The forwarder answers the host's own .local name from the bridge new
  // containers attach to — the segment containers reach the host on.
  await connectMdns({ hostInterface: await getDefaultBridge() });

  // Disk monitor must populate its snapshot before ensureMounts can reconcile disk entries.
  startDiskMonitor();

  try {
    await ensureMounts(app.log);
  } catch (err) {
    app.log.warn({ err }, 'Mount auto-mount at startup failed');
  }

  unsubscribeMountHotplug = installMountHotplugHandlers(app.log);
  stopMountRetry = startAutoMountRetry(app.log);

  // What a crash or a restart left that must be told apart from what commands
  // begin once the port opens: an image upload's staging file, and the runs
  // recorded as on. After mDNS connects: a run that is on gets its .local name again.
  await removeImageImportFilesAtBackendBoot(app.log);
  await takeUpRunsAtBoot();
  // After the mounts, which containers started here may bind. With containerd
  // down this waits for nothing: the steps run when it first answers.
  await runContainerBootSteps({ log: app.log, signal: containerBootSteps.signal });

  // The container mDNS reconciler subscribes to
  // containerManager.subscribeContainerNetworkChange, which replays current
  // snapshots to a new subscriber, so boot-time registration happens once it
  // starts — no separate warm-up loop needed.
  startContainerMdnsReconciler();
  startMdnsProbeRecovery();

  // Announce this instance and browse for peers (settings-gated, best-effort,
  // never rejects). Not awaited: a hung avahi/DBus must not delay app.listen.
  startWispDiscovery({ port: PORT });

  // Production serves the LAN; the dev backend is reached only through the
  // local Vite proxy, so it listens on loopback alone.
  await app.listen({ port: PORT, host: isDev ? '127.0.0.1' : '0.0.0.0' });
  if (await notifySystemdReady()) app.log.info('ready: told systemd');

  startUsbMonitor();

  startHourlyUpdateChecks(app.log);
  startCertificateChecks(app.log);
  startWispUpdateChecker(app.log);
  startContainerBackupScheduler(app.log);
}

/* Below wisp.service's TimeoutStopSec (15 s), so a hung step ends in our own
   logged exit rather than systemd's SIGKILL. */
const SHUTDOWN_DEADLINE_MS = 10_000;

let shuttingDown = false;
/** Aborted at shutdown: the container boot steps, which can run late, stop. */
const containerBootSteps = new AbortController();
let unsubscribeMountHotplug = null;
let stopMountRetry = null;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (!app) {
    // Still migrating or checking: the process exits, and the migrations'
    // libvirt and containerd connections close with it. A migration cut short
    // runs again on the next start, whole: its ledger entry is written when it ends.
    process.stderr.write(`Received ${signal} before the server was up, exiting\n`);
    process.exit(0);
  }
  app.log.info(`Received ${signal}, shutting down`);
  setTimeout(() => {
    process.stderr.write(`Shutdown did not finish within ${SHUTDOWN_DEADLINE_MS / 1000} s, exiting\n`);
    process.exit(1);
  }, SHUTDOWN_DEADLINE_MS).unref();
  // No job starts from here on: the listener and `/mcp` take requests until
  // app.close(), so the starter refuses them; then what starts jobs on its own stops.
  refuseNewJobs();
  containerBootSteps.abort();
  stopHourlyUpdateChecks();
  stopCertificateChecks();
  stopWispUpdateChecker();
  stopContainerBackupScheduler();
  // Then the interruptible jobs, while their streams are open: a client
  // following one gets its `cancelled`, not a stream that closed on a job that
  // is gone. A run slow to honour its signal is bounded by the deadline above.
  await cancelInterruptibleJobs();
  endAllSSE();
  if (unsubscribeMountHotplug) {
    try { unsubscribeMountHotplug(); } catch (err) { app.log.warn({ err }, 'Stopping the mount hotplug watch failed'); }
    unsubscribeMountHotplug = null;
  }
  if (stopMountRetry) {
    try { stopMountRetry(); } catch (err) { app.log.warn({ err }, 'Stopping the mount retry failed'); }
    stopMountRetry = null;
  }
  stopUsbMonitor();
  stopDiskMonitor();
  stopContainerMdnsReconciler();
  stopMdnsProbeRecovery();
  // Runs stay on through a restart of Wisp: only the following of them stops.
  detachRuns();
  await stopWispDiscovery(); // needs the live bus — before disconnectMdns
  disconnectManagers();
  await disconnectMdns();
  if (typeof app.server.closeAllConnections === 'function') {
    app.server.closeAllConnections();
  }
  await app.close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

/* stderr rather than app.log: the dev log transport runs on a worker thread
   that may not flush before the exit. systemd restarts the unit on failure. */
function exitOnFatal(kind, err) {
  process.stderr.write(`${kind}: ${err?.stack ?? err}\n`);
  process.exit(1);
}
process.on('unhandledRejection', (err) => exitOnFatal('Unhandled rejection', err));
process.on('uncaughtException', (err) => exitOnFatal('Uncaught exception', err));

/** The start's own expected failures: one line naming the problem. */
const START_FAILURE_CODES = new Set([
  'RUNTIME_ENV_INVALID', 'CONFIG_PATH_NOT_ALLOWED', 'CONFIG_INVALID', 'PASSWORD_FILE_UNREADABLE', 'PASSWORD_FILE_UNSUPPORTED_FORMAT',
  'DEFAULT_BRIDGE_INVALID', 'MIGRATION_SETUP', 'MIGRATION_FAILED', 'SYSTEMD_NOTIFY_FAILED',
  'DNS_FORWARDER_UNAVAILABLE',
]);

main().catch((err) => {
  // Fastify's logger may not have flushed by the time we exit, so use stderr
  // directly to ensure the message reaches journald.
  if (START_FAILURE_CODES.has(err?.code)) process.stderr.write(`Failed to start: ${err.message}${err.raw ? `: ${err.raw}` : ''}\n`);
  else process.stderr.write(`Failed to start: ${err?.stack ?? err}\n`);
  process.exit(1);
});
