import React from 'react';
import { APP_VERSION } from '../../hooks/useVersionCheck';
import { themeClasses } from '../../contexts/ThemeContext';

interface AppVersionLabelProps {
  className?: string;
  /** When provided the label is a button (opens the changelog); otherwise a plain selectable label. */
  onClick?: () => void;
  /** Override the English tooltip / accessible name of the clickable form (e.g. translated). */
  buttonTitle?: string;
  buttonAriaLabel?: string;
}

/** Small muted label showing the running bundle's version. */
const AppVersionLabel: React.FC<AppVersionLabelProps> = ({ className = '', onClick, buttonTitle, buttonAriaLabel }) => {
  const common = `select-text whitespace-nowrap text-[10px] leading-none ${themeClasses.text.muted} ${className}`.trim();
  if (onClick) {
    return (
      <button
        type="button"
        data-testid="app-version"
        title={buttonTitle ?? `Running build v${APP_VERSION}. Click to see what changed.`}
        aria-label={buttonAriaLabel ?? `Version ${APP_VERSION}, show changelog`}
        onClick={onClick}
        className={`${common} underline-offset-2 hover:underline hover:text-blue-600 dark:hover:text-blue-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded`}
      >
        {`v${APP_VERSION}`}
      </button>
    );
  }
  return (
    <span data-testid="app-version" title={`Running build v${APP_VERSION}`} className={common}>
      {`v${APP_VERSION}`}
    </span>
  );
};

export default AppVersionLabel;
