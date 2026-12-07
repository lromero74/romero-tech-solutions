import fs from 'fs';
import path from 'path';
import { render, screen } from '@testing-library/react';
import AppVersionLabel from '../components/shared/AppVersionLabel';
import { APP_VERSION } from '../hooks/useVersionCheck';

const root = path.resolve(__dirname, '../..');

describe('AppVersionLabel', () => {
  it('renders the exported version constant with the test id and title', () => {
    render(<AppVersionLabel />);
    const el = screen.getByTestId('app-version');
    expect(el.textContent).toBe(`v${APP_VERSION}`);
    expect(el.getAttribute('title')).toBe(`Running build v${APP_VERSION}`);
    expect(el.className).toContain('select-text');
  });

  it.each(['AdminDashboard', 'ClientDashboard'])('%s renders AppVersionLabel', (name) => {
    const src = fs.readFileSync(path.join(root, 'src/pages', `${name}.tsx`), 'utf8');
    expect(src).toMatch(/import AppVersionLabel from/);
    expect(src).toMatch(/<AppVersionLabel/);
    expect(src).toMatch(/<ChangelogModal/);
  });

  it('APP_VERSION matches package.json and public/version.json (catches a missed bump)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const pub = JSON.parse(fs.readFileSync(path.join(root, 'public/version.json'), 'utf8'));
    expect(APP_VERSION).toBe(pkg.version);
    expect(APP_VERSION).toBe(pub.version);
  });
});
