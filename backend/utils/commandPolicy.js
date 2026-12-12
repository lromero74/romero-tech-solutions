/**
 * Who may queue which command through POST /api/agents/:agent_id/commands.
 *
 * Remote-control and security commands are absent on purpose: they have their own routes with
 * their own permissions and audit trail.
 */
export const SEND_COMMANDS_PERMISSION = 'send.agent_commands.enable';

/** Staff (with SEND_COMMANDS_PERMISSION) may queue these. */
export const STAFF_COMMANDS = Object.freeze([
  'ping', 'get_system_info', 'run_script', 'restart_agent', 'install_update', 'update_packages',
  'reboot_host', 'cancel_reboot', 'refresh_patches', 'upgrade_distro',
]);

const UPDATE_PARAM_KEYS = [
  'manager', 'scope', 'packages', 'dry_run', 'auto_confirm', 'timeout_seconds', 'stop_on_first_failure',
];
// The exact shapes the agent itself reports, mirroring its own allow-list.
const UPGRADE_COMMANDS = [
  /^do-release-upgrade$/,
  /^dnf system-upgrade download --releasever=\d+ && dnf system-upgrade reboot$/,
];
const LABEL = /^[A-Za-z0-9 ._()+~:-]{0,80}$/;

const pick = (source, keys) =>
  Object.fromEntries(keys.filter((k) => source[k] !== undefined).map((k) => [k, source[k]]));

/**
 * What a client user may queue on their own business's devices: exactly the buttons the client
 * dashboard shows, with parameters rebuilt here so nothing extra reaches the root agent.
 * Each returns the parameters to store, or null to refuse them.
 */
const CLIENT_PARAMS = {
  update_packages: (p) => pick(p, UPDATE_PARAM_KEYS),
  refresh_patches: () => ({}),
  // No message: it ends up in notification shells on the host. The agent supplies its own.
  reboot_host: (p) => {
    const delay = Number.isInteger(p.delay_seconds) ? p.delay_seconds : 60;
    return { delay_seconds: Math.min(3600, Math.max(60, delay)) };
  },
  // Never skip_user_prompt: the person at the machine must still approve.
  upgrade_distro: (p) => {
    const command = p.upgrade_command;
    if (typeof command !== 'string' || !UPGRADE_COMMANDS.some((re) => re.test(command))) return null;
    const labels = pick(p, ['current_release', 'available_release', 'distro']);
    if (Object.values(labels).some((v) => typeof v !== 'string' || !LABEL.test(v))) return null;
    return { upgrade_command: command, ...labels };
  },
};

/**
 * @returns {{ok: true, params: any} | {ok: false, status: number, code: string, message: string}}
 */
export function checkCommand({ commandType, params, isEmployee }) {
  const refuse = (status, code, message) => ({ ok: false, status, code, message });
  if (!STAFF_COMMANDS.includes(commandType)) {
    return refuse(400, 'INVALID_COMMAND_TYPE', 'Unknown command type');
  }
  if (isEmployee) return { ok: true, params };
  if (!Object.hasOwn(CLIENT_PARAMS, commandType)) {
    return refuse(403, 'PERMISSION_DENIED', 'This action is not available for client accounts');
  }
  const object = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  const safe = CLIENT_PARAMS[commandType](object);
  if (safe === null) return refuse(400, 'INVALID_COMMAND_PARAMS', 'Invalid command parameters');
  return { ok: true, params: safe };
}
