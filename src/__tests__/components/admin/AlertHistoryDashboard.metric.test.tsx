import { formatAlertMetric } from '../../../utils/alertMetricLabel';

describe('formatAlertMetric', () => {
  it('labels known metrics with 1-decimal percent', () => {
    expect(formatAlertMetric('memory', 30.52)).toBe('Memory 30.5%');
    expect(formatAlertMetric('cpu', '5')).toBe('CPU 5.0%');
    expect(formatAlertMetric('disk', 59.7)).toBe('Disk 59.7%');
  });
  it('omits the value when not finite', () => {
    expect(formatAlertMetric('cpu', undefined)).toBe('CPU');
    expect(formatAlertMetric('cpu', 'abc')).toBe('CPU');
    expect(formatAlertMetric('cpu', '')).toBe('CPU');
  });
  it('hides unknown metrics', () => {
    expect(formatAlertMetric('gpu', 1)).toBeNull();
    expect(formatAlertMetric(undefined, 1)).toBeNull();
  });
});
