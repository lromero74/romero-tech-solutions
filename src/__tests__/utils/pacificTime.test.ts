import { pacificLocalInputToUtcIso, toPacificLocalInput, formatPacific } from '../../utils/pacificTime';

describe('pacificTime', () => {
  it('converts Pacific wall clock to the right UTC instant in summer (PDT) and winter (PST)', () => {
    expect(pacificLocalInputToUtcIso('2026-07-12T09:00')).toBe('2026-07-12T16:00:00.000Z');
    expect(pacificLocalInputToUtcIso('2026-01-12T09:00')).toBe('2026-01-12T17:00:00.000Z');
  });
  it('is stable across the DST switch days', () => {
    expect(pacificLocalInputToUtcIso('2026-03-08T01:30')).toBe('2026-03-08T09:30:00.000Z'); // PST
    expect(pacificLocalInputToUtcIso('2026-03-08T03:30')).toBe('2026-03-08T10:30:00.000Z'); // PDT
    expect(pacificLocalInputToUtcIso('2026-11-01T00:30')).toBe('2026-11-01T07:30:00.000Z'); // PDT
    expect(pacificLocalInputToUtcIso('2026-11-01T02:30')).toBe('2026-11-01T10:30:00.000Z'); // PST
  });
  it('rejects a wall time that does not exist (spring-forward gap) and malformed input', () => {
    expect(pacificLocalInputToUtcIso('2026-03-08T02:30')).toBeNull();
    expect(pacificLocalInputToUtcIso('')).toBeNull();
    expect(pacificLocalInputToUtcIso('2026-13-40T99:99')).toBeNull();
    expect(pacificLocalInputToUtcIso('2026-07-12 09:00')).toBeNull();
  });
  it('an ambiguous fall-back time resolves to its first occurrence (PDT)', () => {
    expect(pacificLocalInputToUtcIso('2026-11-01T01:30')).toBe('2026-11-01T08:30:00.000Z');
  });
  it('round-trips and formats in Pacific regardless of the host zone', () => {
    expect(toPacificLocalInput('2026-07-12T16:00:00Z')).toBe('2026-07-12T09:00');
    expect(toPacificLocalInput('2026-01-12T17:00:00Z')).toBe('2026-01-12T09:00');
    expect(formatPacific('2026-07-12T16:00:00Z')).toBe('Jul 12, 2026, 9:00 AM');
    expect(toPacificLocalInput('garbage')).toBe('');
  });
});
