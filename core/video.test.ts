import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { collectMediaFromArticle, isVideoUrl, looksLikeGifVideo } from '../sources/x/index.ts';
import {
  matchVideoUrl,
  videoIdFromUrl,
  VIDEO_EXT_BY_FORMAT,
  VIDEO_MEDIA_KIND_GIF,
  xVideoDownloader,
} from '../sources/x/video.ts';

test('videoIdFromUrl extracts the id from an ext_tw_video path', () => {
  assert.equal(
    videoIdFromUrl('https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/AbCdEf.mp4'),
    'AbCdEf',
  );
});

test('videoIdFromUrl rejects non-https, foreign paths, and ids with slashes', () => {
  assert.equal(
    videoIdFromUrl('http://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/AbCdEf.mp4'),
    null,
  );
  assert.equal(
    videoIdFromUrl('https://pbs.twimg.com/profile_images/123/AbCdEf.jpg'),
    null,
  );
  assert.equal(
    videoIdFromUrl('https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/Ab/CdEf.mp4'),
    null,
  );
});

test('matchVideoUrl accepts the valid example and rejects http and foreign hosts', () => {
  assert.equal(
    matchVideoUrl('https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/AbCdEf.mp4'),
    true,
  );
  assert.equal(
    matchVideoUrl('http://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/AbCdEf.mp4'),
    false,
  );
  assert.equal(
    matchVideoUrl('https://evil.com/ext_tw_video/123/pu/vid/avc1/720x1280/AbCdEf.mp4'),
    false,
  );
});

test('isVideoUrl accepts only strict ext_tw_video paths on twimg hosts', () => {
  assert.equal(
    isVideoUrl('https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/A.mp4'),
    true,
  );
  assert.equal(
    isVideoUrl('https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/B.webm'),
    true,
  );
  // Photo-path mp4 suffixes must not pass: only the strict video path shape is accepted.
  assert.equal(isVideoUrl('https://pbs.twimg.com/media/ABC.mp4?format=mp4'), false);
  assert.equal(isVideoUrl('https://pbs.twimg.com/media/ABC.jpg'), false);
  assert.equal(isVideoUrl('http://video.twimg.com/ext_tw_video/1/pu/vid/x/1x1/A.mp4'), false);
});

test('VIDEO_EXT_BY_FORMAT maps video formats without gif', () => {
  assert.equal(VIDEO_EXT_BY_FORMAT.mp4, 'mp4');
  assert.equal(VIDEO_EXT_BY_FORMAT.webm, 'webm');
  assert.equal('gif' in VIDEO_EXT_BY_FORMAT, false);
  assert.equal(VIDEO_MEDIA_KIND_GIF, 'animated_gif');
});

test('xVideoDownloader names mp4 and webm files', () => {
  assert.equal(
    xVideoDownloader.filename(
      'https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/AbCdEf.mp4',
    ),
    'AbCdEf.mp4',
  );
  assert.equal(
    xVideoDownloader.filename(
      'https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/AbCdEf.webm',
    ),
    'AbCdEf.webm',
  );
});

test('xVideoDownloader rejects unsafe ids and unsupported formats', () => {
  assert.equal(
    xVideoDownloader.filename(
      'https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/..mp4',
    ),
    null,
  );
  assert.equal(
    xVideoDownloader.filename(
      'https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/GoodVid.mov',
    ),
    null,
  );
});

test('xVideoDownloader canHandle accepts video urls and rejects images and http', () => {
  assert.equal(
    xVideoDownloader.canHandle(
      'https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/AbCdEf.mp4',
    ),
    true,
  );
  assert.equal(
    xVideoDownloader.canHandle('https://pbs.twimg.com/media/ABC.jpg'),
    false,
  );
  assert.equal(
    xVideoDownloader.canHandle(
      'http://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/AbCdEf.mp4',
    ),
    false,
  );
});

test('xVideoDownloader keeps the original url as the final url', () => {
  const raw = 'https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/AbCdEf.mp4';
  assert.equal(xVideoDownloader.toFinalUrl(raw), raw);
});

test('looksLikeGifVideo detects loop and muted attributes', () => {
  const make = (attrs: string[], muted?: boolean) =>
    ({
      hasAttribute: (name: string) => attrs.includes(name),
      muted,
    }) as unknown as Element;
  assert.equal(looksLikeGifVideo(make(['loop', 'muted'])), true);
  assert.equal(looksLikeGifVideo(make(['loop'])), false);
  assert.equal(looksLikeGifVideo(make([])), false);
  assert.equal(looksLikeGifVideo(make(['loop'], true)), true);
});

