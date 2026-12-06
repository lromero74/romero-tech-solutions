import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  default: { post: jest.fn() },
}));

import apiService from '../../../services/apiService';
import PayLinkAction from '../../../components/admin/PayLinkAction';

const post = apiService.post as jest.Mock;
const URL_OK = 'https://romerotechsolutions.com/pay/Zq3_pay-LINK-secret-token-0123456789abcdefg';

describe('PayLinkAction', () => {
  const writeText = jest.fn();
  beforeEach(() => {
    post.mockReset(); writeText.mockReset().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
  });

  it('posts, copies the URL, shows expiry and the replace warning', async () => {
    post.mockResolvedValue({ success: true, url: URL_OK, expiresAt: '2027-01-05T12:00:00.000Z' });
    render(<PayLinkAction invoiceId="11111111-1111-1111-1111-111111111111" paymentStatus="due" />);
    expect(screen.getByText('Generating a new link replaces the previous one')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy pay link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(URL_OK));
    expect(post).toHaveBeenCalledWith('/admin/invoices/11111111-1111-1111-1111-111111111111/pay-link');
    expect(await screen.findByText(/Link copied/)).toBeInTheDocument();
    expect(screen.getByText(/Expires Jan 5, 2027/)).toBeInTheDocument();
    expect(screen.getByLabelText('Pay link')).toHaveValue(URL_OK);
  });

  it('falls back to a visible field when the clipboard is blocked', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    post.mockResolvedValue({ success: true, url: URL_OK, expiresAt: '2027-01-05T12:00:00.000Z' });
    render(<PayLinkAction invoiceId="i1" paymentStatus="overdue" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy pay link' }));
    expect(await screen.findByLabelText('Pay link')).toHaveValue(URL_OK);
    expect(screen.getByText(/copy it manually/)).toBeInTheDocument();
    expect(screen.queryByText(/Link copied/)).toBeNull();
  });

  it('shows an inline error and no link on failure; rejects unexpected URLs', async () => {
    post.mockRejectedValueOnce(new Error('Invoice is not payable'));
    render(<PayLinkAction invoiceId="i1" paymentStatus="due" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy pay link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invoice is not payable');
    post.mockResolvedValueOnce({ success: true, url: 'https://evil.example/pay/x' });
    fireEvent.click(screen.getByRole('button', { name: 'Copy pay link' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Could not create a pay link.'));
    expect(screen.queryByLabelText('Pay link')).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
  });

  it.each(['paid', 'comped'])('renders nothing for %s invoices', (status) => {
    const { container } = render(<PayLinkAction invoiceId="i1" paymentStatus={status} />);
    expect(container).toBeEmptyDOMElement();
  });
});
