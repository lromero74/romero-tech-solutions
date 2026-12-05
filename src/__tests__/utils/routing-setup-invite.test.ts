import { updateUrlForPage } from '../../utils/routing';

describe('updateUrlForPage - client setup invite', () => {
  it('does not rewrite /clogin/setup?token=... when page is clogin', () => {
    window.history.pushState({}, '', '/clogin/setup?token=abc');
    updateUrlForPage('clogin');
    expect(window.location.pathname).toBe('/clogin/setup');
    expect(window.location.search).toBe('?token=abc');
  });

  it('does not rewrite /clogin/setup/ variants', () => {
    window.history.pushState({}, '', '/clogin/setup/?token=abc');
    updateUrlForPage('clogin');
    expect(window.location.pathname).toBe('/clogin/setup/');
    expect(window.location.search).toBe('?token=abc');

    window.history.pushState({}, '', '/clogin/setup/extra?token=abc');
    updateUrlForPage('clogin');
    expect(window.location.pathname).toBe('/clogin/setup/extra');
    expect(window.location.search).toBe('?token=abc');
  });

  it('still navigates to /clogin from an unrelated path', () => {
    window.history.pushState({}, '', '/');
    updateUrlForPage('clogin');
    expect(window.location.pathname).toBe('/clogin');
  });

  it('keeps /clogin as /clogin', () => {
    window.history.pushState({}, '', '/clogin');
    updateUrlForPage('clogin');
    expect(window.location.pathname).toBe('/clogin');
  });
});
