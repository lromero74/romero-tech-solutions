import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../services/apiService', () => ({
  __esModule: true,
  apiService: { get: jest.fn(), post: jest.fn() },
  default: {},
}));
jest.mock('../../contexts/EnhancedAuthContext', () => ({
  useEnhancedAuth: () => ({ isAuthenticated: true, isClient: true, authUser: { id: 'u1' } }),
}));

import { apiService } from '../../services/apiService';
import RapidServiceResume from '../../pages/RapidServiceResume';

const post = apiService.post as jest.Mock;
let fetchSpy: jest.SpyInstance;

describe('RapidServiceResume API access', () => {
  beforeEach(() => {
    post.mockReset();
    window.history.pushState({}, '', '/rapid-service-resume?issueTitle=No%20boot&issueDescription=%3Cb%3Ex%3C%2Fb%3E&urgency=Urgent');
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation((() => Promise.reject(new Error('bare fetch'))) as never);
  });
  afterEach(() => fetchSpy.mockRestore());

  it('creates the request through apiService, never a bare fetch', async () => {
    post.mockResolvedValue({ success: true, data: { requestNumber: 'SR-9' } });
    render(<RapidServiceResume />);
    expect(await screen.findByText(/SR-9/)).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/client/service-requests', {
      title: 'No boot', description: '<b>x</b>', urgencyLevel: 'Urgent', serviceLocationId: null,
    });
    expect(fetchSpy).not.toHaveBeenCalledWith(expect.stringMatching(/^\/api/), expect.anything());
  });

  it('shows the server message on failure', async () => {
    post.mockRejectedValue(new Error('Quota exceeded'));
    render(<RapidServiceResume />);
    expect(await screen.findByText('Quota exceeded')).toBeInTheDocument();
  });

  it('shows a clear error when the server returns non-JSON', async () => {
    post.mockRejectedValue(new SyntaxError('Unexpected token <'));
    render(<RapidServiceResume />);
    expect(await screen.findByText(/unexpected response from the server/i)).toBeInTheDocument();
  });
});
