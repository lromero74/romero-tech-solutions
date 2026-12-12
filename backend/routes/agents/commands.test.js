import { test } from 'node:test';
import assert from 'node:assert/strict';
import commandsRouter from './commands.js';

// Guards the agents.js → agents/commands.js split: the sub-router must load
// (all relative imports resolve) and expose exactly the 7 command endpoints.
test('commands router exposes all command endpoints', () => {
  const routes = commandsRouter.stack
    .filter(layer => layer.route)
    .map(layer => ({
      path: layer.route.path,
      methods: Object.keys(layer.route.methods).filter(m => m !== '_all')
    }));

  assert.equal(routes.length, 9);

  const paths = routes.map(r => `${r.methods[0].toUpperCase()} ${r.path}`).sort();
  assert.deepEqual(paths, [
    'GET /:agent_id/commands',
    'GET /:agent_id/commands/list',
    'POST /:agent_id/commands',
    'POST /:agent_id/commands/:command_id/approve',
    'POST /:agent_id/commands/:command_id/progress',
    'POST /:agent_id/commands/:command_id/reboot-cancelled',
    'POST /:agent_id/commands/:command_id/reject',
    'POST /:agent_id/commands/:command_id/result',
    'POST /:agent_id/commands/:command_id/started'
  ]);
});

// Regression: the agents.js split (v1.109.21) dropped the import of these payload helpers, so
// /progress, /started and /reboot-cancelled hit a ReferenceError that their catch blocks
// swallowed (live command updates never reached dashboards). Every helper the router calls
// must be imported from the shared module.
test('commands router imports every WS payload helper it calls', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./commands.js', import.meta.url), 'utf8');
  const helpers = await import('../../utils/agentCommandPayloads.cjs');
  for (const name of [
    'normalizeProgressPayload',
    'buildProgressWsMessage',
    'buildStartedWsMessage',
    'buildRebootCancelledWsMessage',
  ]) {
    assert.match(src, new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from '\\.\\./\\.\\./utils/agentCommandPayloads\\.cjs'`), `${name} must be imported`);
    assert.equal(typeof (helpers[name] || helpers.default?.[name]), 'function', `${name} must be exported by the helper module`);
  }
});
