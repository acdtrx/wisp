/**
 * A VM's lifecycle, agent scope: the commands the REST routes run
 * (lib/vmOperations.js), their lock included. What stays off MCP, and how a
 * tool that starts a job answers: docs/specs/MCP.md, Tools.
 */
import { vmNameSchema } from '../../validation.js';
import {
  startVmStartJob, startVmStopJob, startVmForceStopJob, requestVmReboot,
} from '../../vmOperations.js';

const JOB_NOTE = 'A job: returns { jobId, kind, title, subject } at once; read it with get_job until it is done.';

const nameOnly = {
  type: 'object',
  properties: { name: { ...vmNameSchema, description: 'VM name' } },
  required: ['name'],
  additionalProperties: false,
};

export const vmAgentTools = [
  {
    name: 'start_vm',
    title: 'Start a VM',
    description: 'Start a stopped virtual machine. Its job ends once QEMU runs; the guest then boots on its own. ' + JOB_NOTE,
    inputSchema: nameOnly,
    scope: 'agent',
    handler: async ({ name }, { log } = {}) => startVmStartJob({ name, log }),
  },
  {
    name: 'stop_vm',
    title: 'Stop a VM',
    description:
      'Ask a running virtual machine\'s guest to shut down. Its job ends when the VM is off, or fails with ' +
      'VM_STOP_TIMEOUT when the guest is not off 5 minutes later, the VM left running; force_stop_vm then powers ' +
      'it off. A stop while another waits returns that job. ' + JOB_NOTE,
    inputSchema: nameOnly,
    scope: 'agent',
    handler: async ({ name }, { log } = {}) => startVmStopJob({ name, log }),
  },
  {
    name: 'force_stop_vm',
    title: 'Force stop a VM',
    description:
      'Power a running virtual machine off at once, as pulling its plug: the guest gets no chance to shut down ' +
      'and loses what it has not written. A stop that waits ends with it. ' + JOB_NOTE,
    inputSchema: nameOnly,
    scope: 'agent',
    handler: async ({ name }, { log } = {}) => startVmForceStopJob({ name, log }),
  },
  {
    name: 'restart_vm',
    title: 'Restart a VM',
    description:
      'Ask a running virtual machine\'s guest to restart, and answer { name } at once: nothing tells when the guest ' +
      'is back up (get_vm shows its state and address). The guest keeps the running settings; a saved change ' +
      'waits for a stop and a start.',
    inputSchema: nameOnly,
    scope: 'agent',
    handler: async ({ name }) => {
      await requestVmReboot(name);
      return { name };
    },
  },
];