test('xVideoDownloader canHandle recognizes webm paths', () => {
  assert.equal(
    xVideoDownloader.canHandle(
      'https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/AbCdEf.webm',
    ),
    true,
  );
});

type FakeEl = {
  name: string;
  parent: FakeEl | null;
  children: FakeEl[];
  attrs: Record<string, string>;
  muted?: boolean;
  closest: (sel: string) => FakeEl | null;
  getAttribute: (name: string) => string | null;
  hasAttribute: (name: string) => boolean;
  querySelectorAll: (sel: string) => FakeEl[];
};

function makeFakeDom() {
  const make = (name: string, parent: FakeEl | null = null, attrs: Record<string, string> = {}): FakeEl => {
    const node: FakeEl = {
      name,
      parent,
      children: [],
      attrs: { ...attrs },
      closest: (sel: string) => {
        let cur: FakeEl | null = node;
        while (cur) {
          if (sel === 'article' && cur.name === 'article') return cur;
          cur = cur.parent;
        }
        return null;
      },
      getAttribute: (attrName: string) => node.attrs[attrName] ?? null,
      hasAttribute: (attrName: string) => attrName in node.attrs,
      querySelectorAll: (sel: string) => {
        const tag = sel.replace(/\[.*\]$/, '');
        const out: FakeEl[] = [];
        const walk = (n: FakeEl) => {
          if (n.name === tag) out.push(n);
          n.children.forEach(walk);
        };
        walk(node);
        return out;
      },
    };
    if (parent) parent.children.push(node);
    return node;
  };
  return make;
}

test('collectMediaFromArticle collects a plain video source', () => {
  const make = makeFakeDom();
  const article = make('article');
  make('video', article, {
    src: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/GoodVid.mp4',
  });

  const refs = collectMediaFromArticle(article as unknown as Element);
  assert.deepEqual(refs.map((r) => r.id), ['GoodVid']);
  assert.equal(
    refs[0]?.rawUrl,
    'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/GoodVid.mp4',
  );
});

test('collectMediaFromArticle skips loop and muted gif videos', () => {
  const make = makeFakeDom();
  const article = make('article');
  make('video', article, {
    src: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/GifVid.mp4',
    loop: '',
    muted: '',
  });

  const refs = collectMediaFromArticle(article as unknown as Element);
  assert.deepEqual(refs, []);
});

test('collectMediaFromArticle reads video source children', () => {
  const make = makeFakeDom();
  const article = make('article');
  const video = make('video', article);
  make('source', video, {
    src: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/SourceVid.mp4',
  });

  const refs = collectMediaFromArticle(article as unknown as Element);
  assert.deepEqual(refs.map((r) => r.id), ['SourceVid']);
});

test('collectMediaFromArticle skips blob urls and dedupes videos separately from images', () => {
  const make = makeFakeDom();
  const article = make('article');
  make('video', article, { src: 'blob:https://x.com/abc' });
  make('video', article, {
    src: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/Again.mp4',
  });
  make('video', article, {
    src: 'https://video.twimg.com/ext_tw_video/2/pu/vid/avc1/720x1280/Again.mp4',
  });
  make('img', article, { src: 'https://pbs.twimg.com/media/Again?format=jpg&name=small' });

  const refs = collectMediaFromArticle(article as unknown as Element);
  assert.deepEqual(refs.map((r) => r.id), ['Again', 'Again']);
  assert.equal(refs.filter((r) => r.rawUrl.startsWith('https://video.twimg.com')).length, 1);
});

test('collectMediaFromArticle excludes videos owned by a nested article', () => {
  const make = makeFakeDom();
  const outer = make('article');
  const inner = make('article', outer);
  make('video', inner, {
    src: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/InnerVid.mp4',
  });
  make('video', outer, {
    src: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/OuterVid.mp4',
  });

  assert.deepEqual(
    collectMediaFromArticle(outer as unknown as Element).map((r) => r.id),
    ['OuterVid'],
  );
  assert.deepEqual(
    collectMediaFromArticle(inner as unknown as Element).map((r) => r.id),
    ['InnerVid'],
  );
});
