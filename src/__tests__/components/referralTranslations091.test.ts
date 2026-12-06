import fs from 'fs';
import path from 'path';
import { enTranslations } from '../../translations/en';
import { esTranslations } from '../../translations/es';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '../../', p), 'utf8');
const migration = fs.readFileSync(path.join(__dirname, '../../../backend/migrations/091_referral_translations.sql'), 'utf8');
const rowRe = /^\s*\('client', '([^']+)', '((?:[^']|'')*)', '((?:[^']|'')*)'\),?$/gm;
const rows = [...migration.matchAll(rowRe)].map((m) => ({ key: m[1], en: m[2], es: m[3] }));

describe('091_referral_translations.sql', () => {
  it('has unique keys, no empty values, matching placeholders', () => {
    expect(rows.length).toBeGreaterThan(30);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    expect(rows.filter((r) => !r.en.trim() || !r.es.trim())).toEqual([]);
    const ph = (s: string) => (s.match(/\{+\w+\}+/g) || []).sort().join(',');
    expect(rows.filter((r) => ph(r.en) !== ph(r.es)).map((r) => r.key)).toEqual([]);
  });

  it('seeds every key the referral UI calls via t()', () => {
    const keys = new Set(rows.map((r) => r.key));
    const used = new Set<string>();
    for (const f of ['components/client/ReferralCard.tsx', 'components/client/EngagementEstimateSummary.tsx']) {
      for (const m of read(f).matchAll(/t\('((?:client\.referrals|client\.estimate)\.[\w.]+)'/g)) used.add(m[1]);
    }
    used.add('settings.tabs.referrals');
    for (const g of ['rewards', 'referred']) {
      const list = g === 'rewards' ? ['pending', 'available', 'consumed', 'void', 'expired'] : ['pending', 'paid_pending_hold', 'qualified', 'needs_review', 'rejected', 'reversed'];
      list.forEach((s) => used.add(`client.referrals.${g}.status.${s}`));
    }
    ['signedUp', 'paid', 'rewardsAvailable', 'rewardsUsed'].forEach((s) => used.add(`client.referrals.stats.${s}`));
    expect([...used].filter((k) => !keys.has(k))).toEqual([]);
  });
});

describe('registration referral code keys (static bundles)', () => {
  it('exist in en and es', () => {
    for (const k of ['label', 'placeholder', 'invalid']) {
      const key = `registration.referralCode.${k}`;
      expect((enTranslations as Record<string, string>)[key]).toBeTruthy();
      expect((esTranslations as Record<string, string>)[key]).toBeTruthy();
    }
  });
});
