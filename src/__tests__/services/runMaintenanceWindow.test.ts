import { describe, it, expect, jest } from '@jest/globals';

const mockPost = jest.fn<any>(() => Promise.resolve({ success: true }));
jest.mock('../../services/apiService', () => ({
  __esModule: true,
  default: { post: (...args: any[]) => mockPost(...args) },
  apiService: { post: (...args: any[]) => mockPost(...args) },
}));

import { agentService } from '../../services/agentService';

describe('agentService.runMaintenanceWindow', () => {
  it.each([true, false])('sends exactly {dry_run: %p} and nothing else', async dryRun => {
    mockPost.mockClear();
    await agentService.runMaintenanceWindow('a1', { dryRun });
    expect(mockPost).toHaveBeenCalledWith('/agents/a1/commands', {
      command_type: 'run_maintenance_window',
      command_params: { dry_run: dryRun },
    });
  });
});

describe('agentService.decideCommandApproval', () => {
  it.each(['approve', 'reject'] as const)('posts to the %s route with no command content', async decision => {
    mockPost.mockClear();
    await agentService.decideCommandApproval('a1', 'c1', decision);
    expect(mockPost).toHaveBeenCalledWith(`/agents/a1/commands/c1/${decision}`, {});
  });
});
