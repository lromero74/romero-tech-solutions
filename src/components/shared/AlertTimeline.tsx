import React from 'react';
import { themeClasses } from '../../contexts/ThemeContext';
import {
  AlertDetailCardProps, AlertIcon, AlertTechnicalDetails, ICON_TEXT, SEVERITY_CLASSES, SeverityChip, useAlertText, toneKey,
} from './AlertDetailCard';
import { describeAlert } from '../../../backend/utils/alertPresentation.js';

/** Vertical timeline built only from data the alert carries (no escalation history available). */
const AlertTimeline: React.FC<AlertDetailCardProps> = ({ alert, variant = 'staff', actions, onNavigateToIndicator, now, className = '' }) => {
  const text = useAlertText(variant);
  const d = describeAlert(alert, { now });
  const tone = toneKey(d);
  return (
    <div data-testid="alert-timeline" className={`${themeClasses.bg.card} min-w-0 rounded-lg border ${themeClasses.border.primary} p-3 sm:p-4 ${className}`}>
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <AlertIcon name={d.icon} className={`w-5 h-5 shrink-0 ${ICON_TEXT[tone]}`} />
        <SeverityChip d={d} text={text} />
        <h3 className={`text-base font-semibold break-words min-w-0 ${themeClasses.text.primary}`}>{text(d.title)}</h3>
      </div>
      {d.device && <p className={`text-sm break-words min-w-0 ${themeClasses.text.secondary}`}>{d.device}</p>}
      <ol className={`mt-3 ml-2 border-l-2 pl-4 space-y-3 ${themeClasses.border.primary}`}>
        {d.timeline.map((ev) => (
          <li key={ev.id} data-testid="timeline-event" className="relative min-w-0">
            <span className={`absolute -left-[25px] top-0.5 rounded-full border p-1 ${SEVERITY_CLASSES[ev.id === 'detected' ? tone : 'neutral']}`}>
              <AlertIcon name={ev.icon} className="w-3 h-3" />
            </span>
            <p className={`text-sm font-medium break-words ${themeClasses.text.primary}`}>{text(ev.title)}</p>
            {ev.at && <p className={`text-xs ${themeClasses.text.tertiary}`}>{new Date(ev.at).toLocaleString()}</p>}
            {ev.detail && <p className={`text-sm break-words ${themeClasses.text.secondary}`}>{text(ev.detail)}</p>}
          </li>
        ))}
      </ol>
      <p className={`mt-3 text-sm break-words ${themeClasses.text.primary}`}>{text(d.summary)}</p>
      <p className={`mt-1 text-xs break-words ${themeClasses.text.tertiary}`}>{text(d.status.text)}</p>
      {variant === 'staff' && <AlertTechnicalDetails alert={alert} d={d} onNavigateToIndicator={onNavigateToIndicator} />}
      {actions && <div className="mt-3 flex flex-wrap gap-2 [&>*]:min-h-[40px]" data-testid="alert-actions">{actions}</div>}
    </div>
  );
};

export default AlertTimeline;
