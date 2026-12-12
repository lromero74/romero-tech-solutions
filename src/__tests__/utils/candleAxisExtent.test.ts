import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { TextEncoder, TextDecoder } from 'util';
import { buildChartOption } from '../../components/admin/MetricsChartECharts/utils/buildChartOption';
import { calculateStats, prepareChartData } from '../../utils/metricsStats';

Object.assign(global, { TextEncoder, TextDecoder });
const echarts = require('echarts');

const DAY = 24 * 3600 * 1000;
const START = Date.parse('2026-12-12T17:31:00Z');

beforeEach(() => {
  // jsdom has no canvas; ECharts falls back to estimated text metrics when there is no context.
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

/** The x-axis extent ECharts really computes for `count` flat 15-minute candles. */
function axisSpanMs(chartDisplayType: 'candlestick' | 'heiken-ashi', count: number): number {
  const data = Array.from({ length: count }, (_, i) => ({
    timestamp: new Date(START + i * 15 * 60 * 1000).toISOString(),
    value: 83,
  }));
  const stats = calculateStats(data, 'moving', 20, 'dynamic')!;
  const candles: any[] = data.map(d => ({ timestamp: Date.parse(d.timestamp), value: [83, 83, 83, 83], close: 83 }));
  const option: any = buildChartOption({
    stats, chartData: prepareChartData(data, stats, []), candlestickData: candles, heikenAshiData: candles,
    chartDisplayType, showStdDev: true, dataKey: 'Temp', unit: '°C', isDark: false, activeZoomRange: [0, 100],
    candlestickPeriod: 15, anomalies: [], autoFitYAxis: true, bollingerBands: [], validatedData: data,
    activeIndicators: {}, technicalIndicators: null, candleIndicators: null, color: '#f00', dataGaps: [],
    oscillatorHeights: { main: 60 } as any, containerWidth: 1000,
  });
  const chart = echarts.init(null, undefined, { renderer: 'svg', ssr: true, width: 1000, height: 300 });
  chart.setOption(option);
  const [from, to] = chart.getModel().getComponent('xAxis').axis.scale.getExtent();
  chart.dispose();
  return to - from;
}

describe('candle chart time axis', () => {
  it.each(['candlestick', 'heiken-ashi'] as const)('stays near a lone %s candle instead of spanning years', type => {
    expect(axisSpanMs(type, 1)).toBeLessThanOrEqual(2 * DAY);
  });

  it('keeps hugging the data when there are many candles', () => {
    expect(axisSpanMs('candlestick', 8)).toBeLessThan(3 * 3600 * 1000);
  });
});
