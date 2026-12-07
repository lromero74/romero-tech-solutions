import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import fs from 'fs';
import path from 'path';
import { getRemoteControlRoute } from '../../../utils/remoteControlRoute';
import {
  RdpDownloadedModal, WaylandPromptNotice, WAYLAND_PROMPT_MESSAGE, rdpDownloadedMessage,
} from '../../../components/admin/RemoteControlNotices';

describe('getRemoteControlRoute', () => {
  it('RDP-ready Wayland -> rdp (not native)', () => {
    expect(getRemoteControlRoute({ os_type: 'linux', display_server: 'wayland', rdpReady: true })).toBe('rdp');
  });
  it('Wayland not RDP-ready -> native flow with the consent notice', () => {
    expect(getRemoteControlRoute({ os_type: 'linux', display_server: 'wayland', rdpReady: false })).toBe('native-wayland-prompt');
    expect(getRemoteControlRoute({ os_type: 'linux', display_server: 'wayland' })).toBe('native-wayland-prompt');
  });
  it('X11 keeps the MeshCentral path even if rdpReady', () => {
    expect(getRemoteControlRoute({ os_type: 'linux', display_server: 'x11', rdpReady: true })).toBe('meshcentral');
    expect(getRemoteControlRoute({ os_type: 'linux', display_server: 'x11' })).toBe('meshcentral');
  });
  it('macOS stays native, Windows stays MeshCentral', () => {
    expect(getRemoteControlRoute({ os_type: 'darwin', display_server: null, rdpReady: true })).toBe('native');
    expect(getRemoteControlRoute({ os_type: 'windows', display_server: null })).toBe('meshcentral');
  });
});

describe('notices', () => {
  it('RDP modal shows the exact guidance as plain text and closes', () => {
    const onClose = jest.fn();
    render(<RdpDownloadedModal deviceName={'<img src=x onerror=alert(1)>'} onClose={onClose} />);
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText(rdpDownloadedMessage('<img src=x onerror=alert(1)>'))).toBeInTheDocument();
    expect(rdpDownloadedMessage('Box')).toBe(
      'Remote Desktop file downloaded for Box. Open it with your RDP client (Microsoft Remote Desktop on Mac, built-in Remote Desktop Connection on Windows) and sign in with the RDP username/password you set on that machine. Your computer must be signed in to Tailscale.'
    );
    fireEvent.click(screen.getByText('OK'));
    expect(onClose).toHaveBeenCalled();
  });
  it('Wayland notice is non-blocking text with dismiss', () => {
    const onDismiss = jest.fn();
    render(<WaylandPromptNotice onDismiss={onDismiss} />);
    expect(screen.getByRole('status')).toHaveTextContent(WAYLAND_PROMPT_MESSAGE);
    fireEvent.click(screen.getByLabelText('Dismiss'));
    expect(onDismiss).toHaveBeenCalled();
  });
});

describe('AgentDashboard wiring (source)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../../components/admin/AgentDashboard.tsx'), 'utf8');
  const handler = src.slice(src.indexOf('const handleStartRemoteControl'), src.indexOf('const handleEndRemoteControl'));
  it('rdp route calls requestRdpFile and returns before any native/mesh request', () => {
    const rdpIdx = handler.indexOf("route === 'rdp'");
    expect(rdpIdx).toBeGreaterThan(-1);
    expect(rdpIdx).toBeLessThan(handler.indexOf('requestStartNativeRemoteControl'));
    expect(rdpIdx).toBeLessThan(handler.indexOf('requestRemoteControl('));
    const block = handler.slice(rdpIdx, handler.indexOf('return;', rdpIdx));
    expect(block).toContain('requestRdpFile');
    expect(block).not.toContain('requestStartNativeRemoteControl');
  });
  it('Wayland-not-ready shows the notice before native start', () => {
    expect(handler.indexOf('setWaylandNotice(true)')).toBeLessThan(handler.indexOf('requestStartNativeRemoteControl'));
  });
});
