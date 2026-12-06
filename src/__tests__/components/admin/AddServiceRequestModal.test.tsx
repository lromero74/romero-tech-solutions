import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/adminService', () => ({
  adminService: { createServiceRequest: jest.fn() },
}));

import { adminService } from '../../../services/adminService';
import AddServiceRequestModal from '../../../components/admin/AdminServiceRequests_Modals/AddServiceRequestModal';

const create = adminService.createServiceRequest as jest.Mock;

const BUSINESSES = [
  { id: 'b1', businessName: 'Acme' },
  { id: 'b2', businessName: 'Globex' },
  { id: 'b3', businessName: 'Gone', softDelete: true },
  { id: 'b4', businessName: 'Individual: zed@home.test', isIndividual: true },
  { id: 'b5', businessName: 'Individual: nolocs@home.test', isIndividual: true },
];
const CLIENTS = [
  { id: 'c1', firstName: 'Ann', lastName: 'A', email: 'ann@acme.test', phone: '555-0101', businessId: 'b1', businessName: 'Acme' },
  { id: 'c2', firstName: 'Bob', lastName: 'B', email: 'bob@globex.test', businessId: 'b2', businessName: 'Globex' },
  { id: 'c3', firstName: 'Old', lastName: 'O', email: 'old@acme.test', businessId: 'b1', businessName: 'Acme', isActive: false },
  { id: 'c4', firstName: 'Zed', lastName: 'Z', email: 'zed@home.test', businessId: 'b4', businessName: 'Individual: zed@home.test' },
  { id: 'c5', firstName: 'Nina', lastName: 'N', email: 'nolocs@home.test', businessId: 'b5', businessName: 'Individual: nolocs@home.test' },
  { id: 'c6', firstName: '<img src=x onerror=alert(1)>', lastName: 'X', email: 'x@evil.test', businessId: 'b2', businessName: 'Globex' },
];
const LOCATIONS = [
  { id: 'l1', business_id: 'b1', location_name: 'Acme Annex', city: 'Tampa' },
  { id: 'l1b', business_id: 'b1', location_name: 'Acme HQ', city: 'Tampa', is_headquarters: true },
  { id: 'l1c', business_id: 'b1', location_name: 'Acme Deleted', soft_delete: true },
  { id: 'l2', business_id: 'b2', location_name: 'Branch', city: 'Miami' },
  { id: 'l4', business_id: 'b4', address_label: 'Zed Home', city: 'Largo' },
];

const URGENCY = [{ id: 'u1', name: 'Emergency' }, { id: 'u2', name: 'Normal' }];
const PRIORITY = [{ id: 'p1', name: 'High' }, { id: 'p2', name: 'Medium' }];
const TYPES = [{ id: 't1', name_current: 'Network' }, { id: 't2', type_code: 'other' }];

const setup = (lookups = false) => {
  const onClose = jest.fn();
  const onCreated = jest.fn().mockResolvedValue(undefined);
  render(
    <AddServiceRequestModal show businesses={BUSINESSES} clients={CLIENTS} serviceLocations={LOCATIONS}
      {...(lookups ? { urgencyLevels: URGENCY, priorityLevels: PRIORITY, serviceTypes: TYPES } : {})}
      onClose={onClose} onCreated={onCreated} />
  );
  return { onClose, onCreated };
};
const pick = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submitBtn = () => screen.getByRole('button', { name: /Create Request|Creating/ });
const search = (q: string) => {
  const box = screen.getByRole('combobox', { name: /^Client/ });
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: q } });
};
const choose = (q: string, optionName: RegExp) => {
  search(q);
  fireEvent.click(screen.getByRole('option', { name: optionName }));
};

