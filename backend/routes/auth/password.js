import express from 'express';
import jwt from 'jsonwebtoken';
import { logger } from '../../utils/logger.js';
import { query } from '../../config/database.js';
import { ALLOWED_USER_TABLES, SECURITY_MESSAGES } from '../../config/security.js';
import { sessionService } from '../../services/sessionService.js';
import { revokeTrustedDevicesOnCredentialChange } from '../../utils/trustedDeviceUtils.js';
import {
  validatePasswordComplexity,
  hashPassword,
  addPasswordToHistory,
  checkPasswordHistory,
  updatePasswordChangeTimestamp,
  getPasswordExpirationInfo
} from '../../utils/passwordUtils.js';
import { generateMfaCode } from '../../utils/inputValidation.js';
import {
  generateResetToken,
  storePasswordResetToken,
  validatePasswordResetToken,
  markResetTokenAsUsed,
  sendPasswordResetEmail,
  validateSetupInviteToken,
  markSetupInviteTokenAsUsed
} from '../../utils/mfaUtils.js';

const router = express.Router();

// POST /api/auth/forgot-password - Request password reset
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: 'Email is required'
      });
    }

    // First check employees table for admin/sales/technician users
    let userResult = await query(`
      SELECT id, email, first_name, last_name, 'employee' as user_type
      FROM employees
      WHERE email = $1 AND employee_status != 'terminated'
    `, [email]);

    // If not found in employees, check users table for clients
    if (userResult.rows.length === 0) {
      userResult = await query(`
        SELECT u.id, u.email, u.first_name, u.last_name, u.role, 'client' as user_type
        FROM users u
        WHERE u.email = $1
      `, [email]);
    }

    if (userResult.rows.length === 0) {
      // Don't reveal if the user exists or not for security
      return res.status(200).json({
        success: true,
        message: 'If an account with that email exists, you will receive a password reset code.'
      });
    }

    const user = userResult.rows[0];

    // Generate reset token and code
    const resetToken = generateResetToken();
    const resetCode = generateMfaCode(); // Reuse the 6-digit code generator

    // Store password reset token
    await storePasswordResetToken(user.id, user.user_type, email, resetToken, resetCode);

    // Send password reset email
    await sendPasswordResetEmail(email, user.first_name, resetCode);

    // SECURITY FIX: Never expose reset codes in API responses (even in development)
    res.status(200).json({
      success: true,
      message: 'If an account with that email exists, you will receive a password reset code.'
    });

  } catch (error) {
    logger.error('Forgot password error:', error);

    res.status(500).json({
      success: false,
      message: 'Failed to process password reset request',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// POST /api/auth/reset-password - Confirm password reset with code
router.post('/reset-password', async (req, res) => {
  try {
    const { email, resetCode, newPassword } = req.body;

    if (!email || !resetCode || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Email, reset code, and new password are required'
      });
    }

    // Get user info for validation
    let userInfo = {};
    try {
      let userType = 'employee';
      let userResult = await query(`
        SELECT email, first_name, last_name FROM employees WHERE id = (
          SELECT user_id FROM password_reset_tokens WHERE email = $1 AND reset_code = $2
        )
      `, [email, resetCode]);

      if (userResult.rows.length === 0) {
        userType = 'client';
        userResult = await query(`
          SELECT email, first_name, last_name FROM users WHERE id = (
            SELECT user_id FROM password_reset_tokens WHERE email = $1 AND reset_code = $2
          )
        `, [email, resetCode]);
      }

      if (userResult.rows.length > 0) {
        const user = userResult.rows[0];
        userInfo = {
          name: `${user.first_name} ${user.last_name}`,
          email: user.email,
          firstName: user.first_name,
          lastName: user.last_name,
          userType
        };
      }
    } catch (error) {
      logger.warn('Could not get user info for password validation:', error.message);
    }

    // Validate password against complexity requirements
    const validation = await validatePasswordComplexity(newPassword, userInfo);
    if (!validation.isValid) {
      return res.status(400).json({
        success: false,
        message: 'Password does not meet complexity requirements',
        feedback: validation.feedback
      });
    }

    // Validate reset token
    const tokenData = await validatePasswordResetToken(email, resetCode);

    if (tokenData.error) {
      return res.status(400).json({
        success: false,
        message: tokenData.error
      });
    }

    // Hash the new password
    const passwordHash = await hashPassword(newPassword);

    // SECURITY FIX: Use whitelist for table names to prevent SQL injection
    const table = ALLOWED_USER_TABLES[tokenData.user_type];

    if (!table) {
      logger.error(`Invalid user type for password reset: ${tokenData.user_type}`);
      return res.status(500).json({
        success: false,
        message: SECURITY_MESSAGES.SERVER_ERROR
      });
    }

    await query(`
      UPDATE ${table}
      SET password_hash = $1
      WHERE id = $2
    `, [passwordHash, tokenData.user_id]);

    // Mark the token as used
    await markResetTokenAsUsed(email, resetCode);

    // Add password to history
    await addPasswordToHistory(tokenData.user_id, passwordHash);

    // Update password change timestamp
    await updatePasswordChangeTimestamp(tokenData.user_id, tokenData.user_type);

    // End all existing sessions for this user
    await sessionService.endAllUserSessions(tokenData.user_id);

    // A reset invalidates every "remember this device" (re-trust once); never fails the reset
    await revokeTrustedDevicesOnCredentialChange(tokenData.user_id, tokenData.user_type, 'password reset');

    logger.debug(`🔐 Password reset successful for ${email}`);

    res.status(200).json({
      success: true,
      message: 'Password reset successful. You can now sign in with your new password.'
    });

  } catch (error) {
    logger.error('Reset password error:', error);

    res.status(500).json({
      success: false,
      message: 'Failed to reset password',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// POST /api/auth/verify-setup-invite - Check a client setup-invitation link
// without claiming it (used by the setup page on load for invalid/expired/used UX)
router.post('/verify-setup-invite', async (req, res) => {
  try {
    const { token } = req.body;

    if (!token || typeof token !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Invitation token is required',
        code: 'INVALID'
      });
    }
    const inviteToken = token.trim().slice(0, 4096);
    if (!inviteToken) {
      return res.status(400).json({
        success: false,
        message: 'Invitation token is required',
        code: 'INVALID'
      });
    }

    let decoded;
    try {
      decoded = jwt.verify(inviteToken, process.env.JWT_SECRET);
    } catch (error) {
      const expired = error && error.name === 'TokenExpiredError';
      return res.status(401).json({
        success: false,
        message: expired
          ? 'This invitation link has expired. Please ask your administrator for a new one.'
          : 'This invitation link is invalid.',
        code: expired ? 'EXPIRED' : 'INVALID'
      });
    }

    if (!decoded || decoded.type !== 'client_setup_invite') {
      return res.status(401).json({
        success: false,
        message: 'This invitation link is invalid.',
        code: 'INVALID'
      });
    }

    const tokenData = await validateSetupInviteToken(inviteToken);
    if (tokenData.error) {
      const used = /already been used/i.test(tokenData.error);
      const expired = /expired/i.test(tokenData.error);
      return res.status(400).json({
        success: false,
        message: tokenData.error,
        code: used ? 'USED' : expired ? 'EXPIRED' : 'INVALID'
      });
    }

    const userResult = await query(`
      SELECT email, first_name, last_name FROM users WHERE id = $1
    `, [tokenData.user_id]);

    res.status(200).json({
      success: true,
      email: userResult.rows[0]?.email || tokenData.email,
      firstName: userResult.rows[0]?.first_name || ''
    });
  } catch (error) {
    logger.error('Verify setup invite error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to verify invitation link',
      code: 'INVALID',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// POST /api/auth/claim-setup-invite - Set the client's password from an
// invitation link, then auto-login with a regular client session (same shape
// as POST /api/auth/client-login in magicLink.js)
router.post('/claim-setup-invite', async (req, res) => {
  try {
    const { token, newPassword } = req.body;

    if (!token || typeof token !== 'string' || !newPassword || typeof newPassword !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Invitation token and new password are required'
      });
    }
    const inviteToken = token.trim().slice(0, 4096);
    const password = newPassword.slice(0, 256);
    if (!inviteToken || !password) {
      return res.status(400).json({
        success: false,
        message: 'Invitation token and new password are required'
      });
    }

    let decoded;
    try {
      decoded = jwt.verify(inviteToken, process.env.JWT_SECRET);
    } catch (error) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired invitation link',
        code: 'INVALID_TOKEN'
      });
    }

    if (!decoded || decoded.type !== 'client_setup_invite') {
      return res.status(401).json({
        success: false,
        message: 'Invalid token type',
        code: 'INVALID_TOKEN_TYPE'
      });
    }

    const tokenData = await validateSetupInviteToken(inviteToken);
    if (tokenData.error) {
      return res.status(400).json({
        success: false,
        message: tokenData.error
      });
    }

    // Defense in depth: the JWT identity must match the stored invite row
    if (String(decoded.userId) !== String(tokenData.user_id)) {
      return res.status(401).json({
        success: false,
        message: 'Invalid invitation link',
        code: 'INVALID_TOKEN'
      });
    }

    const userResult = await query(`
      SELECT u.id, u.email, u.first_name, u.last_name, u.role,
             u.email_verified, u.time_format_preference, u.subscription_tier,
             u.devices_allowed, u.profile_completed,
             u.is_trial, u.subscription_expires_at, u.is_test_account,
             b.business_name, b.id as business_id
      FROM users u
      LEFT JOIN businesses b ON u.business_id = b.id
      WHERE u.id = $1
    `, [tokenData.user_id]);

    if (userResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Account not found for this invitation link'
      });
    }
    const user = userResult.rows[0];

    const validation = await validatePasswordComplexity(password, {
      name: `${user.first_name} ${user.last_name}`,
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
      userType: 'client'
    });
    if (!validation.isValid) {
      return res.status(400).json({
        success: false,
        message: 'Password does not meet complexity requirements',
        feedback: validation.feedback
      });
    }

    // Atomic claim BEFORE any password write: only one concurrent request can
    // flip the invite from unused to used; the loser must not change the password.
    const claimed = await markSetupInviteTokenAsUsed(inviteToken);
    if (!claimed) {
      return res.status(400).json({
        success: false,
        message: 'This invitation link has already been used.'
      });
    }

    const passwordHash = await hashPassword(password);
    await query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [passwordHash, user.id]);
    await addPasswordToHistory(user.id, passwordHash);
    await updatePasswordChangeTimestamp(user.id, 'client');
    await revokeTrustedDevicesOnCredentialChange(user.id, 'client', 'first password set');

    // Create a regular client session — same cookie + response shape as client-login
    const userAgent = req.get('User-Agent');
    const ipAddress = req.ip || req.connection.remoteAddress || req.socket.remoteAddress ||
                     (req.connection.socket ? req.connection.socket.remoteAddress : null);

    const session = await sessionService.createSession(
      user.id,
      user.email,
      userAgent,
      ipAddress
    );

    const sessionTimeoutMs = await sessionService.getSessionTimeoutMs();
    res.cookie('sessionToken', session.sessionToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: process.env.NODE_ENV === 'production' ? 'strict' : 'lax',
      maxAge: sessionTimeoutMs,
      path: '/'
    });

    const userData = {
      id: user.id,
      email: user.email,
      role: user.role || 'client',
      name: `${user.first_name} ${user.last_name}`.trim() || user.email,
      businessName: user.business_name,
      businessId: user.business_id,
      timeFormatPreference: user.time_format_preference || '12h',
      isFirstAdmin: false,
      isTrial: user.is_trial || false,
      trialExpiresAt: user.subscription_expires_at,
      subscriptionTier: user.subscription_tier || 'free',
      devicesAllowed: user.devices_allowed || 2,
      profileCompleted: user.profile_completed || false
    };

    logger.debug(`✅ Client setup invitation claimed: ${user.email}`);

    res.status(200).json({
      success: true,
      message: 'Your login is ready — welcome!',
      user: userData,
      session: {
        sessionToken: session.sessionToken,
        expiresAt: session.expiresAt
      }
    });
  } catch (error) {
    logger.error('Claim setup invite error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to set up your login',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// ========================================
// PASSWORD COMPLEXITY & VALIDATION
// ========================================

// POST /api/auth/validate-password - Validate password against current requirements
router.post('/validate-password', async (req, res) => {
  try {
    const { password, userInfo } = req.body;

    if (!password) {
      return res.status(400).json({
        success: false,
        message: 'Password is required'
      });
    }

    const validation = await validatePasswordComplexity(password, userInfo);

    res.status(200).json({
      success: true,
      ...validation
    });
  } catch (error) {
    logger.error('Error validating password:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to validate password',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// POST /api/auth/password-history - Add password to history (internal use)
router.post('/password-history', async (req, res) => {
  try {
    const { userId, passwordHash } = req.body;

    if (!userId || !passwordHash) {
      return res.status(400).json({
        success: false,
        message: 'User ID and password hash are required'
      });
    }

    await addPasswordToHistory(userId, passwordHash);

    res.status(200).json({
      success: true,
      message: 'Password added to history successfully'
    });
  } catch (error) {
    logger.error('Error adding password to history:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to add password to history',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// POST /api/auth/password-history/check - Check if password was used recently
router.post('/password-history/check', async (req, res) => {
  try {
    const { userId, passwordHash } = req.body;

    if (!userId || !passwordHash) {
      return res.status(400).json({
        success: false,
        message: 'User ID and password hash are required'
      });
    }

    const isInHistory = await checkPasswordHistory(userId, passwordHash);

    res.status(200).json({
      success: true,
      isInHistory
    });
  } catch (error) {
    logger.error('Error checking password history:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to check password history',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// GET /api/auth/password-expiration/:userId - Get password expiration info
router.get('/password-expiration/:userId', async (req, res) => {
  try {
    const { userId } = req.params;

    if (!userId) {
      return res.status(400).json({
        success: false,
        message: 'User ID is required'
      });
    }

    const expirationInfo = await getPasswordExpirationInfo(userId);

    res.status(200).json({
      success: true,
      ...expirationInfo
    });
  } catch (error) {
    logger.error('Error getting password expiration info:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get password expiration info',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// POST /api/auth/change-password - Change user password with complexity validation
router.post('/change-password', async (req, res) => {
  try {
    const { currentPassword, newPassword, userInfo } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Current password and new password are required'
      });
    }

    // Get user ID from session or request (this would need to be implemented with proper auth middleware)
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'User must be authenticated'
      });
    }

    // Get user from database
    let userResult = await query(`
      SELECT id, email, first_name, last_name, password_hash, 'employee' as user_type
      FROM employees WHERE id = $1
    `, [userId]);

    if (userResult.rows.length === 0) {
      userResult = await query(`
        SELECT id, email, first_name, last_name, password_hash, 'client' as user_type
        FROM users WHERE id = $1
      `, [userId]);
    }

    if (userResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    const user = userResult.rows[0];

    // Verify current password
    const isCurrentPasswordValid = await verifyPassword(currentPassword, user.password_hash);
    if (!isCurrentPasswordValid) {
      return res.status(400).json({
        success: false,
        message: 'Current password is incorrect'
      });
    }

    // Validate new password against complexity requirements
    const validation = await validatePasswordComplexity(newPassword, {
      name: `${user.first_name} ${user.last_name}`,
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
      userType: user.user_type
    });

    if (!validation.isValid) {
      return res.status(400).json({
        success: false,
        message: 'New password does not meet complexity requirements',
        feedback: validation.feedback
      });
    }

    // Check if password was used recently
    const newPasswordHash = await hashPassword(newPassword);
    const isInHistory = await checkPasswordHistory(userId, newPassword);

    if (isInHistory) {
      const requirements = await passwordComplexityService.getPasswordComplexityRequirements();
      return res.status(400).json({
        success: false,
        message: `Password was used recently. Please choose a password you haven't used in the last ${requirements.passwordHistoryCount} passwords.`
      });
    }

    // SECURITY FIX: Use whitelist for table names to prevent SQL injection
    const table = ALLOWED_USER_TABLES[user.user_type];

    if (!table) {
      logger.error(`Invalid user type for password update: ${user.user_type}`);
      return res.status(500).json({
        success: false,
        message: SECURITY_MESSAGES.SERVER_ERROR
      });
    }

    await query(`
      UPDATE ${table}
      SET password_hash = $1
      WHERE id = $2
    `, [newPasswordHash, userId]);

    // Add password to history
    await addPasswordToHistory(userId, newPasswordHash);

    // Update password change timestamp
    await updatePasswordChangeTimestamp(userId, user.user_type);

    // End all other sessions for this user
    await sessionService.endAllUserSessions(userId);

    // Revoke all trusted devices (including this browser; it re-trusts once). Never fails the change.
    await revokeTrustedDevicesOnCredentialChange(userId, user.user_type, 'password change');

    logger.debug(`🔐 Password changed successfully for user ${user.email}`);

    res.status(200).json({
      success: true,
      message: 'Password changed successfully'
    });
  } catch (error) {
    logger.error('Error changing password:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to change password',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

export default router;
