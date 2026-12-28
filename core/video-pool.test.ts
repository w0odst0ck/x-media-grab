import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { createVideoPool } from '../sources/video-pool.ts';

const AMPLIFY_SAMPLE =
  'https://video.twimg.com/amplify_video/2137199444734918656/vid/avc1/0/0/720x1280/zd83uzUEC9gCIPEv.mp4';
const EXT_SAMPLE =
  'https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/AbCdEf.mp4';

test('add accepts the real amplify_video mp4 sample', () => {
  const pool = createVideoPool(60_000, 10);
  pool.add(AMPLIFY_SAMPLE, 1000);
  assert.equal(pool.size(), 1);
});

test('add accepts an ext_tw_video mp4 sample', () => {
  const pool = createVideoPool(60_000, 10);
  pool.add(EXT_SAMPLE, 1000);
  assert.equal(pool.size(), 1);
});

test('add accepts webm variants and optional pu or dimensions segments', () => {
  const pool = createVideoPool(60_000, 10);
  pool.add(
    'https://video.twimg.com/ext_tw_video/123/vid/avc1/AbCdEf.webm',
    1000,
  );
  pool.add(
    'https://video.twimg.com/amplify_video/456/vid/avc1/0/0/720x1280/Other.webm',
    1000,
  );
  assert.equal(pool.size(), 2);
});

test('add rejects m3u8, jpg, http, foreign hosts, and eviltwimg.com', () => {
  const pool = createVideoPool(60_000, 10);
  const rejected = [
    'https://video.twimg.com/amplify_video/123/pl/abc.m3u8',
    'https://video.twimg.com/amplify_video/123/pl/avc1/720x1280/abc.m3u8',
    'https://pbs.twimg.com/media/ABC.jpg',
    'http://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/AbCdEf.mp4',
    'https://evil.com/amplify_video/123/vid/avc1/0/0/720x1280/zd83uzUEC9gCIPEv.mp4',
    'https://eviltwimg.com/amplify_video/123/vid/avc1/0/0/720x1280/zd83uzUEC9gCIPEv.mp4',
  ];
  for (const url of rejected) pool.add(url, 1000);
  assert.equal(pool.size(), 0);
});

test('add rejects unsafe ids in the video path', () => {
  const pool = createVideoPool(60_000, 10);
  pool.add('https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/..mp4', 1000);
  assert.equal(pool.size(), 0);
});

test('add deduplicates repeated urls', () => {
  const pool = createVideoPool(60_000, 10);
  pool.add(AMPLIFY_SAMPLE, 1000);
  pool.add(AMPLIFY_SAMPLE, 2000);
  assert.equal(pool.size(), 1);
  assert.deepEqual(pool.takeRecent(60_000, 3000), [AMPLIFY_SAMPLE]);
  assert.equal(pool.size(), 0);
});

test('takeRecent returns only entries inside the window and removes taken ones', () => {
  const pool = createVideoPool(60_000, 10);
  const oldUrl =
    'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/Old.mp4';
  const recentUrl =
    'https://video.twimg.com/ext_tw_video/2/pu/vid/avc1/720x1280/Recent.mp4';
  pool.add(oldUrl, 1000);
  pool.add(recentUrl, 9000);

  assert.deepEqual(pool.takeRecent(5000, 10_000), [recentUrl]);
  assert.equal(pool.size(), 1);
  assert.deepEqual(pool.takeRecent(20_000, 10_000), [oldUrl]);
  assert.equal(pool.size(), 0);
});

test('add drops the oldest entry when maxEntries is exceeded', () => {
  const pool = createVideoPool(60_000, 2);
  const first =
    'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/First.mp4';
  const second =
    'https://video.twimg.com/ext_tw_video/2/pu/vid/avc1/720x1280/Second.mp4';
  const third =
    'https://video.twimg.com/ext_tw_video/3/pu/vid/avc1/720x1280/Third.mp4';
  pool.add(first, 1000);
  pool.add(second, 2000);
  pool.add(third, 3000);

  assert.equal(pool.size(), 2);
  assert.deepEqual(pool.takeRecent(60_000, 4000), [second, third]);
});

test('takeRecent drops entries older than maxAge', () => {
  const pool = createVideoPool(1000, 10);
  pool.add(AMPLIFY_SAMPLE, 1000);
  assert.deepEqual(pool.takeRecent(60_000, 5000), []);
  assert.equal(pool.size(), 0);
});

test('takeRecent removes entries within the window even when maxAge is larger', () => {
  const pool = createVideoPool(60_000, 10);
  pool.add(AMPLIFY_SAMPLE, 1000);
  assert.deepEqual(pool.takeRecent(10_000, 2000), [AMPLIFY_SAMPLE]);
  assert.equal(pool.size(), 0);
});
