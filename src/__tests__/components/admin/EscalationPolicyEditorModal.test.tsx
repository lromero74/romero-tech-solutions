import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import EscalationPolicyEditorModal, { EscalationPolicy, validatePolicy } from '../../../components/admin/EscalationPolicyEditorModal';
import { apiService } from '../../../services/apiService';

jest.mock('../../../services/apiService', () => ({ apiService: { get: jest.fn(), put: jest.fn(), post: jest.fn() } }));
const api = apiService as jest.Mocked<typeof apiService>;

const ROLES = [{ name: 'manager', display_name: 'Manager' }, { name: 'executive', display_name: 'Executive' }];
const step = (o: Partial<EscalationPolicy['escalation_steps'][0]> = {}) => ({
  order: 1, wait_minutes: 0, escalate_to_roles: ['manager'], notify_email: true, notify_sms: false, notify_websocket: false, ...o,
});
const policy = (steps = [step()]): EscalationPolicy => ({
  id: 4, policy_name: 'P', trigger_severity: ['critical'], trigger_after_minutes: 30, escalation_steps: steps, enabled: true,
});

beforeEach(() => {
  jest.clearAllMocks();
  api.get.mockResolvedValue({ data: ROLES });
  api.put.mockResolvedValue({ success: true });
  api.post.mockResolvedValue({ success: true });
});

const open = async (p: EscalationPolicy | null, onSave = jest.fn()) => {
  render(<EscalationPolicyEditorModal policy={p} onClose={jest.fn()} onSave={onSave} />);
  await screen.findByLabelText('Step 1 role Manager');
  return onSave;
};

test('lists derived steps as a normal list with roles from the roles endpoint', async () => {
  await open(policy([step(), step({ order: 2, wait_minutes: 30, escalate_to_roles: ['executive'], notify_sms: true })]));
  expect(api.get).toHaveBeenCalledWith('/admin/roles');
  expect(screen.getByLabelText('Step 1 role Manager')).toBeChecked();
  expect(screen.getByLabelText('Step 2 role Executive')).toBeChecked();
  expect(screen.getByLabelText('Step 2 wait minutes')).toHaveValue(30);
  expect(screen.queryByLabelText('Step 1 wait minutes')).toBeNull();
});

test('add, reorder and remove steps renumber them', async () => {
  await open(policy([step(), step({ order: 2, wait_minutes: 15, escalate_to_roles: ['executive'] })]));
  fireEvent.click(screen.getByRole('button', { name: 'Add Step' }));
  expect(screen.getByTestId('step-3')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Move step 2 up' }));
  expect(screen.getByLabelText('Step 1 role Executive')).toBeChecked();
  expect(screen.getByLabelText('Step 2 role Manager')).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Remove step 3' }));
  expect(screen.queryByTestId('step-3')).toBeNull();
  expect(screen.getByRole('button', { name: 'Move step 1 up' })).toBeDisabled();
});

test('add is capped at 10 steps', async () => {
  await open(policy());
  for (let i = 0; i < 12; i++) fireEvent.click(screen.getByRole('button', { name: 'Add Step' }));
  expect(screen.getByTestId('step-10')).toBeInTheDocument();
  expect(screen.queryByTestId('step-11')).toBeNull();
  expect(screen.getByRole('button', { name: 'Add Step' })).toBeDisabled();
});

test('inline validation: no role and no channel block the save', async () => {
  await open(policy());
  fireEvent.click(screen.getByLabelText('Step 1 role Manager'));
  fireEvent.click(screen.getByLabelText('Step 1 Email'));
  fireEvent.click(screen.getByRole('button', { name: /Save Policy/ }));
  const errs = await screen.findByTestId('step-errors-1');
  expect(within(errs).getByText('Select at least one role')).toBeInTheDocument();
  expect(within(errs).getByText('Enable at least one notification channel')).toBeInTheDocument();
  expect(api.put).not.toHaveBeenCalled();
});

test('wait input is coerced and clamped to 0..10080', async () => {
  await open(policy([step(), step({ order: 2, wait_minutes: 5 })]));
  const wait = screen.getByLabelText('Step 2 wait minutes');
  fireEvent.change(wait, { target: { value: '999999' } });
  expect(wait).toHaveValue(10080);
  fireEvent.change(wait, { target: { value: '-4' } });
  expect(wait).toHaveValue(0);
  fireEvent.change(wait, { target: { value: '12.9' } });
  expect(wait).toHaveValue(12);
});

test('valid save PUTs only whitelisted fields, step 1 wait forced to 0', async () => {
  const onSave = await open(policy([step({ wait_minutes: 9 })]));
  fireEvent.click(screen.getByRole('button', { name: /Save Policy/ }));
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
  const [url, body] = api.put.mock.calls[0] as [string, Record<string, unknown>];
  expect(url).toBe('/admin/alerts/escalation-policies/4');
  expect(Object.keys(body).sort()).toEqual(['description', 'enabled', 'escalation_steps', 'policy_name', 'trigger_after_minutes', 'trigger_severity']);
  expect((body.escalation_steps as Array<{ wait_minutes: number }>)[0].wait_minutes).toBe(0);
  await waitFor(() => expect(onSave).toHaveBeenCalled());
});

test('server error is shown and the modal stays open', async () => {
  const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  api.put.mockRejectedValue(new Error('Invalid escalation policy'));
  const onSave = await open(policy());
  fireEvent.click(screen.getByRole('button', { name: /Save Policy/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Invalid escalation policy');
  expect(onSave).not.toHaveBeenCalled();
  expect(spy).toHaveBeenCalled();
  spy.mockRestore();
});

test('validatePolicy flags roles not in the fetched list', () => {
  const v = validatePolicy({ ...policy([step({ escalate_to_roles: ['ghost'] })]) }, ['manager']);
  expect(v.steps[0].join()).toMatch(/no longer exists/);
});
