import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeBool, sanitizeTailscaleIp, sanitizeTailscaleName,
  deriveRdp, withRdp, stripRdpFields, rdpFileName, buildRdpFile
} from './rdpReady.js';

test('sanitizeBool accepts only real booleans', () => {
  assert.equal(sanitizeBool(true), true);
  assert.equal(sanitizeBool(false), false);
  for (const v of ['true', 'false', 1, 0, null, undefined, {}, [], 'yes']) assert.equal(sanitizeBool(v), null);
});

test('sanitizeTailscaleIp: CGNAT only, canonical, no injection', () => {
  for (const ok of ['100.64.0.0', '100.100.1.2', '100.127.255.255']) assert.equal(sanitizeTailscaleIp(ok), ok);
  const bad = [
    '100.63.255.255', '100.128.0.1', '10.0.0.1', '192.168.1.1', '127.0.0.1', '8.8.8.8',
    '100.64.0.256', '100.064.0.1', '0100.64.0.1', '100.64.0.01', '100.64.0', '100.64.0.1.1',
    '100.64.0.1\n', '100.64.0.1\r\nfull address:s:evil', '100.64.0.1 ', ' 100.64.0.1',
    '100.64.0.1"', '100.64.0.1:3389', '100.64.0.1\0', '١٠٠.٦٤.٠.١', '', null, undefined, 1, {}, ['100.64.0.1']
  ];
  for (const b of bad) assert.equal(sanitizeTailscaleIp(b), null, JSON.stringify(b));
});

test('sanitizeTailscaleName: strict hostname chars', () => {
  for (const ok of ['my-box.tail1234.ts.net', 'A.b.TS.NET', 'a'.repeat(240) + '.ts.net']) assert.equal(sanitizeTailscaleName(ok), ok);
  const bad = [
    '', 'host', 'A.b-c', 'evil.example.com', 'box.ts.net.evil.com', 'box.ts.network', '8.8.8.8', '.host.ts.net', '-host.ts.net', 'a'.repeat(254), 'host name', 'host\n', 'host\r\nfull address:s:x',
    'host"', "host'", 'host;rm', 'host:3389', 'host/path', 'host\0', 'hóst', null, undefined, 5, {}
  ];
  for (const b of bad) assert.equal(sanitizeTailscaleName(b), null, JSON.stringify(b));
});

test('rdpReady derivation matrix', () => {
  const base = { rdp_listening: true, tailscale_up: true, tailscale_ip: '100.64.1.2', tailscale_name: 'box.ts.net' };
  assert.deepEqual(deriveRdp(base), { rdpReady: true, rdpHost: 'box.ts.net' });
  assert.deepEqual(deriveRdp({ ...base, tailscale_name: null }), { rdpReady: true, rdpHost: '100.64.1.2' });
  assert.deepEqual(deriveRdp({ ...base, tailscale_name: 'bad name\n' }), { rdpReady: true, rdpHost: '100.64.1.2' });
  for (const patch of [
    { rdp_listening: false }, { rdp_listening: null }, { rdp_listening: 'true' },
    { tailscale_up: false }, { tailscale_up: null },
    { tailscale_ip: null }, { tailscale_ip: '10.0.0.1' }, { tailscale_ip: '100.64.1.2\n' }
  ]) {
    assert.deepEqual(deriveRdp({ ...base, ...patch }), { rdpReady: false, rdpHost: null }, JSON.stringify(patch));
  }
  assert.deepEqual(deriveRdp({}), { rdpReady: false, rdpHost: null });
  assert.deepEqual(deriveRdp(undefined), { rdpReady: false, rdpHost: null });
  assert.equal(withRdp({ ...base, id: 'x' }).rdpReady, true);
  assert.equal(withRdp({ ...base, id: 'x' }).id, 'x');
});

test('rdpFileName only emits [A-Za-z0-9._-]', () => {
  assert.equal(rdpFileName('Louis MacBook'), 'rts-Louis-MacBook.rdp');
  for (const hostile of ['a"b\r\nSet-Cookie: x=1', '../../etc/passwd', '', null, '日本語', '.hidden', 'x'.repeat(500)]) {
    const f = rdpFileName(hostile);
    assert.match(f, /^rts-[A-Za-z0-9._-]+\.rdp$/, JSON.stringify(hostile));
    assert.ok(f.length <= 90);
  }
});

test('buildRdpFile: exact CRLF content, no credentials, rejects bad host', () => {
  assert.equal(buildRdpFile('box.ts.net'), [
    'full address:s:box.ts.net:3389', 'prompt for credentials:i:1', 'authentication level:i:0',
    'screen mode id:i:2', 'redirectclipboard:i:1', 'audiomode:i:2', ''
  ].join('\r\n'));
  assert.doesNotMatch(buildRdpFile('100.64.0.1'), /username|password|desktopwidth|desktopheight/i);
  assert.ok(!/(?<!\r)\n/.test(buildRdpFile('100.64.0.1')), 'only CRLF line endings');
  for (const h of ['x\r\nusername:s:root', '', null, 'a b']) assert.throws(() => buildRdpFile(h));
});

test('a rogue agent name cannot redirect the .rdp host: non-tailscale names fall back to the tailnet IP', () => {
  const row = { rdp_listening: true, tailscale_up: true, tailscale_ip: '100.64.1.2', tailscale_name: 'evil.example.com' };
  assert.deepEqual(deriveRdp(row), { rdpReady: true, rdpHost: '100.64.1.2' });
});

test('clients never receive tailnet/RDP fields; staff do', () => {
  const row = { id: 'x', device_name: 'd', rdp_listening: true, tailscale_up: true, tailscale_ip: '100.64.1.2', tailscale_name: 'b.ts.net' };
  const client = withRdp(row, false);
  for (const k of ['rdp_listening', 'tailscale_up', 'tailscale_ip', 'tailscale_name', 'rdpReady', 'rdpHost']) assert.equal(k in client, false, k);
  assert.equal(client.device_name, 'd');
  assert.deepEqual(stripRdpFields(row), { id: 'x', device_name: 'd' });
  assert.equal(withRdp(row, true).rdpHost, 'b.ts.net');
});
