import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { CATALOG } from '../../../../backend/utils/alertPresentation.js';
import { FIXTURES, NOW } from '../../../test-utils/alertFixtures';

const mockLang = { current: 'en' as 'en' | 'es' };
jest.mock('../../../contexts/ClientLanguageContext', () => {
  const real = jest.requireActual('../../../../backend/utils/alertPresentation.js');
  return {
    useOptionalClientLanguage: () => ({
      language: mockLang.current,
      // mimic DB-backed t(): returns the translated template (raw {placeholders}); falls back to the passed English
      t: (key: string, a?: unknown, b?: string) => {
        const fb = typeof a === 'string' ? a : b ?? key;
        const e = real.CATALOG[key];
        return e ? e[mockLang.current] : fb;
      },
    }),
  };
});

import AlertDetailCard from '../../../components/shared/AlertDetailCard';
import AlertTimeline from '../../../components/shared/AlertTimeline';
import AlertTableRow, { AlertTableHeader } from '../../../components/shared/AlertTableRow';
import AlertListItem from '../../../components/shared/AlertListItem';
import AlertLayoutSwitcher from '../../../components/shared/AlertLayoutSwitcher';
import { ALERT_LAYOUTS } from '../../../hooks/useAlertLayout';

const now = NOW;

describe('AlertDetailCard (staff)', () => {
  it('renders headline, device, summary, fact grid, bar and status', () => {
    render(<AlertDetailCard alert={FIXTURES.statAnomaly} now={now} />);
    expect(screen.getByText('Unusual CPU usage')).toBeInTheDocument();
    expect(screen.getAllByText(/SRV-01/).length).toBeGreaterThan(0);
    expect(screen.getByText('CPU on SRV-01 is much higher than it usually is at this time.')).toBeInTheDocument();
    const facts = screen.getAllByTestId('alert-fact').map((f) => f.textContent);
    expect(facts.some((t) => t?.includes('Now') && t.includes('88%'))).toBe(true);
    expect(facts.some((t) => t?.includes('Usual level') && t.includes('22%'))).toBe(true);
    expect(facts.some((t) => t?.includes('Deviation'))).toBe(true); // staff keeps jargon-ish fact
    expect(screen.getByTestId('alert-bar')).toHaveAttribute('aria-valuenow', '93');
    expect(screen.getByTestId('alert-status')).toHaveTextContent('Open for 2 h 30 min');
  });

  it('expands and collapses technical details; indicator navigation fires', () => {
    const onNav = jest.fn();
    render(<AlertDetailCard alert={FIXTURES.confluence} now={now} onNavigateToIndicator={onNav} />);
    expect(screen.queryByTestId('alert-technical')).toBeNull();
    const toggle = screen.getByRole('button', { name: /technical details/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByTestId('alert-technical')).toBeInTheDocument();
    expect(screen.getByText('RSI')).toBeInTheDocument(); // jargon only inside technical details
    fireEvent.click(screen.getByTestId('alert-indicator'));
    expect(onNav).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'ag-1', resource: 'cpu', indicator: 'Stochastic' }), expect.anything());
    expect(screen.getByTestId('alert-technical')).toHaveTextContent('Notes: Looking into it');
    fireEvent.click(toggle);
    expect(screen.queryByTestId('alert-technical')).toBeNull();
  });

  it('keeps indicator jargon out of the headline area', () => {
    render(<AlertDetailCard alert={FIXTURES.confluence} now={now} />);
    expect(screen.queryByText(/RSI|Stochastic/)).toBeNull();
    expect(screen.getByText('High CPU usage')).toBeInTheDocument();
  });

  it('renders attacker-controlled text as inert text', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const { container } = render(<AlertDetailCard alert={{ ...FIXTURES.unknown, alert_title: evil, alert_description: evil, agent_name: evil }} now={now} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain(evil);
  });

  it('renders actions in a wrapping row and they fire', () => {
    const ack = jest.fn();
    render(<AlertDetailCard alert={FIXTURES.backup} now={now} actions={<button onClick={ack}>Acknowledge</button>} />);
    expect(screen.getByTestId('alert-actions').className).toMatch(/flex-wrap/);
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    expect(ack).toHaveBeenCalledTimes(1);
  });

  it.each(Object.keys(FIXTURES))('renders fixture shape %s without throwing', (name) => {
    const { container } = render(<AlertDetailCard alert={FIXTURES[name]} now={now} />);
    expect(container.querySelector('h3')?.textContent?.length).toBeGreaterThan(0);
  });

  it('structural mobile safety: wrapping chips row, min-w-0 + break-words, responsive grid, no fixed pixel widths', () => {
    const { container } = render(<AlertDetailCard alert={FIXTURES.certificate} now={now} actions={<button>x</button>} />);
    const card = screen.getByTestId('alert-card');
    expect(card.className).toMatch(/min-w-0/);
    expect(card.firstElementChild?.className).toMatch(/flex-wrap/);
    expect(container.querySelector('h3')?.className).toMatch(/break-words/);
    expect(screen.getByTestId('alert-facts').className).toMatch(/grid-cols-2/);
    expect(card.outerHTML).not.toMatch(/(?:^|[\s"])(?:w|min-w)-\[\d+px\]/);
    expect(card.outerHTML).not.toMatch(/overflow-x-hidden/);
    expect(screen.getByTestId('alert-actions').className).toMatch(/min-h-\[40px\]/);
  });
});

describe('AlertDetailCard icon colours (dark-mode contrast)', () => {
  // Header icon must carry an explicit light + dark text colour per severity tone; otherwise lucide's currentColor
  // inherits the default text colour (black on dark cards). Fact icons inherit a themed colour, but are asserted too.
  const SEVERITY_ICON: Array<[string, string, string]> = [
    ['critical', 'text-red-600', 'dark:text-red-400'],
    ['high', 'text-orange-600', 'dark:text-orange-400'],
    ['warning', 'text-yellow-600', 'dark:text-yellow-400'],
    ['info', 'text-blue-600', 'dark:text-blue-400'],
    ['unknown', 'text-gray-500', 'dark:text-gray-400'],
  ];
  it.each(SEVERITY_ICON)('header icon for severity %s has light and dark text colour classes', (severity, light, dark) => {
    render(<AlertDetailCard alert={{ ...FIXTURES.statAnomaly, severity }} now={now} />);
    const header = screen.getByTestId('alert-card').firstElementChild as HTMLElement;
    const icon = header.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(icon).toHaveClass(light);
    expect(icon).toHaveClass(dark);
  });

  it.each(Object.keys(FIXTURES))('every AlertIcon in the collapsed %s card has explicit light and dark text colour classes', (name) => {
    render(<AlertDetailCard alert={FIXTURES[name]} now={now} />);
    // The disclosure chevron sits inside the toggle button, which sets its own themed colour; only AlertIcons are checked.
    const icons = Array.from(screen.getByTestId('alert-card').querySelectorAll('svg')).filter((svg) => !svg.closest('button'));
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) {
      const cls = icon.getAttribute('class') || '';
      expect(cls).toMatch(/(?:^|\s)text-[a-z]+-\d{3}(?:\s|$)/);
      expect(cls).toMatch(/(?:^|\s)dark:text-[a-z]+-\d{3}(?:\s|$)/);
    }
  });
});

