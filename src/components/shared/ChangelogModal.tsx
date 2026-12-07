import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { ChangelogEntry, ChangelogItem } from '../../data/changelog';
import { themeClasses } from '../../contexts/ThemeContext';

export interface ChangelogLabels {
  title: string;
  added: string;
  improved: string;
  fixed: string;
  close: string;
  latest: string;
}

export const DEFAULT_CHANGELOG_LABELS: ChangelogLabels = {
  title: 'Changelog',
  added: 'Added',
  improved: 'Improved',
  fixed: 'Fixed',
  close: 'Close changelog',
  latest: 'Latest',
};

interface ChangelogModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Newest-first entries (staff list or client list). */
  entries: ChangelogEntry[];
  /** UI labels; defaults to English. */
  labels?: ChangelogLabels;
  /** 'en' | 'es' ... used to pick text for {en, es} items (falls back to English). */
  language?: string;
}

const GROUP_KEYS = ['added', 'improved', 'fixed'] as const;

const pickText = (item: ChangelogItem, language: string): string =>
  typeof item === 'string' ? item : (item as Record<string, string>)[language] ?? item.en;

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

const EntryCard: React.FC<{ entry: ChangelogEntry; featured: boolean; labels: ChangelogLabels; language: string }> = ({
  entry,
  featured,
  labels,
  language,
}) => (
  <section
    data-testid="changelog-entry"
    className={`rounded-lg border p-3 sm:p-4 ${
      featured
        ? 'border-blue-300 bg-blue-50 dark:border-blue-700 dark:bg-blue-900/20'
        : 'border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800'
    }`}
  >
    <header className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 mb-2">
      <h3 className={`text-base font-semibold ${themeClasses.text.primary}`}>v{entry.version}</h3>
      {featured && (
        <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-blue-600 text-white">
          {labels.latest}
        </span>
      )}
      <span className={`text-xs ${themeClasses.text.tertiary}`}>{entry.date}</span>
    </header>
    {GROUP_KEYS.map((key) =>
      entry[key].length === 0 ? null : (
        <div key={key} className="mt-2">
          <h4 className={`text-xs font-semibold uppercase tracking-wide ${themeClasses.text.secondary}`}>{labels[key]}</h4>
          <ul className="mt-1 space-y-1">
            {entry[key].map((item, i) => (
              <li key={i} className={`text-sm break-words ${themeClasses.text.primary}`}>
                {pickText(item, language)}
              </li>
            ))}
          </ul>
        </div>
      )
    )}
  </section>
);

const ChangelogModal: React.FC<ChangelogModalProps> = ({
  isOpen,
  onClose,
  entries,
  labels = DEFAULT_CHANGELOG_LABELS,
  language = 'en',
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const nodes = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
        if (nodes.length === 0) return;
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && (active === first || !dialogRef.current.contains(active))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (active === last || !dialogRef.current.contains(active))) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus?.();
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-2 sm:p-4"
      data-testid="changelog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="changelog-title"
        className={`w-full max-w-lg max-h-[90vh] flex flex-col rounded-xl shadow-xl border ${themeClasses.bg.card} border-gray-200 dark:border-gray-700`}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <h2 id="changelog-title" className={`text-lg font-semibold ${themeClasses.text.primary}`}>
            {labels.title}
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label={labels.close}
            className="p-1.5 rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="overflow-y-auto overscroll-contain p-3 sm:p-4 space-y-3" data-testid="changelog-body">
          {entries.map((entry, i) => (
            <EntryCard key={entry.version} entry={entry} featured={i === 0} labels={labels} language={language} />
          ))}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default ChangelogModal;
