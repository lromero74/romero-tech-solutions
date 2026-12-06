import { useEffect, useMemo } from 'react';
import {
  hoursToMs,
  resolveViewport,
  viewportToPercent,
  type Viewport,
} from '../../../../utils/metricsHistoryPaging';

interface UseChartEffectsProps {
  showIndicatorsMenu: boolean;
  setShowIndicatorsMenu: (show: boolean) => void;
  indicatorsButtonRef: React.RefObject<HTMLButtonElement>;
  dropdownRef: React.RefObject<HTMLDivElement>;
  selectedTimeWindow: number;
  setCurrentZoom: (zoom: { start: number; end: number } | null) => void;
  setIsInitialRender: (value: boolean) => void;
  zoomTimeoutRef: React.MutableRefObject<NodeJS.Timeout | null>;
  chartData: any[];
  currentZoom: { start: number; end: number } | null;
  isInitialRender: boolean;
  /** Visible window in absolute time; null = newest `selectedTimeWindow` hours, following live data. */
  viewportRef: React.MutableRefObject<Viewport | null>;
}

export const useChartEffects = ({
  showIndicatorsMenu,
  setShowIndicatorsMenu,
  indicatorsButtonRef,
  dropdownRef,
  selectedTimeWindow,
  setCurrentZoom,
  setIsInitialRender,
  zoomTimeoutRef,
  chartData,
  currentZoom,
  isInitialRender,
  viewportRef,
}: UseChartEffectsProps) => {
  // Click-outside detection and scroll handling for dropdown menu
  useEffect(() => {
    if (!showIndicatorsMenu) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        indicatorsButtonRef.current &&
        !indicatorsButtonRef.current.contains(event.target as Node) &&
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      ) {
        setShowIndicatorsMenu(false);
      }
    };

    const handleScroll = () => {
      setShowIndicatorsMenu(false);
    };

    const timeoutId = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside);
      window.addEventListener('scroll', handleScroll, true);
    }, 0);

    return () => {
      clearTimeout(timeoutId);
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [showIndicatorsMenu, indicatorsButtonRef, dropdownRef, setShowIndicatorsMenu]);

  // Handle time window change - reset zoom
  useEffect(() => {
    setCurrentZoom(null);
    setIsInitialRender(true);
  }, [selectedTimeWindow, setCurrentZoom, setIsInitialRender]);

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (zoomTimeoutRef.current) {
        clearTimeout(zoomTimeoutRef.current);
      }
    };
  }, [zoomTimeoutRef]);

  // Zoom range (dataZoom percent of the time axis) derived from the absolute-time viewport, so it
  // survives older chunks being prepended (the axis extent changes, the visible times do not).
  // currentZoom / isInitialRender stay as dependencies: changing them forces a recompute
  // (e.g. "Jump to Now" resets the viewport ref and bumps currentZoom).
  const activeZoomRange = useMemo(() => {
    if (!chartData || chartData.length < 2) return [0, 100] as [number, number];
    const first = new Date(chartData[0].timestamp).getTime();
    const last = new Date(chartData[chartData.length - 1].timestamp).getTime();
    const vp = resolveViewport(viewportRef.current, hoursToMs(selectedTimeWindow), first, last);
    return viewportToPercent(vp, first, last);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartData, selectedTimeWindow, currentZoom, isInitialRender, viewportRef]);

  // Kept for API compatibility: the default (newest window) range.
  const initialZoomRange = activeZoomRange;

  return {
    initialZoomRange,
    activeZoomRange,
  };
};
