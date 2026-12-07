import React from 'react';
import { Monitor, AlertTriangle, X } from 'lucide-react';
import { themeClasses } from '../../contexts/ThemeContext';

// Plain-text notices for the Remote Control icon. All text is rendered as
// React text nodes (escaped); device names are never injected as HTML.

export const WAYLAND_PROMPT_MESSAGE =
  'Someone at the machine must approve a screen-sharing prompt before the session can start.';

export const rdpDownloadedMessage = (deviceName: string): string =>
  `Remote Desktop file downloaded for ${deviceName}. Open it with your RDP client ` +
  '(Microsoft Remote Desktop on Mac, built-in Remote Desktop Connection on Windows) ' +
  'and sign in with the RDP username/password you set on that machine. ' +
  'Your computer must be signed in to Tailscale.';

export const RdpDownloadedModal: React.FC<{ deviceName: string; onClose: () => void }> = ({ deviceName, onClose }) => (
  <div
    className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-60 p-4"
    role="dialog"
    aria-modal="true"
    aria-label="Remote Desktop file downloaded"
  >
    <div className={`${themeClasses.bg.modal} ${themeClasses.border.primary} border rounded-lg shadow-xl w-full max-w-md min-w-0 p-5`}>
      <div className="flex items-start gap-3 min-w-0">
        <Monitor className="w-6 h-6 flex-shrink-0 text-indigo-500" />
        <p className={`text-sm break-words min-w-0 ${themeClasses.text.primary}`}>
          {rdpDownloadedMessage(deviceName)}
        </p>
      </div>
      <div className="mt-4 flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 text-sm rounded bg-indigo-600 text-white hover:bg-indigo-700"
        >
          OK
        </button>
      </div>
    </div>
  </div>
);

export const WaylandPromptNotice: React.FC<{ onDismiss: () => void }> = ({ onDismiss }) => (
  <div
    role="status"
    className="fixed top-4 left-4 right-4 sm:left-auto sm:max-w-sm z-[60] flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/40 dark:border-amber-700 px-3 py-2 shadow-lg min-w-0"
  >
    <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0 text-amber-600 dark:text-amber-400" />
    <p className="text-sm break-words min-w-0 flex-1 text-amber-900 dark:text-amber-100">{WAYLAND_PROMPT_MESSAGE}</p>
    <button type="button" onClick={onDismiss} aria-label="Dismiss" className="flex-shrink-0 text-amber-700 dark:text-amber-300">
      <X className="w-4 h-4" />
    </button>
  </div>
);
