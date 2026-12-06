jest.mock('../../services/apiService', () => ({
  apiService: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
}));

import { trustedDeviceService } from '../../services/trustedDeviceService';
import { apiService } from '../../services/apiService';

const post = (apiService as unknown as { post: jest.Mock }).post;

// Trust is proven by the server-issued HttpOnly cookie (sent automatically by apiService with
// credentials: 'include'); the client-computed fingerprint must never be what skips MFA.
describe('trustedDeviceService no longer sends the fingerprint as proof of trust', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    post.mockResolvedValue({ success: true });
  });

  it('pre-auth check sends only the email', async () => {
    await trustedDeviceService.checkPreAuthDeviceTrust('a@b.com');
    expect(post).toHaveBeenCalledWith('/trusted-devices/check-pre-auth', { userEmail: 'a@b.com' });
  });

  it('trusted-device login sends only email and password', async () => {
    await trustedDeviceService.loginWithTrustedDevice('a@b.com', 'pw');
    expect(post).toHaveBeenCalledWith('/auth/trusted-device-login', { email: 'a@b.com', password: 'pw' });
  });

  it('current-device and mfa-required checks carry no fingerprint', async () => {
    await trustedDeviceService.checkCurrentDeviceTrust();
    await trustedDeviceService.checkMfaRequirement('x', false);
    for (const [, body] of post.mock.calls) {
      expect(body).not.toHaveProperty('deviceFingerprint');
    }
  });

  it('registration still sends fingerprint and device info for naming/listing', async () => {
    await trustedDeviceService.registerCurrentDevice('My laptop', 30);
    const [url, body] = post.mock.calls[0];
    expect(url).toBe('/trusted-devices/register');
    expect(body.deviceName).toBe('My laptop');
    expect(body.deviceInfo).toBeDefined();
    expect(typeof body.deviceFingerprint).toBe('string');
  });
});
