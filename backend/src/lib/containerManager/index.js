/**
 * Container manager facade: platform-specific implementation (Linux containerd vs macOS stub).
 */
import { platform } from 'node:os';

const impl = await import(
  platform() === 'linux' ? './linux/index.js' : './darwin/index.js',
);

export { brokenContainerRow, isContainerRecordUnreadable } from './containerManagerShared.js';

export const configure = impl.configure;
export const connect = impl.connect;
export const disconnect = impl.disconnect;
export const containerError = impl.containerError;

export const getContainerDir = impl.getContainerDir;
export const validateMountSegmentName = impl.validateMountSegmentName;
export const validateSubPath = impl.validateSubPath;

export const listContainers = impl.listContainers;
export const listReadableContainers = impl.listReadableContainers;
export const getContainerConfig = impl.getContainerConfig;
export const getRunningContainerCount = impl.getRunningContainerCount;
export const findContainersUsingStorageMount = impl.findContainersUsingStorageMount;
export const readContainerImageUsers = impl.readContainerImageUsers;
export const subscribeContainerListChange = impl.subscribeContainerListChange;
export const subscribeContainerNetworkChange = impl.subscribeContainerNetworkChange;
export const subscribeContainerNetnsRemoved = impl.subscribeContainerNetnsRemoved;
export const subscribeContainerChange = impl.subscribeContainerChange;
export const subscribeImagesChange = impl.subscribeImagesChange;

export const assertContainerState = impl.assertContainerState;
export const startContainer = impl.startContainer;
export const closeEndedRuns = impl.closeEndedRuns;
export const startAutostartContainersAtBackendBoot = impl.startAutostartContainersAtBackendBoot;
export const resumeStalePausedContainersAtBackendBoot = impl.resumeStalePausedContainersAtBackendBoot;
export const stopContainer = impl.stopContainer;
export const killContainer = impl.killContainer;
export const restartContainer = impl.restartContainer;
export const getTaskState = impl.getTaskState;
export const isTaskOn = impl.isTaskOn;

export const assertContainerNameAvailable = impl.assertContainerNameAvailable;
export const createContainer = impl.createContainer;
export const deleteContainer = impl.deleteContainer;
export const pullImage = impl.pullImage;
export const ensureImage = impl.ensureImage;
export const assertContainerdConnected = impl.assertContainerdConnected;
export const isContainerdConnected = impl.isContainerdConnected;
export const subscribeContainerdConnect = impl.subscribeContainerdConnect;
export const subscribeContainerdReconnect = impl.subscribeContainerdReconnect;
export const renameContainer = impl.renameContainer;

export const createContainerBackup = impl.createContainerBackup;
export const listContainerBackups = impl.listContainerBackups;
export const readContainerBackup = impl.readContainerBackup;
export const planContainerBackupRestore = impl.planContainerBackupRestore;
export const restoreContainerBackup = impl.restoreContainerBackup;
export const restoreContainerBackupInPlace = impl.restoreContainerBackupInPlace;
export const deleteContainerBackup = impl.deleteContainerBackup;
export const resolveContainerBackupDir = impl.resolveContainerBackupDir;
export const subscribeContainerBackupDeleted = impl.subscribeContainerBackupDeleted;
export const tightenContainerFileModes = impl.tightenContainerFileModes;
export const tightenContainerBackupFileModes = impl.tightenContainerBackupFileModes;
export const setContainerBackupOrigin = impl.setContainerBackupOrigin;

export const listContainerImages = impl.listContainerImages;
export const assertContainerImageDeletable = impl.assertContainerImageDeletable;
export const deleteContainerImage = impl.deleteContainerImage;
export const newImageImportStagingPath = impl.newImageImportStagingPath;
export const storeImagesFromArchive = impl.storeImagesFromArchive;
export const removeImageImportFilesAtBackendBoot = impl.removeImageImportFilesAtBackendBoot;
export const removeImageImportNamesAtBackendBoot = impl.removeImageImportNamesAtBackendBoot;
export const getImageDigest = impl.getImageDigest;
export const resolveContainerImageRef = impl.resolveContainerImageRef;
export const isLocalImageRef = impl.isLocalImageRef;

