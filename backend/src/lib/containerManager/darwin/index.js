/**
 * macOS dev stub: no containerd.
 */
import { containerError } from '../containerManagerShared.js';
import { setContainerManagerConfig } from '../linux/containerPaths.js';
import { setOperationLock } from '../linux/containerOperationGuard.js';

export function configure(cfg) {
  setContainerManagerConfig(cfg);
  setOperationLock(cfg);
  if (cfg.logger) containerState.logger = cfg.logger;
}

export {
  getContainerDir,
} from '../linux/containerPaths.js';

/* Pure filesystem work over the configured containers path — real on macOS too. */
export { tightenContainerFileModes, tightenContainerBackupFileModes } from '../linux/containerManagerFileModes.js';
export { validateMountSegmentName, validateSubPath } from '../linux/containerMountNames.js';
export { isLocalImageRef } from '../linux/containerImageRef.js';
export { validateEnvPatch, applyEnvPatch } from '../linux/containerEnvPatch.js';
export {
  readLogFileTail, readLogFileHistory, followLogFile, logFileReadStream,
} from '../linux/logFiles.js';


export { containerError };

const containerState = {
  clients: null,
  connected: false,
  containerStartTimes: new Map(),
  logger: null,
};

export async function connect() {
  containerState.logger?.warn('macOS detected — running without containerd (dev mode)');
}

export function disconnect() {
  containerState.clients = null;
  containerState.connected = false;
  containerState.containerStartTimes.clear();
}

export function isContainerdConnected() {
  return false;
}

export function subscribeContainerdConnect() {
  return () => {};
}

export function subscribeContainerdReconnect() {
  return () => {};
}

function noContainerd() {
  return containerError('NO_CONTAINERD', 'Not connected to containerd');
}

export async function listContainers() {
  return [];
}

export async function listReadableContainers() {
  return [];
}

export function subscribeContainerListChange() {
  return () => {};
}

export function subscribeContainerNetworkChange() {
  return () => {};
}

export function subscribeContainerChange() {
  return () => {};
}

export function subscribeImagesChange() {
  return () => {};
}

export function subscribeContainerNetnsRemoved() {
  return () => {};
}

export async function getRunningContainerCount() {
  return 0;
}

export async function findContainersUsingStorageMount() {
  return [];
}

export async function readContainerConfig(name) {
  throw containerError('CONTAINER_NOT_FOUND', `Container "${name}" not found`);
}

export async function writeContainerConfig() {
  throw containerError('NO_CONTAINERD', 'Containerd is not available on darwin');
}

export async function generateContainerMac() {
  throw containerError('NO_CONTAINERD', 'Containerd is not available on darwin');
}

export async function getContainerConfig(name) {
  throw containerError('CONTAINER_NOT_FOUND', `Container "${name}" not found`);
}

export async function getContainerMountUsage(name) {
  throw containerError('CONTAINER_NOT_FOUND', `Container "${name}" not found`);
}

export async function assertContainerState(name) {
  throw containerError('CONTAINER_NOT_FOUND', `Container "${name}" not found`);
}

export async function startContainer() {
  throw noContainerd();
}

export async function closeEndedRuns() {
  /* no-op: no containerd */
}

export async function startAutostartContainersAtBackendBoot() {
  /* macOS dev stub — no containerd */
}

export async function resumeStalePausedContainersAtBackendBoot() {
  /* macOS dev stub — no containerd */
}

export async function stopContainer() {
  throw noContainerd();
}

export async function killContainer() {
  throw noContainerd();
}

export async function restartContainer() {
  throw noContainerd();
}

export async function getTaskState() {
  throw noContainerd();
}

/** No task is ever read here (getTaskState throws), so none is on. */
export function isTaskOn() {
  return false;
}

export async function assertContainerNameAvailable() {
  throw noContainerd();
}

export async function createContainer() {
  throw noContainerd();
}

export async function deleteContainer() {
  throw noContainerd();
}

export async function renameContainer() {
  throw noContainerd();
}

export async function createContainerBackup() {
  throw noContainerd();
}

export async function setContainerBackupOrigin() {
  throw noContainerd();
}

export async function listContainerBackups() {
  return [];
}

export async function readContainerBackup() {
  throw noContainerd();
}

export async function planContainerBackupRestore() {
  throw noContainerd();
}

export async function restoreContainerBackup() {
  throw noContainerd();
}

export async function restoreContainerBackupInPlace() {
  throw noContainerd();
}

export async function deleteContainerBackup() {
  throw noContainerd();
}

