import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';

// Cognito/Amplify was removed: its app client no longer existed, all login is
// the backend's own session-cookie auth, and the client secret was being
// shipped in the public bundle. It must not creep back in.
const ROOT = join(__dirname, '..', '..');
const REMOVED = /aws-amplify|@aws-amplify\/|client-cognito-identity-provider|aws-jwt-verify/;

const grep = (args: string) =>
  execSync(`git grep --untracked -nE ${args} || true`, { cwd: ROOT, encoding: 'utf8' }).trim();

describe('no Cognito / Amplify integration', () => {
  it.each(['package.json', 'backend/package.json'])('%s declares no Cognito packages', (file) => {
    const pkg = JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
    const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(names.filter((name) => REMOVED.test(name))).toEqual([]);
  });

  it('no source file imports them', () => {
    expect(
      grep(`"(from|import|require)[ (]*['\\"](aws-amplify|@aws-amplify/|@aws-sdk/client-cognito|aws-jwt-verify)" -- src backend vite.config.ts ':!src/__tests__'`)
    ).toBe('');
  });

  it('no env template or setup script asks for Cognito values', () => {
    expect(
      grep(`"VITE_AWS_|AWS_USER_POOL|cognito-idp" -- .env.example .env.production.template backend/.env.example scripts README.md src ':!src/__tests__'`)
    ).toBe('');
  });

  it('the client config that embedded the secret is gone', () => {
    expect(existsSync(join(ROOT, 'src/config/aws-config.ts'))).toBe(false);
  });
});
