import express from 'express';
import {
  registerTrustedDevice,
  checkTrustedDevice,
  getUserTrustedDevices,
  revokeTrustedDevice,
  revokeAllTrustedDevices,
  extendTrustedDevice,
  shouldRequireMFA,
  getTrustedDeviceStats,
  updateTrustedDeviceName,
  getDeviceTokenFromRequest,
  getTrustedDeviceCookieName,
  getTrustedDeviceCookieOptions,
  buildDeviceTokenCookieValue,
  findUserByEmailForTrust
} from '../utils/trustedDeviceUtils.js';
import { validateDeviceFingerprint } from '../utils/inputValidation.js';

const router = express.Router();

/**
 * Resolve which trusted-device namespace (employee|client) this request acts on.
 * The client mount (/api/client/trusted-devices) is gated by requireClientSession and is always
 * 'client'. On the staff mount the type comes from the authenticated identity that authMiddleware
 * resolved from the database (req.user.userType: employees table first, then users), never from
 * the email domain. Anything other than an explicit 'employee' fails closed to 'client'.
 */
export function resolveTrustedDeviceUserType(req) {
  if (typeof req.baseUrl === 'string' && req.baseUrl.endsWith('/client/trusted-devices')) {
    return 'client';
  }
  return req.user?.userType === 'employee' ? 'employee' : 'client';
}

/**
 * POST /api/trusted-devices/register
 * Register a new trusted device for the current user
 */
router.post('/register', async (req, res) => {
  try {
    const {
      deviceFingerprint,
      deviceName,
      deviceInfo,
      isSharedDevice = false,
      trustDurationDays: requestedTrustDays = 30
    } = req.body;

    // Clamp the client-supplied trust duration to a sane integer range (1-90 days)
    const parsedDays = Math.floor(Number(requestedTrustDays));
    const trustDurationDays = Number.isFinite(parsedDays) ? Math.min(Math.max(parsedDays, 1), 90) : 30;

    if (!deviceFingerprint || !deviceName || !deviceInfo) {
      return res.status(400).json({
        success: false,
        message: 'Device fingerprint, name, and info are required'
      });
    }

    // Get user info from session
    const userId = req.session.userId;

    const userType = resolveTrustedDeviceUserType(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const fingerprintValidation = validateDeviceFingerprint(deviceFingerprint);
    if (!fingerprintValidation.isValid) {
      return res.status(400).json({
        success: false,
        message: fingerprintValidation.error || 'Invalid device fingerprint'
      });
    }

    // Prevent registration on shared devices
    if (isSharedDevice) {
      return res.status(400).json({
        success: false,
        message: 'Trusted device registration is not allowed on shared devices'
      });
    }

    const heldTokens = getDeviceTokenFromRequest(req);
    const trustedDevice = await registerTrustedDevice(
      userId,
      userType,
      deviceFingerprint,
      deviceName,
      deviceInfo,
      isSharedDevice,
      trustDurationDays,
      heldTokens
    );

    // Server-issued token proves trust on later logins (HttpOnly: never readable by page JS)
    const { deviceToken, ...deviceRecord } = trustedDevice;
    res.cookie(
      getTrustedDeviceCookieName(),
      buildDeviceTokenCookieValue(heldTokens, deviceToken),
      getTrustedDeviceCookieOptions(trustDurationDays)
    );

    res.json({
      success: true,
      message: 'Device registered as trusted successfully',
      data: {
        id: deviceRecord.id,
        deviceName: deviceRecord.device_name,
        expiresAt: deviceRecord.expires_at,
        isSharedDevice: deviceRecord.is_shared_device
      }
    });

  } catch (error) {
    console.error('Error registering trusted device:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to register trusted device'
    });
  }
});

/**
 * POST /api/trusted-devices/check-pre-auth
 * Check if device is trusted for a user BEFORE authentication (uses email instead of session)
 */
router.post('/check-pre-auth', async (req, res) => {
  try {
    const { userEmail } = req.body;

    if (!userEmail || typeof userEmail !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'User email is required'
      });
    }

    // Same resolution as login (employees first, then clients); not derived from the email domain
    const found = await findUserByEmailForTrust(userEmail);

    if (!found) {
      // User not found - return not trusted (don't reveal if email exists)
      return res.json({
        success: true,
        trusted: false,
        message: 'Device is not trusted'
      });
    }

    const { userId, userType } = found;

    // Check if device is trusted
    const trustedDevice = await checkTrustedDevice(userId, userType, getDeviceTokenFromRequest(req));

    if (trustedDevice) {
      res.json({
        success: true,
        trusted: true,
        data: {
          deviceName: trustedDevice.device_name,
          lastUsed: trustedDevice.last_used,
          expiresAt: trustedDevice.expires_at,
          isSharedDevice: trustedDevice.is_shared_device
        }
      });
    } else {
      res.json({
        success: true,
        trusted: false,
        message: 'Device is not trusted'
      });
    }

  } catch (error) {
    console.error('Error checking pre-auth trusted device:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to check trusted device'
    });
  }
});

/**
 * POST /api/trusted-devices/check
 * Check if current device is trusted for the user
 */
router.post('/check', async (req, res) => {
  try {
    // Get user info from session
    const userId = req.session.userId;

    const userType = resolveTrustedDeviceUserType(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const trustedDevice = await checkTrustedDevice(userId, userType, getDeviceTokenFromRequest(req));

    if (trustedDevice) {
      res.json({
        success: true,
        trusted: true,
        data: {
          deviceName: trustedDevice.device_name,
          lastUsed: trustedDevice.last_used,
          expiresAt: trustedDevice.expires_at,
          isSharedDevice: trustedDevice.is_shared_device
        }
      });
    } else {
      res.json({
        success: true,
        trusted: false,
        message: 'Device is not trusted'
      });
    }

  } catch (error) {
    console.error('Error checking trusted device:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to check trusted device'
    });
  }
});

