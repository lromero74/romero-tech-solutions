import React, { useState } from 'react';
import {
  Activity, AlertTriangle, Calendar, Check, ChevronDown, ChevronRight, Clock, Cpu, DatabaseBackup, FileKey,
  Gauge, HardDrive, MemoryStick, RefreshCw, Server, ShieldCheck, StickyNote, Target, Timer, TrendingDown, TrendingUp,
} from 'lucide-react';
import { themeClasses } from '../../contexts/ThemeContext';
import { useOptionalClientLanguage } from '../../contexts/ClientLanguageContext';
import {
  AlertIconName, AlertIndicator, AlertPresentation, FactTone, Msg, describeAlert, msgText, renderMsg,
} from '../../../backend/utils/alertPresentation.js';

export type AlertRecord = Record<string, unknown>;
export type AlertVariant = 'staff' | 'client';

const ICONS: Record<AlertIconName, React.ComponentType<{ className?: string }>> = {
  cpu: Cpu, memory: MemoryStick, disk: HardDrive, 'trend-up': TrendingUp, 'trend-down': TrendingDown, activity: Activity,
  alert: AlertTriangle, gauge: Gauge, target: Target, timer: Timer, backup: DatabaseBackup, server: Server,
  certificate: FileKey, calendar: Calendar, shield: ShieldCheck, clock: Clock, refresh: RefreshCw, check: Check, note: StickyNote,
};
export const AlertIcon: React.FC<{ name: AlertIconName; className?: string }> = ({ name, className }) => {
  const Cmp = ICONS[name] || AlertTriangle;
  return <Cmp className={className} />;
};

export const SEVERITY_CLASSES: Record<string, string> = {
  critical: 'text-red-700 bg-red-50 border-red-200 dark:text-red-300 dark:bg-red-900/20 dark:border-red-800',
  high: 'text-orange-700 bg-orange-50 border-orange-200 dark:text-orange-300 dark:bg-orange-900/20 dark:border-orange-800',
  warning: 'text-yellow-700 bg-yellow-50 border-yellow-200 dark:text-yellow-300 dark:bg-yellow-900/20 dark:border-yellow-800',
  info: 'text-blue-700 bg-blue-50 border-blue-200 dark:text-blue-300 dark:bg-blue-900/20 dark:border-blue-800',
  neutral: 'text-gray-700 bg-gray-50 border-gray-200 dark:text-gray-300 dark:bg-gray-800 dark:border-gray-700',
};
const BORDER_CLASSES: Record<string, string> = {
  critical: 'border-l-red-500', high: 'border-l-orange-500', warning: 'border-l-yellow-500', info: 'border-l-blue-500', neutral: 'border-l-gray-400',
};
/** Icon colour per severity tone (light + dark). Without it a lucide icon inherits the default text colour, which is black on dark cards. */
export const ICON_TEXT: Record<string, string> = {
  critical: 'text-red-600 dark:text-red-400', high: 'text-orange-600 dark:text-orange-400', warning: 'text-yellow-600 dark:text-yellow-400',
  info: 'text-blue-600 dark:text-blue-400', neutral: 'text-gray-500 dark:text-gray-400',
};
const FACT_TEXT: Record<FactTone, string> = {
  ok: 'text-green-700 dark:text-green-400', warn: 'text-yellow-700 dark:text-yellow-400',
  bad: 'text-red-700 dark:text-red-400', neutral: 'text-gray-900 dark:text-gray-100',
};
const BAR_FILL: Record<FactTone, string> = { ok: 'bg-green-500', warn: 'bg-yellow-500', bad: 'bg-red-500', neutral: 'bg-gray-500' };

/** Text resolver: staff = English literals from the shared catalog; client = DB translation keys via t(). */
export function useAlertText(variant: AlertVariant): (msg: Msg | string | null | undefined) => string {
  const { t } = useOptionalClientLanguage();
  if (variant === 'client') {
    return (msg) => renderMsg(msg, (key, template) => t(key, template));
  }
  return (msg) => msgText(msg, 'en');
}

export const toneKey = (d: AlertPresentation): string => (SEVERITY_CLASSES[d.tone] ? d.tone : 'neutral');

const str = (v: unknown): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));
const fmtDate = (v: unknown): string => {
  const d = new Date(str(v));
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
};

