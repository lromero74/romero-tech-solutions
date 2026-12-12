import { describe, it, expect, jest } from '@jest/globals';
import { render, renderHook } from '@testing-library/react';

const chartProps: Array<{ title: string; data: { timestamp: string; value: number }[] }> = [];
jest.mock('../../../../components/admin/MetricsChartECharts', () => ({
  __esModule: true,
  default: (props: any) => {
    chartProps.push(props);
    return null;
  },
}));

import { HardwareTemperature } from '../../../../components/admin/agent-details/HardwareTemperature';
import { coerceMetricNumerics } from '../../../../components/admin/agent-details/agentMetricMerge';
import { useChartData } from '../../../../components/admin/MetricsChartECharts/hooks/useChartData';

describe('HardwareTemperature with aggregated history rows', () => {
  it('charts every 5-minute row, as candles with a real range', () => {
    const start = Date.parse('2026-12-07T00:00:00Z');
    // Shape of an aggregated /metrics/history row; pg NUMERIC columns arrive as strings.
    const history = [55, 70, 94, 60, 62, 88].map((temp, i) =>
      coerceMetricNumerics({
        collected_at: new Date(start + i * 5 * 60 * 1000).toISOString(),
        cpu_percent: '10.00',
        highest_temperature_c: temp.toFixed(1),
        cpu_temperature_c: null,
      } as any)
    );

    render(
      <HardwareTemperature
        latestMetrics={{ highest_temperature_c: 88 } as any}
        agent={{ id: 'a1' } as any}
        metricsHistory={history as any}
      />
    );

    const highest = chartProps.find(p => p.title === 'Highest temperature');
    expect(highest?.data.map(d => d.value)).toEqual([55, 70, 94, 60, 62, 88]);
    expect(chartProps.some(p => p.title === 'CPU temperature')).toBe(false);

    const { result } = renderHook(() =>
      useChartData({
        data: highest!.data,
        unit: '°C',
        averagingMode: 'moving',
        windowSize: 20,
        bandMode: 'dynamic',
        candlestickPeriod: 15,
        activeIndicators: {},
        chartDisplayType: 'candlestick',
      })
    );
    expect(result.current.candlestickData.map(c => c.value)).toEqual([
      [55, 94, 55, 94],
      [60, 88, 60, 88],
    ]);
  });
});
