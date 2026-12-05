/**
 * T3 — Tailwind v4 class-based dark mode variant (spec §0a).
 *
 * The app toggles a `.dark` class on documentElement (ThemeContext), but
 * src/index.css is Tailwind v4 with no dark-variant definition, so `dark:`
 * classes follow `prefers-color-scheme` and the toggle has zero visual effect.
 * Source-assertion is the honest maximum for a one-line CSS fix — pair with
 * the manual visual check (§0a acceptance).
 *
 * RED (pre-fix): FAILS — index.css contains no @custom-variant dark line.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const cssPath = join(process.cwd(), 'src/index.css');

describe('theme dark variant (T3)', () => {
  it('defines the class-based dark variant for Tailwind v4', () => {
    const css = readFileSync(cssPath, 'utf8');
    expect(css).toContain('@custom-variant dark (&:where(.dark, .dark *));');
  });
});
