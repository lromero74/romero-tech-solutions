import React, { useRef, useState } from 'react';
import { Info } from 'lucide-react';
import apiService from '../../../services/apiService';

const ecosystemMap: Record<string, string> = {
  pip: 'PyPI',
  pip3: 'PyPI',
  pypi: 'PyPI',
  npm: 'npm',
  gem: 'RubyGems',
  cargo: 'crates.io',
  brew: 'Homebrew',
  homebrew: 'Homebrew',
  apt: 'Debian',
  dnf: 'Rocky Linux',
  yum: 'Rocky Linux',
};

interface CachedErrata {
  count: number;
  summary: string;
}

const cache = new Map<string, CachedErrata | null>();
const inflight = new Set<string>();

/**
 * Info hover showing the developer-provided errata behind an update —
 * "what do I get for applying that patch?" without digging. Lazy-loads
 * the same OSV.dev advisories the ChangelogDialog shows, cached per
 * package+version range, as a non-modal hover tooltip.
 */
export const ErrataHover: React.FC<{
  manager: string;
  packageName: string;
  fromVersion: string;
  toVersion: string;
}> = ({ manager, packageName, fromVersion, toVersion }) => {
  const [fetched, setFetched] = useState<CachedErrata | null | undefined>(undefined);
  const [lastKey, setLastKey] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const ecosystem = ecosystemMap[manager.toLowerCase()];
  const key = `${ecosystem}|${packageName}|${fromVersion}|${toVersion}`;

  // Row reuse with different props must not show the previous package's
  // errata: reset on key change during render (sanctioned derived-state
  // pattern, not an effect).
  if (lastKey !== key) {
    setLastKey(key);
    setFetched(undefined);
  }

  // Render-side cache read (a pure Map lookup, no setState): rows that
  // were already fetched show instantly without another request.
  const errata = cache.get(key) ?? fetched;

  const ensureLoaded = () => {
    if (!ecosystem || cache.has(key) || fetched !== undefined || inflight.has(key)) return;
    inflight.add(key);
    apiService
      .get<{
        success: boolean;
        data?: { vulnerabilities?: Array<{ id?: string; summary?: string }> };
      }>('/agents/packages/vulnerabilities', {
        params: { ecosystem, package: packageName, from_version: fromVersion, to_version: toVersion },
      })
      .then((r) => {
        let value: CachedErrata | null = null;
        if (r?.success && r?.data) {
          const vulns = r.data.vulnerabilities ?? [];
          const first = vulns[0];
          value = vulns.length === 0 || !first
            ? null
            : { count: vulns.length, summary: first.summary || first.id || 'Security advisory' };
        }
        cache.set(key, value);
        inflight.delete(key);
        setFetched(value);
      })
      .catch(() => {
        cache.set(key, null);
        inflight.delete(key);
        setFetched(null);
      });
  };

  if (!ecosystem) return null;

  const show = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setOpen(true);
    ensureLoaded();
  };
  const hide = () => {
    closeTimer.current = setTimeout(() => setOpen(false), 120);
  };

  const tooltip = errata === undefined
    ? 'Looking up advisories…'
    : errata === null
    ? 'No security advisories between these versions (likely features/bugfixes). Click the version for release notes.'
    : `${errata.count} advisor${errata.count === 1 ? 'y' : 'ies'} fixed: ${errata.summary}`;

  return (
    <span className="relative inline-flex ml-1 align-middle" onMouseEnter={show} onMouseLeave={hide}>
      <button
        type="button"
        aria-label={`What changes in ${packageName}`}
        title={tooltip}
        onFocus={show}
        onBlur={hide}
        onClick={show}
        className="text-blue-500/70 hover:text-blue-500 dark:text-blue-400/70 dark:hover:text-blue-400">
        <Info className="w-3.5 h-3.5" />
      </button>
      {open && (
        <span className="absolute z-10 left-0 top-5 w-64 p-2 rounded-md shadow-lg text-xs bg-gray-900 text-gray-100 dark:bg-gray-100 dark:text-gray-900">
          {tooltip}
        </span>
      )}
    </span>
  );
};
