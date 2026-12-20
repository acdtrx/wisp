/*
 * The Home Assistant OS release lookup, with the SSRF-guarded fetch mocked
 * (node --test --experimental-test-module-mocks): a test cannot reach GitHub. The
 * lookup itself, through the real guard, is verified by running it (CODING-RULES §14).
 */
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

let answer;
const requests = [];

mock.module(new URL('../outbound/index.js', import.meta.url).href, {
  exports: {
    isAllowedUrl: () => true,
    ssrfSafeFetch: async (url, init) => {
      requests.push({ url, init });
      return answer();
    },
  },
});
const { getLatestHaosAsset } = await import('./downloadHaos.js');

const release = (tag, names, flags = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  ...flags,
  assets: names.map((name) => ({ name, browser_download_url: `https://example.test/${tag}/${name}` })),
});
const releases = (...list) => () => Response.json(list);

test('the image is the newest stable release\'s that has one: a release without it and a release candidate are passed over', async () => {
  answer = releases(
    release('18.5', ['haos_rpi4-64-18.5.img.xz', 'haos_yellow-18.5.raucb']),
    release('18.5.rc1', ['haos_ova-18.5.rc1.qcow2.xz'], { prerelease: true }),
    release('18.4', ['haos_generic-aarch64-18.4.qcow2.xz', 'haos_ova-18.4.ova', 'haos_ova-18.4.qcow2.xz']),
    release('18.3', ['haos_ova-18.3.qcow2.xz']),
  );
  assert.deepEqual(await getLatestHaosAsset(), {
    url: 'https://example.test/18.4/haos_ova-18.4.qcow2.xz',
    name: 'haos_ova-18.4.qcow2.xz',
    finalName: 'haos_ova-18.4.qcow2',
  });
  const [{ url, init }] = requests;
  assert.match(url, /\/repos\/home-assistant\/operating-system\/releases\?per_page=\d+$/);
  assert.ok(init.signal instanceof AbortSignal);
  assert.ok(init.maxBodyBytes > 0);
});

test('the generic x86-64 image is taken where a release has no OVA one', async () => {
  answer = releases(release('19.0', ['haos_generic-aarch64-19.0.qcow2.xz', 'haos_generic-x86-64-19.0.qcow2.xz']));
  assert.equal((await getLatestHaosAsset()).finalName, 'haos_generic-x86-64-19.0.qcow2');
});

test('no release with the image is NO_ASSET, a draft\'s not counted', async () => {
  answer = releases(
    release('19.0', ['haos_ova-19.0.qcow2.xz'], { draft: true }),
    release('18.5', ['haos_rpi4-64-18.5.img.xz']),
  );
  await assert.rejects(getLatestHaosAsset(), { code: 'NO_ASSET' });
});

test('an answer that is not 2xx, or not a list, is GITHUB_API', async () => {
  answer = () => new Response('rate limited', { status: 403 });
  await assert.rejects(getLatestHaosAsset(), (err) => err.code === 'GITHUB_API' && err.raw === '403');
  answer = () => Response.json({ message: 'Not Found' });
  await assert.rejects(getLatestHaosAsset(), { code: 'GITHUB_API' });
});
