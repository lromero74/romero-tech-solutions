/**
 * changelog.ts - Version history shown in the app (click the version label in the staff header).
 *
 * FOR THE APP'S STAFF OWNER, NOT ENGINEERS. Add entries newest-first.
 *
 *  - Say what changed in the owner's terms: what they can now see or do, what stopped
 *    going wrong, what is now safer. One plain-language line per item, leading emoji.
 *  - Never describe HOW it was built. Avoid code and database terms (refactor, migration,
 *    endpoint, schema, middleware, module, backend, payload, cascade).
 *  - No secrets, credentials, internal hostnames or addresses, ever. This file ships in
 *    the public app bundle.
 *  - Invisible security or speed work becomes a line like
 *    "Security and reliability improvements"; never the mechanism.
 *  - Only claim what the release really did. Pure tests/docs/deploy tweaks get no entry.
 *  - RELEASE RULE: every tagged version MUST have a non-empty entry here, and the top
 *    entry must equal APP_VERSION (guarded by src/__tests__/changelog.test.ts).
 */

/** A plain string (staff list, English) or an inline English/Spanish pair (client list). */
export type ChangelogItem = string | { en: string; es: string };

export interface ChangelogEntry {
  version: string;
  /** YYYY-MM-DD */
  date: string;
  added: ChangelogItem[];
  improved: ChangelogItem[];
  fixed: ChangelogItem[];
}

