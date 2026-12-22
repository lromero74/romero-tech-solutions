import { readDownloadSizeBytes, formatDownloadSize } from '../../components/admin/agent-details/packageDisplayUtils';

describe('readDownloadSizeBytes', () => {
  it('reads byte fields and ignores non-finite values', () => {
    expect(readDownloadSizeBytes({ download_size_bytes: 1234 })).toBe(1234);
    expect(readDownloadSizeBytes({ size: 2048 })).toBe(2048);
    expect(readDownloadSizeBytes({ download_size_bytes: -5 })).toBeNull();
    expect(readDownloadSizeBytes({ download_size_bytes: NaN })).toBeNull();
  });
  it('converts megabyte fields to bytes', () => {
    expect(readDownloadSizeBytes({ size_mb: 1.5 })).toBe(Math.round(1.5 * 1024 * 1024));
  });
  it('returns null when the row carries no size info', () => {
    expect(readDownloadSizeBytes({ name: 'curl' })).toBeNull();
    expect(readDownloadSizeBytes(null)).toBeNull();
    expect(readDownloadSizeBytes('nope')).toBeNull();
  });
});

describe('formatDownloadSize', () => {
  it('formats human-readable sizes and falls back to an em dash slot', () => {
    expect(formatDownloadSize({ download_size_bytes: 0 })).toBe('0 B');
    expect(formatDownloadSize({ download_size_bytes: 1536 })).toBe('1.5 KB');
    expect(formatDownloadSize({ download_size_bytes: 5 * 1024 * 1024 })).toBe('5 MB');
    expect(formatDownloadSize({})).toBeNull();
  });
});
