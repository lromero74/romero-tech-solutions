import { themeClasses } from '../../contexts/ThemeContext';

describe('themeClasses.button tokens', () => {
  it.each(['primary', 'secondary', 'danger'] as const)('%s sets light and dark text colour', (k) => {
    const c = themeClasses.button[k];
    expect(c).toMatch(/(^|\s)text-/);
    expect(c).toMatch(/dark:text-/);
  });
  it('secondary dark text is light (gray-100 or white)', () => {
    expect(themeClasses.button.secondary).toMatch(/dark:text-(gray-100|white)/);
  });
});
