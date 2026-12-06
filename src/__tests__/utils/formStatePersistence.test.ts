// Credentials must never be persisted by the app-switch form persistence
// (they were stored in plaintext in localStorage + sessionStorage).
import FormStatePersistence, {
  stripSensitiveFields,
  purgeSensitiveFormData,
} from '../../utils/formStatePersistence';

const KEY = 'rts_form_client-login';

describe('formStatePersistence credential safety', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('stripSensitiveFields drops password/pwd/secret/token keys at any depth', () => {
    expect(
      stripSensitiveFields({
        email: 'a@example.com',
        password: 'p',
        mfaPassword: 'p',
        mfaResendToken: 't',
        apiSecret: 's',
        pwd: 'x',
        formData: { name: 'n', password: 'p', confirmPassword: 'p', email: 'e' },
        list: [{ ok: 1, Password: 'p' }],
      })
    ).toEqual({
      email: 'a@example.com',
      formData: { name: 'n', email: 'e' },
      list: [{ ok: 1 }],
    });
  });

  it('never writes password keys to localStorage or sessionStorage', () => {
    new FormStatePersistence('client-login').saveFormData({
      email: 'a@example.com', password: 'hunter2', mfaPassword: 'hunter2', mfaCode: '123456',
      showMfaVerification: true,
    });
    for (const store of [localStorage, sessionStorage]) {
      const raw = store.getItem(KEY) as string;
      expect(raw).not.toMatch(/hunter2/);
      expect(raw).not.toMatch(/password/i);
      expect(JSON.parse(raw).data).toEqual({ email: 'a@example.com', mfaCode: '123456', showMfaVerification: true });
    }
  });

  it('strips credentials on restore and purges the stored blob (legacy data)', () => {
    const legacy = JSON.stringify({
      data: { email: 'a@example.com', password: 'hunter2', mfaPassword: 'hunter2', mfaCode: '123456', mfaEmail: 'a@example.com', showMfaVerification: true },
      timestamp: Date.now(),
      path: window.location.pathname,
    });
    localStorage.setItem(KEY, legacy);
    sessionStorage.setItem(KEY, legacy);

    const restored = new FormStatePersistence('client-login').restoreFormData();
    // MFA step state survives without the password
    expect(restored).toEqual({ email: 'a@example.com', mfaCode: '123456', mfaEmail: 'a@example.com', showMfaVerification: true });
    expect(localStorage.getItem(KEY)).not.toMatch(/hunter2/);
    expect(sessionStorage.getItem(KEY)).not.toMatch(/hunter2/);
  });

  it('purgeSensitiveFormData cleans every rts_form_* entry, deletes corrupt ones, leaves other keys', () => {
    const blob = (d: object) => JSON.stringify({ data: d, timestamp: Date.now(), path: '/x' });
    localStorage.setItem('rts_form_employee-login', blob({ formData: { email: 'e', password: 'hunter2', confirmPassword: 'hunter2' } }));
    sessionStorage.setItem('rts_form_other', blob({ pwd: 'hunter2', a: 1 }));
    localStorage.setItem('rts_form_corrupt', 'not json hunter2');
    localStorage.setItem('unrelated', 'keep');

    purgeSensitiveFormData();

    expect(JSON.parse(localStorage.getItem('rts_form_employee-login') as string).data).toEqual({ formData: { email: 'e' } });
    expect(JSON.parse(sessionStorage.getItem('rts_form_other') as string).data).toEqual({ a: 1 });
    expect(localStorage.getItem('rts_form_corrupt')).toBeNull();
    expect(localStorage.getItem('unrelated')).toBe('keep');
  });
});

// Callers: restored MFA step must not need the password, and no caller may
// hand credentials to the persistence layer.
import * as fs from 'fs';
import * as path from 'path';

describe('persistence callers', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '../..', rel), 'utf8');

  it('ClientLogin restores/saves no password and verifies with email + code only', () => {
    const src = read('pages/ClientLogin.tsx');
    expect(src).not.toMatch(/savedData\.(password|mfaPassword)/);
    const saved = src.slice(src.indexOf('setupAutoSave('), src.indexOf('showMfaVerification\n    }))'));
    expect(saved).not.toMatch(/password/i);
    expect(src).toMatch(/verifyClientMfaCode\(mfaEmail, mfaCode\)/);
  });

  it('AdminRegistration persists no mfaPassword', () => {
    const src = read('components/AdminRegistration.tsx');
    expect(src).not.toMatch(/savedData\.mfaPassword/);
    const saved = src.slice(src.indexOf('setupAutoSave('), src.indexOf('isSignUp\n    }))'));
    expect(saved).not.toMatch(/mfaPassword/);
  });
});
