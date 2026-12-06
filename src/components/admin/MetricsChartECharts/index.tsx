import React, { useMemo } from 'react';
import ReactECharts from 'echarts-for-react';
import { themeClasses, useTheme } from '../../../contexts/ThemeContext';
import { useOptionalClientLanguage } from '../../../contexts/ClientLanguageContext';
import type { MetricsChartEChartsProps } from './types';

// Hooks
import { useChartState } from './hooks/useChartState';
import { useChartData } from './hooks/useChartData';
import { useOscillatorHeights } from './hooks/useOscillatorHeights';
import { useChartResize } from './hooks/useChartResize';
import { useChartEffects } from './hooks/useChartEffects';
import { useHistoryPaging } from './hooks/useHistoryPaging';

// Components
import { ChartHeader } from './components/ChartHeader';
import { ChartToolbar } from './components/ChartToolbar';
import { ChartContainer } from './components/ChartContainer';
import { BottomStatsBar } from './components/BottomStatsBar';
import { IndicatorsDropdown } from './components/IndicatorsDropdown';
import { ConfluenceAlerts } from './components/ConfluenceAlerts';

// Utils
import { buildChartOption } from './utils/buildChartOption';
import {
  applyWindowWidth,
  hoursToMs,
  percentToViewport,
  type Viewport,
} from '../../../utils/metricsHistoryPaging';

