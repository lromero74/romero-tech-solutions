import React, { useState, useEffect, useRef } from 'react';
import { AlertTriangle, Filter, CheckCircle, XCircle, Clock, Trash2, Eye } from 'lucide-react';
import { themeClasses } from '../../contexts/ThemeContext';
import api from '../../services/apiService';
import AlertListItem from '../shared/AlertListItem';
import AlertLayoutSwitcher from '../shared/AlertLayoutSwitcher';
import { useAlertLayout } from '../../hooks/useAlertLayout';
import AlertIncidents from './AlertIncidents';

interface AlertHistoryDashboardProps {
  onNavigateToConfiguration?: () => void;
  onNavigateToAgent?: (context: {
    agentId: string;
    resource: 'cpu' | 'memory' | 'disk';
    timestamp: string;
    indicator?: string;
    alertId?: number;
  }) => void;
}

interface AlertHistoryItem {
  id: number;
  agent_id: string;
  agent_name?: string;
  configuration_id: number;
  alert_name: string;
  alert_type: string;
  severity: string;
  metric_type?: string;
  metric_value?: number | string;
  indicator_count: number;
  contributing_indicators: any;
  metric_values: any;
  triggered_at: string;
  acknowledged_at?: string;
  acknowledged_by?: string;
  resolved_at?: string;
  resolved_by?: string;
  notes?: string;
}

interface AlertStats {
  total: number;
  active: number;
  acknowledged: number;
  resolved: number;
  by_severity: {
    low: number;
    medium: number;
    high: number;
    critical: number;
  };
}

// Cache alerts and stats outside component to persist across unmounts
let cachedAlerts: AlertHistoryItem[] | null = null;
let cachedStats: AlertStats | null = null;
let cacheTimestamp: number | null = null;
const CACHE_DURATION = 30 * 1000; // 30 seconds (shorter for real-time alert data)