export const changelog: ChangelogEntry[] = [
  {
    version: '1.134.1',
    date: '2026-12-23',
    added: [],
    improved: ['🔒 Security and reliability improvements'],
    fixed: [],
  },
  {
    version: '1.134.0',
    date: '2026-12-22',
    added: [
      '🔧 Devices whose update service stops responding now say so directly — a red “reboot needed” prompt instead of a generic unknown status.',
    ],
    fixed: [
      '🏢 Location rules are now enforced in the database itself: even a move made outside the app can no longer link a device to another customer’s address.',
    ],
    improved: [],
  },
  {
    version: '1.133.0',
    date: '2026-12-21',
    added: [
      '📦 Package updates now show their progress right inside the device page while they run, so the page stays usable instead of being blocked by a popup.',
      '📦 Each outdated package now shows its download size, and hovering the info icon tells you what the update fixes.',
    ],
    improved: [
      '🏢 Customers and locations are now matched by account instead of by name, so two customers can share an address without their details mixing.',
    ],
    fixed: [
      '🏢 Fixed devices moved to a different customer keeping the old location on screen.',
      '🔒 Moving a device, registering one, or converting a trial can no longer attach a location that belongs to a different customer.',
    ],
  },
  {
    version: '1.132.0',
    date: '2026-12-15',
    added: [
      '🛰️ Devices whose patch scan has not finished now show "Patch status unknown" on the dashboard and device page, instead of looking up to date.',
    ],
    improved: [
      '🔒 Security and reliability improvements to sign-in, file uploads, and device trust.',
    ],
    fixed: [
      '🛰️ Fixed devices briefly showing as up to date with no restart needed right after their monitoring agent restarts.',
      '🔒 Test accounts can no longer sign in on the live site.',
    ],
  },
  {
    version: '1.131.4',
    date: '2026-12-15',
    added: [],
    improved: [
      '🔒 Security and reliability improvements to sign-in sessions.',
    ],
    fixed: [
      '🔒 Signing out a session on the server now signs that device out of the app right away, instead of leaving it looking signed in.',
    ],
  },
  {
    version: '1.131.3',
    date: '2026-12-13',
    added: [],
    improved: [
      '🔒 Referral rewards are safer: a reward that was claimed but never reached an invoice (for example after a server crash) is now released or attached automatically, and the Referrals admin list repairs such rewards when opened.',
    ],
    fixed: [
      '🔒 A staff-overridden first invoice must now be above $1.00 to earn the referrer a reward (a one-cent override no longer counts).',
      '🔒 Referral codes owned by a deactivated or deleted account are treated as unknown, and a referral whose referrer is deactivated or newer than the referred person goes to staff review instead of being rewarded.',
    ],
  },
  {
    version: '1.131.2',
    date: '2026-12-13',
    added: [],
    improved: [],
    fixed: [
      '📱 On a phone, a stopped service with a long explanation and a Restart button no longer squeezes its name into a one-letter column. The name wraps normally and the buttons sit on their own line under it.',
    ],
  },
  {
    version: '1.131.1',
    date: '2026-12-13',
    added: [],
    improved: [],
    fixed: [
      '🛠️ Automation policies can run again. Running a policy now, or on its schedule, quietly failed to start, and so did some security actions. Both now start correctly. A scheduled run is credited to the person who created the policy, and a policy with no creator says so instead of failing silently.',
      '🛡️ Scheduled automation now skips computers you have deleted or deactivated, even when the policy is assigned to a whole company.',
    ],
  },
  {
    version: '1.131.0',
    date: '2026-12-13',
    added: [],
    improved: [
      '🛟 Automatic restart now stops itself from repeating forever. Some services shut themselves down when idle even though they are set to start automatically. If a service has been restarted twice in 24 hours and goes down again, RTS pauses automatic restart for that service and raises one alert asking you to check why it keeps stopping.',
    ],
    fixed: [],
  },
  {
    version: '1.130.0',
    date: '2026-12-13',
    added: [],
    improved: [
      '🛟 Automatic restart now also covers a service that is set to start by itself but has stopped, not only services that crashed. Services that only run on demand (such as Windows Update and the transfer service) are left alone. The switch is still off for every computer until you turn it on, and the alert wording now just says "service".',
    ],
    fixed: [],
  },
  {
    version: '1.129.0',
    date: '2026-12-13',
    added: [
      '🛟 Critical services can now restart themselves. When a service marked critical stays stopped for 5 minutes on a computer where you have turned this on, RTS restarts it once and tells you. It never tries more than once an hour per service, stops after two failed tries and raises an alert, and stays out of the way during maintenance windows.',
      '🎚️ A new "Automatically restart critical services" switch on each device page turns this on or off. It is off for every computer until you turn it on, it needs the dashboard restart switch to be on first, and every automatic restart is recorded.',
    ],
    improved: [],
    fixed: [],
  },
  {
    version: '1.128.0',
    date: '2026-12-13',
    added: [
      '🔧 You can now restart a stopped or failed service on a computer straight from the device page, with one confirmation. It is switched off for every computer until you turn it on for that one, and it only works for services the agent already watches. It reports success only once the service is really running again.',
      '🎚️ A new "Allow restarting services from the dashboard" switch on each device page turns this on or off. Every use is recorded.',
    ],
    improved: [],
    fixed: [],
  },
  {
    version: '1.127.0',
    date: '2026-12-13',
    added: [
      '🗓️ You can now schedule a host maintenance run (or a preview) for a later time from the device page. Alerts are muted for the planned window, a run that cannot start within 30 minutes of its time is marked missed and is never retried, and you can cancel it any time before it starts.',
      '🚨 A maintenance run that fails, times out, never reports back, or is missed now raises an alert, and that alert is not muted by the run\'s own quiet window.',
    ],
    improved: [],
    fixed: [],
  },
  {
    version: '1.126.0',
    date: '2026-12-13',
    added: [
      '🔔 A computer that goes silent now raises an alert: after 30 minutes for servers and desktops, after 24 hours for laptops (they sleep), turning serious after 4 hours or 3 days. It clears by itself when the computer reports in again, and stays quiet during a host maintenance window.',
      '🎚️ A new "Device went offline" switch on the Alert Configurations page turns these alerts on or off.',
    ],
    improved: [],
    fixed: [],
  },
  {
    version: '1.125.0',
    date: '2026-12-13',
    added: [],
    improved: [
      '⚡ Actions you start from the dashboard, such as a reboot or a patch run, now reach the computer within about a second instead of up to half a minute (computers on the newest agent version).',
    ],
    fixed: [],
  },
  {
    version: '1.124.2',
    date: '2026-12-13',
    added: [],
    improved: [
      '📝 The agent release notes on the downloads page now stay current after every website update.',
      '🛡️ The host maintenance and monitoring scripts are now kept with the project, so a rebuilt machine can get them back.',
    ],
    fixed: [],
  },
  {
    version: '1.124.1',
    date: '2026-12-12',
    added: [],
    improved: [
      '📝 The project notes now describe the host\'s new disaster-recovery backup.',
    ],
    fixed: [],
  },
  {
    version: '1.124.0',
    date: '2026-12-12',
    added: [
      '🛠️ Host maintenance window: a machine can declare its own safe update procedure, and staff can preview or run it from the device page, with an optional second-person approval and the result shown when the machine comes back. Machines that do not declare one are unchanged.',
      '⚙️ The alert rule switches and the incident settings now live on the Alert Configurations page, and Alert History points you there.',
    ],
    improved: [
      '🌡️ The "Highest temperature" chart now shows its candles over week-long ranges, and a single reading no longer stretches the time axis across years.',
      '🔄 The Agents page notices a newly published agent version on its own, without a reload.',
      '🔧 The host update script now explains which Python packages it skips because the system owns them, and no longer stops on machines with very long package lists.',
    ],
    fixed: [
      '🔒 Commands sent to devices now require permission, and customers can only use the few actions their own dashboard shows.',
      '🔒 A command marked as needing approval no longer runs until someone else approves it.',
      '🔒 Automation scripts, policies and software deployments are now permission-controlled and hidden from customer accounts. Managers can view and run policies but not create or edit them; technicians can view only.',
      '🔒 Only people with permission can change the list of areas we serve.',
      '🧹 Removed a build warning in the admin screens.',
    ],
  },
  {
    version: '1.123.0',
    date: '2026-12-07',
    added: [
      '🛡️ Each device now has a "Package update rules" card where you can block updates through a chosen tool (for example the system updater on a machine that runs containers), with a note staff will see. Blocked updates are refused with that note.',
      '📦 The dashboard now notes when a machine appears to be running containers, and suggests (but never applies) a block.',
    ],
    improved: [
      '🔧 The host update script can now also update the root-installed Node and Python packages the dashboard flags as outdated, while skipping anything the system package manager owns.',
    ],
    fixed: [
      '🐛 Security and reliability improvements, including the audit trail for security actions and patch approvals.',
    ],
  },
  {
    version: '1.122.1',
    date: '2026-12-07',
    added: [],
    improved: [],
    fixed: [
      '🐛 Deleting a device now also removes it from the remote-control list, instead of leaving a stale entry behind.',
    ],
  },
  {
    version: '1.122.0',
    date: '2026-12-07',
    added: [
      '🖥️ Remote Control now opens a Remote Desktop file for Linux machines that are set up for it, so you can connect without anyone at the machine approving a prompt.',
    ],
    improved: [
      '⚠️ Linux machines that are not set up for it now warn you that someone at the machine must approve the session.',
    ],
    fixed: [],
  },
  {
    version: '1.121.6',
    date: '2026-12-07',
    added: [],
    improved: [],
    fixed: [
      '🐛 Live progress for installs, updates and reboots on a device reaches the dashboard again instead of staying silent.',
    ],
  },
  {
    version: '1.121.5',
    date: '2026-12-07',
    added: [],
    improved: [
      '🏷️ The Client Management list now has a "Customer" column: individuals show the person\'s own name with a person icon, businesses show the company name with a building icon.',
      '🔎 The Customer filter lists those same names, and clicking a customer opens the right business every time.',
    ],
    fixed: [
      '🐛 Individuals no longer show up as "Individual: email address" in the Client Management list.',
    ],
  },
  {
    version: '1.121.4',
    date: '2026-12-06',
    added: ['🏷️ See the app version in the header, and click it to read what changed in each release.'],
    improved: [],
    fixed: [],
  },
  {
    version: '1.121.3',
    date: '2026-12-06',
    added: [],
    improved: [
      '📱 Device details and the device list now fit phone screens in portrait and landscape, with long text wrapping instead of running off the page.',
      '➡️ The tabs on a device now scroll sideways with a hint, so you can tell there are more tabs.',
      '👤 Individual customers now show their own name in the device list.',
      '🏷️ The device list column once called Business is now called Customer.',
    ],
    fixed: [],
  },
  {
    version: '1.121.2',
    date: '2026-12-06',
    added: [],
    improved: [],
    fixed: [
      '🌙 Alert icons that showed severity are now easy to read in dark mode.',
      '🔢 The summary tiles on Alert History now show the real counts (total, active, acknowledged, resolved, by severity).',
    ],
  },
  {
    version: '1.121.1',
    date: '2026-12-06',
    added: [],
    improved: ['🔕 A health-check problem that is still going on now stays as one open alert instead of repeating every few hours, and it closes itself when the problem clears or changes severity.'],
    fixed: [],
  },
  {
    version: '1.121.0',
    date: '2026-12-06',
    added: [
      '🔔 Escalated alerts now pop up as a notice on your dashboard.',
      '🚫 You can tell the app to ignore an expiring certificate on a device (and un-ignore it later); this is recorded in the audit log.',
    ],
    improved: ['🍎 Built-in Apple system certificates are ignored automatically so they stop raising false certificate alerts.'],
    fixed: [],
  },
  {
    version: '1.120.0',
    date: '2026-12-06',
    added: [
      '🗂️ Alert details now use one consistent card, with a switch between Card, Timeline and Table layouts.',
      '🛠️ Fix buttons on the device security panel, with a confirmation before anything runs.',
    ],
    improved: ['📱 Alerts no longer overflow on phones held upright.', '✉️ Alert emails and text messages are cleaner and safer.'],
    fixed: [
      '🛡️ The device security panel was never actually showing; it now appears.',
      '📨 Escalation emails, texts and live notices now send reliably, and retry a limited number of times if they fail.',
      '🔒 Security and reliability improvements.',
    ],
  },
  {
    version: '1.119.1',
    date: '2026-12-06',
    added: [],
    improved: [
      '🌐 More of the client portal and device health reasons now appear in Spanish as well as English.',
      '📄 The monthly client report card and email now follow each recipient\'s language.',
      '🔒 Security and reliability improvements.',
    ],
    fixed: ['🔔 Alert escalation now works correctly with how your alerts are actually stored, and does not send duplicates.'],
  },
  {
    version: '1.119.0',
    date: '2026-12-06',
    added: [
      '📈 Device charts can now be scrolled back through older history, loading more as you go.',
      '🪜 Escalation policies can have several steps, with an editor and a master on/off switch (off by default).',
    ],
    improved: ['⏱️ The chart window buttons now match the width you are looking at.'],
    fixed: ['🛠️ The escalation policy screen no longer shows an empty list or wrong fields, and access to it follows permissions.'],
  },
  {
    version: '1.118.1',
    date: '2026-12-06',
    added: ['📊 Smarter alerts that compare a device against its own normal pattern over the last month, and warn when disk or memory is on track to run out. There is an on/off switch.'],
    improved: ['⬆️ A warning that turns into a bigger problem now escalates within the same alert.'],
    fixed: [
      '🛠️ Escalation policy steps no longer crash.',
      '🔐 A client asking for a new sign-in code now gets it at the same place as the first code.',
    ],
  },
  {
    version: '1.118.0',
    date: '2026-12-06',
    added: [
      '🧾 Fleet health report with CSV download.',
      '💻 A My devices page for clients.',
      '📬 An optional monthly health report for each client business.',
      '💾 New alerts for backup problems and expiring certificates, each with its own on/off switch.',
      '🧰 Maintenance windows that quiet alerts while you work.',
      '🗃️ Internal alert incidents (off by default).',
    ],
    improved: ['↔️ The sidebar is now left-aligned.'],
    fixed: [],
  },
  {
    version: '1.117.3',
    date: '2026-12-06',
    added: [],
    improved: ['🔒 Security improvements to client sign-in codes, and login forms no longer keep passwords or sign-in tokens in the browser.'],
    fixed: [],
  },
  {
    version: '1.117.2',
    date: '2026-12-06',
    added: [],
    improved: ['🔒 Security improvements to client phone verification and sign-in method changes, so they only work for the signed-in client and only for their own account.'],
    fixed: [],
  },
  {
    version: '1.117.1',
    date: '2026-12-06',
    added: [],
    improved: ['🔒 Trusted devices are now revoked when a password changes or resets, or when two-step sign-in is turned on or off.'],
    fixed: ['🔁 "Remember this device" now really remembers, and no longer breaks after a browser update.'],
  },
  {
    version: '1.117.0',
    date: '2026-12-06',
    added: [
      '🎁 Referral program (shipped switched off): personal codes, signup tracking, and a reward after the first paid invoice, with a 14-day hold, up to 3 rewards, and no price increases.',
      '🧑‍💼 Admin review and settings for referrals, and a Referrals tab for clients.',
    ],
    improved: [],
    fixed: [],
  },
  {
    version: '1.116.6',
    date: '2026-12-06',
    added: [],
    improved: ['🔒 Security and reliability improvements.'],
    fixed: [],
  },
  {
    version: '1.116.5',
    date: '2026-12-06',
    added: [],
    improved: ['🔔 Alerts now name what tripped (CPU, Memory or Disk) in the title and with a badge on Alert History.'],
    fixed: ['🔢 The version number is now kept in step so the app can tell when an update is available.'],
  },
];

/** Entry for an exact version (with or without a leading "v"), or undefined. */
export function getChangelogForVersion(version: string): ChangelogEntry | undefined {
  const v = version.replace(/^v/, '');
  return changelog.find((entry) => entry.version === v);
}
