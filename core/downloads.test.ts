import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { formatAgo, formatBytes, toDisplayList } from './downloads.ts';

const DIR = 'x-media/';

test('toDisplayList keeps only files inside the download folder', () => {
  const records = [
    { filename: '/home/u/Downloads/x-media/a.png', fileSize: 10, endTime: '2024-01-01T00:00:00.000Z' },
    { filename: '/home/u/Downloads/other/b.png', fileSize: 20, endTime: '2024-01-02T00:00:00.000Z' },
    { filename: '/home/u/Downloads/x-media/sub/c.jpg', fileSize: 30, endTime: '2024-01-03T00:00:00.000Z' },
    { fileSize: 40 },
  ];

  const out = toDisplayList(records, DIR, 10);

  assert.deepEqual(
    out.map((record) => record.basename),
    ['c.jpg', 'a.png'],
  );
  assert.deepEqual(
    out.map((record) => record.filename),
    ['/home/u/Downloads/x-media/sub/c.jpg', '/home/u/Downloads/x-media/a.png'],
  );
});

test('toDisplayList sorts by endedAt descending and puts unknown times last', () => {
  const records = [
    { filename: `${DIR}old.jpg`, fileSize: 1, endTime: '2024-01-01T00:00:00.000Z' },
    { filename: `${DIR}new.jpg`, fileSize: 1, endTime: '2024-03-01T00:00:00.000Z' },
    { filename: `${DIR}unknown.jpg`, fileSize: 1 },
    { filename: `${DIR}bad.jpg`, fileSize: 1, endTime: 'not-a-date' },
  ];

  const out = toDisplayList(records, DIR, 10);

  assert.equal(out[0]?.basename, 'new.jpg');
  assert.equal(out[1]?.basename, 'old.jpg');
  assert.equal(out[0]?.endedAt, Date.parse('2024-03-01T00:00:00.000Z'));
  assert.equal(out[2]?.endedAt, 0);
  assert.equal(out[3]?.endedAt, 0);
});

test('toDisplayList applies the limit after sorting and leaves the input untouched', () => {
  const records = [
    { filename: `${DIR}one.jpg`, fileSize: 1, endTime: '2024-01-01T00:00:00.000Z' },
    { filename: `${DIR}two.jpg`, fileSize: 1, endTime: '2024-01-02T00:00:00.000Z' },
    { filename: `${DIR}three.jpg`, fileSize: 1, endTime: '2024-01-03T00:00:00.000Z' },
    { filename: `${DIR}four.jpg`, fileSize: 1, endTime: '2024-01-04T00:00:00.000Z' },
  ];
  const before = records.map((record) => record.filename);

  const out = toDisplayList(records, DIR, 2);

  assert.deepEqual(
    out.map((record) => record.basename),
    ['four.jpg', 'three.jpg'],
  );
  assert.notEqual(out, records);
  assert.deepEqual(
    records.map((record) => record.filename),
    before,
  );
  assert.deepEqual(toDisplayList(records, DIR, 0), []);
});

test('toDisplayList records missing, negative, or unusable sizes as zero', () => {
  const records = [
    { filename: `${DIR}missing.jpg` },
    { filename: `${DIR}negative.jpg`, fileSize: -5 },
    { filename: `${DIR}ok.jpg`, fileSize: 123 },
  ];

  const out = toDisplayList(records, DIR, 10);

  assert.deepEqual(
    out.map((record) => [record.basename, record.bytes]),
    [
      ['missing.jpg', 0],
      ['negative.jpg', 0],
      ['ok.jpg', 123],
    ],
  );
});

test('toDisplayList matches Windows-style paths', () => {
  const records = [
    {
      filename: 'C:\\Users\\u\\Downloads\\x-media\\pic.jpg',
      fileSize: 5,
      endTime: '2024-01-01T00:00:00.000Z',
    },
  ];

  const out = toDisplayList(records, DIR, 10);

  assert.equal(out.length, 1);
  assert.equal(out[0]?.basename, 'pic.jpg');
});

test('formatBytes uses B, KB, and MB units', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(-1), '');
  assert.equal(formatBytes(Number.NaN), '');
  assert.equal(formatBytes(Number.POSITIVE_INFINITY), '');
});

test('formatAgo uses relative buckets', () => {
  assert.equal(formatAgo(1_000, 1_000), 'Just now');
  assert.equal(formatAgo(1_000, 1_000 + 59_000), 'Just now');
  assert.equal(formatAgo(0, 90_000), '1 min ago');
  assert.equal(formatAgo(0, 2 * 60 * 60 * 1000), '2 h ago');
  assert.equal(formatAgo(0, 3 * 24 * 60 * 60 * 1000), '3 d ago');
  assert.equal(formatAgo(2_000, 1_000), 'Just now');
});

test('folder matching is segment-based, not a substring', () => {
  const records = [
    { filename: '/u/Downloads/x-media/A.jpg', fileSize: 100, endTime: '2026-12-02T00:00:00Z' },
    { filename: '/u/Downloads/x-media2/B.jpg', fileSize: 100, endTime: '2026-12-02T00:00:00Z' },
    { filename: '/u/Downloads/backup-x-media/C.jpg', fileSize: 100, endTime: '2026-12-02T00:00:00Z' },
    { filename: '/u/Downloads/x-media/sub/D.jpg', fileSize: 100, endTime: '2026-12-02T00:00:00Z' },
  ];

  const list = toDisplayList(records, 'x-media/', 10);
  const names = list.map((r) => r.basename).sort();

  assert.deepEqual(names, ['A.jpg', 'D.jpg']);
});
