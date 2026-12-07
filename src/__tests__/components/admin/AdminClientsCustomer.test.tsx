import React from 'react';
import { render, screen, fireEvent, renderHook, act } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: () => true }),
}));
jest.mock('../../../services/adminService', () => ({ adminService: {} }));

import { ThemeProvider } from '../../../contexts/ThemeContext';
import AdminClients from '../../../components/admin/AdminClients';
import { useClientFilters } from '../../../hooks/admin/useClientFilters';

const base = { emailVerified: true, isActive: true, createdAt: '2024-01-01', role: 'client' };
const clients = [
  { ...base, id: 'u1', email: 'ann@x.com', name: 'Ann Lee', firstName: 'Ann', lastName: 'Lee',
    businessName: 'Individual: ann@x.com', businessId: 'b-ind', isIndividual: true },
  { ...base, id: 'u2', email: 'bob@acme.com', name: 'Bob Roe', firstName: 'Bob', lastName: 'Roe',
    businessName: 'Acme LLC', businessId: 'b-acme', isIndividual: false },
];

const renderIt = (onBusinessNameClick = jest.fn(), businesses: unknown[] = []) => {
  render(
    <ThemeProvider>
      <AdminClients
        clients={clients as never}
        businesses={businesses as never}
        clientStatusFilter="all" setClientStatusFilter={jest.fn()}
        clientBusinessFilter="all" setClientBusinessFilter={jest.fn()}
        clientSearchTerm="" setClientSearchTerm={jest.fn()}
        clientSortBy="name" setClientSortBy={jest.fn()}
        clientSortOrder="asc" setClientSortOrder={jest.fn()}
        clearClientFilters={jest.fn()}
        toggleUserStatus={jest.fn()}
        getFilteredAndSortedClients={() => clients as never}
        showInactiveClients toggleShowInactiveClients={jest.fn()}
        showSoftDeletedClients toggleShowSoftDeletedClients={jest.fn()}
        onBusinessNameClick={onBusinessNameClick}
      />
    </ThemeProvider>
  );
  return onBusinessNameClick;
};

describe('AdminClients Customer column', () => {
  it('uses the Customer header and never prints the Individual: storage string', () => {
    renderIt();
    expect(screen.getAllByText(/Customer/).length).toBeGreaterThan(0);
    expect(screen.queryByText('Business', { exact: true })).toBeNull();
    expect(screen.queryByText(/Individual:/)).toBeNull();
  });

  it('shows the person for an individual and the company for a business', () => {
    renderIt();
    expect(screen.getAllByTitle('Click to view this customer').some(b => b.textContent === 'Ann Lee')).toBe(true);
    expect(screen.getAllByText('Acme LLC').length).toBeGreaterThan(0);
  });

  it('click passes the business id', () => {
    const onClick = renderIt();
    const btn = screen.getAllByTitle('Click to view this customer').find(b => b.textContent === 'Ann Lee')!;
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledWith('Individual: ann@x.com', 'b-ind');
  });

  it('filter options are display labels keyed by business id', () => {
    renderIt();
    const opt = screen.getByRole('option', { name: 'Ann Lee' }) as HTMLOptionElement;
    expect(opt.value).toBe('b-ind');
    expect((screen.getByRole('option', { name: 'Acme LLC' }) as HTMLOptionElement).value).toBe('b-acme');
    expect(screen.getByRole('option', { name: 'All customers' })).toBeInTheDocument();
  });
});

describe('useClientFilters customer filter', () => {
  it('filters by business id', () => {
    const { result } = renderHook(() => useClientFilters());
    act(() => result.current.setBusinessFilter('b-ind'));
    const out = result.current.getFilteredAndSortedClients(clients as never);
    expect(out.map(c => c.id)).toEqual(['u1']);
  });
});
