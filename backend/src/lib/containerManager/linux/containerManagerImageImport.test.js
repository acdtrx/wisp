/*
 * What Wisp's start removes of an image import a crash cut short, with
 * containerd's image store and the transfer's streams faked (node --test
 * --experimental-test-module-mocks).
 */
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { containerError, isWispError, wrapContainerError } from '../containerManagerShared.js';
import { IMAGE_IMPORT_NAME_PREFIX } from './containerImageRef.js';

const root = mkdtempSync(join(tmpdir(), 'wisp-image-import-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** The names in containerd's image store. */
const images = new Set();
const transfer = { begun: Promise.withResolvers(), end: Promise.withResolvers() };

const url = (path) => new URL(path, import.meta.url).href;
mock.module(url('./containerManagerConnection.js'), {
  exports: {
    containerError,
    isWispError,
    wrapContainerError,
    containerState: { connected: true, logger: null },
    getClient: (name) => name,
    packProtoAny: (type, obj) => obj,
    callUnary: async (client, method, request) => {
      if (method === 'transfer') {
        // As containerd does: each image it stores gets the import's own prefix and a digest.
        images.add(`${request.destination.extraReferences[0].name}@sha256:abc`);
        transfer.begun.resolve();
        await transfer.end.promise;
        throw containerError('NO_CONTAINERD', 'containerd is not reachable');
      }
      if (method === 'list') return { images: [...images].map((name) => ({ name })) };
      if (method === 'delete') images.delete(request.name);
      return {};
    },
  },
});
mock.module(url('./containerManagerTransferStreams.js'), {
  exports: {
    openProgressStream: async () => ({ id: 'p', close() {} }),
    openFileSendStream: async () => ({ id: 's', sent: Promise.resolve(), close() {} }),
  },
});
mock.module(url('./containerManagerPull.js'), { exports: { readContent: async () => Buffer.from('{}') } });
mock.module(url('./containerManagerImages.js'), { exports: { listContainerImages: async () => [] } });
mock.module(url('./containerManagerList.js'), { exports: { refreshContainerListCache: async () => {} } });
mock.module(url('./containerManagerSnapshot.js'), { exports: { SNAPSHOTTER: 'overlayfs' } });
mock.module(url('./containerPaths.js'), { exports: { getContainersPath: () => root, ensureContainersDir: async () => {} } });

const {
  storeImagesFromArchive, removeImageImportFilesAtBackendBoot, removeImageImportNamesAtBackendBoot,
} = await import('./containerManagerImageImport.js');

const log = { warn() {} };

test('the names a crashed import left go; those of an import that runs, and every other image, stay', async () => {
  const left = `${IMAGE_IMPORT_NAME_PREFIX}0123456789abcdef@sha256:old`;
  images.add(left);
  images.add('localhost/app:1');
  const archive = join(root, 'archive.tar');
  writeFileSync(archive, 'tar');
  const importing = storeImagesFromArchive(archive);
  await transfer.begun.promise;
  await removeImageImportNamesAtBackendBoot({ log });
  assert.equal(images.has(left), false);
  assert.equal(images.has('localhost/app:1'), true);
  assert.equal(images.size, 2, 'the running import keeps its name');

  transfer.end.resolve();
  await assert.rejects(importing, { code: 'NO_CONTAINERD' });
  assert.deepEqual([...images], ['localhost/app:1']);
  assert.equal(existsSync(archive), false);
});

test('the staging files a crashed import left go, and nothing else in the containers directory', async () => {
  writeFileSync(join(root, '.image-import-0123456789abcdef.tar'), 'tar');
  writeFileSync(join(root, '.image-import-notes.tar'), 'mine');
  await removeImageImportFilesAtBackendBoot(log);
  assert.deepEqual(readdirSync(root), ['.image-import-notes.tar']);
});
