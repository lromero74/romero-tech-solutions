import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { BackupStatus, getBackupState } from '../../../../components/admin/agent-details/BackupStatus';
import type { AgentMetric } from '../../../../services/agentService';

jest.mock('../../../../contexts/ClientLanguageContext', () => ({
  useOptionalClientLanguage: () => ({ t: (_k: string, _p: unknown, f: string) => f }),
}));

const m = (o: Record<string, unknown>) => o as unknown as AgentMetric;

describe('getBackupState', () => {
  it('maps counts to states with issues taking priority', () => {
    expect(getBackupState({})).toBe('none');
    expect(getBackupState({ backups_detected: 0 })).toBe('none');
    expect(getBackupState({ backups_detected: 1 })).toBe('healthy');
    expect(getBackupState({ backups_detected: 1, backups_running: 1 })).toBe('running');
    expect(getBackupState({ backups_detected: 2, backups_running: 1, backups_with_issues: 1 })).toBe('issues');
    expect(getBackupState({ backups_with_issues: 1 })).toBe('issues');
  });
});

describe('BackupStatus', () => {
  it.each([
    [{}, 'none', 'No backup detected'],
    [{ backups_detected: 1 }, 'healthy', 'Backups healthy'],
    [{ backups_detected: 1, backups_running: 1 }, 'running', 'Backup running'],
    [{ backups_detected: 1, backups_with_issues: 1 }, 'issues', 'Backup issues'],
  ])('renders badge for %j', (metric, state, text) => {
    render(<BackupStatus latestMetrics={m(metric)} />);
    const b = screen.getByTestId('backup-badge');
    expect(b).toHaveAttribute('data-state', state);
    expect(b).toHaveTextContent(text);
  });
  it('lists failing backups and renders nothing without metrics', () => {
    const { container, rerender } = render(<BackupStatus latestMetrics={null} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<BackupStatus latestMetrics={m({ backups_detected: 1, backups_with_issues: 1, backup_data: [{ name: 'Veeam', error_message: '<b>x</b> failed' }] })} />);
    expect(screen.getByText(/Veeam/)).toBeInTheDocument();
    expect(screen.getByText(/<b>x<\/b> failed/)).toBeInTheDocument(); // rendered as text, not HTML
  });
});