const AlertHistoryDashboard: React.FC<AlertHistoryDashboardProps> = ({ onNavigateToAgent, onNavigateToConfiguration }) => {
  const [alerts, setAlerts] = useState<AlertHistoryItem[]>(cachedAlerts || []);
  const [stats, setStats] = useState<AlertStats | null>(cachedStats);
  const [loading, setLoading] = useState(!cachedAlerts);
  const [error, setError] = useState<string | null>(null);
  const hasLoadedRef = useRef(false);
  const [reloadTrigger, setReloadTrigger] = useState(0); // Force reload when this changes

  // Filters
  const [filters, setFilters] = useState({
    agentId: '',
    severity: '',
    alertType: '',
    acknowledged: '',
    resolved: 'false', // Default to showing only unresolved alerts
    startDate: '',
    endDate: '',
  });

  const [showFilters, setShowFilters] = useState(false);
  const [layout, setLayout] = useAlertLayout();

  // Check if filters are empty (default state)
  const hasActiveFilters = Object.values(filters).some(v => v);

  useEffect(() => {
    // Determine if this is a background refresh (reloadTrigger > 0) or initial load
    const isBackgroundRefresh = reloadTrigger > 0;

    // If filters are active, always reload (no caching with filters)
    if (hasActiveFilters) {
      loadAlerts(!isBackgroundRefresh); // Don't show spinner on background refresh
      loadStats();
      return;
    }

    // For default view (no filters), use cache if valid
    const isCacheValid = cachedAlerts && cacheTimestamp && (Date.now() - cacheTimestamp < CACHE_DURATION);

    if (!isCacheValid && !hasLoadedRef.current) {
      hasLoadedRef.current = true;
      loadAlerts(true); // Show spinner on initial load
      loadStats();
    } else if (isCacheValid && !isBackgroundRefresh) {
      // Use cached data immediately only if not a background refresh
      setAlerts(cachedAlerts!);
      setStats(cachedStats);
      setLoading(false);
    } else if (isBackgroundRefresh) {
      // Background refresh - don't show loading spinner
      loadAlerts(false);
      loadStats();
    }
  }, [filters, hasActiveFilters, reloadTrigger]);

  // Listen for real-time alert notifications via CustomEvent
  useEffect(() => {
    const handleAlertCreated = (event: Event) => {
      const customEvent = event as CustomEvent;
      console.log('📬 Alert notification received in AlertHistoryDashboard:', customEvent.detail);

      const newAlert = customEvent.detail;

      // Optimistic update: Add new alert to UI immediately
      setAlerts(prevAlerts => [newAlert, ...prevAlerts]);

      // Invalidate cache and trigger background refresh
      cachedAlerts = null;
      cachedStats = null;
      cacheTimestamp = null;
      setReloadTrigger(prev => prev + 1);
    };

    window.addEventListener('alert:created', handleAlertCreated);
    return () => window.removeEventListener('alert:created', handleAlertCreated);
  }, []);

  const loadAlerts = async (showLoadingSpinner = true) => {
    try {
      if (showLoadingSpinner) {
        setLoading(true);
      }
      setError(null);

      const params = new URLSearchParams();
      if (filters.agentId) params.append('agent_id', filters.agentId);
      if (filters.severity) params.append('severity', filters.severity);
      if (filters.alertType) params.append('alert_type', filters.alertType);
      if (filters.acknowledged) params.append('acknowledged', filters.acknowledged);
      if (filters.resolved) params.append('resolved', filters.resolved);
      if (filters.startDate) params.append('start_date', filters.startDate);
      if (filters.endDate) params.append('end_date', filters.endDate);

      const response = await api.get(`/admin/alerts/history?${params.toString()}`);
      const data = response.data;

      setAlerts(data);

      // Only cache if no filters are active
      if (!hasActiveFilters) {
        cachedAlerts = data;
        cacheTimestamp = Date.now();
      }
    } catch (err: any) {
      console.error('Failed to load alert history:', err);
      setError(err.response?.data?.message || 'Failed to load alert history');
    } finally {
      if (showLoadingSpinner) {
        setLoading(false);
      }
    }
  };

  const loadStats = async () => {
    try {
      const response = await api.get('/admin/alerts/stats');
      const data = response.data;

      setStats(data);

      // Only cache if no filters are active
      if (!hasActiveFilters) {
        cachedStats = data;
      }
    } catch (err) {
      console.error('Failed to load alert stats:', err);
    }
  };

  const handleAcknowledge = async (alertId: number) => {
    // Optimistic update: Update UI immediately
    setAlerts(prevAlerts =>
      prevAlerts.map(alert =>
        alert.id === alertId
          ? { ...alert, acknowledged_at: new Date().toISOString() }
          : alert
      )
    );

    try {
      await api.post(`/admin/alerts/history/${alertId}/acknowledge`, {
        notes: 'Acknowledged via dashboard',
      });

      // Invalidate cache and trigger background refresh
      cachedAlerts = null;
      cachedStats = null;
      cacheTimestamp = null;
      setReloadTrigger(prev => prev + 1);
    } catch (err: any) {
      console.error('Failed to acknowledge alert:', err);
      alert(err.response?.data?.message || 'Failed to acknowledge alert');

      // Rollback on error: reload to restore correct state
      setReloadTrigger(prev => prev + 1);
    }
  };

  const handleResolve = async (alertId: number) => {
    // Optimistic update: Update UI immediately
    setAlerts(prevAlerts =>
      prevAlerts.map(alert =>
        alert.id === alertId
          ? { ...alert, resolved_at: new Date().toISOString() }
          : alert
      )
    );

    try {
      await api.post(`/admin/alerts/history/${alertId}/resolve`, {
        notes: 'Resolved via dashboard',
      });

      // Invalidate cache and trigger background refresh
      cachedAlerts = null;
      cachedStats = null;
      cacheTimestamp = null;
      setReloadTrigger(prev => prev + 1);
    } catch (err: any) {
      console.error('Failed to resolve alert:', err);
      alert(err.response?.data?.message || 'Failed to resolve alert');

      // Rollback on error: reload to restore correct state
      setReloadTrigger(prev => prev + 1);
    }
  };

  const handleTriggerTestAlert = async () => {
    try {
      const response = await api.post('/admin/alerts/test/trigger');
      console.log('✅ Test alert triggered:', response.data);

      // Note: WebSocket will handle the real-time update via alert:created event
      // No need to manually reload here as the event listener will trigger it
    } catch (err: any) {
      console.error('Failed to trigger test alert:', err);
      alert(err.response?.data?.message || 'Failed to trigger test alert');
    }
  };

  const handleDelete = async (alertId: number) => {
    if (!confirm('Are you sure you want to delete this test alert? This action cannot be undone.')) {
      return;
    }

    // Optimistic update: Remove from UI immediately
    setAlerts(prevAlerts => prevAlerts.filter(a => a.id !== alertId));

    try {
      await api.delete(`/admin/alerts/history/${alertId}`);
      console.log('✅ Test alert deleted:', alertId);

      // Invalidate cache and trigger background refresh
      cachedAlerts = null;
      cachedStats = null;
      cacheTimestamp = null;
      setReloadTrigger(prev => prev + 1);
    } catch (err: any) {
      console.error('Failed to delete alert:', err);
      alert(err.response?.data?.message || 'Failed to delete alert');

      // Rollback on error: reload to restore correct state
      setReloadTrigger(prev => prev + 1);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3" data-testid="alert-history-header">
        <div className="flex items-center min-w-0">
          <AlertTriangle className="w-8 h-8 text-orange-500 mr-3 shrink-0" />
          <div className="min-w-0">
            <h1 className={`text-xl sm:text-2xl font-bold break-words ${themeClasses.text.primary}`}>
              Alert History
            </h1>
            <p className={`text-sm ${themeClasses.text.secondary}`}>
              Monitor and manage indicator confluence alerts
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2" data-testid="alert-history-header-actions">
          <AlertLayoutSwitcher value={layout} onChange={setLayout} />
          <button
            onClick={handleTriggerTestAlert}
            className="inline-flex items-center min-h-[40px] px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-orange-600 hover:bg-orange-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-orange-500"
          >
            <AlertTriangle className="w-4 h-4 mr-2" />
            Trigger Test Alert
          </button>
          <button
            onClick={() => setShowFilters(!showFilters)}
            className={`inline-flex items-center min-h-[40px] px-4 py-2 border ${themeClasses.border.primary} rounded-md ${themeClasses.text.secondary} ${themeClasses.bg.primary} hover:bg-gray-100 dark:hover:bg-gray-700`}
          >
            <Filter className="w-4 h-4 mr-2" />
            {showFilters ? 'Hide Filters' : 'Show Filters'}
          </button>
        </div>
      </div>

      {/* Statistics Cards */}
      {stats && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4" data-testid="alert-stats">
          <div className={`${themeClasses.bg.card} rounded-lg p-4 border ${themeClasses.border.primary}`}>
            <div className="flex items-center justify-between">
              <div>
                <p className={`text-sm ${themeClasses.text.secondary}`}>Total Alerts</p>
                <p className={`text-2xl font-bold ${themeClasses.text.primary}`}>{stats.total}</p>
              </div>
              <AlertTriangle className="w-8 h-8 text-gray-400" />
            </div>
          </div>

          <div className={`${themeClasses.bg.card} rounded-lg p-4 border ${themeClasses.border.primary}`}>
            <div className="flex items-center justify-between">
              <div>
                <p className={`text-sm ${themeClasses.text.secondary}`}>Active</p>
                <p className={`text-2xl font-bold text-red-600 dark:text-red-400`} data-testid="stat-value-active">{stats.active}</p>
              </div>
              <Clock className="w-8 h-8 text-red-400" />
            </div>
          </div>

          <div className={`${themeClasses.bg.card} rounded-lg p-4 border ${themeClasses.border.primary}`}>
            <div className="flex items-center justify-between">
              <div>
                <p className={`text-sm ${themeClasses.text.secondary}`}>Acknowledged</p>
                <p className={`text-2xl font-bold text-yellow-600 dark:text-yellow-400`} data-testid="stat-value-acknowledged">{stats.acknowledged}</p>
              </div>
              <Eye className="w-8 h-8 text-yellow-400" data-testid="stat-icon-acknowledged" />
            </div>
          </div>

          <div className={`${themeClasses.bg.card} rounded-lg p-4 border ${themeClasses.border.primary}`}>
            <div className="flex items-center justify-between">
              <div>
                <p className={`text-sm ${themeClasses.text.secondary}`}>Resolved</p>
                <p className={`text-2xl font-bold text-green-600 dark:text-green-400`} data-testid="stat-value-resolved">{stats.resolved}</p>
              </div>
              <CheckCircle className="w-8 h-8 text-green-400" data-testid="stat-icon-resolved" />
            </div>
          </div>
        </div>
      )}

      {/* Filters Panel */}
      {showFilters && (
        <div className={`${themeClasses.bg.card} rounded-lg p-4 border ${themeClasses.border.primary}`}>
          <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-4 gap-4">
            <div>
              <label className={`block text-sm font-medium ${themeClasses.text.secondary} mb-2`}>
                Severity
              </label>
              <select
                value={filters.severity}
                onChange={(e) => setFilters({ ...filters, severity: e.target.value })}
                className={`block w-full rounded-md shadow-sm focus:ring-blue-500 focus:border-blue-500 ${themeClasses.bg.primary} ${themeClasses.text.primary} border ${themeClasses.border.primary}`}
              >
                <option value="">All Severities</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>

            <div>
              <label className={`block text-sm font-medium ${themeClasses.text.secondary} mb-2`}>
                Alert Type
              </label>
              <select
                value={filters.alertType}
                onChange={(e) => setFilters({ ...filters, alertType: e.target.value })}
                className={`block w-full rounded-md shadow-sm focus:ring-blue-500 focus:border-blue-500 ${themeClasses.bg.primary} ${themeClasses.text.primary} border ${themeClasses.border.primary}`}
              >
                <option value="">All Types</option>
                <option value="high_utilization">High Utilization</option>
                <option value="low_utilization">Low Utilization</option>
                <option value="rising_trend">Rising Trend</option>
                <option value="declining_trend">Declining Trend</option>
                <option value="volatility_spike">Volatility Spike</option>
              </select>
            </div>

            <div>
              <label className={`block text-sm font-medium ${themeClasses.text.secondary} mb-2`}>
                Status
              </label>
              <select
                value={filters.acknowledged}
                onChange={(e) => setFilters({ ...filters, acknowledged: e.target.value, resolved: '' })}
                className={`block w-full rounded-md shadow-sm focus:ring-blue-500 focus:border-blue-500 ${themeClasses.bg.primary} ${themeClasses.text.primary} border ${themeClasses.border.primary}`}
              >
                <option value="">All Statuses</option>
                <option value="false">Unacknowledged</option>
                <option value="true">Acknowledged</option>
              </select>
            </div>

            <div>
              <label className={`block text-sm font-medium ${themeClasses.text.secondary} mb-2`}>
                Resolution
              </label>
              <select
                value={filters.resolved}
                onChange={(e) => setFilters({ ...filters, resolved: e.target.value })}
                className={`block w-full rounded-md shadow-sm focus:ring-blue-500 focus:border-blue-500 ${themeClasses.bg.primary} ${themeClasses.text.primary} border ${themeClasses.border.primary}`}
              >
                <option value="">All</option>
                <option value="false">Unresolved</option>
                <option value="true">Resolved</option>
              </select>
            </div>

            <div>
              <label className={`block text-sm font-medium ${themeClasses.text.secondary} mb-2`}>
                Start Date
              </label>
              <input
                type="datetime-local"
                value={filters.startDate}
                onChange={(e) => setFilters({ ...filters, startDate: e.target.value })}
                className={`block w-full rounded-md shadow-sm focus:ring-blue-500 focus:border-blue-500 ${themeClasses.bg.primary} ${themeClasses.text.primary} border ${themeClasses.border.primary}`}
              />
            </div>

            <div>
              <label className={`block text-sm font-medium ${themeClasses.text.secondary} mb-2`}>
                End Date
              </label>
              <input
                type="datetime-local"
                value={filters.endDate}
                onChange={(e) => setFilters({ ...filters, endDate: e.target.value })}
                className={`block w-full rounded-md shadow-sm focus:ring-blue-500 focus:border-blue-500 ${themeClasses.bg.primary} ${themeClasses.text.primary} border ${themeClasses.border.primary}`}
              />
            </div>

            <div className="flex items-end">
              <button
                onClick={() => setFilters({
                  agentId: '',
                  severity: '',
                  alertType: '',
                  acknowledged: '',
                  resolved: '',
                  startDate: '',
                  endDate: '',
                })}
                className={`w-full px-4 py-2 text-sm font-medium rounded-md ${themeClasses.text.secondary} ${themeClasses.bg.primary} border ${themeClasses.border.primary} hover:bg-gray-100 dark:hover:bg-gray-700`}
              >
                Clear Filters
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Error Message */}
      {error && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
          <p className="text-sm text-red-800 dark:text-red-200">{error}</p>
        </div>
      )}

      {/* Alert List */}
      {loading ? (
        <div className={`${themeClasses.bg.card} rounded-lg p-8 text-center border ${themeClasses.border.primary}`}>
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className={themeClasses.text.secondary}>Loading alerts...</p>
        </div>
      ) : alerts.length === 0 ? (
        <div className={`${themeClasses.bg.card} rounded-lg p-8 text-center border ${themeClasses.border.primary}`}>
          <AlertTriangle className="w-16 h-16 text-gray-400 mx-auto mb-4" />
          <p className={`text-lg font-medium ${themeClasses.text.primary} mb-2`}>No alerts found</p>
          <p className={themeClasses.text.secondary}>
            {Object.values(filters).some(v => v)
              ? 'Try adjusting your filters'
              : 'Alerts will appear here when indicators detect confluence conditions'
            }
          </p>
        </div>
      ) : (
        <div className="space-y-3 min-w-0" data-testid="alert-list">
          {alerts.map((alert) => (
            <AlertListItem
              key={alert.id}
              layout={layout}
              alert={alert as unknown as Record<string, unknown>}
              onNavigateToIndicator={(ind, a) => {
                if (!onNavigateToAgent) return;
                onNavigateToAgent({
                  agentId: ind.agentId,
                  resource: ind.resource as 'cpu' | 'memory' | 'disk',
                  timestamp: ind.timestamp,
                  indicator: ind.indicator,
                  alertId: a.id as number,
                });
              }}
              actions={
                <>
                  {!alert.acknowledged_at && (
                    <button
                      onClick={() => handleAcknowledge(alert.id)}
                      className="inline-flex items-center justify-center px-3 py-1 text-sm font-medium rounded-md text-yellow-600 bg-yellow-50 border border-yellow-200 hover:bg-yellow-100 dark:bg-yellow-900/20 dark:border-yellow-800 dark:text-yellow-300"
                    >
                      <CheckCircle className="w-4 h-4 mr-1" />
                      Acknowledge
                    </button>
                  )}
                  {alert.acknowledged_at && !alert.resolved_at && (
                    <button
                      onClick={() => handleResolve(alert.id)}
                      className="inline-flex items-center justify-center px-3 py-1 text-sm font-medium rounded-md text-green-600 bg-green-50 border border-green-200 hover:bg-green-100 dark:bg-green-900/20 dark:border-green-800 dark:text-green-300"
                    >
                      <XCircle className="w-4 h-4 mr-1" />
                      Resolve
                    </button>
                  )}
                  {alert.alert_name?.startsWith('[TEST]') && (
                    <button
                      onClick={() => handleDelete(alert.id)}
                      className="inline-flex items-center justify-center px-3 py-1 text-sm font-medium rounded-md text-red-600 bg-red-50 border border-red-200 hover:bg-red-100 dark:bg-red-900/20 dark:border-red-800 dark:text-red-400"
                      title="Delete this test alert"
                    >
                      <Trash2 className="w-4 h-4 mr-1" />
                      Delete
                    </button>
                  )}
                </>
              }
            />
          ))}
        </div>
      )}

      {onNavigateToConfiguration && (
        <p data-testid="alert-config-hint" className={`mb-4 text-sm ${themeClasses.text.tertiary}`}>
          Alert rules and incident settings are configured in{' '}
          <button type="button" onClick={onNavigateToConfiguration} className="underline text-blue-600 dark:text-blue-400 min-h-[40px]">
            Alert Configurations
          </button>
          .
        </p>
      )}
      <AlertIncidents />
    </div>
  );
};

export default AlertHistoryDashboard;
