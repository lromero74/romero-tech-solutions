jest.mock('../../services/apiService', () => ({
  apiService: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
}));

import { trustedDeviceService } from '../../services/trustedDeviceService';
import { apiService } from '../../services/apiService';

const api = apiService as unknown as Record<'get' | 'put' | 'delete', jest.Mock>;

describe('trustedDeviceService scope', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Object.values(api).forEach(m => m.mockResolvedValue({ success: true }));
  });

  it('defaults to the staff endpoints (unchanged)', async () => {
    await trustedDeviceService.getTrustedDevices(false);
    await trustedDeviceService.revokeTrustedDevice('d1');
    await trustedDeviceService.revokeAllTrustedDevices();
    await trustedDeviceService.extendTrustedDevice('d1', 5);
    await trustedDeviceService.renameTrustedDevice('d1', 'n');
    expect(api.get).toHaveBeenCalledWith('/trusted-devices');
    expect(api.delete).toHaveBeenCalledWith('/trusted-devices/d1');
    expect(api.delete).toHaveBeenCalledWith('/trusted-devices');
    expect(api.put).toHaveBeenCalledWith('/trusted-devices/d1/extend', { additionalDays: 5 });
    expect(api.put).toHaveBeenCalledWith('/trusted-devices/d1/rename', { deviceName: 'n' });
  });

  it("scope 'client' uses /client/trusted-devices for every call", async () => {
    await trustedDeviceService.getTrustedDevices(true, 'client');
    await trustedDeviceService.revokeTrustedDevice('d1', 'client');
    await trustedDeviceService.revokeAllTrustedDevices('client');
    await trustedDeviceService.extendTrustedDevice('d1', 5, 'client');
    await trustedDeviceService.renameTrustedDevice('d1', 'n', 'client');
    expect(api.get).toHaveBeenCalledWith('/client/trusted-devices?includeRevoked=true');
    expect(api.delete).toHaveBeenCalledWith('/client/trusted-devices/d1');
    expect(api.delete).toHaveBeenCalledWith('/client/trusted-devices');
    expect(api.put).toHaveBeenCalledWith('/client/trusted-devices/d1/extend', { additionalDays: 5 });
    expect(api.put).toHaveBeenCalledWith('/client/trusted-devices/d1/rename', { deviceName: 'n' });
  });
});
