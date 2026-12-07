/**
 * RDP-ready validators and derivation (single authoritative implementation).
 *
 * Agent heartbeat fields rdp_listening / tailscale_up / tailscale_ip /
 * tailscale_name are untrusted input. tailscale_name / tailscale_ip are later
 * written into an .rdp file, so these validators are strict allow-lists:
 * anything that does not match exactly becomes null (ignored).
 */

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HOSTNAME_RE = /^[A-Za-z0-9.-]{1,253}$/;
// Tailscale MagicDNS names always end in .ts.net. Requiring it means a rogue agent cannot make staff
// download an .rdp file that points at an attacker's host (credential phishing); otherwise we use the IP.
const TAILSCALE_SUFFIX_RE = /\.ts\.net$/i;

export function sanitizeBool(value) {
  return value === true || value === false ? value : null;
}

/** IPv4 inside Tailscale's CGNAT range 100.64.0.0/10, canonical decimal only. */
export function sanitizeTailscaleIp(value) {
  if (typeof value !== 'string') return null;
  const m = IPV4_RE.exec(value);
  if (!m) return null;
  const octets = m.slice(1);
  // Reject leading zeros ("0100", "064") so the text is canonical.
  if (octets.some((o) => o.length > 1 && o.startsWith('0'))) return null;
  const n = octets.map(Number);
  if (n.some((o) => o > 255)) return null;
  // 100.64.0.0/10 => first octet 100, second octet 64..127
  if (n[0] !== 100 || n[1] < 64 || n[1] > 127) return null;
  return value;
}

export function sanitizeTailscaleName(value) {
  if (typeof value !== 'string') return null;
  if (!HOSTNAME_RE.test(value)) return null;
  if (value.startsWith('.') || value.startsWith('-')) return null;
  if (!TAILSCALE_SUFFIX_RE.test(value)) return null;
  return value;
}

/**
 * Derive { rdpReady, rdpHost } from a row with the four DB columns
 * (re-validates, so a bad value that somehow reached the DB is still inert).
 */
export function deriveRdp(row) {
  const ip = sanitizeTailscaleIp(row?.tailscale_ip);
  const name = sanitizeTailscaleName(row?.tailscale_name);
  const rdpReady = row?.rdp_listening === true && row?.tailscale_up === true && ip !== null;
  return { rdpReady, rdpHost: rdpReady ? (name || ip) : null };
}

/** Spread-friendly: adds rdpReady/rdpHost to an agent row. */
export function withRdp(row, isEmployee = true) {
  if (!isEmployee) return stripRdpFields(row);
  return { ...row, ...deriveRdp(row) };
}

/** Clients never see tailnet addresses or RDP readiness (staff-only remote-access detail). */
export function stripRdpFields(row) {
  const { rdp_listening, tailscale_up, tailscale_ip, tailscale_name, ...rest } = row || {};
  return rest;
}

/** Filename for the downloaded .rdp: only [A-Za-z0-9._-], never empty, no leading dots. */
export function rdpFileName(deviceName) {
  const cleaned = String(deviceName ?? '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .replace(/-+$/, '')
    .slice(0, 80);
  return `rts-${cleaned || 'device'}.rdp`;
}

/**
 * .rdp text (CRLF). host must come from deriveRdp().rdpHost (validated);
 * re-checked here so this can never emit an unvalidated value.
 * No username, no password, no secrets, ever.
 */
export function buildRdpFile(host) {
  if (sanitizeTailscaleIp(host) === null && sanitizeTailscaleName(host) === null) {
    throw new Error('buildRdpFile: invalid host');
  }
  return [
    `full address:s:${host}:3389`,
    'prompt for credentials:i:1',
    // Self-signed RDP certificate on purpose: identity is pinned by the
    // Tailscale tunnel (WireGuard keys), not by a CA, so skip cert warnings.
    'authentication level:i:0',
    'screen mode id:i:2',
    'redirectclipboard:i:1',
    'audiomode:i:2',
    ''
  ].join('\r\n');
}
