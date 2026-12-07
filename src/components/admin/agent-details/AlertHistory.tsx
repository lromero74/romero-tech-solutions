import React, { useState, useEffect, useMemo } from 'react';
import {
  Bell, AlertTriangle, Filter, TrendingUp,
  Calendar, Activity, BarChart3, Timer, AlertOctagon
} from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { themeClasses } from '../../../contexts/ThemeContext';
import { useOptionalClientLanguage } from '../../../contexts/ClientLanguageContext';
import { agentService, AgentAlert } from '../../../services/agentService';
import AlertListItem from '../../shared/AlertListItem';
import AlertLayoutSwitcher from '../../shared/AlertLayoutSwitcher';
import { useAlertLayout } from '../../../hooks/useAlertLayout';

interface AlertHistoryProps {
  agentId: string;
  onNavigateToMetric?: (timestamp: string, resource: 'cpu' | 'memory' | 'disk') => void;
}

interface AlertStats {
  total: number;
  active: number;
  resolved: number;
  acknowledged: number;
  avgResolutionTimeMinutes: number;
  bySeverity: {
    critical: number;
    warning: number;
    info: number;
  };
  last24Hours: number;
  last7Days: number;
  last30Days: number;
}

const AlertHistory: React.FC<AlertHistoryProps> = ({ agentId, onNavigateToMetric }) => {
  const [layout, setLayout] = useAlertLayout();
  const [alerts, setAlerts] = useState<AgentAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'acknowledged' | 'resolved'>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | 'critical' | 'warning' | 'info'>('all');
  const [timeRangeFilter, setTimeRangeFilter] = useState<'all' | '24h' | '7d' | '30d'>('30d');

  const { t } = useOptionalClientLanguage();

  // Load alerts
  useEffect(() => {
    loadAlerts();
  }, [agentId]);

  const loadAlerts = async () => {
    try {
      setLoading(true);
      // Fetch all alerts (no status filter to get full history)
      const response = await agentService.getAgentAlerts(agentId, {});
      if (response.success && response.data) {
        setAlerts(response.data.alerts);
      }
    } catch (err) {
      console.error('Error loading alert history:', err);
    } finally {
      setLoading(false);
    }
  };

  // Calculate statistics from alerts
  const statistics = useMemo((): AlertStats => {
    const now = new Date();
    const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const last7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const last30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    // Calculate average resolution time for resolved alerts
    const resolvedAlerts = alerts.filter(a => a.resolved_at);
    const totalResolutionTime = resolvedAlerts.reduce((sum, alert) => {
      if (!alert.resolved_at || !alert.triggered_at) return sum;
      const triggered = new Date(alert.triggered_at).getTime();
      const resolved = new Date(alert.resolved_at).getTime();
      return sum + (resolved - triggered);
    }, 0);
    const avgResolutionTimeMinutes = resolvedAlerts.length > 0
      ? Math.round(totalResolutionTime / resolvedAlerts.length / 1000 / 60)
      : 0;

    return {
      total: alerts.length,
      active: alerts.filter(a => a.status === 'active').length,
      resolved: alerts.filter(a => a.status === 'resolved').length,
      acknowledged: alerts.filter(a => a.status === 'acknowledged').length,
      avgResolutionTimeMinutes,
      bySeverity: {
        critical: alerts.filter(a => a.severity === 'critical').length,
        warning: alerts.filter(a => a.severity === 'warning').length,
        info: alerts.filter(a => a.severity === 'info').length,
      },
      last24Hours: alerts.filter(a => new Date(a.triggered_at || a.created_at) >= last24h).length,
      last7Days: alerts.filter(a => new Date(a.triggered_at || a.created_at) >= last7d).length,
      last30Days: alerts.filter(a => new Date(a.triggered_at || a.created_at) >= last30d).length,
    };
  }, [alerts]);

  // Filter alerts based on selected filters
  const filteredAlerts = useMemo(() => {
    let filtered = [...alerts];

    // Status filter
    if (statusFilter !== 'all') {
      filtered = filtered.filter(a => a.status === statusFilter);
    }

    // Severity filter
    if (severityFilter !== 'all') {
      filtered = filtered.filter(a => a.severity === severityFilter);
    }

    // Time range filter
    if (timeRangeFilter !== 'all') {
      const now = new Date();
      let cutoffTime: Date;

      switch (timeRangeFilter) {
        case '24h':
          cutoffTime = new Date(now.getTime() - 24 * 60 * 60 * 1000);
          break;
        case '7d':
          cutoffTime = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
          break;
        case '30d':
          cutoffTime = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
          break;
        default:
          cutoffTime = new Date(0);
      }

      filtered = filtered.filter(a =>
        new Date(a.triggered_at || a.created_at) >= cutoffTime
      );
    }

    return filtered;
  }, [alerts, statusFilter, severityFilter, timeRangeFilter]);

  // Group alerts by day for timeline
  const alertsByDay = useMemo(() => {
    const grouped = new Map<string, AgentAlert[]>();

    filteredAlerts.forEach(alert => {
      const date = new Date(alert.triggered_at || alert.created_at);
      const dayKey = date.toISOString().split('T')[0]; // YYYY-MM-DD

      if (!grouped.has(dayKey)) {
        grouped.set(dayKey, []);
      }
      grouped.get(dayKey)!.push(alert);
    });

    // Convert to array and sort by date (newest first)
    return Array.from(grouped.entries())
      .map(([date, alerts]) => ({ date, alerts }))
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [filteredAlerts]);

  // Extract resource type from alert message/type
  const getAlertResourceType = (alert: AgentAlert): 'cpu' | 'memory' | 'disk' | null => {
    const message = (alert.message || alert.alert_message || '').toLowerCase();
    const alertType = (alert.alert_type || '').toLowerCase();

    if (message.includes('cpu') || alertType.includes('cpu')) return 'cpu';
    if (message.includes('memory') || message.includes('ram') || alertType.includes('memory')) return 'memory';
    if (message.includes('disk') || message.includes('storage') || alertType.includes('disk')) return 'disk';

    return null;
  };

  if (loading) {
    return (
      <div className="text-center py-8">
        <Activity className={`w-8 h-8 mx-auto mb-3 animate-spin ${themeClasses.text.muted}`} />
        <p className={`${themeClasses.text.secondary}`}>Loading alert history...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Statistics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 min-w-0">
        {/* Total Alerts */}
        <div className={`${themeClasses.bg.card} rounded-lg border ${themeClasses.border.primary} p-4`}>
          <div className="flex items-center justify-between">
            <div>
              <p className={`text-xs ${themeClasses.text.muted} mb-1`}>Total Alerts</p>
              <p className={`text-2xl font-bold ${themeClasses.text.primary}`}>{statistics.total}</p>
              <p className={`text-xs ${themeClasses.text.secondary} mt-1`}>
                {statistics.active} active, {statistics.resolved} resolved
              </p>
            </div>
            <div className="h-12 w-12 rounded-full bg-purple-100 dark:bg-purple-900/20 flex items-center justify-center">
              <Bell className="w-6 h-6 text-purple-600 dark:text-purple-400" />
            </div>
          </div>
        </div>

        {/* Average Resolution Time */}
        <div className={`${themeClasses.bg.card} rounded-lg border ${themeClasses.border.primary} p-4`}>
          <div className="flex items-center justify-between">
            <div>
              <p className={`text-xs ${themeClasses.text.muted} mb-1`}>Avg Resolution Time</p>
              <p className={`text-2xl font-bold ${themeClasses.text.primary}`}>
                {statistics.avgResolutionTimeMinutes > 0 ? (
                  statistics.avgResolutionTimeMinutes < 60
                    ? `${statistics.avgResolutionTimeMinutes}m`
                    : `${Math.floor(statistics.avgResolutionTimeMinutes / 60)}h ${statistics.avgResolutionTimeMinutes % 60}m`
                ) : 'N/A'}
              </p>
              <p className={`text-xs ${themeClasses.text.secondary} mt-1`}>
                {statistics.resolved} alerts resolved
              </p>
            </div>
            <div className="h-12 w-12 rounded-full bg-blue-100 dark:bg-blue-900/20 flex items-center justify-center">
              <Timer className="w-6 h-6 text-blue-600 dark:text-blue-400" />
            </div>
          </div>
        </div>

        {/* By Severity */}
        <div className={`${themeClasses.bg.card} rounded-lg border ${themeClasses.border.primary} p-4`}>
          <div className="flex items-center justify-between">
            <div className="flex-1">
              <p className={`text-xs ${themeClasses.text.muted} mb-2`}>By Severity</p>
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-red-600 dark:text-red-400 flex items-center">
                    <AlertOctagon className="w-3 h-3 mr-1" />
                    Critical
                  </span>
                  <span className={`font-semibold ${themeClasses.text.primary}`}>{statistics.bySeverity.critical}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-yellow-600 dark:text-yellow-400 flex items-center">
                    <AlertTriangle className="w-3 h-3 mr-1" />
                    Warning
                  </span>
                  <span className={`font-semibold ${themeClasses.text.primary}`}>{statistics.bySeverity.warning}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-blue-600 dark:text-blue-400 flex items-center">
                    <Bell className="w-3 h-3 mr-1" />
                    Info
                  </span>
                  <span className={`font-semibold ${themeClasses.text.primary}`}>{statistics.bySeverity.info}</span>
                </div>
              </div>
            </div>
            <div className="h-12 w-12 rounded-full bg-orange-100 dark:bg-orange-900/20 flex items-center justify-center">
              <BarChart3 className="w-6 h-6 text-orange-600 dark:text-orange-400" />
            </div>
          </div>
        </div>

        {/* Recent Activity */}
        <div className={`${themeClasses.bg.card} rounded-lg border ${themeClasses.border.primary} p-4`}>
          <div className="flex items-center justify-between">
            <div className="flex-1">
              <p className={`text-xs ${themeClasses.text.muted} mb-2`}>Recent Activity</p>
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className={themeClasses.text.secondary}>Last 24h</span>
                  <span className={`font-semibold ${themeClasses.text.primary}`}>{statistics.last24Hours}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className={themeClasses.text.secondary}>Last 7d</span>
                  <span className={`font-semibold ${themeClasses.text.primary}`}>{statistics.last7Days}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className={themeClasses.text.secondary}>Last 30d</span>
                  <span className={`font-semibold ${themeClasses.text.primary}`}>{statistics.last30Days}</span>
                </div>
              </div>
            </div>
            <div className="h-12 w-12 rounded-full bg-green-100 dark:bg-green-900/20 flex items-center justify-center">
              <TrendingUp className="w-6 h-6 text-green-600 dark:text-green-400" />
            </div>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className={`${themeClasses.bg.card} rounded-lg border ${themeClasses.border.primary} p-4`}>
        <div className="flex items-center gap-4 flex-wrap">
          <div className="flex items-center gap-2">
            <Filter className={`w-4 h-4 ${themeClasses.text.muted}`} />
            <span className={`text-sm font-medium ${themeClasses.text.primary}`}>Filters:</span>
          </div>

          {/* Status Filter */}
          <div className="flex items-center gap-2">
            <label className={`text-xs ${themeClasses.text.secondary}`}>Status:</label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              className={`text-xs px-2 py-1 min-h-[40px] rounded border ${themeClasses.border.primary} ${themeClasses.bg.primary} ${themeClasses.text.primary}`}
            >
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="acknowledged">Acknowledged</option>
              <option value="resolved">Resolved</option>
            </select>
          </div>

          {/* Severity Filter */}
          <div className="flex items-center gap-2">
            <label className={`text-xs ${themeClasses.text.secondary}`}>Severity:</label>
            <select
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value as any)}
              className={`text-xs px-2 py-1 min-h-[40px] rounded border ${themeClasses.border.primary} ${themeClasses.bg.primary} ${themeClasses.text.primary}`}
            >
              <option value="all">All</option>
              <option value="critical">Critical</option>
              <option value="warning">Warning</option>
              <option value="info">Info</option>
            </select>
          </div>

          {/* Time Range Filter */}
          <div className="flex items-center gap-2">
            <label className={`text-xs ${themeClasses.text.secondary}`}>Time Range:</label>
            <select
              value={timeRangeFilter}
              onChange={(e) => setTimeRangeFilter(e.target.value as any)}
              className={`text-xs px-2 py-1 min-h-[40px] rounded border ${themeClasses.border.primary} ${themeClasses.bg.primary} ${themeClasses.text.primary}`}
            >
              <option value="all">All Time</option>
              <option value="24h">Last 24 Hours</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
            </select>
          </div>

          <div className="sm:ml-auto">
            <span className={`text-xs ${themeClasses.text.muted}`}>
              Showing {filteredAlerts.length} of {statistics.total} alerts
            </span>
          </div>
        </div>
      </div>

      {/* Timeline View */}
      <div className={`${themeClasses.bg.card} rounded-lg border ${themeClasses.border.primary} p-3 sm:p-6 min-w-0`}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h3 className={`text-lg font-semibold ${themeClasses.text.primary} flex items-center min-w-0`}>
            <Calendar className="w-5 h-5 mr-2 shrink-0" />
            Alert Timeline
          </h3>
          <AlertLayoutSwitcher value={layout} onChange={setLayout} />
        </div>

        {alertsByDay.length === 0 ? (
          <div className="text-center py-8">
            <Bell className={`w-12 h-12 mx-auto mb-3 ${themeClasses.text.muted}`} />
            <p className={`${themeClasses.text.secondary}`}>No alerts found for the selected filters</p>
          </div>
        ) : (
          <div className="space-y-6">
            {alertsByDay.map(({ date, alerts }) => (
              <div key={date}>
                {/* Date Header */}
                <div className="flex items-center gap-3 mb-3">
                  <div className={`text-sm font-semibold ${themeClasses.text.primary}`}>
                    {new Date(date).toLocaleDateString('en-US', {
                      weekday: 'long',
                      year: 'numeric',
                      month: 'long',
                      day: 'numeric'
                    })}
                  </div>
                  <div className={`flex-1 h-px ${themeClasses.bg.secondary}`} />
                  <div className={`text-xs ${themeClasses.text.muted}`}>
                    {alerts.length} {alerts.length === 1 ? 'alert' : 'alerts'}
                  </div>
                </div>

                {/* Alerts for this day */}
                <div className="space-y-2 ml-1 sm:ml-4 border-l-2 border-gray-200 dark:border-gray-700 pl-2 sm:pl-4 min-w-0">
                  {alerts.map((alert) => {
                    const resourceType = getAlertResourceType(alert);
                    const canNavigate = resourceType && onNavigateToMetric;
                    const goToMetric = () => {
                      if (canNavigate) onNavigateToMetric(alert.triggered_at || alert.created_at, resourceType);
                    };
                    return (
                      <div
                        key={alert.id}
                        className={`min-w-0 ${canNavigate && layout !== 'table' ? 'cursor-pointer' : ''}`}
                        onClick={layout !== 'table' ? goToMetric : undefined}
                      >
                        <AlertListItem
                          layout={layout}
                          alert={alert as unknown as Record<string, unknown>}
                          actions={canNavigate ? (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); goToMetric(); }}
                              className={`inline-flex items-center justify-center px-3 py-1 text-sm font-medium rounded-md border ${themeClasses.border.primary} ${themeClasses.text.secondary} ${themeClasses.bg.primary} hover:bg-gray-100 dark:hover:bg-gray-700`}
                            >
                              <TrendingUp className="w-4 h-4 mr-1" />
                              View on chart
                            </button>
                          ) : undefined}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default AlertHistory;
