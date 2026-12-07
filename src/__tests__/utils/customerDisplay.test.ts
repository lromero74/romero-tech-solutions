import { getCustomerDisplay } from '../../utils/customerDisplay';

describe('getCustomerDisplay', () => {
  it('shows the company name for a business', () => {
    expect(getCustomerDisplay({ businessName: 'Acme LLC', isIndividual: false, firstName: 'Ann', lastName: 'Lee' }))
      .toEqual({ label: 'Acme LLC', kind: 'business' });
  });

  it('shows the person name for an individual, never the storage string', () => {
    expect(getCustomerDisplay({ businessName: 'Individual: ann@x.com', isIndividual: true, firstName: 'Ann', lastName: 'Lee' }))
      .toEqual({ label: 'Ann Lee', kind: 'individual' });
  });

  it('falls back to the stored name minus the Individual: prefix when names are missing', () => {
    expect(getCustomerDisplay({ businessName: 'Individual: ann@x.com', isIndividual: true }))
      .toEqual({ label: 'ann@x.com', kind: 'individual' });
  });

  it('tolerates empty input', () => {
    expect(getCustomerDisplay({})).toEqual({ label: '', kind: 'business' });
  });
});
