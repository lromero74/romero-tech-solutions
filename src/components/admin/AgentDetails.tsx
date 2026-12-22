import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Monitor, Server, Laptop, Smartphone, Circle, AlertTriangle, Activity,
  RefreshCw, ArrowLeft, Terminal, Bell, Clock, CheckCircle, XCircle,
  Cpu, HardDrive, Wifi, TrendingUp, Calendar, Shield, Download, Disc, Thermometer, AlertOctagon, FileWarning, Info, MapPin,
  Link, Unlink, RotateCcw, Save, Plus, Trash2, Play, Heart, LineChart
} from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { themeClasses } from '../../contexts/ThemeContext';
import { usePermission } from '../../hooks/usePermission';
import { useEnhancedAuth } from '../../contexts/EnhancedAuthContext';
import { useOptionalClientLanguage } from '../../contexts/ClientLanguageContext';
import { agentService, AgentDevice, AgentMetric, AgentAlert, AgentCommand, AgentPolicy } from '../../services/agentService';
import { getCustomerDisplay } from '../../utils/customerDisplay';
import { automationService, AutomationPolicy, AutomationScript, PolicyExecutionHistory } from '../../services/automationService';
import { PermissionDeniedModal } from './shared/PermissionDeniedModal';
import MetricsChartECharts from './MetricsChartECharts';
import { CurrentMetrics, SystemEventLogs, DiskHealthStatus, OSPatchStatus, PackageManagerStatus, HardwareTemperature, NetworkConnectivity, SecurityStatus, FailedLoginAttempts, ServiceMonitoring, BackupStatus, MaintenanceWindow, OSEndOfLifeStatus, DeviceUpdateRulesCard, HostMaintenanceCard, CommandDetailsDialog, HealthChecksTab, TrendsTab } from './agent-details';
import AssetInventory from './agent-details/AssetInventory';
import AlertHistory from './agent-details/AlertHistory';
import { mergeAgentMetrics, coerceMetricNumerics } from './agent-details/agentMetricMerge';
import { useOlderMetricsHistory } from '../../hooks/useOlderMetricsHistory';
import { mergeMetricSeries } from '../../utils/metricsHistoryPaging';
import { websocketService } from '../../services/websocketService';
import { useSharedChartSettings } from './MetricsChartECharts/hooks/useSharedChartSettings';
import ExecutionDetailsModal from './modals/ExecutionDetailsModal';

interface AgentDetailsProps {
  agentId: string;
  onBack?: () => void;
  onSendCommand?: (agentId: string) => void;
  navigationContext?: {
    agentId: string;
    resource: 'cpu' | 'memory' | 'disk';
    timestamp: string;
    indicator?: string;
    alertId?: number;
  } | null;
  onClearNavigationContext?: () => void;
  hideHeader?: boolean; // Hide back button and header when embedded in dashboard
}

