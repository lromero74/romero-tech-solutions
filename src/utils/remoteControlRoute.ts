import type { AgentDevice } from '../services/agentService';

export type RemoteControlRoute = 'rdp' | 'native-wayland-prompt' | 'native' | 'meshcentral';

/**
 * Which Remote Control path a device takes. Single routing decision for the
 * dashboard icon:
 *  - rdp: Linux/Wayland and server-derived rdpReady -> .rdp file download
 *  - native-wayland-prompt: Wayland, not RDP-ready -> native flow (someone at
 *    the machine must approve a prompt)
 *  - native: macOS
 *  - meshcentral: everything else (Windows, Linux X11, ...)
 */
export const getRemoteControlRoute = (
  agent: Pick<AgentDevice, 'os_type' | 'display_server' | 'rdpReady'>
): RemoteControlRoute => {
  const wayland = agent.os_type === 'linux' && agent.display_server === 'wayland';
  if (wayland && agent.rdpReady === true) return 'rdp';
  if (wayland) return 'native-wayland-prompt';
  if (agent.os_type === 'darwin') return 'native';
  return 'meshcentral';
};
