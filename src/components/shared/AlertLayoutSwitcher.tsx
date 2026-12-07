import React from 'react';
import { LayoutGrid, Milestone, Table2 } from 'lucide-react';
import { themeClasses } from '../../contexts/ThemeContext';
import { ALERT_LAYOUTS, AlertLayout } from '../../hooks/useAlertLayout';

const OPTIONS: Record<AlertLayout, { label: string; Icon: React.ComponentType<{ className?: string }> }> = {
  card: { label: 'Card layout', Icon: LayoutGrid },
  timeline: { label: 'Timeline layout', Icon: Milestone },
  table: { label: 'Table rows layout', Icon: Table2 },
};

interface Props {
  value: AlertLayout;
  onChange: (next: AlertLayout) => void;
}

/** Small segmented control (staff UI only) for choosing the alert detail layout. */
const AlertLayoutSwitcher: React.FC<Props> = ({ value, onChange }) => (
  <div
    role="group"
    aria-label="Alert layout"
    data-testid="alert-layout-switcher"
    className={`inline-flex shrink-0 rounded-md border ${themeClasses.border.primary} overflow-hidden`}
  >
    {ALERT_LAYOUTS.map((id) => {
      const { label, Icon } = OPTIONS[id];
      const active = id === value;
      return (
        <button
          key={id}
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={active}
          data-layout={id}
          onClick={() => onChange(id)}
          className={`inline-flex items-center justify-center min-h-[40px] min-w-[40px] px-2 ${
            active ? 'bg-blue-600 text-white' : `${themeClasses.bg.primary} ${themeClasses.text.secondary} hover:bg-gray-100 dark:hover:bg-gray-700`
          }`}
        >
          <Icon className="w-4 h-4" />
        </button>
      );
    })}
  </div>
);

export default AlertLayoutSwitcher;