const AgentDetails: React.FC<AgentDetailsProps> = ({
  agentId,
  onBack,
  onSendCommand,
  navigationContext,
  onClearNavigationContext,
  hideHeader = false,
}) => {
  const [agent, setAgent] = useState<AgentDevice | null>(null);
  const [latestMetrics, setLatestMetrics] = useState<AgentMetric | null>(null);
  const [metricsHistory, setMetricsHistory] = useState<AgentMetric[]>([]);
  const [alerts, setAlerts] = useState<AgentAlert[]>([]);
  const [commands, setCommands] = useState<AgentCommand[]>([]);
  const [policies, setPolicies] = useState<AgentPolicy[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'alerts' | 'commands' | 'inventory' | 'policies' | 'health' | 'trends'>('overview');
  // Tab bar scroll affordance (mobile): a right-edge fade while more tabs are
  // off-screen, and keep the active tab visible inside the bar.
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  const [tabsMoreRight, setTabsMoreRight] = useState(false);
  const updateTabsFade = useCallback(() => {
    const el = tabBarRef.current;
    if (!el) return;
    setTabsMoreRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  }, []);
  useEffect(() => {
    updateTabsFade();
    const el = tabBarRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateTabsFade);
    ro.observe(el);
    return () => ro.disconnect();
  });
  useEffect(() => {
    const active = tabBarRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
  }, [activeTab]);
  const [activeResourceTab, setActiveResourceTab] = useState<'cpu' | 'memory' | 'disk'>('cpu');
  const [loadedCharts, setLoadedCharts] = useState<Set<'cpu' | 'memory' | 'disk'>>(new Set(['cpu'])); // Track which charts have been loaded
  const METRICS_FETCH_WINDOW = 168; // Always fetch 7 days of history

  // Policy management state
  const [availablePolicies, setAvailablePolicies] = useState<AutomationPolicy[]>([]);
  const [allScripts, setAllScripts] = useState<AutomationScript[]>([]);
  const [loadingPolicies, setLoadingPolicies] = useState(false);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [assigningPolicy, setAssigningPolicy] = useState<string | null>(null);
  const [removingAssignment, setRemovingAssignment] = useState<string | null>(null);

  // Execution history state
  const [executions, setExecutions] = useState<PolicyExecutionHistory[]>([]);
  const [loadingExecutions, setLoadingExecutions] = useState(false);
  const [selectedExecutionId, setSelectedExecutionId] = useState<string | null>(null);
  const [selectedCommand, setSelectedCommand] = useState<AgentCommand | null>(null);

  // Chart settings management (shared across resource types)
  const {
    settings: chartSettings,
    linkSettings,
    toggleLinkSettings,
    saveAsUserDefaults,
    revertToSystemDefaults,
    hasUserDefaults,
  } = useSharedChartSettings(agentId);

  // Get current user info to check if they're a client viewing their own agent
  const { authUser } = useEnhancedAuth();

  // Translation hook (optional - works in both client and admin contexts)
  const { t } = useOptionalClientLanguage();

  // Permission checks
  const { checkPermission } = usePermission();
  const canViewAgents = checkPermission('view.agents.enable');
  const canSendCommands = checkPermission('send.agent_commands.enable');
  // Match the server: assigning can run the policy at once, so it needs both.
  const canRemovePolicies = checkPermission('manage.automation_policies.enable');
  const canAssignPolicies = canRemovePolicies && checkPermission('execute.automation_policies.enable');

  // Check if user is a client (customer role)
  // Use localStorage and sessionStorage fallbacks for async auth state (similar to agentId handling)
  const storedAuthUser = localStorage.getItem('client_authUser');
  const parsedStoredUser = storedAuthUser ? JSON.parse(storedAuthUser) : null;
  const storedRole = parsedStoredUser?.role;
  const storedBusinessId = parsedStoredUser?.businessId;

  const isClient = (authUser && (authUser.role === 'client' || authUser.role === 'customer')) ||
                   (storedRole === 'client' || storedRole === 'customer');
  const pendingBusinessId = sessionStorage.getItem('pendingBusinessId');
  const userBusinessId = (authUser as any)?.businessId || pendingBusinessId || storedBusinessId;

  // Permission denied modal
  const [permissionDenied, setPermissionDenied] = useState<{
    show: boolean;
    action?: string;
    requiredPermission?: string;
    message?: string;
  }>({ show: false });

  // Lightweight commands refresh used by remediation buttons after they queue
  // a command or see its result (keeps "already queued" detection current).
  const refreshCommands = useCallback(async () => {
    if (!agentId) return;
    try {
      const resp = await agentService.getAgentCommands(agentId);
      if (resp.success && resp.data) setCommands(resp.data.commands);
    } catch (err) {
      console.error('Error refreshing commands:', err);
    }
  }, [agentId]);

  // Load agent details with retry logic for ServiceWorker failures
  const loadAgentDetails = useCallback(async (retryCount = 0) => {
    const MAX_RETRIES = 2;
    const RETRY_DELAY = 1000; // 1 second

    try {
      setLoading(true);
      setError(null);

      // Load agent info first to check business_id for clients
      const agentResponse = await agentService.getAgent(agentId);
      if (agentResponse.success && agentResponse.data) {
        setAgent(agentResponse.data);

        // Permission check: Allow if employee with permission OR client viewing their own business's agent
        const canAccess = canViewAgents || (isClient && agentResponse.data.business_id === userBusinessId);

        if (!canAccess) {
          console.log('🚫 Access denied:', {
            canViewAgents,
            isClient,
            agentBusinessId: agentResponse.data.business_id,
            userBusinessId,
            authUserBusinessId: (authUser as any)?.businessId,
            pendingBusinessId,
            storedBusinessId,
            authUserRole: authUser?.role,
            storedRole,
          });

          setPermissionDenied({
            show: true,
            action: t('agentDetails.actions.viewAgentDetails', undefined, 'View Agent Details'),
            requiredPermission: 'view.agents.enable',
            message: isClient
              ? t('agentDetails.messages.agentNotYourBusiness', undefined, 'This agent does not belong to your business')
              : t('agentDetails.messages.noPermissionToView', undefined, 'You do not have permission to view agent details')
          });
          setLoading(false);
          return;
        }

        console.log('✅ Access granted:', {
          canViewAgents,
          isClient,
          agentBusinessId: agentResponse.data.business_id,
          userBusinessId,
          authUserBusinessId: (authUser as any)?.businessId,
          pendingBusinessId,
          storedBusinessId,
          authUserRole: authUser?.role,
          storedRole,
        });
      }

      // Load metrics history (fetch large window, zoom will be applied for display)
      // Use retry logic specifically for metrics history since it's the largest response
      let metricsResponse;
      try {
        metricsResponse = await agentService.getAgentMetricsHistory(agentId, METRICS_FETCH_WINDOW);
      } catch (metricsError) {
        // Check if this is an AbortError (ServiceWorker issue)
        if (metricsError instanceof DOMException && metricsError.name === 'AbortError' && retryCount < MAX_RETRIES) {
          console.warn(`⚠️  Metrics history request aborted (attempt ${retryCount + 1}/${MAX_RETRIES + 1}), retrying in ${RETRY_DELAY}ms...`);
          await new Promise(resolve => setTimeout(resolve, RETRY_DELAY * (retryCount + 1))); // Exponential backoff
          return loadAgentDetails(retryCount + 1); // Retry the entire load
        }
        throw metricsError; // Re-throw if not recoverable
      }

      if (metricsResponse?.success && metricsResponse.data && metricsResponse.data.metrics.length > 0) {
        // Use latest_metric if available (when aggregation is used), otherwise use last item from array
        const rawMetrics = metricsResponse.data.latest_metric ||
                          metricsResponse.data.metrics[metricsResponse.data.metrics.length - 1];
        setLatestMetrics(coerceMetricNumerics(rawMetrics));
        setMetricsHistory(metricsResponse.data.metrics.map(coerceMetricNumerics));
      }

      // Load active alerts
      const alertsResponse = await agentService.getAgentAlerts(agentId, { status: 'active' });
      if (alertsResponse.success && alertsResponse.data) {
        setAlerts(alertsResponse.data.alerts);
      }

      // Load recent commands
      const commandsResponse = await agentService.getAgentCommands(agentId);
      if (commandsResponse.success && commandsResponse.data) {
        setCommands(commandsResponse.data.commands);
      }

      // Load assigned policies
      const policiesResponse = await agentService.getAgentPolicies(agentId);
      if (policiesResponse.success && policiesResponse.data) {
        setPolicies(policiesResponse.data.policies);
      }

    } catch (err) {
      console.error('Error loading agent details:', err);
      const errorMessage = err instanceof Error ? err.message : 'Failed to load agent details';

      // Provide more helpful error message for ServiceWorker issues
      if (err instanceof DOMException && err.name === 'AbortError') {
        setError(t('agentDetails.messages.metricsLoadError', undefined, 'Unable to load metrics history. Please try refreshing the page or clearing your browser cache.'));
      } else {
        setError(errorMessage);
      }
    } finally {
      setLoading(false);
    }
  }, [agentId, canViewAgents, isClient, userBusinessId, METRICS_FETCH_WINDOW]);

  useEffect(() => {
    loadAgentDetails();
  }, [loadAgentDetails]);

  // Lazy load charts as they're viewed
  useEffect(() => {
    if (!loadedCharts.has(activeResourceTab)) {
      console.log(`📊 Lazy loading ${activeResourceTab} chart...`);
      setLoadedCharts(prev => new Set([...prev, activeResourceTab]));
    }
  }, [activeResourceTab, loadedCharts]);

  // Process navigation context from alerts
  useEffect(() => {
    if (navigationContext) {
      console.log('📍 Processing navigation context:', navigationContext);

      // Switch to the correct resource tab (will trigger lazy load if needed)
      setActiveResourceTab(navigationContext.resource);

      // Note: The actual scrolling, indicator overlay, and time range highlighting
      // are now handled by the MetricsChartECharts component via props

      // Clear the navigation context after a delay to allow chart to process it
      setTimeout(() => {
        onClearNavigationContext?.();
      }, 2000); // 2 seconds to allow user to see the highlight
    }
  }, [navigationContext, onClearNavigationContext]);

  // WebSocket listener for real-time metrics updates
  useEffect(() => {
    // Only set up WebSocket if we have an agent ID
    if (!agentId) return;

    console.log(`🔌 Setting up WebSocket listener for agent ${agentId}`);

    // Register callback for agent metrics updates
    const unsubscribe = websocketService.onAgentMetricsChange((update) => {
      console.log(`📊 Received metrics update via WebSocket:`, update);

      // Only update if this is for our current agent
      if (update.agentId === agentId) {
        console.log(`✅ Metrics update is for current agent, updating state`);
        const newMetrics = mergeAgentMetrics(update, agentId);
        setLatestMetrics(newMetrics);

        // Append to metrics history for charts, but trim to maintain METRICS_FETCH_WINDOW
        setMetricsHistory(prev => {
          const updated = [...prev, newMetrics];

          // Calculate cutoff time based on METRICS_FETCH_WINDOW (in hours)
          const cutoffTime = new Date();
          cutoffTime.setHours(cutoffTime.getHours() - METRICS_FETCH_WINDOW);

          // Filter out metrics older than the cutoff
          const trimmed = updated.filter(m => new Date(m.collected_at) >= cutoffTime);

          // Log if we trimmed any old metrics
          if (trimmed.length < updated.length) {
            console.log(`🗑️  Trimmed ${updated.length - trimmed.length} old metrics (keeping ${trimmed.length} within ${METRICS_FETCH_WINDOW}h window)`);
          }

          return trimmed;
        });
      }
    });

    // Cleanup on unmount or when agentId changes
    return () => {
      console.log(`🧹 Cleaning up WebSocket listener for agent ${agentId}`);
      unsubscribe();
    };
  }, [agentId, METRICS_FETCH_WINDOW]);

  // Older history (beyond the initial METRICS_FETCH_WINDOW) is loaded on demand as the user pans the
  // chart back in time. It lives apart from metricsHistory so the live-append trim above and the other
  // metricsHistory consumers (temperature, event logs) are unaffected.
  const baseOldestMs = useMemo(
    () => (metricsHistory.length > 0 ? new Date(metricsHistory[0].collected_at).getTime() : null),
    [metricsHistory]
  );
  const olderHistory = useOlderMetricsHistory(agentId, baseOldestMs);
  const chartHistory = useMemo(
    () => mergeMetricSeries(olderHistory.older, metricsHistory),
    [olderHistory.older, metricsHistory]
  );
  const historyPaging = useMemo(() => ({
    loadOlder: olderHistory.loadOlder,
    isLoading: olderHistory.isLoading,
    exhausted: olderHistory.exhausted,
    failed: olderHistory.failed,
    coverageStartMs: olderHistory.coverageStartMs,
    earliestAvailableMs: olderHistory.earliestAvailableMs,
  }), [
    olderHistory.loadOlder,
    olderHistory.isLoading,
    olderHistory.exhausted,
    olderHistory.failed,
    olderHistory.coverageStartMs,
    olderHistory.earliestAvailableMs,
  ]);

  // Memoize chart data to prevent unnecessary re-renders
  const cpuChartData = useMemo(() =>
    chartHistory.map(m => ({
      timestamp: m.collected_at,
      value: m.cpu_percent
    })),
    [chartHistory]
  );

  const memoryChartData = useMemo(() =>
    chartHistory.map(m => ({
      timestamp: m.collected_at,
      value: m.memory_percent
    })),
    [chartHistory]
  );

  const diskChartData = useMemo(() =>
    chartHistory.map(m => ({
      timestamp: m.collected_at,
      value: m.disk_percent
    })),
    [chartHistory]
  );

  // Get device icon
  const getDeviceIcon = (deviceType: string) => {
    switch (deviceType?.toLowerCase()) {
      case 'server':
        return <Server className="w-8 h-8" />;
      case 'desktop':
      case 'workstation':
        return <Monitor className="w-8 h-8" />;
      case 'laptop':
        return <Laptop className="w-8 h-8" />;
      case 'mobile':
        return <Smartphone className="w-8 h-8" />;
      default:
        return <Monitor className="w-8 h-8" />;
    }
  };

  // Get status display
  const getStatusDisplay = (status: string) => {
    switch (status) {
      case 'online':
        return {
          color: 'text-green-600',
          bgColor: 'bg-green-100 dark:bg-green-900/20',
          icon: <Circle className="w-4 h-4 fill-current" />,
          label: t('agentDetails.status.online', undefined, 'Online')
        };
      case 'offline':
        return {
          color: 'text-gray-600',
          bgColor: 'bg-gray-100 dark:bg-gray-700',
          icon: <Circle className="w-4 h-4 fill-current" />,
          label: t('agentDetails.status.offline', undefined, 'Offline')
        };
      case 'warning':
        return {
          color: 'text-yellow-600',
          bgColor: 'bg-yellow-100 dark:bg-yellow-900/20',
          icon: <AlertTriangle className="w-4 h-4" />,
          label: t('agentDetails.status.warning', undefined, 'Warning')
        };
      case 'critical':
        return {
          color: 'text-red-600',
          bgColor: 'bg-red-100 dark:bg-red-900/20',
          icon: <AlertTriangle className="w-4 h-4" />,
          label: t('agentDetails.status.critical', undefined, 'Critical')
        };
      default:
        return {
          color: 'text-gray-600',
          bgColor: 'bg-gray-100',
          icon: <Circle className="w-4 h-4" />,
          label: t('agentDetails.status.unknown', undefined, 'Unknown')
        };
    }
  };

  // Format timestamp
  const formatTimestamp = (timestamp: string | null): string => {
    if (!timestamp) return t('agentDetails.messages.never', undefined, 'Never');
    return new Date(timestamp).toLocaleString();
  };

  // Format relative time
  const formatRelativeTime = (timestamp: string | null): string => {
    if (!timestamp) return t('agentDetails.messages.never', undefined, 'Never');

    const now = new Date();
    const date = new Date(timestamp);
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);

    if (diffMins < 1) return t('agentDetails.time.justNow', undefined, 'Just now');
    if (diffMins < 60) return t('agentDetails.time.minutesAgo', { minutes: diffMins }, `${diffMins}m ago`);

    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return t('agentDetails.time.hoursAgo', { hours: diffHours }, `${diffHours}h ago`);

    const diffDays = Math.floor(diffHours / 24);
    return t('agentDetails.time.daysAgo', { days: diffDays }, `${diffDays}d ago`);
  };

  // Get metric color based on value
  const getMetricColor = (value: number): string => {
    if (value >= 90) return 'text-red-600';
    if (value >= 75) return 'text-yellow-600';
    return 'text-green-600';
  };

  // Extract OS common name from eol_message (e.g., "macOS Sequoia", "Ubuntu 24.04 LTS")
  const getOSCommonName = (): string | null => {
    if (!latestMetrics?.eol_message) return null;

    // Common patterns in EOL messages
    const patterns = [
      /^(macOS [A-Za-z]+)/i,           // "macOS Sequoia"
      /^(Ubuntu \d+\.\d+\s*LTS?)/i,    // "Ubuntu 24.04 LTS"
      /^(Debian \d+ [A-Za-z]+)/i,      // "Debian 12 Bookworm"
      /^(Fedora \d+)/i,                // "Fedora 41"
      /^(Windows \d+ \w+)/i,           // "Windows 11 24H2"
    ];

    for (const pattern of patterns) {
      const match = latestMetrics.eol_message.match(pattern);
      if (match) return match[1];
    }

    return null;
  };

  // Get severity badge
  const getSeverityBadge = (severity: string) => {
    switch (severity) {
      case 'critical':
        return 'bg-red-100 text-red-800 dark:bg-red-900/20';
      case 'warning':
        return 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/20';
      case 'info':
        return 'bg-blue-100 text-blue-800 dark:bg-blue-900/20';
      default:
        return 'bg-gray-100 text-gray-800 dark:bg-gray-700';
    }
  };

  // Pretty-print the agent's command_type token for the Commands
  // tab. We don't push these through the t() translation system
  // because there are only a handful and they describe agent
  // capabilities, not user-facing copy that gets translated.
  const formatCommandType = (raw: string | null | undefined): string => {
    if (!raw) return '—';
    const map: Record<string, string> = {
      ping: 'Ping',
      run_script: 'Run script',
      get_system_info: 'Get system info',
      restart_agent: 'Restart agent',
      update_packages: 'Update packages',
    };
    if (map[raw]) return map[raw];
    // Fallback: snake_case → Title Case so unknown verbs still
    // render legibly without a code change.
    return raw.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  };

  // Get command status badge
  const getCommandStatusBadge = (status: string) => {
    switch (status) {
      case 'completed':
        return 'bg-green-100 text-green-800 dark:bg-green-900/20';
      case 'failed':
        return 'bg-red-100 text-red-800 dark:bg-red-900/20';
      case 'pending':
        return 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/20';
      case 'delivered':
        return 'bg-blue-100 text-blue-800 dark:bg-blue-900/20';
      case 'acknowledged':
        return 'bg-purple-100 text-purple-800 dark:bg-purple-900/20';
      default:
        return 'bg-gray-100 text-gray-800 dark:bg-gray-700';
    }
  };

  // Get execution status display
  const getExecutionStatusDisplay = (status: string) => {
    switch (status) {
      case 'completed':
        return {
          color: 'text-green-600',
          bgColor: 'bg-green-100 dark:bg-green-900/20',
          icon: <CheckCircle className="w-3 h-3" />,
          label: t('agentDetails.executionStatus.completed', undefined, 'Completed')
        };
      case 'failed':
        return {
          color: 'text-red-600',
          bgColor: 'bg-red-100 dark:bg-red-900/20',
          icon: <XCircle className="w-3 h-3" />,
          label: t('agentDetails.executionStatus.failed', undefined, 'Failed')
        };
      case 'running':
        return {
          color: 'text-blue-600',
          bgColor: 'bg-blue-100 dark:bg-blue-900/20',
          icon: <Activity className="w-3 h-3 animate-spin" />,
          label: t('agentDetails.executionStatus.running', undefined, 'Running')
        };
      case 'timeout':
        return {
          color: 'text-yellow-600',
          bgColor: 'bg-yellow-100 dark:bg-yellow-900/20',
          icon: <Clock className="w-3 h-3" />,
          label: t('agentDetails.executionStatus.timeout', undefined, 'Timeout')
        };
      default:
        return {
          color: 'text-gray-600',
          bgColor: 'bg-gray-100 dark:bg-gray-800',
          icon: <Activity className="w-3 h-3" />,
          label: t('agentDetails.executionStatus.unknown', undefined, 'Unknown')
        };
    }
  };


  // Handle acknowledge alert
  const handleAcknowledgeAlert = async (alertId: string) => {
    try {
      const response = await agentService.acknowledgeAlert(agentId, alertId);
      if (response.success) {
        // Reload alerts
        loadAgentDetails();
      }
    } catch (err) {
      console.error('Error acknowledging alert:', err);
    }
  };

  // Load available policies and scripts for assignment
  const loadAvailablePolicies = useCallback(async () => {
    if (!agent) return;

    try {
      setLoadingPolicies(true);

      // Load all policies and scripts in parallel
      const [policiesResponse, scriptsResponse] = await Promise.all([
        automationService.listPolicies({ enabled: true }),
        automationService.listScripts(),
      ]);

      if (scriptsResponse.success && scriptsResponse.data) {
        setAllScripts(scriptsResponse.data.scripts);
      }

      if (policiesResponse.success && policiesResponse.data) {
        const allPolicies = policiesResponse.data.policies;

        // Filter policies by OS compatibility
        const compatiblePolicies = allPolicies.filter(policy => {
          // If policy has no script, it's compatible (might be a config policy)
          if (!policy.script_id) return true;

          // Find the script for this policy
          const script = scriptsResponse.data?.scripts.find(s => s.id === policy.script_id);
          if (!script) return false;

          // Check if agent's OS is in the script's supported_os array
          // Agent OS values: darwin, linux, windows
          return script.supported_os.includes(agent.os_type);
        });

        setAvailablePolicies(compatiblePolicies);
      }
    } catch (err) {
      console.error('Error loading available policies:', err);
    } finally {
      setLoadingPolicies(false);
    }
  }, [agent]);

  // Load available policies when policies tab is viewed
  useEffect(() => {
    // The automation library and history are staff-only on the server.
    if (!isClient && activeTab === 'policies' && agent && availablePolicies.length === 0) {
      loadAvailablePolicies();
    }
  }, [isClient, activeTab, agent, availablePolicies.length, loadAvailablePolicies]);

  // Load execution history for this agent
  const loadExecutionHistory = useCallback(async () => {
    try {
      setLoadingExecutions(true);

      const response = await automationService.getExecutionHistory({
        agent_id: agentId,
        limit: 50, // Last 50 executions
      });

      if (response.success && response.data) {
        setExecutions(response.data.executions);
      }
    } catch (err) {
      console.error('Error loading execution history:', err);
    } finally {
      setLoadingExecutions(false);
    }
  }, [agentId]);

  // Load execution history when policies tab is viewed
  useEffect(() => {
    if (!isClient && activeTab === 'policies' && executions.length === 0) {
      loadExecutionHistory();
    }
  }, [isClient, activeTab, executions.length, loadExecutionHistory]);

  // Handle policy assignment
  const handleAssignPolicy = async (policyId: string) => {
    try {
      setAssigningPolicy(policyId);

      const response = await automationService.assignPolicy(policyId, {
        agent_device_id: agentId,
      });

      if (response.success) {
        // Reload policies for this agent
        const policiesResponse = await agentService.getAgentPolicies(agentId);
        if (policiesResponse.success && policiesResponse.data) {
          setPolicies(policiesResponse.data.policies);
        }

        // Reload execution history (in case policy ran on assignment)
        loadExecutionHistory();

        // Close the modal
        setShowAssignModal(false);

        // Show success feedback (optional - could add a toast notification)
        console.log('✅ Policy assigned successfully');
      } else {
        alert(response.message || 'Failed to assign policy');
      }
    } catch (err) {
      console.error('Error assigning policy:', err);
      alert('An error occurred while assigning the policy');
    } finally {
      setAssigningPolicy(null);
    }
  };

  // Handle policy removal
  const handleRemovePolicy = async (policyId: string, assignmentId: string, policyName: string) => {
    if (!confirm(`Are you sure you want to remove the policy "${policyName}" from this agent?`)) {
      return;
    }

    try {
      setRemovingAssignment(assignmentId);

      const response = await automationService.removePolicyAssignment(policyId, assignmentId);

      if (response.success) {
        // Remove from local state
        setPolicies(prev => prev.filter(p => p.assignment_id !== assignmentId));

        console.log('✅ Policy assignment removed successfully');
      } else {
        alert(response.message || 'Failed to remove policy assignment');
      }
    } catch (err) {
      console.error('Error removing policy assignment:', err);
      alert('An error occurred while removing the policy assignment');
    } finally {
      setRemovingAssignment(null);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        {!hideHeader && (
          <div className="flex items-center">
            <button
              onClick={onBack}
              className={`mr-4 p-2 rounded-lg border ${themeClasses.border.primary} ${themeClasses.bg.hover} hover:${themeClasses.bg.card}`}
            >
              <ArrowLeft className={`w-5 h-5 ${themeClasses.text.primary}`} />
            </button>
            <h1 className={`text-2xl sm:text-3xl font-bold min-w-0 break-words ${themeClasses.text.primary}`}>{t('agentDetails.titles.agentDetails', undefined, 'Agent Details')}</h1>
          </div>
        )}
        <div className={`${themeClasses.bg.card} rounded-lg border ${themeClasses.border.primary} p-8 text-center`}>
          <Activity className={`w-8 h-8 mx-auto mb-4 animate-spin ${themeClasses.text.muted}`} />
          <p className={`${themeClasses.text.secondary}`}>{t('agentDetails.messages.loading', undefined, 'Loading agent details...')}</p>
        </div>
      </div>
    );
  }

  // Show permission denied if access was denied during load
  if (permissionDenied.show) {
    return (
      <div className="space-y-6">
        {!hideHeader && (
          <div className="flex items-center">
            <button
              onClick={onBack}
              className={`mr-4 p-2 rounded-lg border ${themeClasses.border.primary} ${themeClasses.bg.hover} hover:${themeClasses.bg.card}`}
            >
              <ArrowLeft className={`w-5 h-5 ${themeClasses.text.primary}`} />
            </button>
            <h1 className={`text-2xl sm:text-3xl font-bold min-w-0 break-words ${themeClasses.text.primary}`}>{t('agentDetails.titles.agentDetails', undefined, 'Agent Details')}</h1>
          </div>
        )}
        <div className={`${themeClasses.bg.card} rounded-lg border ${themeClasses.border.primary} p-8 text-center`}>
          <AlertTriangle className={`w-16 w-16 mx-auto mb-4 ${themeClasses.text.muted}`} />
          <p className={`text-lg ${themeClasses.text.secondary}`}>
            {permissionDenied.message || t('agentDetails.messages.noPermissionToView', undefined, 'You do not have permission to view agent details')}
          </p>
        </div>
        <PermissionDeniedModal
          isOpen={permissionDenied.show}
          onClose={() => setPermissionDenied({ show: false })}
          action={permissionDenied.action}
          requiredPermission={permissionDenied.requiredPermission}
          message={permissionDenied.message}
        />
      </div>
    );
  }

  // Embedded in the client dashboard (hideHeader): a failed load is not actionable
  // for a client, and the Monitored Devices tab already shows each device's state.
  // The failure is still logged to the console above.
  if (hideHeader && (error || !agent)) {
    return null;
  }

  if (error || !agent) {
    return (
      <div className="space-y-6">
        {!hideHeader && (
          <div className="flex items-center">
            <button
              onClick={onBack}
              className={`mr-4 p-2 rounded-lg border ${themeClasses.border.primary} ${themeClasses.bg.hover} hover:${themeClasses.bg.card}`}
            >
              <ArrowLeft className={`w-5 h-5 ${themeClasses.text.primary}`} />
            </button>
            <h1 className={`text-2xl sm:text-3xl font-bold min-w-0 break-words ${themeClasses.text.primary}`}>{t('agentDetails.titles.agentDetails', undefined, 'Agent Details')}</h1>
          </div>
        )}
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
          <p className="text-red-800 dark:text-red-200">{error || t('agentDetails.messages.agentNotFound', undefined, 'Agent not found')}</p>
        </div>
      </div>
    );
  }

  const statusDisplay = getStatusDisplay(agent.status);

  return (
    <div className="space-y-6 min-w-0 max-w-full">
      {/* Header */}
      {!hideHeader && (
        <div className="flex flex-wrap items-center justify-between gap-3 min-w-0">
          <div className="flex items-center min-w-0">
            <button
              onClick={onBack}
              className={`mr-4 p-2 rounded-lg border flex-shrink-0 ${themeClasses.border.primary} ${themeClasses.bg.hover} hover:${themeClasses.bg.card}`}
              title={t('agentDetails.actions.backToAgentList', undefined, 'Back to agent list')}
            >
              <ArrowLeft className={`w-5 h-5 ${themeClasses.text.primary}`} />
            </button>
            <h1 className={`text-2xl sm:text-3xl font-bold min-w-0 break-words ${themeClasses.text.primary}`}>{t('agentDetails.titles.agentDetails', undefined, 'Agent Details')}</h1>
          </div>
          <div className="flex flex-wrap gap-2 sm:gap-3">
            <button
              onClick={loadAgentDetails}
              className="inline-flex items-center min-h-[40px] px-4 py-2 border border-gray-300 dark:border-gray-600 text-sm font-medium rounded-md text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700"
              title={t('agentDetails.actions.refresh', undefined, 'Refresh')}
            >
              <RefreshCw className="w-4 h-4 mr-2" />
              {t('agentDetails.actions.refresh', undefined, 'Refresh')}
            </button>
            {canSendCommands ? (
              <button
                onClick={() => onSendCommand?.(agentId)}
                className="inline-flex items-center min-h-[40px] px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-purple-600 hover:bg-purple-700"
              >
                <Terminal className="w-4 h-4 mr-2" />
                {t('agentDetails.actions.sendCommand', undefined, 'Send Command')}
              </button>
            ) : (
              <button
                onClick={() => setPermissionDenied({
                  show: true,
                  action: t('agentDetails.actions.sendCommand', undefined, 'Send Command'),
                  requiredPermission: 'send.agent_commands.enable',
                  message: t('agentDetails.messages.noPermissionToSendCommands', undefined, 'You do not have permission to send commands')
                })}
                disabled
                className="inline-flex items-center min-h-[40px] px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-gray-400 cursor-not-allowed opacity-50"
                title={t('agentDetails.messages.permissionRequired', undefined, 'Permission required')}
              >
                <Terminal className="w-4 h-4 mr-2" />
                {t('agentDetails.actions.sendCommand', undefined, 'Send Command')}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Agent Info Card */}
      <div className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg p-4 sm:p-6 min-w-0`}>
        <div className="flex flex-wrap items-start justify-between gap-3 min-w-0">
          <div className="flex items-center space-x-4 min-w-0">
            <div className={`h-16 w-16 flex-shrink-0 rounded-lg ${statusDisplay.bgColor} flex items-center justify-center ${statusDisplay.color}`}>
              {getDeviceIcon(agent.device_type)}
            </div>
            <div className="min-w-0">
              <h2 className={`text-xl sm:text-2xl font-bold break-words ${themeClasses.text.primary}`}>
                {agent.device_name}
              </h2>
              <p className={`text-sm break-words ${themeClasses.text.secondary}`}>
                {agent.device_type} • {(() => {
                  // Same logic as AgentDashboard.formatAgentOS — show
                  // os_version on its own when it carries a marketing
                  // name (e.g. "macOS 14.5.0", "Microsoft Windows 11
                  // Pro Build 26200.8246"); fall back to "<os_type>
                  // <os_version>" only for legacy agents reporting a
                  // bare semver. "darwin", "linux", "windows" are
                  // kernel identifiers, not user-facing OS names.
                  const v = (agent.os_version || '').trim();
                  const t = (agent.os_type || '').trim();
                  if (!v) return t;
                  const friendly = /^(macOS|Mac OS X|Microsoft|Windows|Ubuntu|Debian|Fedora|CentOS|Red Hat|RHEL|Rocky|AlmaLinux|openSUSE|SUSE|Arch|Manjaro|Pop!_OS|elementary|Linux Mint|Kali|Alpine|FreeBSD|OpenBSD|NetBSD)\b/i;
                  return friendly.test(v) ? v : (t ? `${t} ${v}` : v);
                })()}
                {getOSCommonName() && (
                  <span className={`ml-2 text-xs font-medium ${themeClasses.text.muted}`}>
                    ({getOSCommonName()})
                  </span>
                )}
              </p>
            </div>
          </div>
          <span className={`inline-flex items-center flex-shrink-0 px-3 py-1 rounded-full text-sm font-medium ${statusDisplay.bgColor} ${statusDisplay.color}`}>
            <span className="mr-2">{statusDisplay.icon}</span>
            {statusDisplay.label}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6 mt-6 min-w-0">
          <div className="min-w-0 break-words">
            <p className={`text-xs ${themeClasses.text.muted} mb-1`}>{t('agentDetails.labels.business', undefined, 'Business')}</p>
            <p className={`text-sm font-medium ${themeClasses.text.primary}`}>
              {getCustomerDisplay({
                businessName: agent.business_name,
                isIndividual: agent.is_individual,
                firstName: agent.individual_first_name,
                lastName: agent.individual_last_name,
              }).label || t('agentDetails.messages.notAvailable', undefined, 'N/A')}
            </p>
          </div>
          <div>
            <p className={`text-xs ${themeClasses.text.muted} mb-1`}>{t('agentDetails.labels.serviceLocation', undefined, 'Service Location')}</p>
            {agent.location_street && agent.location_city ? (
              <button
                onClick={() => {
                  const streetFull = `${agent.location_street}${agent.location_street2 ? ' ' + agent.location_street2 : ''}`;
                  const fullAddress = `${streetFull}, ${agent.location_city}, ${agent.location_state} ${agent.location_zip}${agent.location_country && agent.location_country !== 'USA' ? ', ' + agent.location_country : ''}`;
                  const encodedAddress = encodeURIComponent(fullAddress);
                  const mapsUrl = `https://maps.google.com/maps?q=${encodedAddress}`;
                  window.open(mapsUrl, '_blank', 'noopener,noreferrer');
                }}
                className={`text-sm ${themeClasses.text.primary} hover:text-blue-600 transition-colors text-left group max-w-full break-words`}
                title={t('agentDetails.actions.openInMaps', undefined, 'Click to open in maps')}
              >
                <div className="flex items-start min-w-0">
                  <MapPin className={`w-4 h-4 ${themeClasses.text.muted} group-hover:text-blue-600 mr-1 mt-0.5 flex-shrink-0 transition-colors`} />
                  <div className="min-w-0">
                    <div className="font-medium group-hover:text-blue-600 transition-colors">
                      {agent.location_name || t('agentDetails.labels.location', undefined, 'Location')}
                    </div>
                    <div className="group-hover:text-blue-600 transition-colors">
                      {agent.location_street}
                      {agent.location_street2 && ` ${agent.location_street2}`}
                    </div>
                    <div className={`text-xs ${themeClasses.text.secondary} group-hover:text-blue-500 transition-colors`}>
                      {agent.location_city}, {agent.location_state} {agent.location_zip}
                    </div>
                  </div>
                </div>
              </button>
            ) : (
              <p className={`text-sm font-medium ${themeClasses.text.primary}`}>
                {agent.location_name || t('agentDetails.messages.notAvailable', undefined, 'N/A')}
              </p>
            )}
          </div>
          <div>
            <p className={`text-xs ${themeClasses.text.muted} mb-1`}>{t('agentDetails.labels.lastSeen', undefined, 'Last Seen')}</p>
            <p className={`text-sm font-medium ${themeClasses.text.primary}`}>
              {formatRelativeTime(agent.last_heartbeat)}
            </p>
            <p className={`text-xs ${themeClasses.text.muted}`}>
              {formatTimestamp(agent.last_heartbeat)}
            </p>
          </div>
        </div>
      </div>

      {/* latestMetrics={latestMetrics} */}
      <CurrentMetrics latestMetrics={latestMetrics} />
      {/* Metrics History Charts */}
      {metricsHistory.length > 0 && (
        <div className="space-y-6" data-metrics-section>
          <div className="flex flex-wrap items-center justify-between gap-3 min-w-0">
            <h3 className={`text-xl font-semibold ${themeClasses.text.primary} flex items-center`}>
              <TrendingUp className="w-6 h-6 mr-2" />
              {t('agentDetails.titles.metricsTrends', undefined, 'Metrics Trends')}
            </h3>
            <div className="flex flex-wrap items-center gap-3 min-w-0">
              {/* Chart Settings Controls */}
              <div className="flex flex-wrap items-center gap-2 px-3 py-1 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800">
                <button
                  onClick={toggleLinkSettings}
                  className={`flex items-center gap-2 px-2 py-1 rounded text-xs font-medium transition-colors ${
                    linkSettings
                      ? 'text-blue-600 dark:text-blue-400'
                      : `${themeClasses.text.secondary}`
                  }`}
                  title={linkSettings
                    ? t('agentDetails.messages.settingsLinked', undefined, 'Settings are linked across all metrics')
                    : t('agentDetails.messages.settingsIndependent', undefined, 'Settings are independent per metric')}
                >
                  {linkSettings ? (
                    <Link className="w-3.5 h-3.5" />
                  ) : (
                    <Unlink className="w-3.5 h-3.5" />
                  )}
                  <span>{linkSettings
                    ? t('agentDetails.labels.linked', undefined, 'Linked')
                    : t('agentDetails.labels.independent', undefined, 'Independent')}</span>
                </button>
                {hasUserDefaults() && (
                  <button
                    onClick={revertToSystemDefaults}
                    className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-medium ${themeClasses.text.secondary} hover:text-orange-600 transition-colors`}
                    title={t('agentDetails.actions.revertToDefaults', undefined, 'Revert to system defaults')}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  onClick={() => saveAsUserDefaults(activeResourceTab)}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-medium ${themeClasses.text.secondary} hover:text-green-600 transition-colors`}
                  title={t('agentDetails.actions.saveAsDefault', undefined, 'Save current settings as your personal default')}
                >
                  <Save className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Resource Tab Selector */}
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => setActiveResourceTab('cpu')}
                  className={`px-4 py-2 min-h-[40px] rounded-lg text-sm font-medium transition-colors ${
                    activeResourceTab === 'cpu'
                      ? 'bg-blue-600 text-white'
                      : `${themeClasses.bg.hover} ${themeClasses.text.secondary} hover:${themeClasses.bg.card}`
                  }`}
                >
                  <Cpu className="w-4 h-4 inline mr-2" />
                  {t('agentDetails.resources.cpu', undefined, 'CPU')}
                </button>
                <button
                  onClick={() => setActiveResourceTab('memory')}
                  className={`px-4 py-2 min-h-[40px] rounded-lg text-sm font-medium transition-colors ${
                    activeResourceTab === 'memory'
                      ? 'bg-purple-600 text-white'
                      : `${themeClasses.bg.hover} ${themeClasses.text.secondary} hover:${themeClasses.bg.card}`
                  }`}
                >
                  <Activity className="w-4 h-4 inline mr-2" />
                  {t('agentDetails.resources.memory', undefined, 'Memory')}
                </button>
                <button
                  onClick={() => setActiveResourceTab('disk')}
                  className={`px-4 py-2 min-h-[40px] rounded-lg text-sm font-medium transition-colors ${
                    activeResourceTab === 'disk'
                      ? 'bg-amber-600 text-white'
                      : `${themeClasses.bg.hover} ${themeClasses.text.secondary} hover:${themeClasses.bg.card}`
                  }`}
                >
                  <HardDrive className="w-4 h-4 inline mr-2" />
                  {t('agentDetails.resources.disk', undefined, 'Disk')}
                </button>
              </div>
            </div>
          </div>

          {/* Lazy-loaded charts: only render charts that have been viewed */}
          {/* CPU Usage Chart - loaded by default */}
          {loadedCharts.has('cpu') && (
            <div style={{ display: activeResourceTab === 'cpu' ? 'block' : 'none' }}>
              <MetricsChartECharts
                data={cpuChartData}
                title={t('agentDetails.titles.cpuUsage', undefined, 'CPU Usage')}
                dataKey="CPU"
                unit="%"
                color="#3b82f6"
                scrollToTimestamp={
                  navigationContext?.resource === 'cpu' ? navigationContext.timestamp : null
                }
                indicatorOverlay={
                  navigationContext?.resource === 'cpu' ? navigationContext.indicator : null
                }
                highlightTimeRange={
                  navigationContext?.resource === 'cpu' && navigationContext.timestamp
                    ? {
                        start: new Date(new Date(navigationContext.timestamp).getTime() - 15 * 60 * 1000).toISOString(), // -15 min
                        end: new Date(new Date(navigationContext.timestamp).getTime() + 15 * 60 * 1000).toISOString(),   // +15 min
                      }
                    : null
                }
                agentId={agentId}
                resourceType="cpu"
                historyPaging={historyPaging}
              />
            </div>
          )}

          {/* Memory Usage Chart - lazy loaded on first view */}
          {loadedCharts.has('memory') && (
            <div style={{ display: activeResourceTab === 'memory' ? 'block' : 'none' }}>
              <MetricsChartECharts
                data={memoryChartData}
                title={t('agentDetails.titles.memoryUsage', undefined, 'Memory Usage')}
                dataKey="Memory"
                unit="%"
                color="#8b5cf6"
                scrollToTimestamp={
                  navigationContext?.resource === 'memory' ? navigationContext.timestamp : null
                }
                indicatorOverlay={
                  navigationContext?.resource === 'memory' ? navigationContext.indicator : null
                }
                highlightTimeRange={
                  navigationContext?.resource === 'memory' && navigationContext.timestamp
                    ? {
                        start: new Date(new Date(navigationContext.timestamp).getTime() - 15 * 60 * 1000).toISOString(),
                        end: new Date(new Date(navigationContext.timestamp).getTime() + 15 * 60 * 1000).toISOString(),
                      }
                    : null
                }
                agentId={agentId}
                resourceType="memory"
                historyPaging={historyPaging}
              />
            </div>
          )}

          {/* Disk Usage Chart - lazy loaded on first view */}
          {loadedCharts.has('disk') && (
            <div style={{ display: activeResourceTab === 'disk' ? 'block' : 'none' }}>
              <MetricsChartECharts
                data={diskChartData}
                title={t('agentDetails.titles.diskUsage', undefined, 'Disk Usage')}
                dataKey="Disk"
                unit="%"
                color="#f59e0b"
                scrollToTimestamp={
                  navigationContext?.resource === 'disk' ? navigationContext.timestamp : null
                }
                indicatorOverlay={
                  navigationContext?.resource === 'disk' ? navigationContext.indicator : null
                }
                highlightTimeRange={
                  navigationContext?.resource === 'disk' && navigationContext.timestamp
                    ? {
                        start: new Date(new Date(navigationContext.timestamp).getTime() - 15 * 60 * 1000).toISOString(),
                        end: new Date(new Date(navigationContext.timestamp).getTime() + 15 * 60 * 1000).toISOString(),
                      }
                    : null
                }
                agentId={agentId}
                resourceType="disk"
                historyPaging={historyPaging}
              />
            </div>
          )}
        </div>
      )}

      {/* OS Patch Status */}
      <OSPatchStatus latestMetrics={latestMetrics} agentId={agentId} agent={agent} commands={commands} />

      {/* Package Manager Status */}
      <PackageManagerStatus latestMetrics={latestMetrics} agentId={agentId} agent={agent} />

      {/* Package update rules (staff only; server-enforced) */}
      {!isClient && agentId && (
        <DeviceUpdateRulesCard
          agentId={agentId}
          agent={agent}
          latestMetrics={latestMetrics}
          onSaved={(rules) => setAgent((prev) => (prev ? { ...prev, ...rules } : prev))}
        />
      )}

      {/* Host-declared maintenance window (staff only; renders only when the device offers one) */}
      {!isClient && agentId && (
        <HostMaintenanceCard agentId={agentId} agent={agent} commands={commands} onCommandsChanged={refreshCommands} />
      )}

      {/* OS End-of-Life Status */}
      <OSEndOfLifeStatus latestMetrics={latestMetrics} />


      {/* OS End-of-Life Status - Placeholder */}

      {/* Service Monitoring */}
      <ServiceMonitoring latestMetrics={latestMetrics} agent={agent} commands={commands} isClient={!!isClient} onCommandsChanged={refreshCommands} />

      {/* Backup Status */}
      <BackupStatus latestMetrics={latestMetrics} />

      <MaintenanceWindow agentId={agentId} />


      {/* Service Monitoring - Placeholder */}

      {/* Security Status Monitoring */}
      <SecurityStatus latestMetrics={latestMetrics} agent={agent} commands={commands} isClient={!!isClient} onCommandsChanged={refreshCommands} />


      {/* Security Status Monitoring - Placeholder */}

      {/* Failed Login Attempts */}
      <FailedLoginAttempts latestMetrics={latestMetrics} />


      {/* Failed Login Attempts - Placeholder */}

      {/* Network Connectivity Status */}
      <NetworkConnectivity latestMetrics={latestMetrics} />

      {/* Network Connectivity Status - Placeholder */}

      {/* Hardware Temperature & Sensors */}
      <HardwareTemperature latestMetrics={latestMetrics} agent={agent} metricsHistory={metricsHistory} />

      {/* latestMetrics={latestMetrics} */}
      <SystemEventLogs latestMetrics={latestMetrics} metricsHistory={metricsHistory} />
      {/* latestMetrics={latestMetrics} */}
      <DiskHealthStatus latestMetrics={latestMetrics} />
      {/* Tabs */}
      <div className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg overflow-hidden`}>
        <div className="relative">
        <div ref={tabBarRef} onScroll={updateTabsFade} className="flex overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-b border-gray-200 dark:border-gray-700" role="tablist">
          <button
            onClick={() => setActiveTab('overview')}
            role="tab"
            aria-selected={activeTab === 'overview'}
            className={`flex-1 flex-shrink-0 whitespace-nowrap px-4 sm:px-6 py-3 text-sm font-medium ${
              activeTab === 'overview'
                ? `${themeClasses.text.primary} border-b-2 border-purple-600`
                : `${themeClasses.text.secondary} hover:${themeClasses.text.primary}`
            }`}
          >
            <Calendar className="w-4 h-4 inline mr-2" />
            {t('agentDetails.tabs.overview', undefined, 'Overview')}
          </button>
          <button
            onClick={() => setActiveTab('alerts')}
            role="tab"
            aria-selected={activeTab === 'alerts'}
            className={`flex-1 flex-shrink-0 whitespace-nowrap px-4 sm:px-6 py-3 text-sm font-medium ${
              activeTab === 'alerts'
                ? `${themeClasses.text.primary} border-b-2 border-purple-600`
                : `${themeClasses.text.secondary} hover:${themeClasses.text.primary}`
            }`}
          >
            <Bell className="w-4 h-4 inline mr-2" />
            {t('agentDetails.tabs.alerts', undefined, 'Alerts')} ({alerts.length})
          </button>
          <button
            onClick={() => setActiveTab('commands')}
            role="tab"
            aria-selected={activeTab === 'commands'}
            className={`flex-1 flex-shrink-0 whitespace-nowrap px-4 sm:px-6 py-3 text-sm font-medium ${
              activeTab === 'commands'
                ? `${themeClasses.text.primary} border-b-2 border-purple-600`
                : `${themeClasses.text.secondary} hover:${themeClasses.text.primary}`
            }`}
          >
            <Terminal className="w-4 h-4 inline mr-2" />
            {t('agentDetails.tabs.commands', undefined, 'Commands')} ({commands.length})
          </button>
          <button
            onClick={() => setActiveTab('inventory')}
            role="tab"
            aria-selected={activeTab === 'inventory'}
            className={`flex-1 flex-shrink-0 whitespace-nowrap px-4 sm:px-6 py-3 text-sm font-medium ${
              activeTab === 'inventory'
                ? `${themeClasses.text.primary} border-b-2 border-purple-600`
                : `${themeClasses.text.secondary} hover:${themeClasses.text.primary}`
            }`}
          >
            <Disc className="w-4 h-4 inline mr-2" />
            {t('agentDetails.tabs.inventory', undefined, 'Inventory')}
          </button>
          <button
            onClick={() => setActiveTab('policies')}
            role="tab"
            aria-selected={activeTab === 'policies'}
            className={`flex-1 flex-shrink-0 whitespace-nowrap px-4 sm:px-6 py-3 text-sm font-medium ${
              activeTab === 'policies'
                ? `${themeClasses.text.primary} border-b-2 border-purple-600`
                : `${themeClasses.text.secondary} hover:${themeClasses.text.primary}`
            }`}
          >
            <Shield className="w-4 h-4 inline mr-2" />
            {t('agentDetails.tabs.policies', undefined, 'Policies')} ({policies.length})
          </button>
          <button
            onClick={() => setActiveTab('health')}
            role="tab"
            aria-selected={activeTab === 'health'}
            className={`flex-1 flex-shrink-0 whitespace-nowrap px-4 sm:px-6 py-3 text-sm font-medium ${
              activeTab === 'health'
                ? `${themeClasses.text.primary} border-b-2 border-purple-600`
                : `${themeClasses.text.secondary} hover:${themeClasses.text.primary}`
            }`}
          >
            <Heart className="w-4 h-4 inline mr-2" />
            {t('agentDetails.tabs.health', undefined, 'Health')}
          </button>
          <button
            onClick={() => setActiveTab('trends')}
            role="tab"
            aria-selected={activeTab === 'trends'}
            className={`flex-1 flex-shrink-0 whitespace-nowrap px-4 sm:px-6 py-3 text-sm font-medium ${
              activeTab === 'trends'
                ? `${themeClasses.text.primary} border-b-2 border-purple-600`
                : `${themeClasses.text.secondary} hover:${themeClasses.text.primary}`
            }`}
          >
            <LineChart className="w-4 h-4 inline mr-2" />
            {t('agentDetails.tabs.trends', undefined, 'Trends')}
          </button>
        </div>
        {tabsMoreRight && (
          <div
            data-testid="tabbar-fade"
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-white to-transparent dark:from-gray-800"
          />
        )}
        </div>

        <div className="p-4 sm:p-6 min-w-0">
          {/* Overview Tab */}
          {activeTab === 'overview' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 min-w-0">
                <div className="min-w-0">
                  <p className={`text-xs ${themeClasses.text.muted} mb-1`}>{t('agentDetails.labels.agentId', undefined, 'Agent ID')}</p>
                  <p className={`text-sm font-mono break-all ${themeClasses.text.primary}`}>{agent.id}</p>
                </div>
                <div>
                  <p className={`text-xs ${themeClasses.text.muted} mb-1`}>{t('agentDetails.labels.created', undefined, 'Created')}</p>
                  <p className={`text-sm ${themeClasses.text.primary}`}>{formatTimestamp(agent.created_at)}</p>
                </div>
                <div>
                  <p className={`text-xs ${themeClasses.text.muted} mb-1`}>{t('agentDetails.labels.monitoring', undefined, 'Monitoring')}</p>
                  <p className={`text-sm ${themeClasses.text.primary}`}>
                    {agent.monitoring_enabled
                      ? `✓ ${t('agentDetails.status.enabled', undefined, 'Enabled')}`
                      : `✗ ${t('agentDetails.status.disabled', undefined, 'Disabled')}`}
                  </p>
                </div>
                <div>
                  <p className={`text-xs ${themeClasses.text.muted} mb-1`}>{t('agentDetails.labels.status', undefined, 'Status')}</p>
                  <p className={`text-sm ${themeClasses.text.primary}`}>
                    {agent.is_active
                      ? `✓ ${t('agentDetails.status.active', undefined, 'Active')}`
                      : `✗ ${t('agentDetails.status.inactive', undefined, 'Inactive')}`}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Alerts Tab */}
          {activeTab === 'alerts' && (
            <AlertHistory
              agentId={agentId}
              onNavigateToMetric={(timestamp, resource) => {
                // Switch to overview tab to show metrics
                setActiveTab('overview');
                // Switch to the correct resource tab
                setActiveResourceTab(resource);
                // Scroll to metrics section (delayed to allow tab switch)
                setTimeout(() => {
                  const metricsSection = document.querySelector('[data-metrics-section]');
                  if (metricsSection) {
                    metricsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }
                }, 100);
              }}
            />
          )}

          {/* Commands Tab */}
          {activeTab === 'commands' && (
            <div className="space-y-3">
              {commands.length === 0 ? (
                <div className="text-center py-8">
                  <Terminal className={`w-12 h-12 mx-auto mb-3 ${themeClasses.text.muted}`} />
                  <p className={`${themeClasses.text.secondary}`}>{t('agentDetails.messages.noCommands', undefined, 'No commands yet')}</p>
                </div>
              ) : (
                commands.slice(0, 10).map((command) => {
                  // Any status that has structured detail behind it
                  // (failed, completed_with_failures, or completed
                  // with a result_payload) becomes clickable to open
                  // the per-package detail view. The status badge gets
                  // an underline hint so the affordance is obvious.
                  const hasDetails = command.result_payload != null
                    || command.error_message != null
                    || command.status === 'failed'
                    || command.status === 'completed_with_failures';
                  return (
                  <div
                    key={command.id}
                    className={`p-4 rounded-lg border ${themeClasses.border.primary} ${themeClasses.bg.hover} ${hasDetails ? 'cursor-pointer' : ''}`}
                    onClick={() => hasDetails && setSelectedCommand(command)}
                    role={hasDetails ? 'button' : undefined}
                    tabIndex={hasDetails ? 0 : undefined}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2 mb-2 min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <Terminal className={`w-4 h-4 flex-shrink-0 ${themeClasses.text.muted}`} />
                        <span className={`text-sm font-medium break-words min-w-0 ${themeClasses.text.primary}`}>
                          {formatCommandType(command.command_type)}
                        </span>
                      </div>
                      <span className={`px-2 py-1 rounded text-xs font-medium ${getCommandStatusBadge(command.status)} ${hasDetails ? 'underline decoration-dotted' : ''}`}>
                        {command.status}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600 dark:text-gray-400">
                      <span className="flex items-center">
                        <Clock className="w-3 h-3 mr-1" />
                        {formatRelativeTime(command.created_at)}
                      </span>
                      {command.status === 'completed' && command.executed_at && (
                        <span className="flex items-center text-green-600">
                          <CheckCircle className="w-3 h-3 mr-1" />
                          {t('agentDetails.messages.completed', undefined, 'Completed')} {formatRelativeTime(command.executed_at)}
                        </span>
                      )}
                      {command.status === 'failed' && (
                        <span className="flex items-center text-red-600">
                          <XCircle className="w-3 h-3 mr-1" />
                          {t('agentDetails.messages.failed', undefined, 'Failed')}
                        </span>
                      )}
                    </div>
                    {command.error_message && (
                      <div className="mt-2 p-2 bg-red-50 dark:bg-red-900/20 rounded text-xs text-red-800 dark:text-red-200 break-words">
                        {command.error_message}
                      </div>
                    )}
                    {hasDetails && (
                      <p className={`mt-2 text-xs italic ${themeClasses.text.muted}`}>
                        Click for failure details
                      </p>
                    )}
                  </div>
                  );
                })
              )}
            </div>
          )}
          {selectedCommand && (
            <CommandDetailsDialog
              command={selectedCommand}
              onClose={() => setSelectedCommand(null)}
            />
          )}

          {/* Inventory Tab */}
          {activeTab === 'inventory' && (
            <AssetInventory agentId={agentId} />
          )}

          {/* Policies Tab */}
          {activeTab === 'policies' && (
            <div className="space-y-4">
              {/* Assign Policy Button */}
              <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                <p className={`text-sm ${themeClasses.text.secondary}`}>
                  {policies.length} {policies.length === 1
                    ? t('agentDetails.labels.policy', undefined, 'policy')
                    : t('agentDetails.labels.policies', undefined, 'policies')} {t('agentDetails.messages.assignedToAgent', undefined, 'assigned to this agent')}
                </p>
                {canAssignPolicies && (
                  <button
                    onClick={() => setShowAssignModal(true)}
                    className="inline-flex items-center min-h-[40px] px-3 py-1.5 text-sm font-medium text-white bg-purple-600 hover:bg-purple-700 rounded-lg transition-colors"
                  >
                    <Plus className="w-4 h-4 mr-1.5" />
                    {t('agentDetails.actions.assignPolicy', undefined, 'Assign Policy')}
                  </button>
                )}
              </div>

              {/* Assigned Policies List */}
              <div className="space-y-3">
                {policies.length === 0 ? (
                  <div className="text-center py-8">
                    <Shield className={`w-12 h-12 mx-auto mb-3 ${themeClasses.text.muted}`} />
                    <p className={`${themeClasses.text.secondary}`}>{t('agentDetails.messages.noPolicies', undefined, 'No policies assigned to this agent')}</p>
                    {canAssignPolicies && (
                      <button
                        onClick={() => setShowAssignModal(true)}
                        className="mt-4 inline-flex items-center px-4 py-2 text-sm font-medium text-white bg-purple-600 hover:bg-purple-700 rounded-lg transition-colors"
                      >
                        <Plus className="w-4 h-4 mr-2" />
                        {t('agentDetails.actions.assignFirstPolicy', undefined, 'Assign Your First Policy')}
                      </button>
                    )}
                  </div>
                ) : (
                  policies.map((policy) => (
                    <div
                      key={policy.assignment_id}
                      className={`p-4 rounded-lg border ${themeClasses.border.primary} ${themeClasses.bg.hover}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2 mb-2 min-w-0">
                        <div className="flex-1 min-w-0">
                          <h4 className={`text-sm font-semibold break-words ${themeClasses.text.primary}`}>
                            {policy.policy_name}
                          </h4>
                          {policy.description && (
                            <p className={`text-xs break-words ${themeClasses.text.secondary} mt-1`}>
                              {policy.description}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`px-2 py-1 rounded text-xs font-medium ${
                            policy.assignment_type === 'direct'
                              ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/20 dark:text-blue-200'
                              : 'bg-purple-100 text-purple-800 dark:bg-purple-900/20 dark:text-purple-200'
                          }`}>
                            {policy.assignment_type === 'direct'
                              ? t('agentDetails.labels.directAssignment', undefined, 'Direct Assignment')
                              : t('agentDetails.labels.businessWide', undefined, 'Business-Wide')}
                          </span>
                          {/* Only show remove button for direct assignments */}
                          {canRemovePolicies && policy.assignment_type === 'direct' && (
                            <button
                              onClick={() => handleRemovePolicy(policy.id, policy.assignment_id, policy.policy_name)}
                              disabled={removingAssignment === policy.assignment_id}
                              className="p-2.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded transition-colors disabled:opacity-50"
                              title={t('agentDetails.actions.removePolicyAssignment', undefined, 'Remove policy assignment')}
                            >
                              {removingAssignment === policy.assignment_id ? (
                                <Activity className="w-4 h-4 animate-spin" />
                              ) : (
                                <Trash2 className="w-4 h-4" />
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs mt-3 break-words min-w-0">
                        <div>
                          <span className={`${themeClasses.text.muted}`}>{t('agentDetails.labels.type', undefined, 'Type')}:</span>
                          <span className={`ml-1 ${themeClasses.text.primary} capitalize`}>
                            {policy.policy_type.replace(/_/g, ' ')}
                          </span>
                        </div>
                        <div>
                          <span className={`${themeClasses.text.muted}`}>{t('agentDetails.labels.mode', undefined, 'Mode')}:</span>
                          <span className={`ml-1 ${themeClasses.text.primary} capitalize`}>
                            {policy.execution_mode}
                          </span>
                        </div>
                        {policy.script_name && (
                          <div className="sm:col-span-2 min-w-0">
                            <span className={`${themeClasses.text.muted}`}>{t('agentDetails.labels.script', undefined, 'Script')}:</span>
                            <span className={`ml-1 break-all ${themeClasses.text.primary}`}>{policy.script_name}</span>
                          </div>
                        )}
                        {policy.schedule_cron && (
                          <div className="sm:col-span-2 min-w-0">
                            <span className={`${themeClasses.text.muted}`}>{t('agentDetails.labels.schedule', undefined, 'Schedule')}:</span>
                            <span className={`ml-1 font-mono text-xs break-all ${themeClasses.text.primary}`}>
                              {policy.schedule_cron}
                            </span>
                          </div>
                        )}
                        <div className="sm:col-span-2 min-w-0">
                          <span className={`${themeClasses.text.muted}`}>{t('agentDetails.labels.status', undefined, 'Status')}:</span>
                          <span className={`ml-1 ${policy.enabled ? 'text-green-600 dark:text-green-400' : 'text-gray-600'}`}>
                            {policy.enabled
                              ? `✓ ${t('agentDetails.status.enabled', undefined, 'Enabled')}`
                              : `✗ ${t('agentDetails.status.disabled', undefined, 'Disabled')}`}
                          </span>
                        </div>
                      </div>
                      <div className={`text-xs ${themeClasses.text.muted} mt-3 pt-2 border-t ${themeClasses.border.primary}`}>
                        {t('agentDetails.messages.assigned', undefined, 'Assigned')} {formatRelativeTime(policy.assigned_at)}
                        {policy.assigned_by_name && ` ${t('agentDetails.messages.by', undefined, 'by')} ${policy.assigned_by_name}`}
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Execution History Section */}
              <div className="space-y-3 mt-8">
                <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                  <h4 className={`text-lg font-semibold ${themeClasses.text.primary} flex items-center`}>
                    <Play className="w-5 h-5 mr-2" />
                    {t('agentDetails.titles.recentExecutions', undefined, 'Recent Executions')}
                  </h4>
                  <button
                    onClick={loadExecutionHistory}
                    className="inline-flex items-center min-h-[40px] px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg transition-colors"
                  >
                    <RefreshCw className="w-4 h-4 mr-1.5" />
                    {t('agentDetails.actions.refresh', undefined, 'Refresh')}
                  </button>
                </div>

                {loadingExecutions ? (
                  <div className="text-center py-8">
                    <Activity className={`w-8 h-8 mx-auto mb-3 animate-spin ${themeClasses.text.muted}`} />
                    <p className={`${themeClasses.text.secondary}`}>{t('agentDetails.messages.loadingExecutionHistory', undefined, 'Loading execution history...')}</p>
                  </div>
                ) : executions.length === 0 ? (
                  <div className={`${themeClasses.bg.secondary} rounded-lg p-6 text-center border ${themeClasses.border.primary}`}>
                    <Play className={`w-12 h-12 mx-auto mb-3 ${themeClasses.text.muted}`} />
                    <p className={`${themeClasses.text.secondary}`}>{t('agentDetails.messages.noExecutions', undefined, 'No executions yet')}</p>
                    <p className={`text-sm ${themeClasses.text.muted} mt-1`}>
                      {t('agentDetails.messages.executionsWillAppear', undefined, 'Policy executions will appear here')}
                    </p>
                  </div>
                ) : (
                  <div className={`${themeClasses.bg.card} rounded-lg overflow-hidden border ${themeClasses.border.primary}`}>
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                        <thead className={themeClasses.bg.secondary}>
                          <tr>
                            <th className={`px-4 py-3 text-left text-xs font-medium ${themeClasses.text.tertiary} uppercase tracking-wider`}>
                              {t('agentDetails.labels.policyScript', undefined, 'Policy / Script')}
                            </th>
                            <th className={`px-4 py-3 text-left text-xs font-medium ${themeClasses.text.tertiary} uppercase tracking-wider`}>
                              {t('agentDetails.labels.status', undefined, 'Status')}
                            </th>
                            <th className={`px-4 py-3 text-left text-xs font-medium ${themeClasses.text.tertiary} uppercase tracking-wider`}>
                              {t('agentDetails.labels.duration', undefined, 'Duration')}
                            </th>
                            <th className={`px-4 py-3 text-left text-xs font-medium ${themeClasses.text.tertiary} uppercase tracking-wider`}>
                              {t('agentDetails.labels.startedAt', undefined, 'Started At')}
                            </th>
                            <th className={`px-4 py-3 text-left text-xs font-medium ${themeClasses.text.tertiary} uppercase tracking-wider`}>
                              {t('agentDetails.labels.actions', undefined, 'Actions')}
                            </th>
                          </tr>
                        </thead>
                        <tbody className={`${themeClasses.bg.primary} divide-y divide-gray-200 dark:divide-gray-700`}>
                          {executions.slice(0, 10).map((execution) => {
                            const statusDisplay = getExecutionStatusDisplay(execution.status);
                            return (
                              <tr key={execution.id} className={themeClasses.bg.hover}>
                                <td className={`px-4 py-3`}>
                                  <div className={`text-sm font-medium ${themeClasses.text.primary}`}>
                                    {execution.policy_name || execution.script_name || 'N/A'}
                                  </div>
                                  {execution.triggered_by && (
                                    <div className={`text-xs ${themeClasses.text.muted} capitalize`}>
                                      {t('agentDetails.labels.triggeredBy', undefined, 'Triggered by')}: {execution.triggered_by}
                                    </div>
                                  )}
                                </td>
                                <td className={`px-4 py-3`}>
                                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${statusDisplay.bgColor} ${statusDisplay.color}`}>
                                    <span className="mr-1">{statusDisplay.icon}</span>
                                    {statusDisplay.label}
                                  </span>
                                </td>
                                <td className={`px-4 py-3 text-sm ${themeClasses.text.primary}`}>
                                  {execution.execution_duration_seconds
                                    ? `${execution.execution_duration_seconds}s`
                                    : t('agentDetails.messages.notAvailable', undefined, 'N/A')}
                                </td>
                                <td className={`px-4 py-3 text-sm ${themeClasses.text.secondary}`}>
                                  {formatRelativeTime(execution.started_at)}
                                </td>
                                <td className={`px-4 py-3 text-sm font-medium`}>
                                  <button
                                    onClick={() => setSelectedExecutionId(execution.id)}
                                    className="text-blue-600 hover:text-blue-900 dark:text-blue-400 dark:hover:text-blue-300 inline-flex items-center"
                                    title={t('agentDetails.actions.viewExecutionDetails', undefined, 'View execution details')}
                                  >
                                    <Terminal className="w-4 h-4 mr-1" />
                                    {t('agentDetails.actions.view', undefined, 'View')}
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {executions.length > 10 && (
                      <div className={`px-4 py-3 ${themeClasses.bg.secondary} border-t ${themeClasses.border.primary} text-center`}>
                        <p className={`text-sm ${themeClasses.text.muted}`}>
                          {t('agentDetails.messages.showingExecutions', { count: executions.length }, `Showing 10 of ${executions.length} executions`)}
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Assign Policy Modal */}
              {showAssignModal && (
                <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
                  <div className={`${themeClasses.bg.card} rounded-lg shadow-xl max-w-2xl w-full max-h-[90vh] overflow-hidden flex flex-col min-w-0`}>
                    {/* Modal Header */}
                    <div className="flex items-center justify-between gap-2 p-4 sm:p-6 border-b border-gray-200 dark:border-gray-700">
                      <h3 className={`text-lg font-semibold break-words min-w-0 ${themeClasses.text.primary}`}>
                        {t('agentDetails.titles.assignPolicyTo', { deviceName: agent?.device_name }, `Assign Policy to ${agent?.device_name}`)}
                      </h3>
                      <button
                        onClick={() => setShowAssignModal(false)}
                        className={`p-2 flex-shrink-0 rounded-lg ${themeClasses.text.muted} hover:${themeClasses.bg.hover}`}
                      >
                        <XCircle className="w-5 h-5" />
                      </button>
                    </div>

                    {/* Modal Body */}
                    <div className="flex-1 overflow-y-auto p-4 sm:p-6 min-w-0">
                      {loadingPolicies ? (
                        <div className="text-center py-8">
                          <Activity className={`w-8 h-8 mx-auto mb-3 animate-spin ${themeClasses.text.muted}`} />
                          <p className={`${themeClasses.text.secondary}`}>{t('agentDetails.messages.loadingCompatiblePolicies', undefined, 'Loading compatible policies...')}</p>
                        </div>
                      ) : (
                        <>
                          <p className={`text-sm ${themeClasses.text.secondary} mb-4`}>
                            {t('agentDetails.messages.showingCompatiblePolicies', { osType: agent?.os_type, count: availablePolicies.filter(p => !policies.find(ap => ap.id === p.id)).length }, `Showing only policies compatible with ${agent?.os_type} (${availablePolicies.filter(p => !policies.find(ap => ap.id === p.id)).length} available)`)}
                          </p>

                          <div className="space-y-3">
                            {availablePolicies
                              .filter(policy => !policies.find(ap => ap.id === policy.id)) // Exclude already assigned
                              .map(policy => (
                                <div
                                  key={policy.id}
                                  className={`p-4 rounded-lg border ${themeClasses.border.primary} ${themeClasses.bg.hover} hover:shadow-md transition-shadow`}
                                >
                                  <div className="flex flex-wrap items-start justify-between gap-2 min-w-0">
                                    <div className="flex-1 min-w-0">
                                      <h4 className={`text-sm font-semibold break-words ${themeClasses.text.primary}`}>
                                        {policy.policy_name}
                                      </h4>
                                      {policy.description && (
                                        <p className={`text-xs break-words ${themeClasses.text.secondary} mt-1`}>
                                          {policy.description}
                                        </p>
                                      )}
                                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-xs break-words">
                                        <span className={`${themeClasses.text.muted}`}>
                                          {t('agentDetails.labels.type', undefined, 'Type')}: <span className="capitalize">{policy.policy_type.replace(/_/g, ' ')}</span>
                                        </span>
                                        <span className={`${themeClasses.text.muted}`}>
                                          {t('agentDetails.labels.mode', undefined, 'Mode')}: <span className="capitalize">{policy.execution_mode}</span>
                                        </span>
                                        {policy.script_name && (
                                          <span className={`${themeClasses.text.muted}`}>
                                            {t('agentDetails.labels.script', undefined, 'Script')}: {policy.script_name}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    <button
                                      onClick={() => handleAssignPolicy(policy.id)}
                                      disabled={assigningPolicy === policy.id}
                                      className="min-h-[40px] px-3 py-1.5 text-sm font-medium text-white bg-purple-600 hover:bg-purple-700 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                      {assigningPolicy === policy.id ? (
                                        <>
                                          <Activity className="w-4 h-4 inline mr-1 animate-spin" />
                                          {t('agentDetails.messages.assigning', undefined, 'Assigning...')}
                                        </>
                                      ) : (
                                        t('agentDetails.actions.assign', undefined, 'Assign')
                                      )}
                                    </button>
                                  </div>
                                </div>
                              ))}

                            {availablePolicies.filter(p => !policies.find(ap => ap.id === p.id)).length === 0 && (
                              <div className="text-center py-8">
                                <Shield className={`w-12 h-12 mx-auto mb-3 ${themeClasses.text.muted}`} />
                                <p className={`${themeClasses.text.secondary}`}>
                                  {t('agentDetails.messages.noPoliciesAvailable', undefined, 'No compatible policies available to assign')}
                                </p>
                                <p className={`text-xs ${themeClasses.text.muted} mt-2`}>
                                  {t('agentDetails.messages.allPoliciesAssigned', { osType: agent?.os_type }, `All compatible policies for ${agent?.os_type} are already assigned`)}
                                </p>
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </div>

                    {/* Modal Footer */}
                    <div className="flex items-center justify-end gap-3 p-4 sm:p-6 border-t border-gray-200 dark:border-gray-700">
                      <button
                        onClick={() => setShowAssignModal(false)}
                        className={`px-4 py-2 text-sm font-medium ${themeClasses.text.secondary} hover:${themeClasses.bg.hover} rounded-lg transition-colors`}
                      >
                        {t('agentDetails.actions.close', undefined, 'Close')}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Health Tab */}
          {activeTab === 'health' && (
            <HealthChecksTab agentId={agentId} />
          )}

          {/* Trends Tab */}
          {activeTab === 'trends' && (
            <TrendsTab agentId={agentId} />
          )}
        </div>
      </div>

      {/* Permission Denied Modal */}
      <PermissionDeniedModal
        isOpen={permissionDenied.show}
        onClose={() => setPermissionDenied({ show: false })}
        action={permissionDenied.action}
        requiredPermission={permissionDenied.requiredPermission}
        message={permissionDenied.message}
      />

      {/* Execution Details Modal */}
      {selectedExecutionId && (
        <ExecutionDetailsModal
          isOpen={!!selectedExecutionId}
          onClose={() => setSelectedExecutionId(null)}
          executionId={selectedExecutionId}
        />
      )}
    </div>
  );
};

export default AgentDetails;
