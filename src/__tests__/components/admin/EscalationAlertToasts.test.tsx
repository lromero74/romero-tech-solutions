import { render, screen, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';

let mockPerms: Record<string, boolean> = {};
jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: (k: string) => !!mockPerms[k] }),
}));

import EscalationAlertToasts, { parseEscalationPayload } from '../../../components/admin/EscalationAlertToasts';

const fire = (detail: unknown) => act(() => { window.dispatchEvent(new CustomEvent('alert:escalated', { detail })); });
const PAYLOAD = {
  alert: { id: 7, alert_name: 'High CPU', agent_name: 'PC-01', severity: 'critical', business_name: 'Acme' },
  escalation: { step_number: 2, minutes_unacknowledged: 30 },
  headline: 'h', summary: 'CPU at 99% for 30 min',
};

describe('EscalationAlertToasts', () => {
  beforeEach(() => { mockPerms = { 'view.agents.enable': true }; });

  it('shows severity, title, summary, device/business and navigates + dismisses', () => {
    const nav = jest.fn();
    render(<EscalationAlertToasts onViewAlerts={nav} />);
    expect(screen.queryByRole('alert')).toBeNull();
    fire(PAYLOAD);
    expect(screen.getByRole('alert')).toHaveTextContent(/critical escalation \(step 2\)/i);
    expect(screen.getByText('High CPU')).toBeInTheDocument();
    expect(screen.getByText('CPU at 99% for 30 min')).toBeInTheDocument();
    expect(screen.getByText('PC-01 / Acme')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /view alert history/i }));
    expect(nav).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('dismiss button removes it; missing fields and junk payloads do not crash', () => {
    render(<EscalationAlertToasts onViewAlerts={jest.fn()} />);
    fire({});
    fire(null);
    fire('junk');
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    screen.getAllByRole('button', { name: 'Dismiss' }).forEach(b => fireEvent.click(b));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('renders script-like payload text as plain text, never as markup', () => {
    render(<EscalationAlertToasts onViewAlerts={jest.fn()} />);
    const evil = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';
    fire({ alert: { id: 1, alert_name: evil, agent_name: evil, severity: 'critical' }, summary: evil });
    const box = screen.getByTestId('escalation-toasts');
    expect(box.querySelector('img')).toBeNull();
    expect(box.querySelector('script')).toBeNull();
    expect(box.textContent).toContain(evil);
    expect((window as any).__pwned).toBeUndefined();
  });

  it('hides the Alert History button without view.agents.enable', () => {
    mockPerms = {};
    render(<EscalationAlertToasts onViewAlerts={jest.fn()} />);
    fire(PAYLOAD);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /view alert history/i })).toBeNull();
  });

  it('parseEscalationPayload tolerates missing fields', () => {
    expect(parseEscalationPayload(undefined, 1)).toMatchObject({ title: 'Escalated alert', severity: 'alert', summary: '' });
  });
});
