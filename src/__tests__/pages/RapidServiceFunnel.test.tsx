import React from 'react';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../services/apiService', () => ({
  __esModule: true,
  apiService: { get: jest.fn(), post: jest.fn() },
  default: {},
}));
jest.mock('../../contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
jest.mock('../../contexts/EnhancedAuthContext', () => ({
  useEnhancedAuth: () => ({ isAuthenticated: false, isClient: false }),
}));

import { apiService } from '../../services/apiService';
import RapidServiceFunnel from '../../pages/RapidServiceFunnel';

const post = apiService.post as jest.Mock;
let fetchSpy: jest.SpyInstance;

const reachSubmit = async (container: HTMLElement) => {
  const q = <T extends Element>(s: string) => container.querySelector(s) as T;
  fireEvent.change(q('input[name="email"]'), { target: { name: 'email', value: 'a@b.co' } });
  await act(async () => { fireEvent.submit(q('form')); });
  await screen.findByText('Account Details');
  fireEvent.click(screen.getByText('Next: Issue Details'));
  await screen.findByText('How can we help?');
  fireEvent.change(q('input[name="issueTitle"]'), { target: { name: 'issueTitle', value: 'No boot' } });
  fireEvent.change(q('textarea[name="issueDescription"]'), { target: { name: 'issueDescription', value: '<b>x</b>' } });
  await act(async () => { fireEvent.click(screen.getByText('Submit Service Request')); });
};

describe('RapidServiceFunnel API access', () => {
  beforeEach(() => {
    post.mockReset();
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation((() => Promise.reject(new Error('bare fetch'))) as never);
  });
  afterEach(() => fetchSpy.mockRestore());

  it('submits via apiService (unauthenticated) and never a bare fetch', async () => {
    post.mockResolvedValue({ success: true, data: { requestNumber: 'SR-1', ticketId: 't1' } });
    const { container } = render(<RapidServiceFunnel />);
    await reachSubmit(container);
    await screen.findByText('Request Submitted!');
    expect(post).toHaveBeenCalledTimes(1);
    const [path, body, opts] = post.mock.calls[0];
    expect(path).toBe('/agents/guest/rapid-service');
    expect(body).toEqual(expect.objectContaining({ email: 'a@b.co', issueTitle: 'No boot' }));
    expect(opts).toEqual(expect.objectContaining({ skipAuth: true }));
    expect(fetchSpy).not.toHaveBeenCalledWith(expect.stringMatching(/^\/api/), expect.anything());
    expect(screen.getByText('SR-1')).toBeInTheDocument();
  });

  it('shows the server message on failure', async () => {
    post.mockRejectedValue(new Error('Email domain blocked'));
    const { container } = render(<RapidServiceFunnel />);
    await reachSubmit(container);
    expect(await screen.findByText('Email domain blocked')).toBeInTheDocument();
  });

  it('shows a clear error when the server returns non-JSON (HTML)', async () => {
    post.mockRejectedValue(new SyntaxError("Unexpected token '<', \"<!doctype \"... is not valid JSON"));
    const { container } = render(<RapidServiceFunnel />);
    await reachSubmit(container);
    await waitFor(() => expect(screen.getByText(/unexpected response from the server/i)).toBeInTheDocument());
  });
});
