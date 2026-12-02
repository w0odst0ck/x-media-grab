import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { matchMedia, mediaIdFromUrl, toOrigUrl, xDownloader } from '../sources/x/index.ts';

test('matchMedia recognizes the primary media host', () => {
  assert.equal(matchMedia('https://pbs.twimg.com/media/ABC?format=jpg'), 'primary');
  assert.equal(matchMedia('https://pbs.twimg.com/media/ABC.jpg'), 'primary');
});

test('matchMedia recognizes twimg.com fallback hosts', () => {
  assert.equal(matchMedia('https://abs.twimg.com/media/ABC?format=jpg'), 'fallback');
  assert.equal(matchMedia('https://video.twimg.com/media/ABC'), 'fallback');
  assert.equal(matchMedia('https://abs.twimg.com/prefix/media/ABC'), 'fallback');
});

test('matchMedia rejects hosts outside twimg.com', () => {
  assert.equal(matchMedia('https://evil.com/media/ABC'), null);
  assert.equal(matchMedia('https://eviltwimg.com/media/ABC'), null);
  assert.equal(matchMedia('https://twimg.com.evil.com/media/ABC'), null);
});

test('matchMedia requires https', () => {
  assert.equal(matchMedia('http://pbs.twimg.com/media/ABC'), null);
  assert.equal(matchMedia('http://abs.twimg.com/media/ABC'), null);
});

test('matchMedia requires a media path', () => {
  assert.equal(matchMedia('https://pbs.twimg.com/profile_images/ABC'), null);
  assert.equal(matchMedia('https://pbs.twimg.com/emoji/ABC'), null);
  assert.equal(matchMedia('https://abs.twimg.com/profile_images/ABC'), null);
});

test('matchMedia rejects malformed urls', () => {
  assert.equal(matchMedia('not a url'), null);
});

test('mediaIdFromUrl strips a trailing extension for both tiers', () => {
  assert.equal(mediaIdFromUrl('https://pbs.twimg.com/media/ABC.jpg'), 'ABC');
  assert.equal(mediaIdFromUrl('https://abs.twimg.com/media/ABC.jpg'), 'ABC');
  assert.equal(mediaIdFromUrl('https://video.twimg.com/media/ABC'), 'ABC');
});

test('mediaIdFromUrl rejects ids that fail the whitelist', () => {
  assert.equal(mediaIdFromUrl('https://pbs.twimg.com/media/..'), null);
  assert.equal(mediaIdFromUrl('https://pbs.twimg.com/media/AB%2FC'), null);
  assert.equal(mediaIdFromUrl('https://evil.com/media/ABC'), null);
});

test('toOrigUrl adds name=orig for fallback hosts', () => {
  const out = toOrigUrl('https://abs.twimg.com/media/ABC?format=jpg&name=small');
  assert.ok(out);
  const url = new URL(out);
  assert.equal(url.hostname, 'abs.twimg.com');
  assert.equal(url.pathname, '/media/ABC');
  assert.equal(url.searchParams.get('name'), 'orig');
  assert.equal(url.searchParams.get('format'), 'jpg');

  const noQuery = toOrigUrl('https://video.twimg.com/media/ABC');
  assert.ok(noQuery);
  assert.equal(new URL(noQuery).searchParams.get('name'), 'orig');
});

test('toOrigUrl rejects non-media and foreign urls', () => {
  assert.equal(toOrigUrl('https://evil.com/media/ABC?format=jpg'), null);
  assert.equal(toOrigUrl('https://abs.twimg.com/profile_images/ABC.jpg'), null);
  assert.equal(toOrigUrl('http://abs.twimg.com/media/ABC'), null);
});

test('fallback hosts still pass the filename whitelist', () => {
  assert.equal(
    xDownloader.filename('https://abs.twimg.com/media/ABC?format=png&name=small'),
    'ABC.png',
  );
  assert.equal(xDownloader.filename('https://abs.twimg.com/media/..?format=jpg'), null);
  assert.equal(xDownloader.filename('https://abs.twimg.com/media/ABC?format=tiff'), null);
});
