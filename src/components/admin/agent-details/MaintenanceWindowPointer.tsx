import React from 'react';
import { themeClasses } from '../../../contexts/ThemeContext';
import type { AgentDevice } from '../../../services/agentService';
import { isManagerBlocked } from './updateRulesUtils';

/** The element id of <HostMaintenanceCard>. */
export const HOST_MAINTENANCE_CARD_ID = 'host-maintenance-card';

interface Props {
  agent?: AgentDevice | null;
  /** Package managers listed next to this note. */
  managers: string[];
}

/** Shown beside blocked update buttons when the host offers its own maintenance procedure. */
export const MaintenanceWindowPointer: React.FC<Props> = ({ agent, managers }) => {
  if (agent?.maintenanceWindowAvailable !== true) return null;
  if (!managers.some((m) => isManagerBlocked(agent.blockedUpdateManagers, m))) return null;
  return (
    <p className={`text-xs mb-2 ${themeClasses.text.secondary}`}>
      Blocked here, but this host has its own procedure.{' '}
      <button
        type="button"
        className="underline text-blue-600 dark:text-blue-400 min-h-[40px]"
        onClick={() => document.getElementById(HOST_MAINTENANCE_CARD_ID)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
      >
        Go to Maintenance window
      </button>
    </p>
  );
};
