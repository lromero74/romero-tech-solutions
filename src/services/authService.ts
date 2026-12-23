import { AuthUser, UserRole, SignupRequest, LoginRequest } from '../types/database';
import { getCurrentDeviceFingerprint } from '../utils/deviceFingerprinting';

// Service-specific types
interface SignUpResult {
  user: AuthUser;
  isFirstAdmin: boolean;
}

// Removed unused interface UserCreationData

interface SessionData {
  success: boolean;
  session?: Record<string, unknown>;
  message?: string;
}
import { RoleBasedStorage } from '../utils/roleBasedStorage';
import { apiService } from './apiService';
import { clearVendorAuthKeys } from '../utils/clearAuthKeys';

export class AuthService {
  // Use RoleBasedStorage utility for all localStorage operations
  private setStorageItem(key: string, value: string, role?: UserRole | string): void {
    RoleBasedStorage.setItem(key, value, role);
  }

  private getStorageItem(key: string, role?: UserRole | string): string | null {
    return RoleBasedStorage.getItem(key, role);
  }

  private removeStorageItem(key: string, role?: UserRole | string): void {
    RoleBasedStorage.removeItem(key, role);
  }

  private clearRoleStorage(role: UserRole | string): void {
    RoleBasedStorage.clearRoleStorage(role);
  }

