/**
 * App registry — maps app IDs to their backend modules.
 * Each module exports: getDefaultAppConfig, validateAppConfig, generateDerivedConfig, maskSecrets,
 * getReloadCommand, and optionally requiresRestartForChange,
 * getSecretMountNames(appConfig) (file mounts whose content is a secret — write-only on every
 * surface; an app that writes a secret into a file mount must list it), derivesDevices (true: its
 * derived config holds the container's `devices`, which nothing else may then set) and
 * agentWritableAppConfigFields (top-level appConfig keys the MCP update_app_config
 * tool may change; absent/empty = the app is not agent-configurable).
 *
 * Registry-level flags:
 *   - `requiresRoot: true` flips on container.runAsRoot at create time. Use for apps that need
 *     UID 0 inside the container (e.g. smbd binding 445 + setuid per session).
 */
import { caddyAppModule } from './caddy.js';
import { zotAppModule } from './zot.js';
import { tinySambaAppModule } from './tinySamba.js';
import { jellyfinAppModule } from './jellyfin.js';

export const APP_REGISTRY = {
  'caddy-reverse-proxy': {
    label: 'Caddy Reverse Proxy',
    description: 'HTTPS reverse proxy for your sites, with the host certificate',
    defaultImage: 'caddy:latest',
    allowCustomImage: true,
    module: caddyAppModule,
  },
  'zot-registry': {
    label: 'Zot OCI Registry',
    description: 'Private OCI container image registry',
    defaultImage: 'ghcr.io/project-zot/zot-linux-amd64:latest',
    allowCustomImage: true,
    module: zotAppModule,
  },
  'jellyfin': {
    label: 'Jellyfin',
    description: 'Self-hosted media server with optional GPU-accelerated transcoding',
    defaultImage: 'jellyfin/jellyfin:latest',
    allowCustomImage: true,
    // Jellyfin advertises itself over its own SSDP/UDP discovery — no mDNS seed needed.
    module: jellyfinAppModule,
  },
  'tiny-samba': {
    label: 'Tiny Samba',
    description: 'Lightweight SMB file server with declarative shares + users',
    defaultImage: 'ghcr.io/acdtrx/tiny-samba:latest',
    allowCustomImage: true,
    requiresRoot: true,
    // Seed mDNS service entries at create so `<container>.local` is discoverable as an SMB
    // host out of the box. Users can edit/remove them later via the Services section.
    defaultServices: [
      { port: 445, type: '_smb._tcp', txt: {} },
    ],
    module: tinySambaAppModule,
  },
};

/** Own registry keys only — `metadata.app: "constructor"` must not resolve through the prototype. */
export function isKnownApp(appId) {
  return typeof appId === 'string' && Object.hasOwn(APP_REGISTRY, appId);
}

export function getAppModule(appId) {
  return isKnownApp(appId) ? APP_REGISTRY[appId].module || null : null;
}

export function getAppEntry(appId) {
  return isKnownApp(appId) ? APP_REGISTRY[appId] : null;
}