export const SeverityChip: React.FC<{ d: AlertPresentation; text: (m: Msg) => string }> = ({ d, text }) => (
  <span className={`px-2 py-0.5 text-xs font-medium rounded border whitespace-nowrap ${SEVERITY_CLASSES[toneKey(d)]}`}>
    {text(d.severityLabel).toUpperCase()}
  </span>
);

interface TechProps {
  alert: AlertRecord;
  d: AlertPresentation;
  onNavigateToIndicator?: (ind: AlertIndicator, alert: AlertRecord) => void;
}

/** Staff-only expandable: indicator jargon, raw payload, who acknowledged/resolved, notes. */
export const AlertTechnicalDetails: React.FC<TechProps> = ({ alert, d, onNavigateToIndicator }) => {
  const [open, setOpen] = useState(false);
  const description = str(alert.alert_description || alert.description);
  return (
    <div className="mt-3 min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
        className={`inline-flex items-center min-h-[40px] text-sm font-medium ${themeClasses.text.secondary}`}
      >
        {open ? <ChevronDown className="w-4 h-4 mr-1" /> : <ChevronRight className="w-4 h-4 mr-1" />}
        Technical details
      </button>
      {open && (
        <div className={`mt-2 pt-3 border-t ${themeClasses.border.primary} space-y-3 min-w-0`} data-testid="alert-technical">
          {d.indicators.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {d.indicators.map((ind) => {
                const clickable = ind.clickable && !!onNavigateToIndicator;
                return (
                  <div
                    key={ind.key}
                    data-testid="alert-indicator"
                    className={`${themeClasses.bg.secondary} rounded-lg p-3 border ${themeClasses.border.primary} min-w-0 ${clickable ? 'cursor-pointer hover:shadow-md hover:border-blue-500' : ''}`}
                    onClick={(e) => { e.stopPropagation(); if (clickable) onNavigateToIndicator!(ind, alert); }}
                    title={clickable ? `Click to view ${ind.resource.toUpperCase()} chart` : undefined}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-1 mb-2">
                      <span className={`text-sm font-semibold break-words ${themeClasses.text.primary}`}>{ind.indicator}</span>
                      <span className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400">{ind.signal}</span>
                    </div>
                    <dl className={`text-xs ${themeClasses.text.secondary} space-y-1`}>
                      <div className="flex flex-wrap justify-between gap-x-2"><dt>Resource:</dt><dd className="font-medium">{ind.resource.toUpperCase()}</dd></div>
                      <div className="flex flex-wrap justify-between gap-x-2"><dt>Value:</dt><dd className="font-medium break-words">{ind.value || 'N/A'}</dd></div>
                      <div className="flex flex-wrap justify-between gap-x-2"><dt>Threshold:</dt><dd className="font-medium break-words">{ind.threshold}</dd></div>
                      <div className="flex flex-wrap justify-between gap-x-2"><dt>Metric Value:</dt><dd className="font-medium">{ind.resourceValue !== null ? `${ind.resourceValue.toFixed(1)}%` : 'N/A'}</dd></div>
                      {ind.timestamp && <div className="flex flex-wrap justify-between gap-x-2"><dt>Time:</dt><dd className="font-medium">{new Date(ind.timestamp).toLocaleTimeString()}</dd></div>}
                    </dl>
                    {clickable && <p className="mt-2 text-xs text-blue-600 dark:text-blue-400 font-medium">Click to view in agent dashboard</p>}
                  </div>
                );
              })}
            </div>
          )}
          {d.technical.length > 0 && (
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {d.technical.map((t, i) => (
                <div key={`${t.label}-${i}`} className={`${themeClasses.bg.secondary} rounded p-2 min-w-0`}>
                  <dt className={`text-xs font-medium ${themeClasses.text.primary} break-words`}>{t.label}</dt>
                  <dd className={`text-xs ${themeClasses.text.secondary} break-words`}>{t.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {description && <p className={`text-xs break-words ${themeClasses.text.secondary}`}>{description}</p>}
          {!!alert.acknowledged_at && (
            <p className={`text-sm break-words ${themeClasses.text.primary}`}>
              <span className="font-medium">Acknowledged:</span> {fmtDate(alert.acknowledged_at)}
              {alert.acknowledged_by ? ` by ${str(alert.acknowledged_by)}` : ''}
            </p>
          )}
          {!!alert.resolved_at && (
            <p className={`text-sm break-words ${themeClasses.text.primary}`}>
              <span className="font-medium">Resolved:</span> {fmtDate(alert.resolved_at)}
              {alert.resolved_by ? ` by ${str(alert.resolved_by)}` : ''}
            </p>
          )}
          {!!alert.notes && (
            <p className={`text-sm break-words ${themeClasses.text.secondary}`}><span className="font-medium">Notes:</span> {str(alert.notes)}</p>
          )}
        </div>
      )}
    </div>
  );
};

export const ValueBar: React.FC<{ bar: NonNullable<AlertPresentation['bar']> }> = ({ bar }) => {
  const pct = bar.limit > 0 ? Math.max(0, Math.min(100, (bar.value / bar.limit) * 100)) : 0;
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      data-testid="alert-bar"
      className="mt-3 h-2 w-full rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden"
    >
      <div className={`h-full rounded-full ${BAR_FILL[bar.tone]}`} style={{ width: `${pct}%` }} />
    </div>
  );
};

export interface AlertDetailCardProps {
  alert: AlertRecord;
  variant?: AlertVariant;
  /** Action buttons supplied by the caller (acknowledge, resolve, ...). Rendered in a wrapping row. */
  actions?: React.ReactNode;
  onNavigateToIndicator?: (ind: AlertIndicator, alert: AlertRecord) => void;
  now?: number | Date | string;
  className?: string;
}

const AlertDetailCard: React.FC<AlertDetailCardProps> = ({ alert, variant = 'staff', actions, onNavigateToIndicator, now, className = '' }) => {
  const text = useAlertText(variant);
  const d = describeAlert(alert, { now });
  const staff = variant === 'staff';
  const facts = d.facts.filter((f) => staff || !f.staffOnly);
  const tone = toneKey(d);
  const where = [d.device, d.age ? `${d.age}` : null].filter(Boolean).join(' • ');
  return (
    <div
      data-testid="alert-card"
      className={`${themeClasses.bg.card} min-w-0 rounded-lg border border-l-4 ${themeClasses.border.primary} ${BORDER_CLASSES[tone]} shadow-sm p-3 sm:p-4 ${className}`}
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <AlertIcon name={d.icon} className={`w-5 h-5 shrink-0 ${ICON_TEXT[tone]}`} />
        <SeverityChip d={d} text={text} />
        {staff && d.isTest && (
          <span className="px-2 py-0.5 text-xs font-medium rounded border text-purple-600 bg-purple-50 border-purple-200 dark:bg-purple-900/20 dark:border-purple-800 dark:text-purple-400">TEST ALERT</span>
        )}
      </div>
      <h3 className={`mt-2 text-base sm:text-lg font-semibold break-words min-w-0 ${themeClasses.text.primary}`}>{text(d.title)}</h3>
      {where && <p className={`text-sm break-words min-w-0 ${themeClasses.text.secondary}`}>{where}</p>}
      <p className={`mt-2 text-sm break-words min-w-0 ${themeClasses.text.primary}`}>{text(d.summary)}</p>
      {facts.length > 0 && (
        <dl className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2" data-testid="alert-facts">
          {facts.map((f) => (
            <div key={f.id} className={`${themeClasses.bg.secondary} rounded p-2 min-w-0`} data-testid="alert-fact">
              <dt className={`flex items-center gap-1 text-xs ${themeClasses.text.tertiary} min-w-0`}>
                <AlertIcon name={f.icon} className={`w-3 h-3 shrink-0 ${themeClasses.text.tertiary}`} />
                <span className="break-words min-w-0">{text(f.label)}</span>
              </dt>
              <dd className={`text-sm font-semibold break-words min-w-0 ${FACT_TEXT[f.tone]}`}>{text(f.value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {d.bar && <ValueBar bar={d.bar} />}
      <p className={`mt-2 text-xs break-words ${themeClasses.text.tertiary}`} data-testid="alert-status">{text(d.status.text)}</p>
      {staff && <AlertTechnicalDetails alert={alert} d={d} onNavigateToIndicator={onNavigateToIndicator} />}
      {actions && (
        <div className="mt-3 flex flex-wrap gap-2 [&>*]:min-h-[40px]" data-testid="alert-actions">{actions}</div>
      )}
    </div>
  );
};

export default AlertDetailCard;
