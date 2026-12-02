export interface DownloadRecord {
  filename: string;
  basename: string;
  bytes: number;
  endedAt: number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function toSlashes(value: string): string {
  return value.replace(/\\/g, '/');
}

function parseEndTime(value: string | undefined): number {
  if (typeof value !== 'string' || value === '') return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function toDisplayList(
  records: { filename?: string; fileSize?: number; endTime?: string }[],
  dir: string,
  limit: number,
): DownloadRecord[] {
  const folder = toSlashes(dir).replace(/^\/+|\/+$/g, '');
  const cap = Number.isNaN(limit) ? 0 : Math.max(0, Math.floor(limit));

  const out: DownloadRecord[] = [];
  for (const record of records) {
    if (typeof record?.filename !== 'string') continue;

    const path = toSlashes(record.filename);
    // A folder must appear as a path segment, so x-media2 does not match x-media.
    const inside = folder === '' ? true : path.split('/').includes(folder);
    if (!inside) continue;

    const segments = path.split('/');
    const basename = segments[segments.length - 1] ?? '';
    const size =
      typeof record.fileSize === 'number' && Number.isFinite(record.fileSize) && record.fileSize > 0
        ? record.fileSize
        : 0;

    out.push({
      filename: record.filename,
      basename,
      bytes: size,
      endedAt: parseEndTime(record.endTime),
    });
  }

  out.sort((a, b) => {
    if (a.endedAt === 0 && b.endedAt !== 0) return 1;
    if (b.endedAt === 0 && a.endedAt !== 0) return -1;
    return b.endedAt - a.endedAt;
  });

  return out.slice(0, cap);
}

export function formatBytes(bytes: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.floor(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatAgo(then: number, now: number): string {
  const delta = now - then;
  if (!Number.isFinite(delta) || delta < MINUTE_MS) return 'Just now';
  if (delta < HOUR_MS) return `${Math.floor(delta / MINUTE_MS)} min ago`;
  if (delta < DAY_MS) return `${Math.floor(delta / HOUR_MS)} h ago`;
  return `${Math.floor(delta / DAY_MS)} d ago`;
}
