/**
 * T6 — EmployeeNotificationsModal (spec §3.2).
 * - Prefs save body contains EXACTLY the five §3.1 columns, never mfa_codes.
 * - Subscribe/unsubscribe exercise the REAL pushNotificationService methods
 *   (only fetch + browser APIs are shimmed/mocked — never the unit under test).
 * - "Send test" button renders only when
 *   checkPermission('push_notifications.send_test') is true (usePermission
 *   mocked per the HealthChecksTab pattern).
 *
 * RED (pre-build): FAILS — component does not exist.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

const mockCheckPermission = jest.fn();

jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({
    hasPermission: false,
    checkPermission: mockCheckPermission,
    isExecutive: false,
    loading: false,
    error: null,
    refreshPermissions: jest.fn(),
    permissions: [],
    roles: [],
  }),
}));

jest.mock('../../../services/apiService', () => {
  // Mirrors the real module shape: named + default export of one singleton.
  const apiService = {
    get: jest.fn().mockResolvedValue({ data: { success: true, data: [] } }),
    post: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
    getToken: jest.fn().mockResolvedValue('test-csrf-token'),
  };
  return { __esModule: true, default: apiService, apiService };
});

import EmployeeNotificationsModal from '../../../components/admin/AdminEmployees_Modals/EmployeeNotificationsModal';
import { pushNotificationService } from '../../../services/pushNotificationService';

const PUSH_COLS = [
  'new_client_signup',
  'new_service_request',
  'service_request_updated',
  'invoice_created',
  'invoice_paid',
];

// --- Browser shims so the REAL subscribe()/unsubscribe() can run in JSDOM ---
function installPushShims() {
  const fakeSub = {
    endpoint: 'https://push.example/sub-1',
    toJSON: () => ({ endpoint: 'https://push.example/sub-1', keys: { p256dh: 'x', auth: 'y' } }),
    unsubscribe: jest.fn().mockResolvedValue(true),
  };
  const pushManager = {
    subscribe: jest.fn().mockResolvedValue(fakeSub),
    getSubscription: jest.fn().mockResolvedValue(null),
  };
  Object.defineProperty(window.navigator, 'serviceWorker', {
    value: {
      getRegistration: jest.fn().mockResolvedValue(null),
      register: jest.fn().mockResolvedValue({ pushManager }),
      ready: Promise.resolve({ pushManager }),
    },
    configurable: true,
  });
  (window as unknown as Record<string, unknown>).PushManager = function PushManager() {};
  (window as unknown as Record<string, unknown>).Notification = {
    permission: 'granted',
    requestPermission: jest.fn().mockResolvedValue('granted'),
  };
  return { pushManager, fakeSub };
}

function mockFetchRouter(captured: { putBody?: unknown; calls: string[] }) {
  return jest.fn(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    captured.calls.push(`${method} ${url}`);
    const json = (body: unknown, ok = true) => ({
      ok,
      json: async () => body,
    });
    if (url.includes('/push/preferences') && method === 'GET') {
      return json({
        new_client_signup: true,
        new_service_request: true,
        service_request_updated: true,
        invoice_created: true,
        invoice_paid: true,
      });
    }
    if (url.includes('/push/preferences') && method === 'PUT') {
      captured.putBody = JSON.parse(init?.body as string);
      return json({ success: true });
    }
    if (url.includes('/push/vapid-public-key')) {
      return json({ publicKey: 'B'.repeat(87) });
    }
    if (url.includes('/push/subscribe') && method === 'POST') return json({ success: true });
    if (url.includes('/push/unsubscribe')) return json({ success: true });
    if (url.includes('/push/test')) return json({ success: true });
    return json({}, false);
  });
}

describe('EmployeeNotificationsModal (T6)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem('sessionToken', 'test-token');
    pushNotificationService.subscription = null;
    pushNotificationService.registration = null;
    installPushShims();
    mockCheckPermission.mockReset();
    mockCheckPermission.mockReturnValue(false);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('saves exactly the five persisted columns and never mfa_codes', async () => {
    const captured: { putBody?: unknown; calls: string[] } = { calls: [] };
    global.fetch = mockFetchRouter(captured) as unknown as typeof fetch;

    render(<EmployeeNotificationsModal isOpen onClose={() => {}} />);

    // Toggle one pref off, then save.
    const checkbox = await screen.findByLabelText(/new client signup/i);
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: /save.*prefer/i }));

    await waitFor(() => {
      expect(captured.putBody).toBeDefined();
    });
    const body = captured.putBody as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([...PUSH_COLS].sort());
    expect(body).not.toHaveProperty('mfa_codes');
    expect(body.new_client_signup).toBe(false);
  });

  it('subscribe toggle calls the real subscribe() and registers on the server', async () => {
    const captured: { putBody?: unknown; calls: string[] } = { calls: [] };
    global.fetch = mockFetchRouter(captured) as unknown as typeof fetch;
    const subscribeSpy = jest.spyOn(pushNotificationService, 'subscribe');

    render(<EmployeeNotificationsModal isOpen onClose={() => {}} />);

    const toggle = await screen.findByRole('button', { name: /enable push|subscribe/i });
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(subscribeSpy).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(captured.calls.some((c) => c.includes('/push/subscribe'))).toBe(true);
    });
  });

  it('unsubscribe calls the real unsubscribe() and notifies the server', async () => {
    const captured: { putBody?: unknown; calls: string[] } = { calls: [] };
    global.fetch = mockFetchRouter(captured) as unknown as typeof fetch;

    // Seed an active subscription so the real unsubscribe() has work to do,
    // then report it from getSubscription so the modal shows the disable path.
    const { pushManager, fakeSub } = installPushShims();
    await pushNotificationService.subscribe();
    pushManager.getSubscription.mockResolvedValue(fakeSub);
    const unsubscribeSpy = jest.spyOn(pushNotificationService, 'unsubscribe');
    captured.calls.length = 0;

    render(<EmployeeNotificationsModal isOpen onClose={() => {}} />);

    const toggle = await screen.findByRole('button', { name: /disable|unsubscribe/i });
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(unsubscribeSpy).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(captured.calls.some((c) => c.includes('/push/unsubscribe'))).toBe(true);
    });
  });

  it('hides the send-test button without push_notifications.send_test', async () => {
    mockCheckPermission.mockReturnValue(false);
    global.fetch = mockFetchRouter({ calls: [] }) as unknown as typeof fetch;

    render(<EmployeeNotificationsModal isOpen onClose={() => {}} />);
    await screen.findByLabelText(/new client signup/i);

    expect(screen.queryByRole('button', { name: /send test/i })).not.toBeInTheDocument();
    expect(mockCheckPermission).toHaveBeenCalledWith('push_notifications.send_test');
  });

  it('shows the send-test button with push_notifications.send_test', async () => {
    mockCheckPermission.mockImplementation((key: string) => key === 'push_notifications.send_test');
    global.fetch = mockFetchRouter({ calls: [] }) as unknown as typeof fetch;

    render(<EmployeeNotificationsModal isOpen onClose={() => {}} />);
    await screen.findByLabelText(/new client signup/i);

    expect(screen.getByRole('button', { name: /send test/i })).toBeInTheDocument();
  });
});
