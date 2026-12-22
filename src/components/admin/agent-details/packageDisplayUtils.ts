// Shared display helpers for package rows (PackageManagerStatus + OSPatchStatus).
// Reads the download-size fields the agent may report on outdated package
// rows. Older agents omit them entirely — callers render "—" in that case.

/** Raw byte count when the row carries one, otherwise null. */
export function readDownloadSizeBytes(pkg: any): number | null {
  if (!pkg || typeof pkg !== 'object') return null;
  const candidates = [
    pkg.download_size_bytes,
    pkg.download_size,
    pkg.size_bytes,
    pkg.size,
  ];
  for (const v of candidates) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
  }
  // Agent inventory reports MB in places; outdated rows may follow suit.
  const mbCandidates = [pkg.size_mb, pkg.download_size_mb];
  for (const v of mbCandidates) {
    const n = typeof v === 'string' ? Number(v) : v;
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) return Math.round(n * 1024 * 1024);
  }
  return null;
}

/** Human-readable size, or null when the row carries no size info. */
export function formatDownloadSize(pkg: any): string | null {
  const bytes = readDownloadSizeBytes(pkg);
  if (bytes === null) return null;
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unit]}`;
}
