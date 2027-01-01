import {
  deleteBackup,
  resolveVmBackupDir,
} from '../lib/vmManager/index.js';
import {
  deleteContainerBackup,
  resolveContainerBackupDir,
} from '../lib/containerManager/index.js';
import { getSettings, listConfiguredBackupRoots, listBackupDestinationsWithMountCheck } from '../lib/settings.js';
import { listOwnedContainerBackups, listOwnedVmBackups } from '../lib/backupOwners.js';
import { startVmRestoreJob } from '../lib/vmOperations.js';
import { startContainerRestoreJob, startContainerRestoreAsNewJob } from '../lib/containerOperations.js';
import { createAppError } from '../lib/appErrors.js';
import { containerNameSchema, vmNameSchema } from '../lib/validation.js';
import { jobAckSchema, noContentSchema } from './schemas.js';

/*
 * A backup's folder name. Those createBackup writes are ISO-derived
 * (YYYY-MM-DDTHH-mm-ss); the accept-set is a bit looser to keep older folder
 * formats listable and deletable. The character class blocks `/`, `\`, NUL
 * and the like; the leading alphanumeric blocks `.` and `..`, so the
 * timestamp is always a single child segment and the path built from it
 * cannot resolve to (or above) the destination root.
 */
const timestampSchema = { type: 'string', maxLength: 64, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' };

/** The live workload a listed backup belongs to, by its name now; null when none does. */
const ownerSchema = { type: ['string', 'null'] };

/** A backup list takes no filter: one asked for is refused, not answered with every backup. */
const noQuerySchema = { type: 'object', properties: {}, additionalProperties: false };

/** `local` or the backup mount's id. */
const destinationIdSchema = { type: 'string', minLength: 1 };

// Map a client-supplied `destinationId` ('local' | <mountId>) to the absolute
// root path the backup lives under. Anything else is rejected.
function resolveBackupRoot(settings, destinationId) {
  if (destinationId === 'local') {
    if (!settings.backupLocalPath) {
      throw createAppError('BACKUP_DEST_NOT_FOUND', 'No local backup destination configured');
    }
    return settings.backupLocalPath;
  }
  if (destinationId !== settings.backupMountId) {
    throw createAppError('BACKUP_INVALID', `Unknown destinationId: ${destinationId}`);
  }
  const m = (settings.mounts || []).find((x) => x.id === destinationId);
  if (!m || !m.mountPath) {
    throw createAppError('BACKUP_DEST_NOT_FOUND', 'Backup mount not configured');
  }
  return m.mountPath;
}

// Drop the internal `path` field from a manager row before serializing.
function stripPath(row) {
  const { path: _internal, ...rest } = row;
  return rest;
}

export default async function backupsRoutes(fastify) {
  // GET /backups — every VM backup on the destinations usable now
  fastify.get('/backups', {
    config: { auth: 'read' },
    schema: {
      querystring: noQuerySchema,
      response: {
        200: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              vmName: { type: 'string' },
              workload: ownerSchema,
              timestamp: { type: 'string' },
              destinationId: { type: 'string' },
              destinationLabel: { type: 'string' },
              sizeBytes: { type: 'number' },
              origin: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
      },
    },
    handler: async () => {
      const settings = await getSettings();
      const destinations = await listBackupDestinationsWithMountCheck(settings);
      const list = await listOwnedVmBackups(destinations);
      return list.map(stripPath);
    },
  });

  // POST /backups/restore — restore backup as new VM
  fastify.post('/backups/restore', {
    config: { auth: 'admin' },
    schema: {
      body: {
        type: 'object',
        required: ['destinationId', 'vmName', 'timestamp', 'newVmName'],
        properties: {
          destinationId: destinationIdSchema,
          vmName: vmNameSchema,
          timestamp: timestampSchema,
          newVmName: vmNameSchema,
        },
        additionalProperties: false,
      },
      response: {
        202: jobAckSchema,
      },
    },
    // A job: restoring copies (and gunzips) every disk. The request is checked
    // here (names, destination, backup folder, the archive's validation); the
    // copy's outcome — the new VM's name, or the error — arrives over the job's
    // stream.
    handler: async (request, reply) => {
      const { destinationId, vmName, timestamp, newVmName } = request.body;
      const settings = await getSettings();
      const root = resolveBackupRoot(settings, destinationId);
      const backupPath = await resolveVmBackupDir(root, vmName, timestamp);
      const job = await startVmRestoreJob({ backupPath, newName: newVmName, log: request.log });
      return reply.code(202).send(job);
    },
  });

  // DELETE /backups — delete a VM backup
  fastify.delete('/backups', {
    config: { auth: 'admin' },
    schema: {
      body: {
        type: 'object',
        required: ['destinationId', 'vmName', 'timestamp'],
        properties: {
          destinationId: destinationIdSchema,
          vmName: vmNameSchema,
          timestamp: timestampSchema,
        },
        additionalProperties: false,
      },
      response: { 204: noContentSchema },
    },
    handler: async (request, reply) => {
      const { destinationId, vmName, timestamp } = request.body;
      const settings = await getSettings();
      const root = resolveBackupRoot(settings, destinationId);
      const backupPath = await resolveVmBackupDir(root, vmName, timestamp);
      const roots = listConfiguredBackupRoots(settings);
      await deleteBackup(backupPath, roots);
      return reply.code(204).send();
    },
  });

  // ── Container backups ──────────────────────────────────────────
  // Parallel API to /backups for containers. Container backups live under
  // <dest>/containers/<name>/<timestamp>/ so VM and container backups can
  // never collide on identical names.

  fastify.get('/container-backups', {
    config: { auth: 'read' },
    schema: {
      querystring: noQuerySchema,
      response: {
        200: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              workload: ownerSchema,
              timestamp: { type: 'string' },
              destinationId: { type: 'string' },
              destinationLabel: { type: 'string' },
              sizeBytes: { type: 'number' },
              image: { type: ['string', 'null'] },
              origin: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
      },
    },
    handler: async () => {
      const settings = await getSettings();
      const destinations = await listBackupDestinationsWithMountCheck(settings);
      const list = await listOwnedContainerBackups(destinations);
      return list.map(stripPath);
    },
  });

  fastify.post('/container-backups/restore', {
    config: { auth: 'admin' },
    schema: {
      body: {
        type: 'object',
        required: ['destinationId', 'name', 'timestamp', 'newName'],
        properties: {
          destinationId: destinationIdSchema,
          name: containerNameSchema,
          timestamp: timestampSchema,
          newName: containerNameSchema,
        },
        additionalProperties: false,
      },
      response: {
        202: jobAckSchema,
      },
    },
    // A job: the archive is extracted and the image pulled. The request is
    // checked here (names, destination, the new name free, the manifest);
    // `done` is `{ name, sourceName, image }`.
    handler: async (request, reply) => {
      const { destinationId, name, timestamp, newName } = request.body;
      const settings = await getSettings();
      const root = resolveBackupRoot(settings, destinationId);
      const backupPath = await resolveContainerBackupDir(root, name, timestamp);
      const job = await startContainerRestoreAsNewJob({ backupPath, newName, log: request.log });
      return reply.code(202).send(job);
    },
  });

  // POST /container-backups/restore-in-place — restore a backup over the live
  // container it belongs to (same name/MAC/lease). `container` is that container as
  // the operator confirmed it: one the backup is not of is BACKUP_INVALID, so a
  // manifest edited since cannot send the restore over another. One job, its
  // optional safety backup first; `done` is `{ name, image }`.
  fastify.post('/container-backups/restore-in-place', {
    config: { auth: 'admin' },
    schema: {
      body: {
        type: 'object',
        required: ['destinationId', 'name', 'timestamp', 'container'],
        properties: {
          destinationId: destinationIdSchema,
          name: containerNameSchema,
          timestamp: timestampSchema,
          container: containerNameSchema,
          safetyBackup: { type: 'boolean', default: true },
        },
        additionalProperties: false,
      },
      response: {
        202: jobAckSchema,
      },
    },
    handler: async (request, reply) => {
      const { destinationId, name, timestamp, container, safetyBackup } = request.body;
      const job = await startContainerRestoreJob({
        name: container, destinationId, folderName: name, timestamp, safetyBackup, log: request.log,
      });
      return reply.code(202).send(job);
    },
  });

  fastify.delete('/container-backups', {
    config: { auth: 'admin' },
    schema: {
      body: {
        type: 'object',
        required: ['destinationId', 'name', 'timestamp'],
        properties: {
          destinationId: destinationIdSchema,
          name: containerNameSchema,
          timestamp: timestampSchema,
        },
        additionalProperties: false,
      },
      response: { 204: noContentSchema },
    },
    handler: async (request, reply) => {
      const { destinationId, name, timestamp } = request.body;
      const settings = await getSettings();
      const root = resolveBackupRoot(settings, destinationId);
      const backupPath = await resolveContainerBackupDir(root, name, timestamp);
      const roots = listConfiguredBackupRoots(settings);
      await deleteContainerBackup(backupPath, roots);
      return reply.code(204).send();
    },
  });
}
