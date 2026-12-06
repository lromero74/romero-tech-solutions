import React from 'react';
import { DatabaseBackup } from 'lucide-react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { AgentDetailsComponentProps } from './types';
import { useOptionalClientLanguage } from '../../../contexts/ClientLanguageContext';

export type BackupState = 'none' | 'issues' | 'running' | 'healthy';

/** Priority: issues (red) > running > healthy (green); nothing detected is amber. */
export function getBackupState(m: {
  backups_detected?: number | null;
  backups_running?: number | null;
  backups_with_issues?: number | null;
}): BackupState {
  if ((m.backups_with_issues || 0) > 0) return 'issues';
  if ((m.backups_detected || 0) <= 0) return 'none';
  if ((m.backups_running || 0) > 0) return 'running';
  return 'healthy';
}

const BADGE: Record<BackupState, { cls: string; key: string; fallback: string }> = {
  none: { cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300', key: 'none', fallback: 'No backup detected' },
  running: { cls: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300', key: 'running', fallback: 'Backup running' },
  issues: { cls: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300', key: 'issues', fallback: 'Backup issues' },
  healthy: { cls: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300', key: 'healthy', fallback: 'Backups healthy' },
};

export const BackupStatus: React.FC<AgentDetailsComponentProps> = ({ latestMetrics }) => {
  const { t } = useOptionalClientLanguage();
  if (!latestMetrics) return null;

  const state = getBackupState(latestMetrics);
  const badge = BADGE[state];
  const detected = latestMetrics.backups_detected || 0;
  const issues = latestMetrics.backups_with_issues || 0;
  const failing = (latestMetrics.backup_data || []).filter(b => b.error_message);

  return (
    <div className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg p-4 sm:p-6`}>
      <h3 className={`text-lg font-semibold ${themeClasses.text.primary} mb-4 flex items-center flex-wrap gap-2`}>
        <DatabaseBackup className="w-5 h-5 mr-2" />
        {t('agentDetails.backupStatus.title', undefined, 'Backup Status')}
        <span
          data-testid="backup-badge"
          data-state={state}
          className={`ml-auto px-2.5 py-0.5 rounded-full text-xs font-semibold ${badge.cls}`}
        >
          {t(`agentDetails.backupStatus.state.${badge.key}`, undefined, badge.fallback)}
        </span>
      </h3>
      <p className={`text-sm ${themeClasses.text.secondary}`}>
        {t('agentDetails.backupStatus.summary', undefined, `${detected} detected, ${latestMetrics.backups_running || 0} running, ${issues} with issues`)}
      </p>
      {failing.length > 0 && (
        <ul className={`mt-3 space-y-1 text-sm ${themeClasses.text.secondary}`}>
          {failing.map((b, i) => (
            <li key={`${b.name}-${i}`} className="break-words">
              <span className="font-medium">{b.name}</span>: {b.error_message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