describe('AlertDetailCard (client variant)', () => {
  it('uses translation keys (es) and hides staff-only facts, technical details and the TEST chip', () => {
    mockLang.current = 'es';
    render(<AlertDetailCard variant="client" alert={{ ...FIXTURES.statAnomaly, alert_name: '[TEST] x' }} now={now} />);
    expect(screen.getByText('Uso inusual de CPU')).toBeInTheDocument();
    expect(screen.getByTestId('alert-status')).toHaveTextContent('Abierta desde hace 2 h 30 min');
    const text = screen.getByTestId('alert-card').textContent || '';
    expect(text).not.toMatch(/Deviation|Desviación|TEST ALERT|Technical details/i);
    expect(screen.queryByRole('button', { name: /technical/i })).toBeNull();
    expect(text).toContain('Nivel habitual');
    mockLang.current = 'en';
  });

  it('falls back to the English catalog text when a key is missing from the DB', () => {
    mockLang.current = 'en';
    render(<AlertDetailCard variant="client" alert={FIXTURES.backup} now={now} />);
    expect(screen.getByText('2 backup jobs on SRV-01 reported problems.')).toBeInTheDocument();
    expect(CATALOG['alerts.detail.sum.backupMany']).toBeDefined();
  });
});

describe('layouts render every fixture shape from the same describeAlert output', () => {
  const layouts = ALERT_LAYOUTS.map((l) => [l]);
  it.each(layouts)('%s layout: every shape renders, actions fire', (layout) => {
    for (const [name, alert] of Object.entries(FIXTURES)) {
      const act = jest.fn();
      const { unmount } = render(
        <AlertListItem layout={layout} alert={alert} now={now} actions={<button onClick={act}>Do it</button>} />
      );
      if (layout === 'table') fireEvent.click(screen.getByTestId('alert-table-row').querySelector('button')!);
      fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
      expect(act).toHaveBeenCalledTimes(1);
      expect(document.body.textContent).toBeTruthy();
      expect(name).toBeTruthy();
      unmount();
    }
  });

  it('indicator navigation is reachable in every layout', () => {
    for (const layout of ALERT_LAYOUTS) {
      const onNav = jest.fn();
      const { unmount } = render(<AlertListItem layout={layout} alert={FIXTURES.confluence} now={now} onNavigateToIndicator={onNav} />);
      if (layout === 'table') fireEvent.click(screen.getByTestId('alert-table-row').querySelector('button')!);
      fireEvent.click(screen.getByRole('button', { name: /technical details/i }));
      fireEvent.click(screen.getByTestId('alert-indicator'));
      expect(onNav).toHaveBeenCalledTimes(1);
      unmount();
    }
  });
});

