/**
 * Bug-sweep H1: the session token lives only in the HttpOnly cookie.
 * - The backend must never echo it in JSON response bodies.
 * - The frontend must never read/write it in web storage (purge-on-401
 *   removeItem calls and key-list literals are the only exceptions).
 */
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..', '..');

const walk = (dir: string, ext: RegExp, out: string[] = []): string[] => {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name === '__tests__') continue;
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, ext, out);
    else if (ext.test(name)) out.push(full);
  }
  return out;
};

describe('no session token outside the HttpOnly cookie', () => {
  it('backend never echoes the session token in response bodies', () => {
    const dirs = [
      path.join(ROOT, 'backend', 'routes', 'auth'),
      path.join(ROOT, 'backend', 'routes', 'clientRegistration.js'),
    ];
    const files = dirs.flatMap((d) =>
      fs.statSync(d).isDirectory() ? walk(d, /\.js$/) : [d]
    );
    const BODY = /\b(sessionToken\s*:\s*session|token\s*:\s*session\.sessionToken)/;
    const offenders = files.flatMap((file) =>
      fs.readFileSync(file, 'utf8').split('\n')
        .map((line, i) => (BODY.test(line) ? `${path.relative(ROOT, file)}:${i + 1}` : ''))
        .filter(Boolean)
    );
    expect(offenders).toEqual([]);
  });

  it('frontend never reads/writes the session token in web storage', () => {
    const files = walk(path.join(ROOT, 'src'), /\.(ts|tsx)$/);
    const ACCESS = /\b(getItem|setItem)\(\s*['"]sessionToken['"]/;
    const offenders = files.flatMap((file) =>
      fs.readFileSync(file, 'utf8').split('\n')
        .map((line, i) => (ACCESS.test(line) ? `${path.relative(ROOT, file)}:${i + 1}` : ''))
        .filter(Boolean)
    );
    expect(offenders).toEqual([]);
  });
});
