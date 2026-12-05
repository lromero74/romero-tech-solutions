// Single authoritative agent platform/arch config, detection and download-URL logic.
// Used by the public Download page and the client dashboard "Add a device" card.

export interface AgentArchOption {
  id: string;
  name: string;
  bits: string;
  recommended?: boolean;
}

export interface AgentPlatformOption {
  id: string;
  name: string;
  architectures: AgentArchOption[];
}

export const AGENT_PLATFORMS: AgentPlatformOption[] = [
  {
    id: 'windows',
    name: 'Windows',
    architectures: [
      { id: 'amd64', name: 'x64 (64-bit)', bits: '64-bit', recommended: true },
      { id: 'arm64', name: 'ARM64', bits: '64-bit ARM' },
      { id: '386', name: 'x86 (32-bit)', bits: '32-bit' },
    ],
  },
  {
    id: 'macos',
    name: 'macOS',
    architectures: [
      { id: 'arm64', name: 'Apple Silicon (M1/M2/M3)', bits: 'ARM64', recommended: true },
      { id: 'amd64', name: 'Intel', bits: 'x86_64' },
    ],
  },
  {
    id: 'linux',
    name: 'Linux',
    architectures: [
      { id: 'amd64', name: 'x64 (64-bit)', bits: '64-bit', recommended: true },
      { id: 'arm64', name: 'ARM64 (64-bit)', bits: '64-bit ARM' },
      { id: 'armhf', name: 'ARMv7 (32-bit)', bits: '32-bit ARM' },
    ],
  },
];

export const LINUX_FORMATS: { id: string; name: string }[] = [
  { id: 'deb', name: '.deb (Ubuntu / Debian / Mint)' },
  { id: 'rpm', name: '.rpm (Fedora / Red Hat / CentOS)' },
  { id: 'pkg.tar.zst', name: '.pkg.tar.zst (Arch / Manjaro)' },
];

export interface AgentPlatformEnv {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
  screenHeight?: number;
  webglRenderer?: string;
}

export interface DetectedAgentPlatform {
  os: string;
  arch: string;
  linuxFormat: string;
}

export function detectAgentPlatform(env: AgentPlatformEnv): DetectedAgentPlatform {
  const ua = (env.userAgent || '').toLowerCase();
  const platform = (env.platform || '').toLowerCase();

  let os = 'windows';
  let arch = 'amd64';
  let linuxFormat = 'deb'; // default to .deb

  if (platform.includes('mac') || ua.includes('mac')) {
    os = 'macos';
    // Apple Silicon Macs report "MacIntel"; use heuristics (touch points, common M1/M2 screen height, WebGL renderer).
    const isAppleSilicon =
      env.maxTouchPoints > 0 ||
      env.screenHeight === 1117 ||
      (env.webglRenderer ? env.webglRenderer.toLowerCase().includes('apple') : false);
    arch = isAppleSilicon ? 'arm64' : 'amd64';
  } else if (platform.includes('linux') || ua.includes('linux')) {
    os = 'linux';
    if (platform.includes('arm') || platform.includes('aarch64')) {
      arch = 'arm64';
    } else if (platform.includes('armv7')) {
      arch = 'armhf';
    } else {
      arch = 'amd64';
    }

    if (ua.includes('fedora') || ua.includes('redhat') || ua.includes('red hat') ||
        ua.includes('rhel') || ua.includes('centos') || ua.includes('rocky') ||
        ua.includes('alma')) {
      linuxFormat = 'rpm';
    } else if (ua.includes('arch') || ua.includes('manjaro')) {
      linuxFormat = 'pkg.tar.zst';
    } else if (ua.includes('ubuntu') || ua.includes('debian') || ua.includes('mint')) {
      linuxFormat = 'deb';
    }
  } else if (platform.includes('win') || ua.includes('windows')) {
    os = 'windows';
    if (ua.includes('win64') || ua.includes('wow64') || platform.includes('win64')) {
      arch = 'amd64';
    } else if (ua.includes('arm64') || platform.includes('arm')) {
      arch = 'arm64';
    } else {
      arch = '386';
    }
  }

  return { os, arch, linuxFormat };
}

export function buildAgentDownloadUrl(
  apiBaseUrl: string,
  os: string,
  arch: string,
  linuxFormat?: string
): string | null {
  if (!os || !arch) return null;
  let url = `${apiBaseUrl}/agent/download/${os}?arch=${arch}`;
  if (os === 'linux' && linuxFormat) {
    url += `&format=${linuxFormat}`;
  }
  return url;
}

function probeWebglRenderer(): string | undefined {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') as WebGLRenderingContext | null;
    if (gl) {
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      if (debugInfo) {
        return String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL));
      }
    }
  } catch {
    // ignore: probe is best-effort
  }
  return undefined;
}

export function readBrowserEnv(): AgentPlatformEnv {
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform || '',
    maxTouchPoints: navigator.maxTouchPoints,
    screenHeight: window.screen ? window.screen.height : undefined,
    webglRenderer: probeWebglRenderer(),
  };
}
