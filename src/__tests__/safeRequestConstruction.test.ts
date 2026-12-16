/**
 * Bug-sweep pass 2, Low: no unconditional null CSRF headers, no PII in URLs.
 */
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('safe request construction', () => {
  it('never sends a literal null x-csrf-token header', () => {
    const offenders: string[] = [];
    const files = [
      'src/components/client/ServiceRequests.tsx',
      'src/components/admin/AdminServiceRequests.tsx',
      'src/components/client/ServiceScheduler.tsx',
      'src/components/admin/AdminClientFileBrowser.tsx',
      'src/components/admin/AdminServiceRequests_Modals/ServiceRequestFilesSection.tsx',
    ];
    for (const f of files) {
      read(f).split('\n').forEach((line, i) => {
        if (/'x-csrf-token': csrfToken/.test(line) && !line.includes('csrfToken ?')) {
          offenders.push(`${f}:${i + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('client file delete sends identity in the body, not the query string', () => {
    const src = read('src/components/client/ServiceRequests.tsx');
    expect(src).not.toMatch(/files\/\$\{fileId\}\?updatedBy/);
  });

  it('file delete route derives identity server-side, not from query params', () => {
    const src = read('backend/routes/client/serviceRequests.js');
    expect(src).not.toMatch(/req\.query\.updatedBy/);
  });
});
