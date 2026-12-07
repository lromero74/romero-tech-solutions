import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { themeClasses } from '../../contexts/ThemeContext';
import { usePermission } from '../../hooks/usePermission';

/** Window event AdminDataContext re-dispatches from the websocket 'alert:escalated' event. */
export const ESCALATION_EVENT = 'alert:escalated';
const MAX_TOASTS = 3;

export interface EscalationToast {
  key: string;
  alertId: string;
  severity: string;
  title: string;
  summary: string;
  device: string;
  business: string;
  step: string;
}

const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');

/** Defensive parse of the backend payload ({alert, escalation, headline, summary}); every field may be missing. */
export function parseEscalationPayload(data: any, seq: number): EscalationToast {
  const a = data && typeof data === 'object' && data.alert && typeof data.alert === 'object' ? data.alert : {};
  const e = data && typeof data === 'object' && data.escalation && typeof data.escalation === 'object' ? data.escalation : {};
  const alertId = str(a.id);
  return {
    key: `${alertId || 'x'}-${seq}`,
    alertId,
    severity: str(a.severity).toLowerCase() || 'alert',
    title: str(a.alert_name) || str(data?.headline) || 'Escalated alert',
    summary: str(data?.summary) || str(a.description),
    device: str(a.agent_name),
    business: str(a.business_name),
    step: str(e.step_number),
  };
}

const sevClass = (s: string) =>
  s === 'critical' ? 'border-red-500 bg-red-50 dark:bg-red-950'
    : s === 'high' || s === 'warning' ? 'border-orange-500 bg-orange-50 dark:bg-orange-950'
      : 'border-yellow-500 bg-yellow-50 dark:bg-yellow-950';

interface Props { onViewAlerts: () => void }

const EscalationAlertToasts: React.FC<Props> = ({ onViewAlerts }) => {
  const { checkPermission } = usePermission();
  const canViewAlerts = checkPermission('view.agents.enable'); // same gate as the Alert History sidebar item
  const [toasts, setToasts] = useState<EscalationToast[]>([]);

  useEffect(() => {
    let seq = 0;
    const handler = (ev: Event) => {
      const t = parseEscalationPayload((ev as CustomEvent).detail, ++seq);
      setToasts(prev => [t, ...prev.filter(p => !(t.alertId && p.alertId === t.alertId))].slice(0, MAX_TOASTS));
    };
    window.addEventListener(ESCALATION_EVENT, handler);
    return () => window.removeEventListener(ESCALATION_EVENT, handler);
  }, []);

  if (toasts.length === 0) return null;
  const dismiss = (key: string) => setToasts(prev => prev.filter(t => t.key !== key));

  return (
    <div className="fixed top-2 left-2 right-2 sm:left-auto sm:right-4 sm:top-4 sm:w-96 z-[100] flex flex-col gap-2" data-testid="escalation-toasts">
      {toasts.map(t => (
        <div key={t.key} role="alert" className={`border-l-4 rounded-md shadow-lg p-3 ${sevClass(t.severity)} ${themeClasses.text.primary}`}>
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5 text-red-600 dark:text-red-400" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold uppercase">{t.severity} escalation{t.step ? ` (step ${t.step})` : ''}</p>
              <p className="font-medium break-words">{t.title}</p>
              {t.summary && <p className={`text-sm break-words ${themeClasses.text.secondary}`}>{t.summary}</p>}
              {(t.device || t.business) && (
                <p className={`text-xs break-words ${themeClasses.text.tertiary}`}>{[t.device, t.business].filter(Boolean).join(' / ')}</p>
              )}
              {canViewAlerts && (
                <button type="button" onClick={() => { onViewAlerts(); dismiss(t.key); }}
                  className={`mt-2 px-3 py-1.5 text-sm rounded-md ${themeClasses.button.primary}`}>
                  View Alert History
                </button>
              )}
            </div>
            <button type="button" aria-label="Dismiss" onClick={() => dismiss(t.key)} className={`p-1 rounded ${themeClasses.bg.hover}`}>
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};

export default EscalationAlertToasts;
