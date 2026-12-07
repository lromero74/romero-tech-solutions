import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/healthChecksService', () => ({
  healthChecksService: { ignoreCert: jest.fn(), listCertIgnores: jest.fn(), unignoreCert: jest.fn() },
}));

import CertificateExpiryView from '../../../components/admin/agent-details/CertificateExpiryView';
import { healthChecksService } from '../../../services/healthChecksService';

const svc = healthChecksService as jest.Mocked<typeof healthChecksService>;
const apple = { subject: 'CN=Apple WWDR', serial_number: 'a1', source: 'System.keychain', days_until_expiry: -1000 };
const mine = { subject: 'CN=<b>mine</b>', serial_number: 'b2', source: '/etc/x.pem', days_until_expiry: -5 };
const staff = { subject: 'CN=staffed', serial_number: 'c3', source: '/etc/y.pem', days_until_expiry: -9 };
const payload = {
  total: 3, certs: [apple, mine, staff],
  ignored_certs: [{ ...apple, ignored_reason: 'builtin_apple_system' }, { ...staff, ignored_reason: 'device_list' }],
};
const ctx = (canManage: boolean, onChanged = jest.fn()) => ({ agentId: 'ag-1', canManage, onChanged });

beforeEach(() => jest.clearAllMocks());

it('marks ignored certs and shows buttons only for staff with permission', () => {
  render(<CertificateExpiryView payload={payload} cert={ctx(true)} />);
  expect(screen.getByText('Ignored (Apple system certificate)')).toBeInTheDocument();
  expect(screen.getByText('Ignored (by staff)')).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Ignore this certificate' })).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: 'Un-ignore' })).toHaveLength(1); // built-in has no un-ignore
});

it('shows no action buttons without manage.alert_rules.enable', () => {
  render(<CertificateExpiryView payload={payload} cert={ctx(false)} />);
  expect(screen.getByText('Ignored (Apple system certificate)')).toBeInTheDocument();
  expect(screen.queryByRole('button')).toBeNull();
});

it('renders cert fields as plain text and confirms before ignoring', async () => {
  const onChanged = jest.fn();
  svc.ignoreCert.mockResolvedValue({ success: true } as never);
  const { container } = render(<CertificateExpiryView payload={payload} cert={ctx(true, onChanged)} />);
  expect(container.querySelector('b')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Ignore this certificate' }));
  expect(svc.ignoreCert).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'internal CA' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ignore certificate' }));
  await waitFor(() => expect(svc.ignoreCert).toHaveBeenCalledWith('ag-1', { serial_number: 'b2', subject: 'CN=<b>mine</b>', reason: 'internal CA' }));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
});

it('un-ignore looks up the entry id then deletes it', async () => {
  svc.listCertIgnores.mockResolvedValue({ success: true, data: [{ id: 'row-9', serial_number: 'c3', subject: 'CN=staffed', reason: null, created_by: null, created_at: '' }] });
  svc.unignoreCert.mockResolvedValue({ success: true } as never);
  render(<CertificateExpiryView payload={payload} cert={ctx(true)} />);
  fireEvent.click(screen.getByRole('button', { name: 'Un-ignore' }));
  await waitFor(() => expect(svc.unignoreCert).toHaveBeenCalledWith('ag-1', 'row-9'));
});
