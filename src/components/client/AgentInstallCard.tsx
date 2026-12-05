import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Copy, Check, AlertCircle, CheckCircle, Loader, KeyRound } from 'lucide-react';
import apiService from '../../services/apiService';
import { agentService } from '../../services/agentService';
import { useClientLanguage } from '../../contexts/ClientLanguageContext';
import {
  AGENT_PLATFORMS,
  LINUX_FORMATS,
  detectAgentPlatform,
  buildAgentDownloadUrl,
  readBrowserEnv,
} from '../../utils/agentPlatform';

interface AgentInstallCardProps {
  onDeviceConnected?: () => void;
  /** Starts the existing upgrade flow (provided by TrialDevicesManager); omitted when not upgradable. */
  onUpgrade?: () => void;
}

interface TokenData {
  token: string;
  expiresAt: string;
  devicesAllowed: number;
  deviceCount: number;
}

type LimitInfo = { devicesAllowed: number; deviceCount: number };

const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const POLL_INTERVAL_MS = 5000;
const POLL_MAX_TICKS = 180; // 15 minutes

const selectClass =
  'w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm';

const AgentInstallCard: React.FC<AgentInstallCardProps> = ({ onDeviceConnected, onUpgrade }) => {
  const { t } = useClientLanguage();
  const apiBaseUrl = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api';

  const detected = useMemo(() => detectAgentPlatform(readBrowserEnv()), []);
  const [os, setOs] = useState(detected.os);
  const [arch, setArch] = useState(detected.arch);
  const [format, setFormat] = useState(detected.linuxFormat);

  const [statusLoading, setStatusLoading] = useState(true);
  const [limit, setLimit] = useState<LimitInfo | null>(null);
  const [tokenData, setTokenData] = useState<TokenData | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [connected, setConnected] = useState(false);

  const baselineRef = useRef<number>(0);
  const callbackRef = useRef(onDeviceConnected);
  callbackRef.current = onDeviceConnected;

  const platformData = AGENT_PLATFORMS.find(p => p.id === os) || AGENT_PLATFORMS[0];
  const archData = platformData.architectures.find(a => a.id === arch);
  const detectedPlatformData = AGENT_PLATFORMS.find(p => p.id === detected.os);
  const detectedArchData = detectedPlatformData?.architectures.find(a => a.id === detected.arch);

  // Existing-device status on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiService.get<{ success: boolean; data?: LimitInfo }>('/client/agent-registration/status');
        if (!cancelled && res.success && res.data && res.data.deviceCount >= res.data.devicesAllowed) {
          setLimit({ devicesAllowed: res.data.devicesAllowed, deviceCount: res.data.deviceCount });
        }
      } catch {
        // Status is advisory; the token request enforces the limit server-side.
      } finally {
        if (!cancelled) setStatusLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll for the new device after a code is shown
  useEffect(() => {
    if (!tokenData || connected) return;
    let ticks = 0;
    let busy = false;
    const id = setInterval(async () => {
      ticks += 1;
      if (ticks > POLL_MAX_TICKS) {
        clearInterval(id);
        return;
      }
      if (busy) return;
      busy = true;
      try {
        const res = await agentService.listAgents();
        const count = res.success && res.data ? res.data.agents.length : null;
        if (count !== null && count > baselineRef.current) {
          clearInterval(id);
          setConnected(true);
          callbackRef.current?.();
        }
      } catch {
        // transient; try again next tick
      } finally {
        busy = false;
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [tokenData, connected]);

  const handleOsChange = (newOs: string) => {
    setOs(newOs);
    const p = AGENT_PLATFORMS.find(x => x.id === newOs);
    if (p && !p.architectures.some(a => a.id === arch)) {
      setArch((p.architectures.find(a => a.recommended) || p.architectures[0]).id);
    }
  };

  const requestToken = async () => {
    setRequesting(true);
    setTokenError(null);
    try {
      const res = await apiService.post<{ success: boolean; data?: TokenData }>('/client/agent-registration/tokens');
      if (res.success && res.data) {
        let baseline = res.data.deviceCount;
        try {
          const list = await agentService.listAgents();
          if (list.success && list.data) baseline = list.data.agents.length;
        } catch {
          // fall back to the server's device count
        }
        baselineRef.current = baseline;
        setTokenData(res.data);
      } else {
        setTokenError(t('agentInstall.errors.generic', undefined, 'Could not create a registration code. Please try again.'));
      }
    } catch (err) {
      const e = err as { code?: string; status?: number; data?: LimitInfo };
      if (e.code === 'DEVICE_LIMIT_REACHED') {
        setLimit({ devicesAllowed: e.data?.devicesAllowed ?? 0, deviceCount: e.data?.deviceCount ?? 0 });
      } else if (e.code === 'TOO_MANY_TOKENS' || e.status === 429) {
        setTokenError(t('agentInstall.errors.tooMany', undefined, 'Too many registration codes requested. Please wait a few minutes and try again.'));
      } else {
        setTokenError(t('agentInstall.errors.generic', undefined, 'Could not create a registration code. Please try again.'));
      }
    } finally {
      setRequesting(false);
    }
  };

  const validToken = tokenData && TOKEN_PATTERN.test(tokenData.token) ? tokenData.token : null;
  const command = validToken ? `rts-agent --register --token ${validToken}` : null;

  const copyCommand = async () => {
    if (!command) return;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(command);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      const ta = document.createElement('textarea');
      ta.value = command;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      document.body.removeChild(ta);
    }
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const downloadUrl = buildAgentDownloadUrl(apiBaseUrl, os, arch, format);
  const wrap = (children: React.ReactNode) => (
    <div className="p-4 border border-blue-200 dark:border-blue-700 bg-blue-50/50 dark:bg-blue-900/10 rounded-lg">
      <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-3">
        {t('agentInstall.title', undefined, 'Add a device')}
      </h3>
      {children}
    </div>
  );

  if (statusLoading) {
    return wrap(
      <div className="flex items-center text-sm text-gray-600 dark:text-gray-400">
        <Loader className="h-4 w-4 animate-spin mr-2" />
        {t('agentInstall.loading', undefined, 'Checking your plan...')}
      </div>
    );
  }

  if (limit) {
    return wrap(
      <div>
        <div className="flex items-start gap-3 mb-3">
          <AlertCircle className="h-5 w-5 text-yellow-600 dark:text-yellow-400 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-gray-700 dark:text-gray-300">
            {t(
              'agentInstall.limitReached',
              undefined,
              'You have reached your device limit. Upgrade your plan or deactivate a device to add another.'
            )}
          </p>
        </div>
        {onUpgrade && (
          <button
            type="button"
            onClick={onUpgrade}
            className="inline-flex items-center px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg transition-colors"
          >
            {t('agentInstall.manageUpgrade', undefined, 'Manage Devices & Upgrade')}
          </button>
        )}
      </div>
    );
  }

  return wrap(
    <div className="space-y-4">
      {/* Detected platform + overrides */}
      <div>
        <p className="text-sm text-gray-700 dark:text-gray-300 mb-3">
          {t('agentInstall.detected', undefined, 'We detected:')}{' '}
          <strong>
            {detectedPlatformData?.name} ({detectedArchData?.name})
          </strong>
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="text-xs text-gray-600 dark:text-gray-400">
            {t('agentInstall.os', undefined, 'Operating system')}
            <select className={`${selectClass} mt-1`} value={os} onChange={e => handleOsChange(e.target.value)}>
              {AGENT_PLATFORMS.map(p => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
          <label className="text-xs text-gray-600 dark:text-gray-400">
            {t('agentInstall.arch', undefined, 'Architecture')}
            <select className={`${selectClass} mt-1`} value={archData ? arch : ''} onChange={e => setArch(e.target.value)}>
              {platformData.architectures.map(a => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
          </label>
          {os === 'linux' && (
            <label className="text-xs text-gray-600 dark:text-gray-400">
              {t('agentInstall.format', undefined, 'Package format')}
              <select className={`${selectClass} mt-1`} value={format} onChange={e => setFormat(e.target.value)}>
                {LINUX_FORMATS.map(f => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>

      {/* Steps */}
      <ol className="list-decimal list-inside space-y-1 text-sm text-gray-700 dark:text-gray-300">
        <li>{t('agentInstall.step1', undefined, 'Download the RTS Agent installer.')}</li>
        <li>{t('agentInstall.step2', undefined, 'Install it on your device.')}</li>
        <li>{t('agentInstall.step3', undefined, 'Open a terminal (Command Prompt on Windows) and run the command shown below.')}</li>
      </ol>

      {downloadUrl && (
        <a
          href={downloadUrl}
          className="inline-flex items-center justify-center w-full sm:w-auto px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg transition-colors"
        >
          <Download className="h-4 w-4 mr-2" />
          {t('agentInstall.download', undefined, 'Download RTS Agent')}
        </a>
      )}

      {/* Registration code */}
      {!tokenData && (
        <div>
          <button
            type="button"
            onClick={requestToken}
            disabled={requesting}
            className="inline-flex items-center justify-center w-full sm:w-auto px-4 py-2 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 text-sm font-medium rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {requesting ? <Loader className="h-4 w-4 mr-2 animate-spin" /> : <KeyRound className="h-4 w-4 mr-2" />}
            {t('agentInstall.getCode', undefined, 'Get my registration code')}
          </button>
          {tokenError && (
            <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{tokenError}</p>
          )}
        </div>
      )}

      {tokenData && (
        <div>
          {command ? (
            <>
              <div className="flex flex-col sm:flex-row sm:items-stretch gap-2">
                <pre
                  data-testid="agent-register-command"
                  className="flex-1 min-w-0 overflow-x-auto whitespace-pre-wrap break-all p-3 rounded-lg bg-gray-900 text-green-300 text-xs font-mono"
                >{command}</pre>
                <button
                  type="button"
                  onClick={copyCommand}
                  className="inline-flex items-center justify-center px-3 py-2 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 text-sm font-medium rounded-lg transition-colors"
                >
                  {copied ? <Check className="h-4 w-4 mr-2" /> : <Copy className="h-4 w-4 mr-2" />}
                  {copied ? t('agentInstall.copied', undefined, 'Copied') : t('agentInstall.copy', undefined, 'Copy')}
                </button>
              </div>
              <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                {t('agentInstall.expires', undefined, 'This code expires:')} {new Date(tokenData.expiresAt).toLocaleString()}
              </p>
            </>
          ) : (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {t('agentInstall.errors.generic', undefined, 'Could not create a registration code. Please try again.')}
            </p>
          )}
          {!connected && command && (
            <p className="mt-2 flex items-center text-sm text-gray-600 dark:text-gray-400">
              <Loader className="h-4 w-4 animate-spin mr-2" />
              {t('agentInstall.waiting', undefined, 'Waiting for your device to connect...')}
            </p>
          )}
        </div>
      )}

      {connected && (
        <div role="status" className="flex items-center gap-2 p-3 rounded-lg bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-700 text-green-700 dark:text-green-300 text-sm">
          <CheckCircle className="h-5 w-5 flex-shrink-0" />
          {t('agentInstall.connected', undefined, 'Device connected')}
        </div>
      )}
    </div>
  );
};

export default AgentInstallCard;
