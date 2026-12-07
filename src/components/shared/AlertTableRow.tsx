import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { themeClasses } from '../../contexts/ThemeContext';
import AlertDetailCard, { AlertDetailCardProps, AlertIcon, ICON_TEXT, SEVERITY_CLASSES, toneKey, useAlertText } from './AlertDetailCard';
import { describeAlert } from '../../../backend/utils/alertPresentation.js';

/** Column header; hidden on narrow viewports where each row reflows into a stacked mini-row. */
export const AlertTableHeader: React.FC = () => (
  <div className={`hidden sm:grid grid-cols-12 gap-x-2 px-3 py-1 text-xs font-medium ${themeClasses.text.tertiary}`} data-testid="alert-table-header">
    <span className="col-span-1">Severity</span><span className="col-span-4">What</span><span className="col-span-3">Where</span>
    <span className="col-span-1">Now</span><span className="col-span-1">Limit</span><span className="col-span-2">Age</span>
  </div>
);

/** Dense one-line row (grid on sm+, stacked on phones); clicking expands the full card beneath. */
const AlertTableRow: React.FC<AlertDetailCardProps> = (props) => {
  const { alert, variant = 'staff', now } = props;
  const [open, setOpen] = useState(false);
  const text = useAlertText(variant);
  const d = describeAlert(alert, { now });
  const tone = toneKey(d);
  return (
    <div data-testid="alert-table-row" className={`min-w-0 rounded-lg border ${themeClasses.border.primary} ${themeClasses.bg.card}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
        className="w-full min-w-0 min-h-[40px] grid grid-cols-6 sm:grid-cols-12 items-center gap-x-2 gap-y-1 px-3 py-2 text-left"
      >
        <span className={`col-span-1 inline-flex items-center gap-1 ${SEVERITY_CLASSES[tone].split(' ')[0]}`} title={text(d.severityLabel)}>
          <AlertIcon name={d.icon} className={`w-4 h-4 shrink-0 ${ICON_TEXT[tone]}`} />
          <span className="sr-only">{text(d.severityLabel)}</span>
        </span>
        <span className={`col-span-5 sm:col-span-4 min-w-0 break-words text-sm font-medium ${themeClasses.text.primary}`}>{text(d.title)}</span>
        <span className={`col-span-6 sm:col-span-3 min-w-0 break-words text-xs sm:text-sm ${themeClasses.text.secondary}`}>{d.device || ''}</span>
        <span className={`col-span-2 sm:col-span-1 min-w-0 break-words text-xs sm:text-sm ${themeClasses.text.primary}`}>
          <span className="sm:hidden">Now: </span>{d.row.now || '-'}
        </span>
        <span className={`col-span-2 sm:col-span-1 min-w-0 break-words text-xs sm:text-sm ${themeClasses.text.primary}`}>
          <span className="sm:hidden">Limit: </span>{d.row.limit || '-'}
        </span>
        <span className={`col-span-2 min-w-0 break-words text-xs sm:text-sm ${themeClasses.text.tertiary} flex items-center justify-between gap-1`}>
          <span><span className="sm:hidden">Age: </span>{d.age || '-'}</span>
          {open ? <ChevronDown className="w-4 h-4 shrink-0" /> : <ChevronRight className="w-4 h-4 shrink-0" />}
        </span>
      </button>
      {open && <div className="px-2 pb-2"><AlertDetailCard {...props} /></div>}
    </div>
  );
};

export default AlertTableRow;
