/**
 * The SPA is served from the apex domain; the API lives on api.<domain>.
 * A bare relative fetch('/api/...') therefore receives the SPA index.html.
 * All API calls must go through apiService (which owns base URL, CSRF, auth).
 */
import * as fs from 'fs';
import * as path from 'path';

const SRC = path.resolve(__dirname, '..');
const BARE = /\bfetch\s*\(\s*(?:`|'|")\s*\/\s*api\b/;

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of fs.readdirSync(dir)) {
    if (name === '__tests__' || name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
};

describe('no bare relative /api fetches', () => {
  it('every API call goes through apiService', () => {
    const offenders = walk(SRC).flatMap((file) =>
      fs.readFileSync(file, 'utf8').split('\n')
        .map((line, i) => (BARE.test(line) ? `${path.relative(SRC, file)}:${i + 1}: ${line.trim()}` : ''))
        .filter(Boolean)
    );
    expect(offenders).toEqual([]);
  });
});
