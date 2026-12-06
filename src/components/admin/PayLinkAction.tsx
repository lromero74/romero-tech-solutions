import React, { useRef, useState } from 'react';
import apiService from '../../services/apiService';
import { themeClasses } from '../../contexts/ThemeContext';

// Admin action: mint + copy a one-invoice public pay link. The URL contains a secret token, so it is
// shown only in a read-only input (React text, never HTML) and never logged or stored.
interface PayLinkActionProps {
  invoiceId: string;
  paymentStatus: string;
}

const NOT_PAYABLE = new Set(['paid', 'comped']);
const PAY_URL_PREFIX = 'https://romerotechsolutions.com/pay/';

const PayLinkAction: React.FC<PayLinkActionProps> = ({ invoiceId, paymentStatus }) => {
  const [url, setUrl] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  if (NOT_PAYABLE.has(paymentStatus)) return null;

  const handleCopy = async () => {
    setBusy(true);
    setError('');
    setCopied(false);
    try {
      const res = await apiService.post<{ success?: boolean; url?: string; expiresAt?: string; message?: string }>(
        `/admin/invoices/${encodeURIComponent(invoiceId)}/pay-link`
      );
      if (!res?.url || typeof res.url !== 'string' || !res.url.startsWith(PAY_URL_PREFIX)) {
        setError(res?.message || 'Could not create a pay link.');
        return;
      }
      setUrl(res.url);
      setExpiresAt(res.expiresAt || '');
      try {
        await navigator.clipboard.writeText(res.url);
        setCopied(true);
      } catch {
        // Clipboard blocked: the link stays visible in the field below for manual copy.
        setTimeout(() => { inputRef.current?.focus(); inputRef.current?.select(); }, 0);
      }
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Could not create a pay link.');
    } finally {
      setBusy(false);
    }
  };

  const expiry = expiresAt && !Number.isNaN(new Date(expiresAt).getTime())
    ? new Date(expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : '';

  return (
    <div className="mt-4">
      <button
        type="button"
        onClick={handleCopy}
        disabled={busy}
        className={`px-4 py-2 rounded-lg text-sm font-medium disabled:opacity-60 ${themeClasses.button.primary}`}
      >
        {busy ? 'Creating...' : 'Copy pay link'}
      </button>
      <p className={`text-xs mt-1 ${themeClasses.text.muted}`}>Generating a new link replaces the previous one</p>
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400 mt-2">{error}</p>}
      {url && (
        <div className="mt-2">
          <input
            ref={inputRef}
            readOnly
            value={url}
            aria-label="Pay link"
            onFocus={(e) => e.currentTarget.select()}
            className={`w-full px-3 py-2 border rounded-lg text-xs font-mono ${themeClasses.border.primary} ${themeClasses.bg.input}`}
          />
          {copied && <p role="status" className="text-sm text-green-600 dark:text-green-400 mt-1">Link copied to clipboard</p>}
          {!copied && <p className={`text-xs mt-1 ${themeClasses.text.muted}`}>Select the link above and copy it manually</p>}
          {expiry && <p className={`text-xs mt-1 ${themeClasses.text.muted}`}>Expires {expiry}</p>}
        </div>
      )}
    </div>
  );
};

export default PayLinkAction;
