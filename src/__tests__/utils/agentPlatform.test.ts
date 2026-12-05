import { detectAgentPlatform, buildAgentDownloadUrl, AGENT_PLATFORMS } from '../../utils/agentPlatform';

const base = { maxTouchPoints: 0 };
const WIN_X64 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const WIN_ARM = 'Mozilla/5.0 (Windows NT 10.0; ARM64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

describe('detectAgentPlatform', () => {
  it.each([
    ['Windows 10 x64', { userAgent: WIN_X64, platform: 'Win32' }, 'windows', 'amd64'],
    ['Windows ARM64', { userAgent: WIN_ARM, platform: 'Win32' }, 'windows', 'arm64'],
    ['macOS Intel', { userAgent: MAC, platform: 'MacIntel' }, 'macos', 'amd64'],
    ['macOS Apple Silicon via touch points', { userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 5 }, 'macos', 'arm64'],
    ['macOS Apple Silicon via webgl', { userAgent: MAC, platform: 'MacIntel', webglRenderer: 'Apple M1' }, 'macos', 'arm64'],
    ['macOS Apple Silicon via screen height', { userAgent: MAC, platform: 'MacIntel', screenHeight: 1117 }, 'macos', 'arm64'],
    ['macOS Intel with non-Apple GPU', { userAgent: MAC, platform: 'MacIntel', webglRenderer: 'Intel Iris' }, 'macos', 'amd64'],
    ['Linux ARM64', { userAgent: 'Mozilla/5.0 (X11; Linux aarch64) Firefox/125.0', platform: 'Linux aarch64' }, 'linux', 'arm64'],
    ['Linux plain x64', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/125.0', platform: 'Linux x86_64' }, 'linux', 'amd64'],
    ['unknown UA defaults to Windows x64', { userAgent: 'curl/8.0', platform: '' }, 'windows', 'amd64'],
  ])('%s', (_n, env, os, arch) => {
    const r = detectAgentPlatform({ ...base, ...env });
    expect(r.os).toBe(os);
    expect(r.arch).toBe(arch);
  });

  it.each([
    ['Fedora', 'Mozilla/5.0 (X11; Fedora; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0', 'rpm'],
    ['Ubuntu', 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0', 'deb'],
    ['Arch', 'Mozilla/5.0 (X11; Arch Linux; x86_64) Firefox/125.0 linux', 'pkg.tar.zst'],
    ['generic Linux defaults to deb', 'Mozilla/5.0 (X11; Linux x86_64) Chrome/124.0', 'deb'],
  ])('Linux %s package format', (_n, userAgent, fmt) => {
    expect(detectAgentPlatform({ ...base, userAgent, platform: 'Linux x86_64' }).linuxFormat).toBe(fmt);
  });

  it('defaults linuxFormat to deb on non-Linux', () => {
    expect(detectAgentPlatform({ ...base, userAgent: WIN_X64, platform: 'Win32' }).linuxFormat).toBe('deb');
  });

  it('exposes the platform/arch table', () => {
    expect(AGENT_PLATFORMS.map(p => p.id)).toEqual(['windows', 'macos', 'linux']);
    expect(AGENT_PLATFORMS[0].architectures.map(a => a.id)).toEqual(['amd64', 'arm64', '386']);
    expect(AGENT_PLATFORMS[2].architectures.map(a => a.id)).toEqual(['amd64', 'arm64', 'armhf']);
  });
});

describe('buildAgentDownloadUrl', () => {
  it('builds non-linux URLs without format', () => {
    expect(buildAgentDownloadUrl('https://x/api', 'macos', 'arm64', 'rpm')).toBe('https://x/api/agent/download/macos?arch=arm64');
  });
  it('appends format on linux', () => {
    expect(buildAgentDownloadUrl('https://x/api', 'linux', 'amd64', 'rpm')).toBe('https://x/api/agent/download/linux?arch=amd64&format=rpm');
  });
  it('omits format on linux when empty', () => {
    expect(buildAgentDownloadUrl('https://x/api', 'linux', 'amd64', '')).toBe('https://x/api/agent/download/linux?arch=amd64');
  });
  it('returns null without os or arch', () => {
    expect(buildAgentDownloadUrl('https://x/api', '', 'amd64')).toBeNull();
    expect(buildAgentDownloadUrl('https://x/api', 'linux', '')).toBeNull();
  });
});
