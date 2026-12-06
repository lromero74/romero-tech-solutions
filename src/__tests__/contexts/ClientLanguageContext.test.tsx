/**
 * ClientLanguageContext.t(): a string 2nd argument is the fallback (the ~100 call sites
 * write t('general.disabled', 'Disabled')). Only fetch is mocked.
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ClientLanguageProvider, useClientLanguage } from '../../contexts/ClientLanguageContext';

const Probe: React.FC<{ run: (t: ReturnType<typeof useClientLanguage>['t']) => string }> = ({ run }) => {
  const { t, loading } = useClientLanguage();
  return <div data-testid="out">{loading ? '__loading__' : run(t)}</div>;
};

const renderWith = async (run: (t: ReturnType<typeof useClientLanguage>['t']) => string) => {
  render(
    <ClientLanguageProvider>
      <Probe run={run} />
    </ClientLanguageProvider>
  );
  await waitFor(() => expect(screen.getByTestId('out')).not.toHaveTextContent('__loading__'));
  return screen.getByTestId('out').textContent;
};

describe('ClientLanguageContext t()', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('clientLanguage', 'en');
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: { translations: [{ key_path: 'present.key', value: 'From DB', default_value: 'From DB' }] },
      }),
    }) as unknown as typeof fetch;
  });

  it('missing key + string 2nd arg returns that string as fallback', async () => {
    expect(await renderWith(t => t('general.disabled', 'Disabled'))).toBe('Disabled');
  });

  it('missing key + variables + fallback interpolates {name}', async () => {
    expect(await renderWith(t => t('missing.key', { name: 'Ann' }, 'Hi {name}'))).toBe('Hi Ann');
  });

  it('present key + string 2nd arg returns the DB translation unchanged', async () => {
    expect(await renderWith(t => t('present.key', 'Ignored'))).toBe('From DB');
  });

  it('missing key without fallback returns the readable key tail', async () => {
    expect(await renderWith(t => t('general.someThing'))).toBe('some Thing');
  });
});