/**
 * POST /api/trusted-devices/mfa-required
 * Determine if MFA is required based on device trust and risk factors
 */
router.post('/mfa-required', async (req, res) => {
  try {
    const { action, newLocation } = req.body;

    // Get user info from session
    const userId = req.session.userId;

    const userType = resolveTrustedDeviceUserType(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const riskFactors = {
      action,
      ipAddress: req.ip,
      newLocation
    };

    const mfaDecision = await shouldRequireMFA(userId, userType, getDeviceTokenFromRequest(req), riskFactors);

    res.json({
      success: true,
      requireMFA: mfaDecision.requireMFA,
      reasons: mfaDecision.reasons,
      riskLevel: mfaDecision.riskLevel,
      trustedDevice: mfaDecision.trustedDevice ? {
        deviceName: mfaDecision.trustedDevice.device_name,
        isSharedDevice: mfaDecision.trustedDevice.is_shared_device
      } : null
    });

  } catch (error) {
    console.error('Error determining MFA requirement:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to determine MFA requirement',
      requireMFA: true // Default to requiring MFA on error
    });
  }
});

/**
 * GET /api/trusted-devices
 * Get all trusted devices for the current user
 */
router.get('/', async (req, res) => {
  try {
    // Get user info from session
    const userId = req.session.userId;

    const userType = resolveTrustedDeviceUserType(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const includeRevoked = req.query.includeRevoked === 'true';
    const devices = await getUserTrustedDevices(userId, userType, includeRevoked);

    // Format devices for frontend
    const formattedDevices = devices.map(device => ({
      id: device.id,
      deviceName: device.device_name,
      // device_info is already an object from JSONB column, no need to parse
      deviceInfo: typeof device.device_info === 'string' ? JSON.parse(device.device_info) : device.device_info,
      isSharedDevice: device.is_shared_device,
      lastUsed: device.last_used,
      expiresAt: device.expires_at,
      revoked: device.revoked,
      revokedAt: device.revoked_at,
      createdAt: device.created_at
    }));

    res.json({
      success: true,
      data: formattedDevices
    });

  } catch (error) {
    console.error('Error getting trusted devices:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get trusted devices'
    });
  }
});

/**
 * DELETE /api/trusted-devices/:deviceId
 * Revoke a specific trusted device
 */
router.delete('/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;

    // Get user info from session
    const userId = req.session.userId;

    const userType = resolveTrustedDeviceUserType(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const success = await revokeTrustedDevice(deviceId, userId, userType);

    if (success) {
      res.json({
        success: true,
        message: 'Trusted device revoked successfully'
      });
    } else {
      res.status(404).json({
        success: false,
        message: 'Trusted device not found'
      });
    }

  } catch (error) {
    console.error('Error revoking trusted device:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to revoke trusted device'
    });
  }
});

/**
 * DELETE /api/trusted-devices
 * Revoke all trusted devices for the current user
 */
router.delete('/', async (req, res) => {
  try {
    // Get user info from session
    const userId = req.session.userId;

    const userType = resolveTrustedDeviceUserType(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const revokedCount = await revokeAllTrustedDevices(userId, userType);

    res.json({
      success: true,
      message: `${revokedCount} trusted devices revoked successfully`,
      revokedCount
    });

  } catch (error) {
    console.error('Error revoking all trusted devices:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to revoke trusted devices'
    });
  }
});

/**
 * PUT /api/trusted-devices/:deviceId/extend
 * Extend expiration of a trusted device
 */
router.put('/:deviceId/extend', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const { additionalDays = 30 } = req.body;

    // Get user info from session
    const userId = req.session.userId;

    const userType = resolveTrustedDeviceUserType(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const newExpiresAt = await extendTrustedDevice(deviceId, userId, userType, additionalDays);

    if (newExpiresAt) {
      res.json({
        success: true,
        message: 'Trusted device expiration extended successfully',
        data: {
          expiresAt: newExpiresAt
        }
      });
    } else {
      res.status(404).json({
        success: false,
        message: 'Trusted device not found'
      });
    }

  } catch (error) {
    console.error('Error extending trusted device:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to extend trusted device'
    });
  }
});

/**
 * PUT /api/trusted-devices/:deviceId/rename
 * Update device name for a trusted device
 */
router.put('/:deviceId/rename', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const { deviceName } = req.body;

    if (!deviceName || deviceName.trim().length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Device name is required'
      });
    }

    // Get user info from session
    const userId = req.session.userId;

    const userType = resolveTrustedDeviceUserType(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const success = await updateTrustedDeviceName(deviceId, userId, userType, deviceName.trim());

    if (success) {
      res.json({
        success: true,
        message: 'Device name updated successfully'
      });
    } else {
      res.status(404).json({
        success: false,
        message: 'Trusted device not found'
      });
    }

  } catch (error) {
    console.error('Error updating trusted device name:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update device name'
    });
  }
});

/**
 * GET /api/trusted-devices/stats
 * Get trusted device statistics (admin only)
 */
router.get('/stats', async (req, res) => {
  try {
    // Check if user is admin
    const userRole = req.session.role;
    const userRoles = req.session.roles || [];

    if (userRole !== 'admin' && !userRoles.includes('admin')) {
      return res.status(403).json({
        success: false,
        message: 'Admin access required'
      });
    }

    const stats = await getTrustedDeviceStats();

    res.json({
      success: true,
      data: stats
    });

  } catch (error) {
    console.error('Error getting trusted device stats:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get trusted device statistics'
    });
  }
});

export default router;