describe('AddServiceRequestModal', () => {
  beforeEach(() => create.mockReset());

  it('renders nothing when hidden', () => {
    const { container } = render(
      <AddServiceRequestModal show={false} businesses={[]} clients={[]} serviceLocations={[]} onClose={jest.fn()} onCreated={jest.fn()} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('searches clients by name, email, phone and business; excludes inactive; shows no-matches', () => {
    setup();
    search('ann');
    expect(screen.getByRole('option', { name: /Ann A — ann@acme.test — \(Acme\)/ })).toBeInTheDocument();
    search('globex.test');
    expect(screen.getByRole('option', { name: /Bob B/ })).toBeInTheDocument();
    search('555-0101');
    expect(screen.getByRole('option', { name: /Ann A/ })).toBeInTheDocument();
    search('Globex');
    expect(screen.getByRole('option', { name: /Bob B/ })).toBeInTheDocument();
    search('old@acme');
    expect(screen.queryByRole('option', { name: /Old O/ })).toBeNull();
    expect(screen.getByText(/No matching clients/)).toBeInTheDocument();
    search('zed');
    expect(screen.getByRole('option', { name: /Zed Z — zed@home.test — \(Individual\)/ })).toBeInTheDocument();
  });

  it('limits the result list to 8', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, firstName: `Mass${i}`, lastName: 'M', email: `m${i}@x.test`, businessId: 'b2' }));
    render(<AddServiceRequestModal show businesses={BUSINESSES} clients={many} serviceLocations={LOCATIONS} onClose={jest.fn()} onCreated={jest.fn()} />);
    search('mass');
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(8);
  });

  it('supports keyboard navigation (arrows, enter, escape)', () => {
    setup();
    const box = screen.getByRole('combobox', { name: /^Client/ });
    search('a');
    expect(box).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(box).toHaveAttribute('aria-expanded', 'false');
    fireEvent.change(box, { target: { value: 'bob' } });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByText('Globex')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /^Client/ })).toBeNull();
  });

  it('individual client: no Business field, shows badge, auto-picks the single location', () => {
    setup();
    choose('zed', /Zed Z/);
    expect(screen.getByText('Individual client')).toBeInTheDocument();
    expect(screen.queryByText(/^Business/)).toBeNull();
    expect(screen.queryByText(/Individual: zed@home.test/)).toBeNull();
    expect(screen.getByText(/Zed Home/)).toBeInTheDocument();
    expect(screen.getByText('Service address')).toBeInTheDocument();
    pick(/^Title/, 'Wifi');
    expect(submitBtn()).toBeEnabled();
  });

  it('shows an inline message when the business has no locations and blocks submit', () => {
    setup();
    choose('nina', /Nina N/);
    expect(screen.getByRole('status')).toHaveTextContent(/no active service location/i);
    pick(/^Title/, 'x');
    expect(submitBtn()).toBeDisabled();
  });

  it('company client with several locations: shows dropdown defaulting to headquarters, hides deleted', () => {
    setup();
    choose('ann', /Ann A/);
    expect(screen.getByText('Acme')).toBeInTheDocument();
    const sel = screen.getByLabelText(/^Service location/);
    expect(sel).toHaveValue('l1b');
    expect(screen.queryByRole('option', { name: /Deleted/ })).toBeNull();
    pick(/^Service location/, 'l1');
    expect(sel).toHaveValue('l1');
  });

  it('company client with one location auto-selects it', () => {
    setup();
    choose('bob', /Bob B/);
    expect(screen.queryByLabelText(/^Service location/)).toBeNull();
    expect(screen.getByText(/Branch/)).toBeInTheDocument();
    pick(/^Title/, 'T');
    expect(submitBtn()).toBeEnabled();
  });

  it('changing the client clears the selection', () => {
    setup();
    choose('bob', /Bob B/);
    fireEvent.click(screen.getByRole('button', { name: 'Change client' }));
    expect(screen.getByRole('combobox', { name: /^Client/ })).toHaveValue('');
    pick(/^Title/, 'T');
    expect(submitBtn()).toBeDisabled();
  });

  it('business-first mode: business select then client select, hides deleted businesses', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Look up by business instead' }));
    expect(screen.queryByRole('option', { name: 'Gone' })).toBeNull();
    expect(screen.getByLabelText(/^Client/)).toBeDisabled();
    pick(/^Business/, 'b1');
    expect(screen.getByRole('option', { name: /Ann A/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Bob B/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /Old O/ })).toBeNull();
    pick(/^Client/, 'c1');
    expect(screen.getByLabelText(/^Service location/)).toHaveValue('l1b');
    pick(/^Business/, 'b2');
    expect(screen.getByLabelText(/^Client/)).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Look up by client instead' }));
    expect(screen.getByRole('combobox', { name: /^Client/ })).toBeInTheDocument();
  });

  it('validates duration, past date and email, and shows the 1-hour minimum note', () => {
    setup(); choose('bob', /Bob B/); pick(/^Title/, 'T');
    expect(screen.getByText(/1-hour minimum is billed/)).toBeInTheDocument();
    pick(/^Duration/, '0'); expect(submitBtn()).toBeDisabled();
    pick(/^Duration/, '1441'); expect(submitBtn()).toBeDisabled();
    pick(/^Duration/, '1.5'); expect(submitBtn()).toBeDisabled();
    pick(/^Duration/, '90'); expect(submitBtn()).toBeEnabled();
    pick(/^Preferred/, '2020-01-01T10:00'); expect(submitBtn()).toBeDisabled();
    pick(/^Preferred/, ''); expect(submitBtn()).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /Add a different contact/ }));
    pick(/^Contact email/, 'nope'); expect(submitBtn()).toBeDisabled();
    pick(/^Contact email/, 'a@b.co'); expect(submitBtn()).toBeEnabled();
  });

  it('strips control characters from text input', () => {
    setup();
    pick(/^Title/, 'Hi\u0000\u0007there');
    expect(screen.getByLabelText(/^Title/)).toHaveValue('Hithere');
  });

  it('contact fields are collapsed and ignored by default', async () => {
    create.mockResolvedValue({ id: 'sr1', request_number: 'SR-1' });
    setup();
    expect(screen.queryByLabelText(/^Contact name/)).toBeNull();
    choose('bob', /Bob B/); pick(/^Title/, 'T');
    fireEvent.click(submitBtn());
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toMatchObject({
      primary_contact_name: undefined, primary_contact_phone: undefined, primary_contact_email: undefined,
    });
  });

  it('submits the exact payload (with contact), then reports creation and closes', async () => {
    create.mockResolvedValue({ id: 'sr1', request_number: 'SR-1' });
    const { onClose, onCreated } = setup();
    choose('ann', /Ann A/); pick(/^Service location/, 'l1');
    pick(/^Title/, 'Printer down');
    pick(/^Description/, '<script>alert(1)</script>');
    pick(/^Duration/, '90');
    fireEvent.click(screen.getByRole('button', { name: /Add a different contact/ }));
    pick(/^Contact name/, 'Sam'); pick(/^Contact phone/, '555'); pick(/^Contact email/, 'sam@x.co');
    fireEvent.click(submitBtn());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(create).toHaveBeenCalledWith({
      title: 'Printer down',
      description: '<script>alert(1)</script>',
      business_id: 'b1', client_id: 'c1', service_location_id: 'l1',
      requested_datetime: undefined, requested_duration_minutes: 90,
      primary_contact_name: 'Sam', primary_contact_phone: '555', primary_contact_email: 'sam@x.co',
    });
    expect(onCreated).toHaveBeenCalledWith({ id: 'sr1', request_number: 'SR-1' });
  });

  it('renders injection strings as text, not markup', () => {
    const { container } = render(
      <AddServiceRequestModal show businesses={BUSINESSES} clients={CLIENTS} serviceLocations={LOCATIONS} onClose={jest.fn()} onCreated={jest.fn()} />
    );
    search('evil');
    expect(screen.getByRole('option', { name: /<img src=x onerror=alert\(1\)> X/ })).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows the server error text as text, stays open and re-enables submit', async () => {
    create.mockRejectedValue(new Error('client_id is not an active client of the selected business'));
    const { onClose } = setup();
    choose('bob', /Bob B/); pick(/^Title/, 'T');
    fireEvent.click(submitBtn());
    expect(await screen.findByRole('alert')).toHaveTextContent('client_id is not an active client of the selected business');
    expect(onClose).not.toHaveBeenCalled();
    expect(submitBtn()).toBeEnabled();
  });

  it('sends urgency (default Normal), priority (default Medium) and service type in the payload', async () => {
    create.mockResolvedValue({ id: 'sr1', request_number: 'SR-1' });
    setup(true);
    expect(screen.getByLabelText(/^Urgency/)).toHaveValue('u2');
    expect(screen.getByLabelText(/^Priority/)).toHaveValue('p2');
    choose('bob', /Bob B/); pick(/^Title/, 'T');
    pick(/^Urgency/, 'u1'); pick(/^Priority/, 'p1'); pick(/^Service type/, 't1');
    fireEvent.click(submitBtn());
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toMatchObject({ urgency_level_id: 'u1', priority_level_id: 'p1', service_type_id: 't1' });
  });

  it('without lookups the selects are disabled "Using defaults" and ids are omitted', async () => {
    create.mockResolvedValue({ id: 'sr1', request_number: 'SR-1' });
    setup();
    expect(screen.getByLabelText(/^Urgency/)).toBeDisabled();
    expect(screen.getByLabelText(/^Priority/)).toBeDisabled();
    choose('bob', /Bob B/); pick(/^Title/, 'T');
    fireEvent.click(submitBtn());
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toMatchObject({ urgency_level_id: undefined, priority_level_id: undefined, service_type_id: undefined });
  });

  it('after a failed submit the error is inline and Cancel, X, backdrop and Esc all still close', async () => {
    create.mockRejectedValue(new Error('boom <b>x</b>'));
    const { onClose } = setup();
    choose('bob', /Bob B/); pick(/^Title/, 'T');
    fireEvent.click(submitBtn());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('boom <b>x</b>');
    expect(screen.getByRole('dialog')).toContainElement(alert);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(4);
  });

  it('Cancel is enabled even while saving', async () => {
    create.mockReturnValue(new Promise(() => {}));
    setup();
    choose('bob', /Bob B/); pick(/^Title/, 'T');
    fireEvent.click(submitBtn());
    expect(await screen.findByRole('button', { name: 'Creating...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('Cancel button uses the theme secondary token (readable in dark mode)', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Cancel' }).className).toMatch(/dark:text-gray-/);
  });
});