export async function resolveContainerBackupDir() {
  throw noContainerd();
}

export function subscribeContainerBackupDeleted() {
  return () => {};
}

export async function pullImage() {
  throw noContainerd();
}

export async function ensureImage() {
  throw noContainerd();
}

export function assertContainerdConnected() {
  throw noContainerd();
}

export async function startOneOffTask() {
  throw noContainerd();
}

export async function getOneOffTaskLabels() {
  throw noContainerd();
}

export async function getOneOffTask() {
  throw noContainerd();
}

export async function waitForOneOffTask() {
  throw noContainerd();
}

export async function signalOneOffTask() {
  throw noContainerd();
}

export async function readOneOffTaskUsage() {
  throw noContainerd();
}

export async function readOneOffTaskStats() {
  throw noContainerd();
}

export async function removeOneOffTask() {
  throw noContainerd();
}

/** No containerd here: no one-off task, nothing to sweep. */
export async function listOneOffTasks() {
  return [];
}

export async function listStrayOneOffNetns() {
  return [];
}

export async function listContainerImages() {
  return [];
}

/** No container here: none uses an image. */
export async function readContainerImageUsers() {
  return () => [];
}

export async function assertContainerImageDeletable() {
  throw noContainerd();
}

export async function deleteContainerImage() {
  throw noContainerd();
}

export async function newImageImportStagingPath() {
  throw noContainerd();
}

export async function storeImagesFromArchive() {
  throw noContainerd();
}

/** No import runs here (no containerd): nothing to leave behind. */
export async function removeImageImportFilesAtBackendBoot() {}

export async function removeImageImportNamesAtBackendBoot() {}

export async function getImageDigest() {
  return null;
}

export async function resolveContainerImageRef() {
  throw noContainerd();
}

export async function checkAllImagesForUpdates() {
  return { checked: 0, updated: 0, flaggedContainers: 0, lastCheckedAt: new Date().toISOString() };
}

export async function checkSingleImageForUpdates() {
  throw noContainerd();
}

/** No containerd here: the hourly image check stays off; a manual one answers the stub's empty result. */
export const supportsImageUpdateChecks = false;

export function getImageUpdateStatus() {
  return { lastCheckedAt: null, imagesChecked: 0, imagesUpdated: 0 };
}

export async function updateContainerConfig() {
  throw noContainerd();
}

export async function setContainerPendingRestart() {
  throw noContainerd();
}

export function validateContainerMounts() {
  throw noContainerd();
}

export async function addContainerMount() {
  throw noContainerd();
}

export async function updateContainerMount() {
  throw noContainerd();
}

export async function removeContainerMount() {
  throw noContainerd();
}

export async function addContainerService() {
  throw noContainerd();
}

export async function updateContainerService() {
  throw noContainerd();
}

export async function removeContainerService() {
  throw noContainerd();
}

export async function getContainerStats() {
  throw noContainerd();
}

export async function listContainerRuns() {
  throw noContainerd();
}

export async function getContainerRunLogs() {
  throw noContainerd();
}

export async function readRunLogHistory() {
  throw noContainerd();
}

export function streamContainerRunLogs() {
  throw noContainerd();
}

export async function resolveRunId() {
  throw noContainerd();
}

export function createRunLogReadStream() {
  throw noContainerd();
}

export async function planMountFileUpload() {
  throw noContainerd();
}

export async function commitMountFileUpload() {
  throw noContainerd();
}

export async function assertMountTakesZip() {
  throw noContainerd();
}

export async function planMountZipExtract() {
  throw noContainerd();
}

export async function extractMountZip() {
  throw noContainerd();
}

export async function assertMountOperation() {
  throw noContainerd();
}

export async function initMountContent() {
  throw noContainerd();
}

export async function deleteMountData() {
  throw noContainerd();
}

export async function deleteRemovedMountData() {
  throw noContainerd();
}

export const MOUNT_FILE_CONTENT_MAX_BYTES = 512 * 1024;

export async function getMountFileTextContent() {
  throw noContainerd();
}

export async function putMountFileTextContent() {
  throw noContainerd();
}

export async function getMountFileSize() {
  throw noContainerd();
}

export async function getMountFileMode() {
  throw noContainerd();
}

export async function setMountFileMode() {
  throw noContainerd();
}

export async function execInContainer() {
  throw noContainerd();
}

export async function execCommandInContainer() {
  throw noContainerd();
}

export async function resizeExec() {
  throw noContainerd();
}
