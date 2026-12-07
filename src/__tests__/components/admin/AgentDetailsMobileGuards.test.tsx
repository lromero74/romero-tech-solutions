/**
 * 375px / 320px portrait guards for the agent details page.
 * Class-level guards (jsdom has no layout): a regression that drops a wrap /
 * min-w-0 / overflow-x-auto / break-words guard fails here.
 */
import fs from 'fs';
import path from 'path';
import { render, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { CommandDetailsDialog } from '../../../components/admin/agent-details/CommandDetailsDialog';
import CertificateExpiryView from '../../../components/admin/agent-details/CertificateExpiryView';

const root = path.resolve(__dirname, '../../../components/admin');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const detailsDir = path.join(root, 'agent-details');
const allSources = [
  'AgentDetails.tsx',
  ...fs.readdirSync(detailsDir).filter(f => f.endsWith('.tsx')).map(f => `agent-details/${f}`),
];

describe('AgentDetails mobile guards (source)', () => {
  const main = read('AgentDetails.tsx');

  it('root container cannot be widened by a child', () => {
    expect(main).toContain('<div className="space-y-6 min-w-0 max-w-full">');
  });

  it('page header row wraps and its button group wraps', () => {
    expect(main).toContain('flex flex-wrap items-center justify-between gap-3 min-w-0');
    expect(main).toContain('flex flex-wrap gap-2 sm:gap-3');
  });

  it('device title row wraps, name breaks, badge does not shrink', () => {
    expect(main).toContain('flex flex-wrap items-start justify-between gap-3 min-w-0');
    expect(main).toMatch(/text-xl sm:text-2xl font-bold break-words/);
    expect(main).toMatch(/inline-flex items-center flex-shrink-0 px-3 py-1 rounded-full/);
  });

  it('tab bar scrolls horizontally with non-shrinking items', () => {
    expect(main).toContain('flex overflow-x-auto [scrollbar-width:none]');
    const items = main.match(/flex-1 flex-shrink-0 whitespace-nowrap px-4 sm:px-6 py-3/g) || [];
    expect(items.length).toBe(7);
    expect(main).not.toMatch(/flex-1 px-6 py-3 text-sm/);
  });

  it('agent id and policy strings break', () => {
    expect(main).toMatch(/font-mono break-all/);
    expect(main).toContain('sm:col-span-2 min-w-0');
    expect(main).toContain('grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs mt-3');
  });

  it('modals are height-capped and scrollable', () => {
    expect(read('agent-details/ChangelogDialog.tsx')).toContain('max-h-[90vh] flex flex-col');
    expect(read('agent-details/UpdatePackageDialog.tsx')).toContain('max-h-[90vh] flex flex-col');
    expect(read('agent-details/RemediationButton.tsx')).toContain('max-h-[90vh] overflow-y-auto');
    expect(read('agent-details/CertificateExpiryView.tsx')).toContain('max-h-[90vh] overflow-y-auto');
    expect(main).toContain('max-h-[90vh] overflow-hidden flex flex-col');
  });

  it('wide tables scroll inside their own container', () => {
    expect(read('agent-details/TrendsTab.tsx')).toContain('<div className="overflow-x-auto max-w-full">');
    expect(read('agent-details/OSPatchStatus.tsx')).toContain('max-h-96 overflow-auto');
    expect(read('agent-details/PackageManagerStatus.tsx')).toContain('max-h-72 overflow-auto');
    expect(read('agent-details/SystemEventLogs.tsx')).toContain('className="overflow-auto" style={{ maxHeight: 420 }}');
  });

  it('metric grids and event-detail rows are responsive', () => {
    const ev = read('agent-details/SystemEventLogs.tsx');
    expect(ev).toContain('grid grid-cols-2 sm:grid-cols-4');
    expect(ev).not.toContain('"grid grid-cols-4 gap-4 mb-4"');
    expect(ev).toContain('grid grid-cols-1 sm:grid-cols-[8rem_1fr]');
  });

  it('hover tooltip cannot widen the page on mobile', () => {
    const svc = read('agent-details/ServiceMonitoring.tsx');
    expect(svc).toContain('left-0 right-0 top-full');
    expect(svc).toContain('sm:w-80');
    expect(svc).not.toMatch(/absolute left-0 top-6 w-80/);
  });

  it('health-check payload rows break long values', () => {
    expect(read('agent-details/HealthChecksTab.tsx')).toContain('min-w-0 break-words');
  });

  it('no fixed pixel width over 340 and no fixed ml-4 on the removed spots', () => {
    for (const f of allSources) {
      const src = read(f);
      for (const m of src.matchAll(/\b(?:min-w|w)-\[(\d+)px\]/g)) {
        expect(Number(m[1])).toBeLessThanOrEqual(340);
      }
    }
    expect(main).not.toMatch(/className="ml-4 px-3 py-1\.5/);
    expect(main).not.toMatch(/className="col-span-2"/);
  });
});

describe('AgentDashboard header mobile guard', () => {
  it('title/Refresh/Deploy Agent row wraps', () => {
    const src = read('AgentDashboard.tsx');
    expect(src).toContain('flex flex-wrap justify-between items-center gap-3 min-w-0');
    expect(src).toContain('flex flex-wrap gap-2 sm:gap-3');
    expect(src).toMatch(/min-h-\[40px\][^"]*bg-purple-600/);
  });
});

describe('AgentDetails mobile guards (rendered)', () => {
  it('CommandDetailsDialog wraps long text and caps height', () => {
    const longPkg = 'p'.repeat(200);
    const cmd: any = {
      command_id: 'c', agent_id: 'a', command_type: 'update_packages', status: 'failed',
      error_message: 'e'.repeat(300),
      result_payload: { results: [{ package: longPkg, outcome: 'failed' }] },
    };
    const { container, getByText } = render(<CommandDetailsDialog command={cmd} onClose={jest.fn()} />);
    expect(container.querySelector('.max-h-\\[90vh\\]')).toBeInTheDocument();
    expect(getByText(longPkg)).toHaveClass('break-all', 'min-w-0');
    expect(getByText('e'.repeat(300))).toHaveClass('break-words');
  });

  it('CertificateExpiryView ignore dialog is height-capped and wraps buttons', () => {
    const payload = { total: 1, certs: [{ subject: 'CN=' + 'x'.repeat(200), serial_number: 's'.repeat(80), source: '/a', days_until_expiry: 5 }], ignored_certs: [] };
    const { getByRole, container } = render(
      <CertificateExpiryView payload={payload} cert={{ agentId: 'a', canManage: true, onChanged: jest.fn() }} />
    );
    fireEvent.click(getByRole('button', { name: 'Ignore this certificate' }));
    const dlg = container.ownerDocument.querySelector('[role="dialog"]')!;
    expect(dlg.firstElementChild).toHaveClass('max-h-[90vh]', 'overflow-y-auto');
  });
});
