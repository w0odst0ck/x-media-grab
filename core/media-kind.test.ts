import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mediaKindOfFilename, mediaSubdir } from './media-kind.ts';

test('videos go to video subdirectory', () => {
  assert.equal(mediaKindOfFilename('123.mp4'), 'video');
  assert.equal(mediaKindOfFilename('clip.WEBM'), 'video');
  assert.equal(mediaSubdir('x-media/', '123.mp4'), 'x-media/video/');
});

test('images go to pic subdirectory', () => {
  assert.equal(mediaKindOfFilename('HaSt.jpg'), 'pic');
  assert.equal(mediaKindOfFilename('abc.png'), 'pic');
  assert.equal(mediaKindOfFilename('anim.gif'), 'pic');
  assert.equal(mediaSubdir('x-media/', 'HaSt.jpg'), 'x-media/pic/');
});

test('custom dir and missing slash still resolve', () => {
  assert.equal(mediaSubdir('media', 'a.mp4'), 'media/video/');
});
