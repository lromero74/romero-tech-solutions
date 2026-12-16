import { consumeSingleUseToken } from '../../utils/singleUseToken';

function setUrl(url: string) {
  window.history.replaceState(null, '', url);
}

describe('consumeSingleUseToken', () => {
  it('returns the token and strips it from the URL, keeping other params', () => {
    setUrl('/agent-login?token=abc123&tab=schedule-service');

    const token = consumeSingleUseToken();

    expect(token).toBe('abc123');
    expect(window.location.search).toBe('?tab=schedule-service');
    expect(window.location.pathname).toBe('/agent-login');
  });

  it('leaves a clean path when the token was the only param', () => {
    setUrl('/trial-login?token=xyz#section');

    expect(consumeSingleUseToken()).toBe('xyz');
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#section');
  });

  it('returns null and touches nothing when absent', () => {
    setUrl('/dashboard?tab=schedule-service');

    expect(consumeSingleUseToken()).toBeNull();
    expect(window.location.search).toBe('?tab=schedule-service');
  });
});

describe('magic-link pages consume the token via the helper', () => {
  const fs = require('fs') as typeof import('fs');
  const path = require('path') as typeof import('path');
  const pages = [
    'src/pages/AgentLogin.tsx',
    'src/pages/TrialLogin.tsx',
    'src/pages/ClientSetupInvite.tsx',
    'src/pages/ConfirmEmail.tsx',
  ];

  it('every magic-link page strips ?token= through consumeSingleUseToken', () => {
    const offenders = pages.filter((p) => {
      const src = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', p), 'utf8');
      return !src.includes('consumeSingleUseToken');
    });
    expect(offenders).toEqual([]);
  });

  it('no magic-link page reads the raw token from the URL directly', () => {
    const offenders: string[] = [];
    for (const p of pages) {
      const src = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', p), 'utf8');
      src.split('\n').forEach((line: string, i: number) => {
        if (/\.get\('token'\)/.test(line) && !line.includes('consumeSingleUseToken')) {
          offenders.push(`${p}:${i + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
