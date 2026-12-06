/**
 * Owner rule: button text must never be dark in dark mode; it is dictated by the
 * theme controls (themeClasses.button.* in src/contexts/ThemeContext.tsx).
 *
 * Scans src/components/**\/*.tsx for <button className=...> whose className sets a
 * dark text colour (text-gray/slate-700|800|900, text-black) without any `dark:text-`
 * counterpart in the same className. Fix by using themeClasses.button.* or add a
 * dark:text-* pair; only add to ALLOWLIST with a justification.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(process.cwd(), 'src/components');

// 'relative/path.tsx' -> justification. Only for surfaces that are light-only (no dark
// styling at all on the container), where dark text on the light surface is readable.
// Theming the whole surface is a follow-up; do not add themed surfaces here.
const ALLOWLIST: Record<string, string> = {
  'src/components/Header.tsx': 'public marketing header is always bg-white (no dark styling on the surface)',
  'src/components/SimplifiedClientRegistration.tsx': 'pre-login public page (ClientLogin has no dark styling at all); light-only by design',
  'src/components/TrustedDevicePrompt.tsx': 'shown only over pre-login pages (ClientLogin, AdminRegistration) that are light-only',
  'src/components/admin/AdminTrustedDevices.tsx': 'DEAD CODE: imported nowhere (AdminModalManager uses shared/TrustedDeviceManagement); delete rather than theme',
};

const DARK_TEXT = /(?<![:\w-])text-(?:(?:gray|slate)-(?:700|800|900)|black)(?![\w-])/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== '__tests__') walk(p, out);
    } else if (p.endsWith('.tsx') && !p.endsWith('.test.tsx')) {
      out.push(p);
    }
  }
  return out;
}

/** className value text for the first className= after idx (within the tag), or null. */
function classNameAfter(src: string, idx: number): string | null {
  const win = src.slice(idx, idx + 4000);
  const m = /className=/.exec(win);
  if (!m) return null;
  const start = m.index + m[0].length;
  const open = win[start];
  if (open === '"' || open === "'") {
    const end = win.indexOf(open, start + 1);
    return win.slice(start + 1, end);
  }
  if (open === '{') {
    let depth = 0;
    for (let i = start; i < win.length; i++) {
      if (win[i] === '{') depth++;
      else if (win[i] === '}' && --depth === 0) return win.slice(start, i + 1);
    }
  }
  return null;
}

export function findOffenders(): string[] {
  const offenders: string[] = [];
  for (const file of walk(ROOT)) {
    const src = readFileSync(file, 'utf8');
    const rel = relative(process.cwd(), file);
    const re = /<button\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      const cls = classNameAfter(src, m.index);
      // className belongs to this button only if no later <button opens before it
      if (cls === null) continue;
      const nextBtn = src.indexOf('<button', m.index + 7);
      const clsPos = src.indexOf(cls, m.index);
      if (nextBtn !== -1 && clsPos > nextBtn) continue;
      // isDarkMode ternaries pick an explicit light/dark palette, so they are already themed
      if (!DARK_TEXT.test(cls) || /dark:text-|isDarkMode|themeClasses\.button/.test(cls)) continue;
      const line = src.slice(0, m.index).split('\n').length;
      if (!(rel in ALLOWLIST)) offenders.push(`${rel}:${line}`);
    }
  }
  return offenders;
}

describe('buttons never use dark text without a dark: counterpart', () => {
  it('has no offenders', () => {
    expect(findOffenders()).toEqual([]);
  });
});