  // Check if any admin users exist
  // Returns: { hasAdmins: boolean, canConnect: boolean }
  async hasAdminUsers(): Promise<{ hasAdmins: boolean; canConnect: boolean }> {
    try {
      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api'}/auth/check-admin`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
        }
      });

      if (!response.ok) {
        console.error('Failed to check admin users - HTTP error:', response.status);
        // HTTP error means we connected but got an error response
        return { hasAdmins: true, canConnect: true }; // Assume admins exist on HTTP errors
      }

      const data = await response.json();
      return {
        hasAdmins: data.hasAdmins || false,
        canConnect: true
      };
    } catch (error) {
      console.error('Error checking admin users - network/connection error:', error);
      // Network error means we cannot connect to backend
      return { hasAdmins: false, canConnect: false };
    }
  }

  // First-admin bootstrap (fresh installs only): the backend creates a real
  // employees row + admin role. DB auth is authoritative — a Cognito-only
  // account could never sign in, so signup goes through the backend.
  async signUpAdmin(userData: SignupRequest): Promise<SignUpResult> {
    try {
      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api'}/auth/bootstrap-admin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: userData.name,
          email: userData.email,
          password: userData.password,
        }),
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.message || 'Failed to create admin account');
      }

      return { user: { userId: data.user.id }, isFirstAdmin: true };
    } catch (error) {
      console.error('Error signing up admin:', error);
      throw error;
    }
  }

  // Generate device fingerprint for trusted device detection using the shared utility
  private generateDeviceFingerprint(): string {
    // Use the same fingerprinting method used by trustedDeviceService for consistency
    const fingerprint = getCurrentDeviceFingerprint();
    console.log('🔍 Generated device fingerprint:', fingerprint);
    return fingerprint;
  }

  // Sign in user
  async signIn(credentials: LoginRequest): Promise<AuthUser> {
    try {
      // Determine the correct endpoint based on loginType
      const endpoint = credentials.loginType === 'employee'
        ? '/auth/admin-login-mfa'  // Employee login uses admin-login-mfa endpoint
        : '/auth/client-login';    // Client login uses client-login endpoint

      // Generate device fingerprint for trusted device detection
      const deviceFingerprint = this.generateDeviceFingerprint();

      // Use apiService which handles CSRF tokens automatically
      const data = await apiService.post(endpoint, {
        email: credentials.email,
        password: credentials.password,
        deviceFingerprint: deviceFingerprint
      }, { skipAuth: true }); // Skip auth since we're logging in

      // Check if MFA is required for admin users or client users
      if (data.requiresMfa) {
        // Throw a special error that indicates MFA is required
        const mfaError = new Error('MFA_REQUIRED');
        (mfaError as Error & {
          requiresMfa: boolean;
          email: string;
          userType?: string;
          mfaEmail?: string;
          phoneNumber?: string;
        }).requiresMfa = true;
        (mfaError as Error & {
          requiresMfa: boolean;
          email: string;
          userType?: string;
          mfaEmail?: string;
          phoneNumber?: string;
        }).email = data.email;
        (mfaError as Error & {
          requiresMfa: boolean;
          email: string;
          userType?: string;
          mfaEmail?: string;
          phoneNumber?: string;
        }).userType = data.userType;
        (mfaError as Error & {
          requiresMfa: boolean;
          email: string;
          userType?: string;
          mfaEmail?: string;
          phoneNumber?: string;
        }).mfaEmail = data.mfaEmail;
        (mfaError as Error & {
          requiresMfa: boolean;
          email: string;
          userType?: string;
          mfaEmail?: string;
          phoneNumber?: string;
        }).phoneNumber = data.phoneNumber;
        // Proof of the password step, needed to resend the client MFA code.
        // Held in component state only; never persisted.
        (mfaError as Error & { mfaResendToken?: string }).mfaResendToken = data.mfaResendToken;
        throw mfaError;
      }

      console.log('📥 signIn response data:', {
        hasUser: !!data.user,
        hasSession: !!data.session,
        userEmail: data.user?.email,
        userRole: data.user?.role
      });

      const authUser = {
        id: data.user.id,
        email: data.user.email,
        role: data.user.role || 'admin',
        name: data.user.name || data.user.email,
        businessName: data.user.businessName,
        businessId: data.user.businessId,
        isFirstAdmin: data.user.isFirstAdmin || true
      };

      // Clear all other role sessions to prevent conflicts (e.g., logging in as client after being logged in as employee)
      const allRoles = ['admin', 'executive', 'employee', 'client', 'technician', 'sales'];
      allRoles.forEach(role => {
        if (role !== authUser.role) {
          this.clearRoleStorage(role);
        }
      });

      // Store non-secret authentication state in localStorage for persistence.
      // The session token itself is never stored in JS-readable storage: it
      // travels in the HttpOnly `sessionToken` cookie set by the server
      // (bug-sweep H1).
      this.setStorageItem('authUser', JSON.stringify(authUser), authUser.role);
      this.setStorageItem('authTimestamp', Date.now().toString(), authUser.role);

      // CRITICAL: Refresh CSRF token after authentication (non-MFA flow)
      // The token generated before login used a different session identifier
      // Now that we're authenticated, we need a new token with the session_token cookie as identifier
      console.log('🔄 Refreshing CSRF token after successful login...');
      await apiService.refreshCsrfToken();
      console.log('✅ CSRF token refreshed with authenticated session');

      return authUser;
    } catch (error) {
      console.error('Error signing in:', error);
      throw error;
    }
  }

  // Send MFA code for admin login
  async sendAdminMfaCode(email: string, password: string): Promise<{ email: string; phoneNumber?: string; message: string }> {
    try {
      // Generate device fingerprint for trusted device detection
      const deviceFingerprint = this.generateDeviceFingerprint();
      console.log('🔍 [sendAdminMfaCode] Including device fingerprint for trusted device check');

      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api'}/auth/admin-login-mfa`, {
        method: 'POST',
        credentials: 'include', // send the HttpOnly trusted-device cookie
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email,
          password,
          deviceFingerprint
        })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Failed to send MFA code');
      }

      const data = await response.json();
      console.log('MFA code sent successfully:', data.message);
      return {
        email: data.email,
        phoneNumber: data.phoneNumber,
        message: data.message
      };
    } catch (error) {
      console.error('Error sending MFA code:', error);
      throw error;
    }
  }

  // Verify MFA code and complete admin login
  async verifyAdminMfaCode(email: string, mfaCode: string): Promise<AuthUser> {
    try {
      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api'}/auth/verify-admin-mfa`, {
        method: 'POST',
        credentials: 'include', // CRITICAL: Allow browser to store HttpOnly session cookie
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email,
          mfaCode
        })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'MFA verification failed');
      }

      const data = await response.json();

      const authUser = {
        id: data.user.id,
        email: data.user.email,
        role: data.user.role || 'admin',
        name: data.user.name || data.user.email,
        businessName: data.user.businessName,
        businessId: data.user.businessId,
        isFirstAdmin: data.user.isFirstAdmin || true
      };

      // Clear all other role sessions to prevent conflicts
      const allRoles = ['admin', 'executive', 'employee', 'client', 'technician', 'sales'];
      allRoles.forEach(role => {
        if (role !== authUser.role) {
          this.clearRoleStorage(role);
        }
      });

      // Store non-secret authentication state in localStorage. The session
      // token itself lives only in the HttpOnly cookie (bug-sweep H1).
      this.setStorageItem('authUser', JSON.stringify(authUser), authUser.role);
      this.setStorageItem('authTimestamp', Date.now().toString(), authUser.role);

      // CRITICAL: Refresh CSRF token after authentication
      // The token generated before login used a different session identifier
      // Now that we're authenticated, we need a new token with the session_token cookie as identifier
      console.log('🔄 Refreshing CSRF token after successful admin MFA verification...');
      await apiService.refreshCsrfToken();
      console.log('✅ CSRF token refreshed with authenticated session');

      return authUser;
    } catch (error) {
      console.error('Error verifying MFA code:', error);
      throw error;
    }
  }

  // Resend MFA code for client login. The token is the mfaResendToken returned
  // by the login step that just verified the password (see signIn).
  async resendClientMfaCode(email: string, mfaResendToken: string): Promise<void> {
    try {
      await apiService.post('/auth/resend-client-mfa', { email, mfaResendToken }, { skipAuth: true });
    } catch (error) {
      console.error('Error resending client MFA code:', error);
      throw error;
    }
  }

  // Verify MFA code and complete client login
  async verifyClientMfaCode(email: string, mfaCode: string): Promise<AuthUser> {
    try {
      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api'}/auth/verify-client-mfa`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({
          email,
          mfaCode
        })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'MFA verification failed');
      }

      const data = await response.json();

      const authUser = {
        id: data.user.id,
        email: data.user.email,
        role: data.user.role || 'client',
        name: data.user.name || data.user.email,
        businessName: data.user.businessName,
        businessId: data.user.businessId,
        isFirstAdmin: data.user.isFirstAdmin || false
      };

      // Clear all other role sessions to prevent conflicts
      const allRoles = ['admin', 'executive', 'employee', 'client', 'technician', 'sales'];
      allRoles.forEach(role => {
        if (role !== authUser.role) {
          this.clearRoleStorage(role);
        }
      });

      // Store non-secret authentication state in localStorage. The session
      // token itself lives only in the HttpOnly cookie (bug-sweep H1).
      this.setStorageItem('authUser', JSON.stringify(authUser), authUser.role);
      this.setStorageItem('authTimestamp', Date.now().toString(), authUser.role);

      // CRITICAL: Refresh CSRF token after authentication
      // The token generated before login used a different session identifier
      // Now that we're authenticated, we need a new token with the session_token cookie as identifier
      console.log('🔄 Refreshing CSRF token after successful client MFA verification...');
      await apiService.refreshCsrfToken();
      console.log('✅ CSRF token refreshed with authenticated session');

      return authUser;
    } catch (error) {
      console.error('Error verifying client MFA code:', error);
      throw error;
    }
  }

  // Sign out user
  async signOut(): Promise<void> {
    try {
      // Determine current role from stored user
      let currentRole: UserRole | string | undefined;
      const storedUser = this.getStorageItem('authUser');
      if (storedUser) {
        try {
          const parsedUser = JSON.parse(storedUser);
          currentRole = parsedUser.role;
        } catch {
          // Ignore parsing errors
        }
      }

      // End the backend session via the HttpOnly session cookie (bug-sweep H1:
      // no token is kept in JS-readable storage, so none is sent in the body).
      if (storedUser) {
        try {
          await apiService.post('/auth/logout', {});
        } catch (error) {
          console.warn('Failed to logout from backend:', error);
        }
      }

      // Clear role-specific localStorage authentication state
      if (currentRole) {
        this.clearRoleStorage(currentRole);
      }

      // Drop tokens left behind by the retired Cognito/Amplify sign-in
      clearVendorAuthKeys(localStorage);
    } catch (error) {
      console.error('Error signing out:', error);
      throw error;
    }
  }

  // Get current authenticated user
  async getCurrentAuthUser(): Promise<AuthUser | null> {
    try {
      // CRITICAL: Skip loading auth when processing magic link
      // This allows magic link authentication to work without interference from existing sessions
      const urlParams = new URLSearchParams(window.location.search);
      const hasMagicLinkToken = urlParams.has('token');
      const isAgentLoginPath = window.location.pathname.includes('/agent/login') ||
                               window.location.pathname === '/agent-magic-login';

      if (hasMagicLinkToken && isAgentLoginPath) {
        console.log('🚫 Skipping auth load - magic link token detected, allowing fresh authentication');
        return null;
      }

      // console.log('Attempting to get current user from localStorage...');

      // Check localStorage for stored authentication state (role-based)
      const storedUser = this.getStorageItem('authUser');
      const storedTimestamp = this.getStorageItem('authTimestamp');

      if (!storedUser || !storedTimestamp) {
        console.log('No user found in localStorage');
        return null;
      }

      // Check if the stored session is still valid (24 hours max)
      const timestamp = parseInt(storedTimestamp);
      const now = Date.now();
      const maxAge = 24 * 60 * 60 * 1000; // 24 hours in milliseconds

      if (now - timestamp > maxAge) {
        console.log('Stored auth session expired');
        const authUser = JSON.parse(storedUser) as AuthUser;
        this.clearRoleStorage(authUser.role);
        return null;
      }

      const authUser = JSON.parse(storedUser) as AuthUser;
      // console.log('Returning stored auth user:', authUser);
      return authUser;
    } catch (error) {
      console.log('Error reading stored auth user:', (error as Error).message);
      // Clean up invalid localStorage data - try to determine role first
      const storedUser = this.getStorageItem('authUser');
      if (storedUser) {
        try {
          const parsedUser = JSON.parse(storedUser);
          this.clearRoleStorage(parsedUser.role);
        } catch {
          // If we can't parse, just clear without role
        }
      }
      return null;
    }
  }

  // Validate the stored session against the server before trusting it.
  // Returns true when the server honors the session. Returns false (and
  // clears local session state) only on an explicit server rejection
  // (401/403), so a revoked server session can never render as
  // authenticated. When the server is unreachable or errors transiently,
  // local state is kept and the session heartbeat re-checks on its next tick.
  async validateStoredSession(): Promise<boolean> {
    try {
      await apiService.get('/auth/validate-session');
      return true;
    } catch (error) {
      const status = (error as { status?: number })?.status;
      if (status === 401 || status === 403) {
        // Resolve the role BEFORE clearing: role resolution itself reads the
        // stored authUser we are about to remove.
        let role: UserRole | string | undefined;
        try {
          const stored = this.getStorageItem('authUser');
          if (stored) role = (JSON.parse(stored) as AuthUser).role;
        } catch {
          role = undefined;
        }
        if (role) this.clearRoleStorage(role);
        // Also clear unscoped copies (mirrors the manual clear blocks in
        // EnhancedAuthContext.checkAuthState).
        ['sessionToken', 'user', 'authUser', 'authTimestamp', 'mfaVerified'].forEach((key) =>
          this.removeStorageItem(key)
        );
        return false;
      }
      return true;
    }
  }

  // Check if user has permission
  hasPermission(userRole: UserRole, requiredRole: UserRole | UserRole[]): boolean {
    const roleHierarchy = {
      admin: 3,
      technician: 2,
      client: 1
    };

    const userLevel = roleHierarchy[userRole];

    if (Array.isArray(requiredRole)) {
      return requiredRole.some(role => userLevel >= roleHierarchy[role]);
    }

    return userLevel >= roleHierarchy[requiredRole];
  }

  // Check if current user is admin
  // @deprecated Use permission-based checks via usePermission() hook instead
  // This method uses hardcoded role checks which bypass the RBAC system
  // Example: const { checkPermission } = usePermission(); checkPermission('your.permission.key')
  async isCurrentUserAdmin(): Promise<boolean> {
    try {
      const user = await this.getCurrentAuthUser();
      return user?.role === 'admin';
    } catch {
      return false;
    }
  }

  // Check if current user is technician or admin
  // @deprecated Use permission-based checks via usePermission() hook instead
  // This method uses hardcoded role checks which bypass the RBAC system
  // Example: const { checkPermission } = usePermission(); checkPermission('your.permission.key')
  async isCurrentUserTechnicianOrAdmin(): Promise<boolean> {
    try {
      const user = await this.getCurrentAuthUser();
      return user?.role === 'admin' || user?.role === 'technician';
    } catch {
      return false;
    }
  }

  // Forgot password - request reset code (using database API)
  async forgotPassword(email: string): Promise<Response> {
    try {
      console.log('🔐 Requesting password reset for:', email);

      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api'}/auth/forgot-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Password reset request failed');
      }

      const data = await response.json();
      console.log('✅ Password reset request successful');

      return data;
    } catch (error) {
      console.error('Error requesting password reset:', error);
      throw error;
    }
  }

  // Confirm forgot password - submit new password with reset code (using database API)
  async confirmForgotPassword(email: string, confirmationCode: string, newPassword: string): Promise<Response> {
    try {
      console.log('🔐 Confirming password reset for:', email);

      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api'}/auth/reset-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email,
          resetCode: confirmationCode,
          newPassword
        })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Password reset failed');
      }

      const data = await response.json();
      console.log('✅ Password reset successful');

      return data;
    } catch (error) {
      console.error('Error confirming password reset:', error);
      throw error;
    }
  }

  // Verify a client setup-invitation link (pre-auth, bare fetch like forgotPassword)
  async verifySetupInvite(token: string): Promise<{ success: boolean; email?: string; firstName?: string; message?: string; code?: string }> {
    try {
      const clean = token.trim().slice(0, 4096);
      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api'}/auth/verify-setup-invite`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ token: clean })
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        const error = new Error(data.message || 'Invalid invitation link') as Error & { code?: string };
        error.code = data.code;
        throw error;
      }

      return data;
    } catch (error) {
      console.error('Error verifying setup invitation:', error);
      throw error;
    }
  }

  // Claim a client setup-invitation: set password + auto-login session (pre-auth, bare fetch)
  async claimSetupInvite(token: string, newPassword: string): Promise<{ success: boolean; user?: unknown; session?: { sessionToken: string; expiresAt: string }; message?: string }> {
    try {
      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api'}/auth/claim-setup-invite`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ token: token.trim().slice(0, 4096), newPassword: newPassword.slice(0, 256) })
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        const error = new Error(data.message || 'Failed to set up your login') as Error & { feedback?: string[] };
        if (Array.isArray(data.feedback)) {
          error.feedback = data.feedback.filter((f: unknown): f is string => typeof f === 'string');
        }
        throw error;
      }

      return data;
    } catch (error) {
      console.error('Error claiming setup invitation:', error);
      throw error;
    }
  }

  // Change password for authenticated user. Authenticates via the HttpOnly
  // session cookie; apiService attaches the CSRF token (bug-sweep H1).
  async changePassword(currentPassword: string, newPassword: string): Promise<{ success: boolean; message?: string }> {
    try {
      console.log('🔐 Changing password for authenticated user');

      const data = await apiService.post<{ success: boolean; message?: string }>('/auth/change-password', {
        currentPassword,
        newPassword
      });
      console.log('✅ Password changed successfully');

      return data;
    } catch (error) {
      console.error('Error changing password:', error);
      throw error;
    }
  }

  // Generate temporary password
  generateTemporaryPassword(): string {
    const length = 12;
    const charset = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*';
    let password = '';

    // Ensure at least one of each type
    password += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[Math.floor(Math.random() * 26)]; // Uppercase
    password += 'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)]; // Lowercase
    password += '0123456789'[Math.floor(Math.random() * 10)]; // Number
    password += '!@#$%^&*'[Math.floor(Math.random() * 8)]; // Special

    // Fill the rest
    for (let i = 4; i < length; i++) {
      password += charset[Math.floor(Math.random() * charset.length)];
    }

    // Shuffle the password
    return password.split('').sort(() => Math.random() - 0.5).join('');
  }

  // Session management methods
  async extendSession(): Promise<SessionData> {
    // Import apiService dynamically to avoid circular dependencies
    const { apiService } = await import('./apiService');
    return apiService.extendSession();
  }

  // Session heartbeat (for periodic activity sync)
  async sessionHeartbeat(): Promise<SessionData> {
    // Import apiService dynamically to avoid circular dependencies
    const { apiService } = await import('./apiService');
    return apiService.sessionHeartbeat();
  }
}

export const authService = new AuthService();
export default authService;