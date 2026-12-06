import { buildCloseNotice } from '../../utils/closeNotice';

describe('buildCloseNotice', () => {
  it('names the request and the created invoice', () => {
    expect(buildCloseNotice('SR-20261206-0001', { data: { invoice: { invoiceNumber: 'INV-20261206-0001' } } }))
      .toBe('Request SR-20261206-0001 closed — invoice INV-20261206-0001 created');
  });
  it('uses the server message when no invoice was created', () => {
    expect(buildCloseNotice('SR-1', { message: 'Service request closed successfully', data: { invoice: null } }))
      .toBe('Service request closed successfully');
  });
  it('has a fallback when neither is present', () => {
    expect(buildCloseNotice('SR-1', {})).toBe('Request SR-1 closed');
    expect(buildCloseNotice(null, undefined)).toBe('Request closed');
  });
});
