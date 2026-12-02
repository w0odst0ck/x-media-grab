import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { classifyFailure } from './failure.ts';

test('classifyFailure maps network errors to network', () => {
  for (const raw of [
    'SERVER_500',
    'NETWORK_ERROR',
    'request TIMEOUT',
    'download interrupted',
  ]) {
    const info = classifyFailure(raw);
    assert.equal(info.kind, 'network', raw);
    assert.equal(info.message, 'Network problem. It will retry automatically.');
  }
});

test('classifyFailure maps existing files to exists', () => {
  const info = classifyFailure('FILE_EXISTS');
  assert.equal(info.kind, 'exists');
  assert.equal(info.message, 'That file already exists. Renamed or skipped.');
});

test('classifyFailure maps disk and permission errors to disk', () => {
  for (const raw of ['FILE_ACCESS_DENIED', 'disk full', 'permission denied', 'ACCESS denied']) {
    const info = classifyFailure(raw);
    assert.equal(info.kind, 'disk', raw);
    assert.equal(
      info.message,
      'Could not write the file. Check free space and folder permissions.',
    );
  }
});

test('classifyFailure maps dead urls to invalid', () => {
  for (const raw of ['HTTP 404', 'not found', 'INVALID_URL', 'REJECTED']) {
    const info = classifyFailure(raw);
    assert.equal(info.kind, 'invalid', raw);
    assert.equal(info.message, 'This image is no longer available.');
  }
});

test('classifyFailure falls back to unknown for empty and missing reasons', () => {
  for (const raw of ['', undefined]) {
    const info = classifyFailure(raw);
    assert.equal(info.kind, 'unknown');
    assert.equal(info.message, 'Download failed.');
  }
});

test('classifyFailure ignores case and respects rule priority', () => {
  assert.equal(classifyFailure('fIlE_eXiStS').kind, 'exists');
  assert.equal(classifyFailure('TiMeOuT').kind, 'network');
  assert.equal(classifyFailure('NoT fOuNd').kind, 'invalid');
  assert.equal(
    classifyFailure('FILE_EXISTS with 404').kind,
    'exists',
    'the exists rule runs before disk and invalid',
  );
});
