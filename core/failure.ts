export type FailureKind = 'network' | 'exists' | 'disk' | 'invalid' | 'unknown';

export interface FailureInfo {
  kind: FailureKind;
  message: string;
}

const FAILURE_KINDS: readonly FailureKind[] = ['network', 'exists', 'disk', 'invalid', 'unknown'];

export function isFailureKind(value: unknown): value is FailureKind {
  return typeof value === 'string' && (FAILURE_KINDS as readonly string[]).includes(value);
}

export function classifyFailure(raw: string | undefined): FailureInfo {
  const text = (raw ?? '').toLowerCase();

  if (
    text.includes('server_') ||
    text.includes('network_') ||
    text.includes('timeout') ||
    text.includes('interrupted')
  ) {
    return { kind: 'network', message: 'Network problem. It will retry automatically.' };
  }

  if (text.includes('file_exists') || text.includes('already')) {
    return { kind: 'exists', message: 'That file already exists. Renamed or skipped.' };
  }

  if (
    text.includes('file_') ||
    text.includes('disk') ||
    text.includes('permission') ||
    text.includes('access')
  ) {
    return {
      kind: 'disk',
      message: 'Could not write the file. Check free space and folder permissions.',
    };
  }

  if (
    text.includes('404') ||
    text.includes('not found') ||
    text.includes('invalid') ||
    text.includes('rejected')
  ) {
    return { kind: 'invalid', message: 'This image is no longer available.' };
  }

  return { kind: 'unknown', message: 'Download failed.' };
}
