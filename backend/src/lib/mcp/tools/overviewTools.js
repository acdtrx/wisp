import { buildDeploymentOverview } from '../../deploymentOverview.js';

export const overviewTools = [
  {
    name: 'get_deployment_overview',
    title: 'Deployment overview',
    description:
      'One-call map of everything on this Wisp host: wisp version, host identity, network bridges, ' +
      'sidebar sections, the host certificate ({ domain, validUntil } or null: every Caddy site is ' +
      '<subdomain>.<domain>), every container (state, image, LAN IP while running — stopped containers ' +
      'report lastKnownIp, a possibly-reassigned DHCP lease — mDNS name, app template, autostart), ' +
      'every VM (state, resources, LAN IP when the guest agent reports one), and every runner (an ' +
      'image run on demand, to its end) with its runs that are on and their LAN IPs and mDNS names. ' +
      'A container or a runner in the state "broken" has only its name and `error`, why Wisp cannot ' +
      'read its record. ' +
      'Start here to understand the deployment; drill in with get_container / get_vm / get_runner.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    scope: 'read',
    /* The join itself lives in lib/deploymentOverview.js — the Home page's tile
     * derivation reads the same gather, so neither view can drift from the other. */
    handler: async () => buildDeploymentOverview(),
  },
];
