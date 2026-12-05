/**
 * T5 — EmployeePreferencesModal: theme + timezone only (spec §2.3).
 * - Theme control calls the REAL toggleTheme (true ThemeProvider): asserts
 *   documentElement.classList flips (not computed style — honest in JSDOM).
 * - Timezone save POSTs {timezone} to /employees/timezone via saveUserTimezone
 *   (transport mocked at the apiService edge; URL+body asserted).
 * - NO language / time-format / MFA controls rendered (spec §2.2 — no stubs).
 *
 * RED (pre-build): FAILS — component does not exist.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
  },
}));

import EmployeePreferencesModal from '../../../components/admin/AdminEmployees_Modals/EmployeePreferencesModal';
import { ThemeProvider } from '../../../contexts/ThemeContext';
import api from '../../../services/apiService';

const mockedGet = (api as unknown as { get: jest.Mock }).get;
const mockedPost = (api as unknown as { post: jest.Mock }).post;

function renderWithTheme() {
  return render(
    <ThemeProvider>
      <EmployeePreferencesModal isOpen onClose={() => {}} />
    </ThemeProvider>
  );
}

describe('EmployeePreferencesModal (T5)', () => {
  beforeEach(() => {
    // Realistic URL context so RoleBasedStorage can determine the role (no 'could not determine role' warning).
    window.history.pushState({}, '', '/employee');
    jest.clearAllMocks();
    localStorage.clear();
    document.documentElement.classList.remove('dark');
    mockedGet.mockResolvedValue({ data: { success: true, timezone: 'America/New_York' } });
    mockedPost.mockResolvedValue({ data: { success: true } });
  });

  it('theme control flips documentElement.dark via the real toggleTheme', async () => {
    renderWithTheme();

    // Default theme is dark (localStorage cleared); Light is the opposite control.
    const toggle = await screen.findByRole('button', { name: 'Light' });
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(document.documentElement.classList.contains('dark')).toBe(false);
    });
    expect(localStorage.getItem('admin-theme')).toBe('light');
  });

  it('timezone save POSTs {timezone} to the employee timezone endpoint', async () => {
    renderWithTheme();

    const select = (await screen.findByLabelText(/time ?zone/i)) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'America/Chicago' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith('/employees/timezone', {
        timezone: 'America/Chicago',
      });
    });
  });

  it('renders NO language / time-format / MFA controls', async () => {
    renderWithTheme();

    await screen.findByLabelText(/time ?zone/i);
    expect(screen.queryByLabelText(/language/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/time format|12h|24h/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/mfa/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/12-hour|24-hour/i)).not.toBeInTheDocument();
  });
});
