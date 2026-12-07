import { render, screen, fireEvent } from '@testing-library/react';
import fs from 'fs';
import path from 'path';
import { useState } from 'react';
import { changelog, getChangelogForVersion, ChangelogItem } from '../data/changelog';
import { clientChangelog } from '../data/clientChangelog';
import { APP_VERSION } from '../hooks/useVersionCheck';
import ChangelogModal from '../components/shared/ChangelogModal';
import AppVersionLabel from '../components/shared/AppVersionLabel';

const semver = (v: string) => v.split('.').map(Number);
const cmp = (a: string, b: string) => {
  const [x, y] = [semver(a), semver(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

const Harness = ({ entries = changelog, language }: { entries?: typeof changelog; language?: string }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <AppVersionLabel onClick={() => setOpen(true)} />
      <ChangelogModal isOpen={open} onClose={() => setOpen(false)} entries={entries} language={language} />
    </>
  );
};

describe('changelog data (release discipline)', () => {
  it('top entry equals APP_VERSION and has at least one item', () => {
    expect(changelog[0].version).toBe(APP_VERSION);
    const e = changelog[0];
    expect(e.added.length + e.improved.length + e.fixed.length).toBeGreaterThan(0);
  });
  it('every entry is non-empty, plain semver, valid date, versions strictly descending', () => {
    changelog.forEach((e, i) => {
      expect(e.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(e.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(e.date))).toBe(false);
      expect(new Date(e.date).toISOString().slice(0, 10)).toBe(e.date);
      expect(e.added.length + e.improved.length + e.fixed.length).toBeGreaterThan(0);
      if (i > 0) expect(cmp(changelog[i - 1].version, e.version)).toBeGreaterThan(0);
    });
  });
  it('getChangelogForVersion finds with or without v', () => {
    expect(getChangelogForVersion(`v${APP_VERSION}`)).toBe(changelog[0]);
    expect(getChangelogForVersion('0.0.1')).toBeUndefined();
  });
});

describe('ChangelogModal', () => {
  it('opens from the label as an accessible dialog, newest card first', () => {
    render(<Harness />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByTestId('app-version'));
    const dlg = screen.getByRole('dialog');
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Changelog' })).toBeTruthy();
    const cards = screen.getAllByTestId('changelog-entry');
    expect(cards).toHaveLength(changelog.length);
    expect(cards[0].textContent).toContain(`v${changelog[0].version}`);
  });

  it('Escape closes and focus returns to the label', () => {
    render(<Harness />);
    const label = screen.getByTestId('app-version');
    label.focus();
    fireEvent.click(label);
    expect(document.activeElement).toBe(screen.getByLabelText('Close changelog'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(label);
  });

  it('backdrop and X close; clicking inside does not', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('app-version'));
    fireEvent.mouseDown(screen.getByTestId('changelog-body'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.mouseDown(screen.getByTestId('changelog-backdrop'));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByTestId('app-version'));
    fireEvent.click(screen.getByLabelText('Close changelog'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('traps Tab within the dialog', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('app-version'));
    const close = screen.getByLabelText('Close changelog');
    close.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(close);
  });
});

describe('client changelog', () => {
  const items = (e: (typeof clientChangelog)[number]): ChangelogItem[] => [...e.added, ...e.improved, ...e.fixed];

  it('is non-empty, descending, valid dates, newest <= APP_VERSION', () => {
    expect(clientChangelog.length).toBeGreaterThan(0);
    expect(cmp(clientChangelog[0].version, APP_VERSION)).toBeLessThanOrEqual(0);
    clientChangelog.forEach((e, i) => {
      expect(e.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(new Date(e.date).toISOString().slice(0, 10)).toBe(e.date);
      expect(items(e).length).toBeGreaterThan(0);
      if (i > 0) expect(cmp(clientChangelog[i - 1].version, e.version)).toBeGreaterThan(0);
    });
  });

  it('every item has non-empty en and es, and no technical jargon', () => {
    const banned = /\b(api|migration|endpoint|refactor|schema|middleware|tenant|agent protocol|alert rule)\b/i;
    clientChangelog.forEach((e) =>
      items(e).forEach((it) => {
        expect(typeof it).toBe('object');
        const o = it as { en: string; es: string };
        expect(o.en.trim().length).toBeGreaterThan(0);
        expect(o.es.trim().length).toBeGreaterThan(0);
        expect(o.en).not.toMatch(banned);
      })
    );
  });

  it('modal shows Spanish text for language es and English otherwise', () => {
    const first = clientChangelog[0].added[0] as { en: string; es: string };
    const { unmount } = render(<Harness entries={clientChangelog} language="es" />);
    fireEvent.click(screen.getByTestId('app-version'));
    expect(screen.getByText(first.es)).toBeTruthy();
    unmount();
    render(<Harness entries={clientChangelog} language="en" />);
    fireEvent.click(screen.getByTestId('app-version'));
    expect(screen.getByText(first.en)).toBeTruthy();
  });

  it('ClientDashboard keys used for the modal are all seeded by migration 107', () => {
    const dash = fs.readFileSync(path.resolve(__dirname, '../pages/ClientDashboard.tsx'), 'utf8');
    const used = [...dash.matchAll(/t\('(client\.changelog\.[A-Za-z]+)'/g)].map((m) => m[1]);
    expect(new Set(used).size).toBe(8);
    const mig = fs.readFileSync(path.resolve(__dirname, '../../backend/migrations/107_client_changelog_translations.sql'), 'utf8');
    used.forEach((k) => expect(mig).toContain(`'${k}'`));
    expect(dash).toMatch(/clientChangelog/);
  });
});