const MetricsChartECharts: React.FC<MetricsChartEChartsProps> = ({
  data,
  title,
  dataKey,
  unit,
  color = '#3b82f6',
  showStdDev = true,
  showRateOfChange = true,
  height = 300,
  highlightTimeRange = null,
  scrollToTimestamp = null,
  indicatorOverlay = null,
  agentId,
  resourceType,
  historyPaging,
}) => {
  const { isDark } = useTheme();
  const { t } = useOptionalClientLanguage();
  const [containerWidth, setContainerWidth] = React.useState<number>(0);
  const chartRef = React.useRef<ReactECharts>(null);
  // Visible window in absolute time (survives older chunks being prepended). null = follow newest data.
  const viewportRef = React.useRef<Viewport | null>(null);

  // Initialize all state (with persistence if agentId and resourceType are provided)
  const chartState = useChartState({ initialHeight: height, agentId, resourceType });

  // Calculate all data
  const chartDataResults = useChartData({
    data,
    unit,
    averagingMode: chartState.averagingMode,
    windowSize: chartState.windowSize,
    bandMode: chartState.bandMode,
    candlestickPeriod: chartState.candlestickPeriod,
    activeIndicators: chartState.activeIndicators,
    chartDisplayType: chartState.chartDisplayType,
  });

  // Filter anomalies based on severity
  const filteredAnomalies = useMemo(() => {
    if (chartState.anomalySeverityFilter === 'severe') {
      return chartDataResults.anomalies.filter(a => a.severity === 'severe');
    }
    return chartDataResults.anomalies;
  }, [chartDataResults.anomalies, chartState.anomalySeverityFilter]);

  // Setup oscillator height management
  useOscillatorHeights({
    activeIndicators: chartState.activeIndicators,
    setOscillatorHeights: chartState.setOscillatorHeights,
  });

  // Setup resize handling
  const { handleResizeMouseDown } = useChartResize({
    isDragging: chartState.isDragging,
    setIsDragging: chartState.setIsDragging,
    chartContainerRef: chartState.chartContainerRef,
    dragOffsetRef: chartState.dragOffsetRef,
    oscillatorHeights: chartState.oscillatorHeights,
    setOscillatorHeights: chartState.setOscillatorHeights,
    setChartHeight: chartState.setChartHeight,
    activeIndicators: chartState.activeIndicators,
  });

  // Setup effects (click-outside, zoom, etc.)
  const { activeZoomRange } = useChartEffects({
    showIndicatorsMenu: chartState.showIndicatorsMenu,
    setShowIndicatorsMenu: chartState.setShowIndicatorsMenu,
    indicatorsButtonRef: chartState.indicatorsButtonRef,
    dropdownRef: chartState.dropdownRef,
    selectedTimeWindow: chartState.selectedTimeWindow,
    setCurrentZoom: chartState.setCurrentZoom,
    setIsInitialRender: chartState.setIsInitialRender,
    zoomTimeoutRef: chartState.zoomTimeoutRef,
    chartData: chartDataResults.chartData,
    currentZoom: chartState.currentZoom,
    isInitialRender: chartState.isInitialRender,
    viewportRef,
  });

  // Older-history paging: asks the parent for older chunks when the left edge nears the boundary
  const { scheduleCheck: scheduleHistoryCheck } = useHistoryPaging({
    paging: historyPaging,
    chartData: chartDataResults.chartData,
    selectedTimeWindow: chartState.selectedTimeWindow,
    viewportRef,
  });
  const chartDataRef = React.useRef(chartDataResults.chartData);
  chartDataRef.current = chartDataResults.chartData;

  // Track container width for dynamic candle sizing
  React.useEffect(() => {
    const container = chartState.chartContainerRef.current;
    if (!container) return;

    const updateWidth = () => {
      const width = container.getBoundingClientRect().width;
      setContainerWidth(width);
    };

    // Initial measurement
    updateWidth();

    // Track resize
    const resizeObserver = new ResizeObserver(updateWidth);
    resizeObserver.observe(container);

    return () => resizeObserver.disconnect();
  }, [chartState.chartContainerRef]);

  // Force ECharts resize when oscillator heights change (critical for 4+ indicators)
  React.useEffect(() => {
    const activeIndicatorCount = Object.values(chartState.activeIndicators).filter(Boolean).length;

    // When there are multiple indicators (especially 4+), ECharts needs explicit resize
    if (activeIndicatorCount > 0 && chartRef.current) {
      const echartsInstance = chartRef.current.getEchartsInstance();
      if (echartsInstance) {
        // Debounce resize calls during drag operations to avoid null value errors
        const timeoutId = setTimeout(() => {
          requestAnimationFrame(() => {
            echartsInstance.resize();
          });
        }, chartState.isDragging ? 50 : 0); // 50ms debounce while dragging, immediate otherwise

        return () => clearTimeout(timeoutId);
      }
    }
  }, [chartState.oscillatorHeights, chartState.activeIndicators, chartState.isDragging]);

  // Handle navigation context (scroll to timestamp, highlight range, enable indicator)
  React.useEffect(() => {
    if (scrollToTimestamp && chartDataResults.chartData.length > 0) {
      console.log('📍 Scrolling to timestamp:', scrollToTimestamp);

      const targetTime = new Date(scrollToTimestamp).getTime();
      const dataIndex = chartDataResults.chartData.findIndex(d =>
        new Date(d.timestamp).getTime() >= targetTime
      );

      if (dataIndex !== -1) {
        // Calculate zoom range to center on this timestamp (±30 minutes)
        const windowMs = 30 * 60 * 1000; // 30 minutes
        const startTime = targetTime - windowMs;
        const endTime = targetTime + windowMs;

        // Absolute-time viewport (the chart derives dataZoom percentages from it)
        viewportRef.current = { startMs: startTime, endMs: endTime, follow: false };
        chartState.setCurrentZoom({
          start: startTime,
          end: endTime,
        });

        console.log('✅ Zoomed to timestamp:', {
          targetTime: new Date(targetTime).toISOString(),
          startTime: new Date(startTime).toISOString(),
          endTime: new Date(endTime).toISOString(),
        });
      }
    }
  }, [scrollToTimestamp, chartDataResults.chartData, chartState]);

  // Handle indicator overlay from navigation
  React.useEffect(() => {
    if (indicatorOverlay) {
      console.log('📊 Enabling indicator overlay:', indicatorOverlay);

      // Map indicator names to chart state keys
      const indicatorMap: Record<string, keyof ActiveIndicators> = {
        'RSI': 'rsi',
        'Stochastic': 'stochastic',
        'Williams %R': 'williamsR',
        'MACD': 'macd',
        'ROC': 'roc',
        'ATR': 'atr',
      };

      const indicatorKey = indicatorMap[indicatorOverlay];
      if (indicatorKey && !chartState.activeIndicators[indicatorKey]) {
        chartState.setActiveIndicators(prev => ({
          ...prev,
          [indicatorKey]: true,
        }));
        console.log('✅ Enabled indicator:', indicatorKey);
      }
    }
  }, [indicatorOverlay, chartState]);


  // Build ECharts option
  const option = useMemo(() => {
    return buildChartOption({
      stats: chartDataResults.stats,
      chartData: chartDataResults.chartData,
      candlestickData: chartDataResults.candlestickData,
      heikenAshiData: chartDataResults.heikenAshiData,
      chartDisplayType: chartState.chartDisplayType,
      showStdDev,
      dataKey,
      unit,
      isDark,
      activeZoomRange,
      candlestickPeriod: chartState.candlestickPeriod,
      anomalies: chartDataResults.anomalies,
      autoFitYAxis: chartState.autoFitYAxis,
      bollingerBands: chartDataResults.bollingerBands,
      validatedData: chartDataResults.validatedData,
      activeIndicators: chartState.activeIndicators,
      technicalIndicators: chartDataResults.technicalIndicators,
      candleIndicators: chartDataResults.candleIndicators,
      color,
      dataGaps: chartDataResults.dataGaps,
      oscillatorHeights: chartState.oscillatorHeights,
      highlightTimeRange, // Add highlight time range for alert navigation
      containerWidth, // Add container width for dynamic candle sizing
    });
  }, [
    chartDataResults.stats,
    chartDataResults.chartData,
    chartDataResults.candlestickData,
    chartDataResults.heikenAshiData,
    chartDataResults.anomalies,
    chartDataResults.bollingerBands,
    chartDataResults.validatedData,
    chartDataResults.technicalIndicators,
    chartDataResults.candleIndicators,
    chartDataResults.dataGaps,
    chartState.chartDisplayType,
    chartState.candlestickPeriod,
    chartState.autoFitYAxis,
    chartState.activeIndicators,
    chartState.oscillatorHeights,
    showStdDev,
    dataKey,
    unit,
    isDark,
    activeZoomRange,
    color,
    highlightTimeRange, // Include in dependencies
    containerWidth, // Include in dependencies for dynamic sizing
  ]);

  // Memoize chart events
  const onChartEvents = useMemo(() => ({
    dataZoom: (params: any) => {
      // ECharts applies the zoom itself; we only remember the visible window in absolute time so
      // rebuilds (live data, prepended older chunks) keep it, and check whether to load older data.
      const z = params && Array.isArray(params.batch) ? params.batch[0] : params;
      const data = chartDataRef.current;
      if (!z || typeof z.start !== 'number' || typeof z.end !== 'number' || data.length < 2) return;
      const first = new Date(data[0].timestamp).getTime();
      const last = new Date(data[data.length - 1].timestamp).getTime();
      viewportRef.current = percentToViewport(z.start, z.end, first, last);
      scheduleHistoryCheck();
    },
  }), [scheduleHistoryCheck]);

  // Memoize the chart element
  const chartElement = useMemo(() => (
    <ReactECharts
      ref={chartRef}
      option={option}
      style={{ height: `${chartState.chartHeight}px` }}
      opts={{ renderer: 'canvas' }}
      notMerge={true} // Force complete chart rebuild when indicators change
      lazyUpdate={false} // Always update immediately for smooth resizing
      onEvents={onChartEvents}
    />
  ), [option, chartState.chartHeight, onChartEvents]);

  // Handle indicators dropdown toggle
  const handleToggleIndicatorsMenu = () => {
    if (!chartState.showIndicatorsMenu && chartState.indicatorsButtonRef.current) {
      const rect = chartState.indicatorsButtonRef.current.getBoundingClientRect();
      chartState.setDropdownPosition({
        top: rect.bottom + 8,
        left: rect.left,
        right: window.innerWidth - rect.right,
      });
    }
    chartState.setShowIndicatorsMenu(!chartState.showIndicatorsMenu);
  };

  // Handle indicator toggle
  const handleToggleIndicator = (key: keyof typeof chartState.activeIndicators) => {
    chartState.setActiveIndicators(prev => ({ ...prev, [key]: !prev[key] }));
  };

  // Time window buttons mean "visible width": keep the right edge, set the width
  const handleTimeWindowChange = (windowHours: number) => {
    const data = chartDataRef.current;
    if (data.length > 0) {
      const last = new Date(data[data.length - 1].timestamp).getTime();
      viewportRef.current = applyWindowWidth(viewportRef.current, hoursToMs(windowHours), last);
    }
    chartState.setSelectedTimeWindow(windowHours);
  };

  // Handle jump to now
  const handleJumpToNow = () => {
    // Back to following the newest data with the selected width
    viewportRef.current = null;
    chartState.setCurrentZoom({ start: 0, end: 100 }); // bumps state so the zoom range is recomputed
    chartState.setIsInitialRender(false);
  };

  // Early returns for edge cases
  if (!data || data.length === 0) {
    return (
      <div className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg p-6`}>
        <h4 className={`text-md font-semibold ${themeClasses.text.primary} mb-4`}>{title}</h4>
        <div className="text-center py-8">
          <p className={themeClasses.text.tertiary}>No data available</p>
        </div>
      </div>
    );
  }

  if (!chartDataResults.stats) {
    return null;
  }

  return (
    <div className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg overflow-hidden`}>
      {/* Header */}
      <ChartHeader
        title={title}
        unit={unit}
        stats={chartDataResults.stats}
        autoFitYAxis={chartState.autoFitYAxis}
        onToggleAutoFit={() => chartState.setAutoFitYAxis(!chartState.autoFitYAxis)}
        onReset={chartState.resetToDefaults}
        onJumpToNow={handleJumpToNow}
      />

      {/* Toolbar */}
      <ChartToolbar
        chartDisplayType={chartState.chartDisplayType}
        onChartTypeChange={chartState.setChartDisplayType}
        candlestickPeriod={chartState.candlestickPeriod}
        onCandlestickPeriodChange={chartState.setCandlestickPeriod}
        selectedTimeWindow={chartState.selectedTimeWindow}
        onTimeWindowChange={handleTimeWindowChange}
        activeIndicators={chartState.activeIndicators}
        showIndicatorsMenu={chartState.showIndicatorsMenu}
        onToggleIndicatorsMenu={handleToggleIndicatorsMenu}
        indicatorsButtonRef={chartState.indicatorsButtonRef}
      />

      {/* Indicators Dropdown */}
      <IndicatorsDropdown
        show={chartState.showIndicatorsMenu}
        dropdownPosition={chartState.dropdownPosition}
        dropdownRef={chartState.dropdownRef}
        activeIndicators={chartState.activeIndicators}
        onToggleIndicator={handleToggleIndicator}
      />

      {/* Confluence Alerts */}
      {chartDataResults.confluenceAlerts && chartDataResults.confluenceAlerts.length > 0 && (
        <ConfluenceAlerts alerts={chartDataResults.confluenceAlerts} />
      )}

      {/* Chart */}
      <div className="relative">
        <ChartContainer
          chartElement={chartElement}
          chartContainerRef={chartState.chartContainerRef}
          activeIndicators={chartState.activeIndicators}
          oscillatorHeights={chartState.oscillatorHeights}
          isDragging={chartState.isDragging}
          handleResizeMouseDown={handleResizeMouseDown}
        />
        {/* Older-history status at the left edge (does not intercept pointer events) */}
        {historyPaging && (historyPaging.isLoading || historyPaging.failed) && (
          <div
            role="status"
            aria-live="polite"
            className={`absolute left-2 top-2 z-10 flex items-center gap-2 rounded px-2 py-1 text-xs pointer-events-none ${themeClasses.bg.card} ${themeClasses.text.secondary} ${themeClasses.shadow.md}`}
          >
            {historyPaging.isLoading && (
              <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
            )}
            <span>
              {historyPaging.isLoading
                ? t('agentDetails.chart.loadingOlder', undefined, 'Loading older data...')
                : t('agentDetails.chart.loadOlderFailed', undefined, 'Could not load older data. Pan again to retry.')}
            </span>
          </div>
        )}
      </div>

      {/* Bottom Stats Bar */}
      <BottomStatsBar
        stats={chartDataResults.stats}
        unit={unit}
        showRateOfChange={showRateOfChange}
      />
    </div>
  );
};

export default MetricsChartECharts;
