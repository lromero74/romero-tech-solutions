/**
 * Page context must win over whichever session happens to be stored, so a
 * browser holding BOTH a staff and a client session never sends the staff
 * token from client pages (and vice versa).
 */
jest.mock('../../utils/routing', () => ({
  ...jest.requireActual('../../utils/routing'),
  isEmployeeSubdomain: jest.fn(() => false),
}));

import { RoleBasedStorage } from '../../utils/roleBasedStorage';
import { isEmployeeSubdomain } from '../../utils/routing';

const mockedSubdomain = isEmployeeSubdomain as jest.MockedFunction<typeof isEmployeeSubdomain>;

const store = (role: string, token: string) => {
  localStorage.setItem(`${role}_authUser`, JSON.stringify({ id: role, role }));
  localStorage.setItem(`${role}_sessionToken`, token);
};
const goto = (path: string) => window.history.pushState({}, '', path);

describe('RoleBasedStorage page-context role resolution', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedSubdomain.mockReturnValue(false);
    goto('/');
  });

  it('client page with admin + client sessions -> client token', () => {
    store('admin', 'ADMIN_TOKEN');
    store('client', 'CLIENT_TOKEN');
    goto('/clogin');
    expect(RoleBasedStorage.getItem('sessionToken')).toBe('CLIENT_TOKEN');
  });

  it('client setup path is client context too', () => {
    store('admin', 'ADMIN_TOKEN');
    store('client', 'CLIENT_TOKEN');
    goto('/clogin/setup');
    expect(RoleBasedStorage.getItem('sessionToken')).toBe('CLIENT_TOKEN');
  });

  it('staff page with admin + client sessions -> admin token', () => {
    store('admin', 'ADMIN_TOKEN');
    store('client', 'CLIENT_TOKEN');
    goto('/employee');
    expect(RoleBasedStorage.getItem('sessionToken')).toBe('ADMIN_TOKEN');
  });

  it('client context with ONLY a staff session stored -> null, never the staff token', () => {
    store('admin', 'ADMIN_TOKEN');
    goto('/clogin');
    expect(RoleBasedStorage.getItem('sessionToken')).toBeNull();
  });

  it('client context ignores a legacy staff authUser', () => {
    localStorage.setItem('authUser', JSON.stringify({ role: 'admin' }));
    localStorage.setItem('admin_sessionToken', 'ADMIN_TOKEN');
    goto('/clogin');
    expect(RoleBasedStorage.getItem('sessionToken')).toBeNull();
  });

  it('employee.* hostname is staff context even at /', () => {
    mockedSubdomain.mockReturnValue(true);
    store('admin', 'ADMIN_TOKEN');
    store('client', 'CLIENT_TOKEN');
    goto('/');
    expect(RoleBasedStorage.getItem('sessionToken')).toBe('ADMIN_TOKEN');
  });

  it('staff context never returns the client session', () => {
    store('client', 'CLIENT_TOKEN');
    goto('/employee');
    expect(RoleBasedStorage.getItem('sessionToken')).toBeNull();
  });

  it('manager-style staff role is found in staff context', () => {
    store('manager', 'MANAGER_TOKEN');
    store('client', 'CLIENT_TOKEN');
    goto('/employee');
    expect(RoleBasedStorage.getItem('sessionToken')).toBe('MANAGER_TOKEN');
  });

  it('unknown path keeps legacy behavior (stored-session scan order)', () => {
    store('client', 'CLIENT_TOKEN');
    store('admin', 'ADMIN_TOKEN');
    goto('/dashboard');
    expect(RoleBasedStorage.getItem('sessionToken')).toBe('ADMIN_TOKEN');
  });

  it('explicit role argument is untouched by context', () => {
    store('admin', 'ADMIN_TOKEN');
    goto('/clogin');
    expect(RoleBasedStorage.getItem('sessionToken', 'admin')).toBe('ADMIN_TOKEN');
  });
});
