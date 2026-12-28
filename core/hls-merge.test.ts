import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import {
  mergeToParts,
  parseSegments,
  pickAudioUri,
  pickBestVariant,
  resolveUrl,
} from '../sources/hls-merge.ts';
import { xMediaDownloader } from '../sources/index.ts';
import { xVideoDownloader } from '../sources/x/index.ts';

const MASTER_SAMPLE = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-0",NAME="en",DEFAULT=YES,AUTOSELECT=YES,URI="/amplify_video/2137199444734918656/pl/audio/128000/128k.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-1",NAME="en",DEFAULT=YES,AUTOSELECT=YES,URI="/amplify_video/2137199444734918656/pl/audio/64000/64k.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=2176000,RESOLUTION=720x1280,CODECS="avc1.4d001f,mp4a.40.2",AUDIO="audio-0"
/amplify_video/2137199444734918656/pl/avc1/720x1280/hash720.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5076000,RESOLUTION=1080x1920,CODECS="avc1.640028,mp4a.40.2",AUDIO="audio-0"
/amplify_video/2137199444734918656/pl/avc1/1080x1920/hash1080.m3u8
`;

const VARIANT_SAMPLE = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-MAP:URI="/amplify_video/2137199444734918656/vid/avc1/0/0/1080x1920/init.mp4"
#EXTINF:6.000,
/amplify_video/2137199444734918656/pl/avc1/1080x1920/seg-1.m4s
#EXTINF:6.000,
/amplify_video/2137199444734918656/pl/avc1/1080x1920/seg-2.m4s
#EXTINF:2.000,
/amplify_video/2137199444734918656/pl/avc1/1080x1920/seg-3.m4s
#EXT-X-ENDLIST
`;

test('pickBestVariant picks the largest resolution variant from the master playlist', () => {
  assert.equal(
    pickBestVariant(MASTER_SAMPLE),
    '/amplify_video/2137199444734918656/pl/avc1/1080x1920/hash1080.m3u8',
  );
});

test('pickBestVariant compares resolution area rather than list position', () => {
  const reversed = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=720x1280
/low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=1920x1080
/high.m3u8
`;
  assert.equal(pickBestVariant(reversed), '/high.m3u8');
});

test('pickBestVariant returns null when there is no stream-inf entry', () => {
  assert.equal(pickBestVariant('#EXTM3U\n#EXTINF:6.0,\n/seg.m4s\n'), null);
  assert.equal(
    pickBestVariant('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n/unknown.m3u8\n'),
    null,
  );
});

test('pickAudioUri returns the last TYPE=AUDIO URI', () => {
  assert.equal(
    pickAudioUri(MASTER_SAMPLE),
    '/amplify_video/2137199444734918656/pl/audio/64000/64k.m3u8',
  );
});

test('pickAudioUri returns null when no audio media line exists', () => {
  const noAudio = `#EXTM3U
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="video",URI="/variant.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=720x1280
/variant.m3u8
`;
  assert.equal(pickAudioUri(noAudio), null);
  assert.equal(pickAudioUri('#EXTM3U\n'), null);
});

test('parseSegments extracts the map uri and segments in order', () => {
  assert.deepEqual(parseSegments(VARIANT_SAMPLE), {
    mapUri: '/amplify_video/2137199444734918656/vid/avc1/0/0/1080x1920/init.mp4',
    segments: [
      '/amplify_video/2137199444734918656/pl/avc1/1080x1920/seg-1.m4s',
      '/amplify_video/2137199444734918656/pl/avc1/1080x1920/seg-2.m4s',
      '/amplify_video/2137199444734918656/pl/avc1/1080x1920/seg-3.m4s',
    ],
  });
});

test('parseSegments handles playlists without a map and accepts .ts segments', () => {
  const legacy = `#EXTM3U

#EXT-X-VERSION:3
#EXTINF:5.0,
seg-a.ts

#EXTINF:5.0,
seg-b.ts
#EXT-X-ENDLIST
`;
  assert.deepEqual(parseSegments(legacy), {
    mapUri: null,
    segments: ['seg-a.ts', 'seg-b.ts'],
  });
});

test('parseSegments ignores extra attributes on the map tag', () => {
  const withBytes = `#EXTM3U
#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"
#EXTINF:1.0,
one.m4s
`;
  assert.deepEqual(parseSegments(withBytes), {
    mapUri: 'init.mp4',
    segments: ['one.m4s'],
  });
});

test('resolveUrl keeps absolute http urls unchanged', () => {
  const absolute = 'https://video.twimg.com/amplify_video/1/pl/avc1/1080x1920/a.m4s';
  assert.equal(resolveUrl('https://video.twimg.com/master.m3u8', absolute), absolute);
});

test('resolveUrl resolves root-relative, relative, and protocol-relative paths', () => {
  const base = 'https://video.twimg.com/amplify_video/123/pl/master.m3u8?tag=29';
  assert.equal(
    resolveUrl(base, '/amplify_video/123/pl/avc1/720x1280/v.m3u8'),
    'https://video.twimg.com/amplify_video/123/pl/avc1/720x1280/v.m3u8',
  );
  assert.equal(
    resolveUrl('https://video.twimg.com/amplify_video/123/pl/avc1/720x1280/v.m3u8', 'seg.m4s'),
    'https://video.twimg.com/amplify_video/123/pl/avc1/720x1280/seg.m4s',
  );
  assert.equal(
    resolveUrl(base, '//video.twimg.com/other.m4s'),
    'https://video.twimg.com/other.m4s',
  );
});

test('mergeToParts returns an empty array for empty input', () => {
  const merged = mergeToParts([]);
  assert.ok(merged instanceof Uint8Array);
  assert.equal(merged.byteLength, 0);
});

test('mergeToParts concatenates buffers in order', () => {
  const a = new Uint8Array([1, 2]).buffer;
  const b = new Uint8Array([3]).buffer;
  const c = new Uint8Array([4, 5, 6]).buffer;
  assert.deepEqual(Array.from(mergeToParts([a, b, c])), [1, 2, 3, 4, 5, 6]);
});

test('mergeToParts preserves a single buffer', () => {
  const bytes = new Uint8Array([9, 8, 7]);
  assert.deepEqual(Array.from(mergeToParts([bytes.buffer])), [9, 8, 7]);
});

test('x video downloader accepts twimg m3u8 master urls and names them by numeric id', () => {
  const master =
    'https://video.twimg.com/amplify_video/2137199444734918656/pl/avc1/1080x1920/hash.m3u8?tag=29&v=abc&tp=1&variant_version=1';
  assert.equal(xVideoDownloader.canHandle(master), true);
  assert.equal(xVideoDownloader.filename(master), '2137199444734918656.mp4');
  assert.equal(xVideoDownloader.toFinalUrl(master), master);
  assert.equal(xMediaDownloader.canHandle(master), true);
  assert.equal(xMediaDownloader.filename(master), '2137199444734918656.mp4');
  assert.equal(
    xVideoDownloader.filename(
      'https://video.twimg.com/ext_tw_video/123456/pl/avc1/720x1280/index.m3u8',
    ),
    '123456.mp4',
  );
});

test('x video downloader rejects m3u8 urls on foreign or non-https hosts', () => {
  assert.equal(
    xVideoDownloader.canHandle('https://evil.com/amplify_video/123/pl/x.m3u8'),
    false,
  );
  assert.equal(
    xVideoDownloader.canHandle('http://video.twimg.com/amplify_video/123/pl/x.m3u8'),
    false,
  );
  assert.equal(
    xVideoDownloader.filename('https://video.twimg.com/foo/bar.m3u8'),
    null,
  );
});
