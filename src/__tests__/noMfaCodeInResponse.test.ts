/**
 * Bug-sweep pass 2, Medium: live MFA codes must never be returned in HTTP
 * response bodies, not even for test accounts. Anyone presenting the account
 * password would receive the second factor in-band, reducing MFA to a single
 * factor. Test codes belong in server logs (non-production only), never in
 * the response message.
 */
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..', '..');

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, out);
    else if (/\.js$/.test(name) && !/\.test\.js$/.test(name)) out.push(full);
  }
  return out;
};

describe('no live MFA codes in response bodies', () => {
  it('backend never interpolates an MFA code into a response message', () => {
    const files = walk(path.join(ROOT, 'backend', 'routes'));
    const CODE_IN_MESSAGE = /MFA code: \$\{mfaCode\}/;
    const offenders = files.flatMap((file) =>
      fs.readFileSync(file, 'utf8').split('\n')
        .map((line, i) => (CODE_IN_MESSAGE.test(line) ? `${path.relative(ROOT, file)}:${i + 1}` : ''))
        .filter(Boolean)
    );
    expect(offenders).toEqual([]);
  });
});
