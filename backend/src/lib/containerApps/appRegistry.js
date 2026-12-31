/**
 * App registry: app id → its entry and its backend module. What each part has to
 * keep: docs/specs/CUSTOM-APPS.md, Backend app module interface.
 *
 * An entry: label, description, defaultImage, allowCustomImage, module, and where needed
 *   requiresRoot: true   the container is created with runAsRoot, for an app that needs
 *                        UID 0 inside (smbd binds 445 and does a setuid per session)
 *   defaultServices      the mDNS services a new container starts with, [{ port, type, txt }]
 *
 * A module (`stored` is the appConfig in the record):
 *   getDefaultAppConfig({ containerName })   the appConfig of a container created without one
 *   validateAppConfig(appConfig, stored)     the appConfig to store, or throws INVALID_APP_CONFIG;
 *                                            `stored` is null at a create
 *   generateDerivedConfig(appConfig, { certificate })
 *                                            { env, mounts, mountContents, devices?, appConfig? },
 *                                            or a promise of it: env and mounts in the record's
 *                                            form, mountContents as { <mount name>: text },
 *                                            appConfig where what is stored differs from what
 *                                            was validated
 * and optionally:
 *   maskSecrets(appConfig)                   the appConfig as answers show it
 *   getReloadCommand()                       argv that reloads the running app, or null
 *   requiresRestartForChange(stored, appConfig)
 *                                            true: a reload does not apply this change
 *   getMountRenames(appConfig, stored)       { <old mount name>: <new mount name> }, from the
 *                                            appConfig as it was sent
 *   getSecretMountNames(appConfig)           the file mounts whose content is a secret: every one
 *                                            the app writes a secret into
 *   getPublishedLinks(appConfig, { certificate })
 *                                            [{ url, target?, label? }]
 *   derivesDevices: true                     the derived `devices` are the container's, and
 *                                            nothing else may set them
 *   usesHostCertificate: true                `certificate` is given: { domain, chain, key } or null
 *   agentWritableAppConfigFields             the top-level appConfig keys an agent may change;
 *                                            absent or empty, none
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
