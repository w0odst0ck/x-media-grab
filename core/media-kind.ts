const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v']);

export type MediaKind = 'video' | 'pic';

export function mediaKindOfFilename(filename: string): MediaKind {
  const clean = filename.split(/[?#]/)[0] ?? filename;
  const dot = clean.lastIndexOf('.');
  if (dot === -1) return 'pic';
  const ext = clean.slice(dot + 1).toLowerCase();
  return VIDEO_EXTENSIONS.has(ext) ? 'video' : 'pic';
}

export function mediaSubdir(downloadDir: string, filename: string): string {
  const dir = downloadDir.endsWith('/') ? downloadDir : `${downloadDir}/`;
  return `${dir}${mediaKindOfFilename(filename)}/`;
}
