/**
 * T2 — TrustedDeviceManagement must render in the admin tree (spec §0b).
 *
 * The admin tree never mounts ClientLanguageProvider, so the component's
 * useClientLanguage() call throws during render and the dashboard crashes.
 * This test renders WITHOUT any language provider (the real admin condition)
 * with only the transport (trustedDeviceService) mocked.
 *
 * NON-MASKING: ClientLanguageContext itself is NOT mocked — mocking it would
 * hide the bug. RED (pre-fix): FAILS with
 * "useClientLanguage must be used within a ClientLanguageProvider".
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/trustedDeviceService', () => ({
  trustedDeviceService: {
    getTrustedDevices: jest.fn(),
    revokeTrustedDevice: jest.fn(),
  },
}));

import TrustedDeviceManagement from '../../../components/shared/TrustedDeviceManagement';
import { trustedDeviceService } from '../../../services/trustedDeviceService';

const mockedGet = trustedDeviceService.getTrustedDevices as jest.MockedFunction<
  typeof trustedDeviceService.getTrustedDevices
>;

describe('TrustedDeviceManagement in admin (no ClientLanguageProvider) (T2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders the device list without throwing when no language provider is mounted', async () => {
    mockedGet.mockResolvedValue({
      success: true,
      data: [
        {
          id: 'dev-1',
          deviceName: 'Test Laptop',
          deviceInfo: {
            userAgent: 'Mozilla/5.0 (Macintosh)',
            platform: 'macOS',
            screenResolution: '1440x900',
            timezone: 'America/Los_Angeles',
            language: 'en-US',
          },
          isSharedDevice: false,
          lastUsed: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 30 * 864e5).toISOString(),
          revoked: false,
          createdAt: new Date().toISOString(),
        },
      ],
    });

    // Must not throw — pre-fix this throws inside render.
    render(<TrustedDeviceManagement />);

    await waitFor(() => {
      expect(screen.getByText('Test Laptop')).toBeInTheDocument();
    });
    expect(mockedGet).toHaveBeenCalled();
  });

  it('renders the empty state without throwing when there are no devices', async () => {
    mockedGet.mockResolvedValue({ success: true, data: [] });

    render(<TrustedDeviceManagement />);

    // Fallback t() renders the readable key tail; assert the empty-state
    // container appears rather than a thrown error.
    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalled();
    });
    await waitFor(() => {
      // Fallback t() renders the key tail ("noDevices" -> "no Devices").
      expect(screen.getByText('no Devices')).toBeInTheDocument();
    });
  });

  it("passes scope 'client' to the service when mounted with scope=\"client\"", async () => {
    mockedGet.mockResolvedValue({ success: true, data: [] });
    render(<TrustedDeviceManagement scope="client" />);
    await waitFor(() => expect(mockedGet).toHaveBeenCalledWith(false, 'client'));
  });

  it("defaults to staff scope", async () => {
    mockedGet.mockResolvedValue({ success: true, data: [] });
    render(<TrustedDeviceManagement />);
    await waitFor(() => expect(mockedGet).toHaveBeenCalledWith(false, 'staff'));
  });
});
