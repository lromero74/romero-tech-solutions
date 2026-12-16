/**
 * Bug-sweep pass 2, Medium: POST /api/agents/guest/rapid-service minted a
 * full user session and returned the raw token in the JSON body while no
 * client uses either (RapidServiceFunnel reads only requestNumber/ticketId).
 * Result: a live orphan session per submission plus a token-in-body residual
 * of the no-token-outside-cookie invariant.
 */
import * as fs from 'fs';
import * as path from 'path';

const FILE = path.resolve(__dirname, '..', '..', 'backend', 'routes', 'guestAgents.js');

describe('rapid-service creates no orphan session', () => {
  it('mints no session and returns no session token', () => {
    const src = fs.readFileSync(FILE, 'utf8');
    expect(src).not.toContain('createSession');
    expect(src).not.toContain('sessionToken');
  });
});
