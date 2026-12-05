import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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
];
const CLIENTS = [
  { id: 'c1', firstName: 'Ann', lastName: 'A', email: 'ann@acme.test', businessId: 'b1', businessName: 'Acme' },
  { id: 'c2', firstName: 'Bob', lastName: 'B', email: 'bob@globex.test', businessId: 'b2', businessName: 'Globex' },
  { id: 'c3', firstName: 'Old', lastName: 'O', email: 'old@acme.test', businessId: 'b1', businessName: 'Acme', isActive: false },
];
const LOCATIONS = [
  { id: 'l1', business_id: 'b1', location_name: 'HQ', city: 'Tampa' },
  { id: 'l2', business_id: 'b2', location_name: 'Branch', city: 'Miami' },
];

const setup = (over: Partial<React.ComponentProps<typeof AddServiceRequestModal>> = {}) => {
  const onClose = jest.fn();
  const onCreated = jest.fn().mockResolvedValue(undefined);
  render(
    <AddServiceRequestModal show businesses={BUSINESSES} clients={CLIENTS} serviceLocations={LOCATIONS}
      onClose={onClose} onCreated={onCreated} {...over} />
  );
  return { onClose, onCreated };
};
const pick = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submitBtn = () => screen.getByRole('button', { name: /Create Request|Creating/ });
const fillValid = () => {
  pick(/^Business/, 'b1'); pick(/^Client/, 'c1'); pick(/^Service location/, 'l1'); pick(/^Title/, 'Printer down');
};

describe('AddServiceRequestModal', () => {
  beforeEach(() => create.mockReset());

  it('renders nothing when hidden', () => {
    const { container } = render(
      <AddServiceRequestModal show={false} businesses={[]} clients={[]} serviceLocations={[]} onClose={jest.fn()} onCreated={jest.fn()} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('is invalid until business, client, location and title are set; hides deleted businesses', () => {
    setup();
    expect(submitBtn()).toBeDisabled();
    expect(screen.queryByRole('option', { name: 'Gone' })).toBeNull();
    fillValid();
    expect(submitBtn()).toBeEnabled();
    pick(/^Title/, '   ');
    expect(submitBtn()).toBeDisabled();
  });

  it('cascades client and location choices from the business, and resets them on change', () => {
    setup();
    expect(screen.getByLabelText(/^Client/)).toBeDisabled();
    pick(/^Business/, 'b1');
    expect(screen.getByRole('option', { name: /Ann A/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Bob B/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /Old O/ })).toBeNull(); // inactive
    expect(screen.getByRole('option', { name: /HQ/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Branch/ })).toBeNull();
    pick(/^Client/, 'c1'); pick(/^Service location/, 'l1');
    pick(/^Business/, 'b2');
    expect(screen.getByLabelText(/^Client/)).toHaveValue('');
    expect(screen.getByLabelText(/^Service location/)).toHaveValue('');
    expect(screen.getByRole('option', { name: /Bob B/ })).toBeInTheDocument();
  });

  it('validates duration, past date and email, and shows the 1-hour minimum note', () => {
    setup(); fillValid();
    expect(screen.getByText(/1-hour minimum is billed/)).toBeInTheDocument();
    pick(/^Duration/, '0'); expect(submitBtn()).toBeDisabled();
    pick(/^Duration/, '1441'); expect(submitBtn()).toBeDisabled();
    pick(/^Duration/, '1.5'); expect(submitBtn()).toBeDisabled();
    pick(/^Duration/, '90'); expect(submitBtn()).toBeEnabled();
    pick(/^Preferred/, '2020-01-01T10:00'); expect(submitBtn()).toBeDisabled();
    pick(/^Preferred/, ''); expect(submitBtn()).toBeEnabled();
    pick(/^Contact email/, 'nope'); expect(submitBtn()).toBeDisabled();
    pick(/^Contact email/, 'a@b.co'); expect(submitBtn()).toBeEnabled();
  });

  it('strips control characters from text input', () => {
    setup();
    pick(/^Title/, 'Hi\u0000\u0007there');
    expect(screen.getByLabelText(/^Title/)).toHaveValue('Hithere');
  });

  it('submits the exact payload, then reports creation and closes', async () => {
    create.mockResolvedValue({ id: 'sr1', request_number: 'SR-1' });
    const { onClose, onCreated } = setup();
    fillValid();
    pick(/^Description/, '<script>alert(1)</script>');
    pick(/^Duration/, '90');
    fireEvent.click(submitBtn());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(create).toHaveBeenCalledWith({
      title: 'Printer down',
      description: '<script>alert(1)</script>',
      business_id: 'b1', client_id: 'c1', service_location_id: 'l1',
      requested_datetime: undefined, requested_duration_minutes: 90,
      primary_contact_name: undefined, primary_contact_phone: undefined, primary_contact_email: undefined,
    });
    expect(onCreated).toHaveBeenCalledWith({ id: 'sr1', request_number: 'SR-1' });
  });

  it('shows the server error text as text, stays open and re-enables submit', async () => {
    create.mockRejectedValue(new Error('client_id is not an active client of the selected business'));
    const { onClose } = setup();
    fillValid();
    fireEvent.click(submitBtn());
    expect(await screen.findByRole('alert')).toHaveTextContent('client_id is not an active client of the selected business');
    expect(onClose).not.toHaveBeenCalled();
    expect(submitBtn()).toBeEnabled();
  });
});
