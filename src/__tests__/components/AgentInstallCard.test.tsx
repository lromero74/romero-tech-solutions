/**
 * AgentInstallCard: only the transport edge (apiService, agentService) is mocked.
 */
import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../services/apiService', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
}));
jest.mock('../../services/agentService', () => ({
  agentService: { listAgents: jest.fn() },
}));
jest.mock('../../contexts/ClientLanguageContext', () => ({
  useClientLanguage: () => ({
    t: (_key: string, _vars?: unknown, fallback?: string) => fallback ?? _key,
  }),
}));

import AgentInstallCard from '../../components/client/AgentInstallCard';
import apiService from '../../services/apiService';
import { agentService } from '../../services/agentService';

const mGet = apiService.get as jest.Mock;
const mPost = apiService.post as jest.Mock;
const mList = agentService.listAgents as jest.Mock;

const TOKEN = 'a1'.repeat(32);
const agents = (n: number) => ({ success: true, data: { agents: Array.from({ length: n }, (_, i) => ({ id: String(i) })), count: n } });
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };

describe('AgentInstallCard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(MAC_UA);
    jest.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel');
    Object.defineProperty(window.navigator, 'maxTouchPoints', { value: 5, configurable: true });
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); // jsdom has no WebGL
    mGet.mockResolvedValue({ success: true, data: { devicesAllowed: 2, deviceCount: 0 } });
    mList.mockResolvedValue(agents(0));
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('shows the detected OS preselected with a download link', async () => {
    render(<AgentInstallCard />);
    expect(await screen.findByText(/macOS \(Apple Silicon/)).toBeInTheDocument();
    expect(screen.getByLabelText('Operating system')).toHaveValue('macos');
    expect(screen.getByLabelText('Architecture')).toHaveValue('arm64');
    expect(screen.getByRole('link', { name: /Download RTS Agent/ }).getAttribute('href')).toMatch(/\/agent\/download\/macos\?arch=arm64$/);
  });

  it('shows the upgrade prompt and no install UI when the limit is reached', async () => {
    mGet.mockResolvedValue({ success: true, data: { devicesAllowed: 2, deviceCount: 2 } });
    const onUpgrade = jest.fn();
    render(<AgentInstallCard onUpgrade={onUpgrade} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage Devices & Upgrade' }));
    expect(onUpgrade).toHaveBeenCalled();
    expect(screen.queryByText(/Download RTS Agent/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Get my registration code/)).not.toBeInTheDocument();
  });

  it('shows the command with the token and a copy button', async () => {
    mPost.mockResolvedValue({ success: true, data: { token: TOKEN, expiresAt: '2030-01-01T00:00:00Z', devicesAllowed: 2, deviceCount: 0 } });
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<AgentInstallCard />);
    fireEvent.click(await screen.findByRole('button', { name: /Get my registration code/ }));
    const cmd = await screen.findByTestId('agent-register-command');
    expect(cmd).toHaveTextContent(`rts-agent --register --token ${TOKEN}`);
    fireEvent.click(screen.getByRole('button', { name: /Copy/ }));
    await flush();
    expect(writeText).toHaveBeenCalledWith(`rts-agent --register --token ${TOKEN}`);
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('does not embed a malformed token in a command', async () => {
    mPost.mockResolvedValue({ success: true, data: { token: 'abc; rm -rf /', expiresAt: '2030-01-01T00:00:00Z', devicesAllowed: 2, deviceCount: 0 } });
    render(<AgentInstallCard />);
    fireEvent.click(await screen.findByRole('button', { name: /Get my registration code/ }));
    await screen.findByRole('alert');
    expect(screen.queryByTestId('agent-register-command')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('rm -rf');
  });

  it('shows friendly text on 429', async () => {
    mPost.mockRejectedValue(Object.assign(new Error('x'), { code: 'TOO_MANY_TOKENS', status: 429 }));
    render(<AgentInstallCard />);
    fireEvent.click(await screen.findByRole('button', { name: /Get my registration code/ }));
    expect(await screen.findByText(/Too many registration codes/)).toBeInTheDocument();
  });

  it('switches to the limit message on DEVICE_LIMIT_REACHED', async () => {
    mPost.mockRejectedValue(Object.assign(new Error('x'), { code: 'DEVICE_LIMIT_REACHED', status: 403 }));
    render(<AgentInstallCard />);
    fireEvent.click(await screen.findByRole('button', { name: /Get my registration code/ }));
    expect(await screen.findByText(/reached your device limit/)).toBeInTheDocument();
  });

  it('polls, detects a new agent, shows Device connected and calls back', async () => {
    mPost.mockResolvedValue({ success: true, data: { token: TOKEN, expiresAt: '2030-01-01T00:00:00Z', devicesAllowed: 2, deviceCount: 0 } });
    mList.mockResolvedValueOnce(agents(0)); // baseline
    mList.mockResolvedValue(agents(1));
    const cb = jest.fn();
    render(<AgentInstallCard onDeviceConnected={cb} />);
    fireEvent.click(await screen.findByRole('button', { name: /Get my registration code/ }));
    await screen.findByTestId('agent-register-command');
    expect(cb).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(5000); });
    await waitFor(() => expect(screen.getByText('Device connected')).toBeInTheDocument());
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('stops polling on unmount', async () => {
    mPost.mockResolvedValue({ success: true, data: { token: TOKEN, expiresAt: '2030-01-01T00:00:00Z', devicesAllowed: 2, deviceCount: 0 } });
    const { unmount } = render(<AgentInstallCard />);
    fireEvent.click(await screen.findByRole('button', { name: /Get my registration code/ }));
    await screen.findByTestId('agent-register-command');
    unmount();
    const calls = mList.mock.calls.length;
    await act(async () => { jest.advanceTimersByTime(20000); });
    expect(mList.mock.calls.length).toBe(calls);
  });
});
