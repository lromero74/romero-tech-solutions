/**
 * Pacific wall-clock <-> UTC instant helpers (DST-safe, independent of the browser's time zone).
 * Service-hour tiers and time entries are reasoned about in Pacific time (see CLAUDE.md DST rule),
 * so never build an instant from `new Date('YYYY-MM-DDTHH:mm')`, which uses the browser-local zone.
 */

const PACIFIC_TZ = 'America/Los_Angeles';
const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const HOUR_MS = 3600000;

const partsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: PACIFIC_TZ, hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
});

/** Pacific wall clock of an instant as 'YYYY-MM-DDTHH:mm' (datetime-local format). */
export function toPacificLocalInput(instant: Date | string): string {
  const d = typeof instant === 'string' ? new Date(instant) : instant;
  if (Number.isNaN(d.getTime())) return '';
  const p: Record<string, string> = {};
  for (const part of partsFormatter.formatToParts(d)) p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/**
 * Pacific wall clock 'YYYY-MM-DDTHH:mm' -> UTC ISO instant ('...Z'), or null if the input is malformed
 * or names a wall time that does not exist (spring-forward gap). An ambiguous time (fall-back repeat)
 * resolves to its first occurrence (PDT).
 */
export function pacificLocalInputToUtcIso(local: string): string | null {
  const m = LOCAL_RE.exec(local);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  if (Number.isNaN(asUtc)) return null;
  // Pacific is UTC-7 (PDT) or UTC-8 (PST): the right instant is whichever candidate round-trips.
  for (const offsetHours of [7, 8]) {
    const candidate = new Date(asUtc + offsetHours * HOUR_MS);
    if (toPacificLocalInput(candidate) === local) return candidate.toISOString();
  }
  return null;
}

/** Display an instant in Pacific time, e.g. 'Dec 5, 2026, 7:00 AM'. */
export function formatPacific(instant: Date | string): string {
  const d = typeof instant === 'string' ? new Date(instant) : instant;
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: PACIFIC_TZ, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'
  }).format(d);
}
