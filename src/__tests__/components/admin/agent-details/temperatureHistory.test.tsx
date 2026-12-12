import { describe, it, expect } from '@jest/globals';
import { renderHook } from '@testing-library/react';
import { coerceMetricNumerics } from '../../../../components/admin/agent-details/agentMetricMerge';
import { useChartData } from '../../../../components/admin/MetricsChartECharts/hooks/useChartData';

const START = Date.parse('2026-12-07T00:00:00Z');
const series = (values: number[], stepMs = 5 * 60 * 1000) =>
  values.map((value, i) => ({ timestamp: new Date(START + i * stepMs).toISOString(), value }));

const candlesFor = (data: { timestamp: string; value: number }[]) =>
  renderHook(() =>
    useChartData({
      data,
      unit: '°C',
      averagingMode: 'moving',
      windowSize: 20,
      bandMode: 'dynamic',
      candlestickPeriod: 15,
      activeIndicators: {},
      chartDisplayType: 'candlestick',
    })
  ).result.current;

describe('temperature history coercion', () => {
  it('turns pg NUMERIC strings from aggregated rows into numbers the charts accept', () => {
    const row = coerceMetricNumerics({
      highest_temperature_c: '83.0',
      cpu_temperature_c: '71.4',
      gpu_temperature_c: '55.0',
      motherboard_temperature_c: '40.5',
    } as any) as any;
    expect(row.highest_temperature_c).toBe(83);
    expect(row.cpu_temperature_c).toBe(71.4);
    expect(row.gpu_temperature_c).toBe(55);
    expect(row.motherboard_temperature_c).toBe(40.5);
  });

  it('leaves a missing temperature missing rather than inventing 0', () => {
    const row = coerceMetricNumerics({ cpu_temperature_c: null } as any) as any;
    expect(row.cpu_temperature_c).toBeNull();
    expect('highest_temperature_c' in row).toBe(false);
  });
});

describe('temperature candles', () => {
  it('varying readings give candles with a real high-low range', () => {
    const result = candlesFor(series([55, 70, 94, 60, 62, 88, 90, 57, 66]));
    expect(result.candlestickData).toHaveLength(3);
    expect(result.candlestickData[0].value).toEqual([55, 94, 55, 94]);
    expect(result.stats?.range).toBe(39);
  });

  it('flat readings (what the live-only series held) give the reported zero-range chart', () => {
    const result = candlesFor(series([83, 83, 83], 60 * 1000));
    expect(result.candlestickData).toHaveLength(1);
    expect(result.candlestickData[0].value).toEqual([83, 83, 83, 83]);
    expect(result.stats).toMatchObject({ mean: 83, stdDev: 0, min: 83, max: 83, range: 0 });
  });
});