describe('AlertTimeline', () => {
  it('builds events only from carried data and shows reason underneath', () => {
    render(<AlertTimeline now={now} alert={{ ...FIXTURES.confluence, acknowledged_at: '2026-12-06T10:00:00Z', acknowledged_by: 'Dana', resolved_at: '2026-12-06T11:00:00Z', resolved_by: 'Lee' }} />);
    const events = screen.getAllByTestId('timeline-event').map((e) => e.textContent || '');
    expect(events).toHaveLength(3 + 1); // detected, acknowledged, resolved, note
    expect(events[0]).toContain('First detected');
    expect(events[0]).toContain('CPU was 91.3%');
    expect(events[1]).toContain('by Dana');
    expect(events[2]).toContain('by Lee');
    expect(screen.getByText('CPU on FRONT-DESK-PC is running higher than it should.')).toBeInTheDocument();
    expect(screen.queryByText(/escalat/i)).toBeNull();
  });
});

describe('AlertTableRow', () => {
  it('shows severity, what, where, now, limit, age; click expands the full card', () => {
    render(<><AlertTableHeader /><AlertTableRow alert={FIXTURES.statAnomaly} now={now} /></>);
    const row = screen.getByTestId('alert-table-row');
    expect(row).toHaveTextContent('Unusual CPU usage');
    expect(row).toHaveTextContent('SRV-01');
    expect(row).toHaveTextContent('88%');
    expect(row).toHaveTextContent('95%');
    expect(row).toHaveTextContent('2 h 30 min');
    expect(within(row).queryByTestId('alert-card')).toBeNull();
    fireEvent.click(within(row).getAllByRole('button')[0]);
    expect(within(row).getByTestId('alert-card')).toBeInTheDocument();
  });
  it('reflows on narrow viewports: stacked grid with min-w-0/break-words, no fixed widths, header hidden', () => {
    render(<><AlertTableHeader /><AlertTableRow alert={FIXTURES.statAnomaly} now={now} /></>);
    const btn = screen.getByTestId('alert-table-row').querySelector('button')!;
    expect(btn.className).toMatch(/grid-cols-6/);
    expect(btn.className).toMatch(/sm:grid-cols-12/);
    expect(btn.className).toMatch(/min-w-0/);
    expect(btn.className).toMatch(/min-h-\[40px\]/);
    for (const cell of Array.from(btn.children)) expect(cell.className).toMatch(/min-w-0|col-span/);
    expect(screen.getByTestId('alert-table-header').className).toMatch(/hidden sm:grid/);
    expect(screen.getByTestId('alert-table-row').outerHTML).not.toMatch(/(?:^|[\s"])(?:w|min-w)-\[\d+px\]|overflow-x-/);
  });
});

describe('AlertLayoutSwitcher', () => {
  it('has labelled, titled icon buttons with pressed state and calls onChange', () => {
    const onChange = jest.fn();
    render(<AlertLayoutSwitcher value="timeline" onChange={onChange} />);
    expect(screen.getByRole('group', { name: 'Alert layout' })).toBeInTheDocument();
    for (const label of ['Card layout', 'Timeline layout', 'Table rows layout']) {
      const b = screen.getByRole('button', { name: label });
      expect(b).toHaveAttribute('title', label);
      expect(b.className).toMatch(/min-h-\[40px\]/);
    }
    expect(screen.getByRole('button', { name: 'Timeline layout' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Card layout' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Table rows layout' }));
    expect(onChange).toHaveBeenCalledWith('table');
  });
});
