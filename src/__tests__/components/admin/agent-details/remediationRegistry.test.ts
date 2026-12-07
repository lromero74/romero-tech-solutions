import {
  compareSemver, detectLinuxFamily, hasPendingCommand, isAgentReachable, normalizeOs, resolveSupport,
  REMEDIATION_REGISTRY, RemediationId,
} from '../../../../components/admin/agent-details/remediationRegistry';

const NOW = Date.parse('2026-12-06T12:00:00Z');

describe('remediationRegistry', () => {
  it('every entry maps to a capability/action pair the backend validator allows', () => {
    const allowed: Record<string, string[]> = { clamav: ['install', 'uninstall'], native_av: ['enable', 'disable'], firewall: ['enable', 'disable'] };
    for (const e of Object.values(REMEDIATION_REGISTRY)) {
      expect(allowed[e.capability]).toContain(e.action);
      expect(e.permission).toBe('manage.security_actions.enable');
    }
  });

  it('normalizes OS names', () => {
    expect(normalizeOs('darwin')).toBe('darwin');
    expect(normalizeOs('macOS')).toBe('darwin');
    expect(normalizeOs('Windows')).toBe('windows');
    expect(normalizeOs('freebsd')).toBeNull();
    expect(normalizeOs(null)).toBeNull();
  });

  it('compares semver properly (1.9 < 1.35, not alphanumeric)', () => {
    expect(compareSemver('1.35.1', '1.35.2')).toBe(-1);
    expect(compareSemver('1.35.2', '1.35.2')).toBe(0);
    expect(compareSemver('v1.100.0', '1.35.2')).toBe(1);
    expect(compareSemver('1.9.0', '1.35.2')).toBe(-1);
    expect(compareSemver('1.35.2-beta', '1.35.2')).toBe(0);
    expect(compareSemver(undefined, '1.35.2')).toBeNull();
  });

  it('detects linux family from os_version', () => {
    expect(detectLinuxFamily('Ubuntu 24.04')).toBe('debian');
    expect(detectLinuxFamily('Fedora Linux 43')).toBe('rhel');
    expect(detectLinuxFamily('Rocky Linux 9')).toBe('rhel');
    expect(detectLinuxFamily('Arch')).toBe('unknown');
  });

  it('firewall.enable: macOS and Windows unchanged regardless of agent version', () => {
    expect(resolveSupport('firewall.enable', { os_type: 'darwin', agent_version: '1.0.0' })).toBe('ok');
    expect(resolveSupport('firewall.enable', { os_type: 'windows', agent_version: null })).toBe('ok');
  });

  it('firewall.enable: Debian/unknown Linux needs agent >= 1.35.2; RHEL does not', () => {
    expect(resolveSupport('firewall.enable', { os_type: 'linux', os_version: 'Ubuntu 24.04', agent_version: '1.35.1' })).toBe('agent_too_old');
    expect(resolveSupport('firewall.enable', { os_type: 'linux', os_version: 'Ubuntu 24.04', agent_version: '1.35.2' })).toBe('ok');
    expect(resolveSupport('firewall.enable', { os_type: 'linux', os_version: 'Ubuntu 24.04', agent_version: '1.36.0' })).toBe('ok');
    expect(resolveSupport('firewall.enable', { os_type: 'linux', os_version: 'Arch', agent_version: '1.35.1' })).toBe('agent_too_old');
    expect(resolveSupport('firewall.enable', { os_type: 'linux', os_version: 'Fedora Linux 43', agent_version: '1.30.0' })).toBe('ok');
  });

  it('firewall.disable on Debian is not version gated; native_av is Windows only', () => {
    expect(resolveSupport('firewall.disable', { os_type: 'linux', os_version: 'Ubuntu', agent_version: '1.0.0' })).toBe('ok');
    expect(resolveSupport('native_av.enable', { os_type: 'darwin' })).toBe('os_unsupported');
    expect(resolveSupport('native_av.enable', { os_type: 'windows' })).toBe('ok');
    expect(resolveSupport('firewall.enable', null)).toBe('os_unsupported');
  });

  it('firewall.enable confirmation text carries the outbound-only and SSH notes', () => {
    const e = REMEDIATION_REGISTRY['firewall.enable' as RemediationId];
    expect(e.riskNote('linux')).toMatch(/only make outbound connections/);
    expect(e.riskNote('linux')).toMatch(/test on one device first/);
    expect(e.riskNote('linux')).toMatch(/SSH access is preserved/);
    expect(e.riskNote('darwin')).not.toMatch(/SSH/);
  });

  it('isAgentReachable uses status and heartbeat freshness', () => {
    expect(isAgentReachable({ status: 'online', last_heartbeat: '2026-12-06T11:55:00Z' }, NOW)).toBe(true);
    expect(isAgentReachable({ status: 'online', last_heartbeat: '2026-12-06T11:00:00Z' }, NOW)).toBe(false);
    expect(isAgentReachable({ status: 'offline', last_heartbeat: '2026-12-06T11:59:00Z' }, NOW)).toBe(false);
    expect(isAgentReachable({ status: 'online', last_heartbeat: null }, NOW)).toBe(false);
  });

  it('hasPendingCommand matches identical open security_action only', () => {
    const cmds = [
      { command_type: 'security_action', status: 'pending', command_params: { capability: 'firewall', action: 'enable' } },
      { command_type: 'security_action', status: 'completed', command_params: JSON.stringify({ capability: 'clamav', action: 'install' }) },
    ];
    expect(hasPendingCommand('firewall.enable', cmds)).toBe(true);
    expect(hasPendingCommand('firewall.disable', cmds)).toBe(false);
    expect(hasPendingCommand('clamav.install', cmds)).toBe(false);
    expect(hasPendingCommand('firewall.enable', undefined)).toBe(false);
  });
});