export const checkAllImagesForUpdates = impl.checkAllImagesForUpdates;
export const checkSingleImageForUpdates = impl.checkSingleImageForUpdates;
export const getImageUpdateStatus = impl.getImageUpdateStatus;
export const supportsImageUpdateChecks = impl.supportsImageUpdateChecks;

export const updateContainerConfig = impl.updateContainerConfig;
export const validateEnvPatch = impl.validateEnvPatch;
export const applyEnvPatch = impl.applyEnvPatch;
export const setContainerPendingRestart = impl.setContainerPendingRestart;

export const validateContainerMounts = impl.validateContainerMounts;
export const addContainerMount = impl.addContainerMount;
export const updateContainerMount = impl.updateContainerMount;
export const removeContainerMount = impl.removeContainerMount;
export const getContainerMountUsage = impl.getContainerMountUsage;

export const addContainerService = impl.addContainerService;
export const updateContainerService = impl.updateContainerService;
export const removeContainerService = impl.removeContainerService;

export const getContainerStats = impl.getContainerStats;

export const listContainerRuns = impl.listContainerRuns;
export const getContainerRunLogs = impl.getContainerRunLogs;
export const readRunLogHistory = impl.readRunLogHistory;
export const streamContainerRunLogs = impl.streamContainerRunLogs;
export const resolveRunId = impl.resolveRunId;
export const createRunLogReadStream = impl.createRunLogReadStream;
export const readLogFileTail = impl.readLogFileTail;
export const readLogFileHistory = impl.readLogFileHistory;
export const followLogFile = impl.followLogFile;
export const logFileReadStream = impl.logFileReadStream;

export const startOneOffTask = impl.startOneOffTask;
export const getOneOffTaskLabels = impl.getOneOffTaskLabels;
export const getOneOffTask = impl.getOneOffTask;
export const waitForOneOffTask = impl.waitForOneOffTask;
export const signalOneOffTask = impl.signalOneOffTask;
export const readOneOffTaskUsage = impl.readOneOffTaskUsage;
export const readOneOffTaskStats = impl.readOneOffTaskStats;
export const removeOneOffTask = impl.removeOneOffTask;
export const listOneOffTasks = impl.listOneOffTasks;
export const listStrayOneOffNetns = impl.listStrayOneOffNetns;

export const planMountFileUpload = impl.planMountFileUpload;
export const commitMountFileUpload = impl.commitMountFileUpload;
export const assertMountTakesZip = impl.assertMountTakesZip;
export const planMountZipExtract = impl.planMountZipExtract;
export const extractMountZip = impl.extractMountZip;
export const assertMountOperation = impl.assertMountOperation;
export const initMountContent = impl.initMountContent;
export const deleteMountData = impl.deleteMountData;
export const deleteRemovedMountData = impl.deleteRemovedMountData;
export const MOUNT_FILE_CONTENT_MAX_BYTES = impl.MOUNT_FILE_CONTENT_MAX_BYTES;
export const getMountFileTextContent = impl.getMountFileTextContent;
export const putMountFileTextContent = impl.putMountFileTextContent;
export const getMountFileSize = impl.getMountFileSize;
export const getMountFileMode = impl.getMountFileMode;
export const setMountFileMode = impl.setMountFileMode;

export const readContainerConfig = impl.readContainerConfig;
export const writeContainerConfig = impl.writeContainerConfig;
export const generateContainerMac = impl.generateContainerMac;


export const execInContainer = impl.execInContainer;
export const execCommandInContainer = impl.execCommandInContainer;
export const resizeExec = impl.resizeExec;
