/**
 * Certificate expiry list for the Health Checks tab, with per-device "Ignore this certificate".
 * Ignored certs stay listed (marked). The server recomputes severity (see
 * backend/utils/certExpiryEvaluation.js); this component only calls the ignore routes.
 * All certificate text is rendered as plain React text (never as HTML).
 */
import React, { useState } from 'react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { healthChecksService } from '../../../services/healthChecksService';

export interface CertIgnoreContext {
  agentId: string;
  canManage: boolean;
  onChanged: () => void;
}

interface Cert {
  subject?: string;
  issuer?: string;
  not_after?: string;
  days_until_expiry?: number;
  source?: string;
  serial_number?: string;
  ignored_reason?: string;
}

const keyOf = (c: Cert) => `${c.serial_number ?? ''}\u0000${c.subject ?? ''}`;

const CertificateExpiryView: React.FC<{ payload: Record<string, unknown>; cert?: CertIgnoreContext }> = ({ payload, cert: ctx }) => {
  const [pending, setPending] = useState<Cert | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const total = typeof payload.total === 'number' ? payload.total : 0;
  const soonest = typeof payload.soonest_expiry === 'string' ? payload.soonest_expiry : null;
  const certs = (Array.isArray(payload.certs) ? payload.certs : []) as Cert[];
  const ignoredList = (Array.isArray(payload.ignored_certs) ? payload.ignored_certs : []) as Cert[];
  const ignoredReasons = new Map(ignoredList.map(c => [keyOf(c), c.ignored_reason]));

  if (total === 0) {
    return <div className={`text-sm ${themeClasses.text.muted}`}>No operator-managed certificates discovered</div>;
  }

  const canIgnoreAction = !!ctx && ctx.canManage;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setPending(null);
      setReason('');
      ctx?.onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  };

  const confirmIgnore = () => {
    if (!ctx || !pending) return;
    const body: { serial_number: string; subject: string; reason?: string } = {
      serial_number: pending.serial_number ?? '',
      subject: pending.subject ?? '',
    };
    if (reason.trim()) body.reason = reason.trim();
    return run(() => healthChecksService.ignoreCert(ctx.agentId, body));
  };

  const unignore = (c: Cert) => {
    if (!ctx) return;
    return run(async () => {
      const resp = await healthChecksService.listCertIgnores(ctx.agentId);
      const entry = (resp.data || []).find(e => e.serial_number === (c.serial_number ?? '') && e.subject === (c.subject ?? ''));
      if (!entry) throw new Error('Ignore entry not found');
      await healthChecksService.unignoreCert(ctx.agentId, entry.id);
    });
  };

  return (
    <div className={`text-sm ${themeClasses.text.secondary} space-y-2`}>
      <div>Total: <strong>{total}</strong>{soonest && <> — soonest expires <strong>{new Date(soonest).toLocaleDateString()}</strong></>}</div>
      {error && <div className="text-red-500" role="alert">{error}</div>}
      {certs.length > 0 && (
        <div className="space-y-1 max-h-64 overflow-y-auto">
          {certs.slice(0, 25).map((c, i) => {
            const reasonCode = ignoredReasons.get(keyOf(c));
            const isIgnored = !!reasonCode;
            const days = c.days_until_expiry ?? 0;
            const cls = isIgnored ? themeClasses.text.muted
              : days < 7 ? 'text-red-500 font-semibold'
              : days < 30 ? 'text-yellow-500'
              : themeClasses.text.muted;
            return (
              <div key={i} className={`border-l-2 pl-2 border-gray-300 dark:border-gray-600 ${isIgnored ? 'opacity-70' : ''}`} data-testid="cert-row">
                <div className="font-medium break-words" title={c.subject}>{c.subject}</div>
                <div className={`text-xs font-mono break-all ${cls}`}>
                  {days < 0 ? `expired ${Math.abs(days)} days ago` : `expires in ${days} days`} · {c.source}
                </div>
                {isIgnored && (
                  <div className={`text-xs italic ${themeClasses.text.muted}`}>
                    {reasonCode === 'builtin_apple_system' ? 'Ignored (Apple system certificate)' : 'Ignored (by staff)'}
                  </div>
                )}
                {canIgnoreAction && (
                  <div className="mt-1">
                    {isIgnored ? (
                      reasonCode === 'device_list' && (
                        <button type="button" disabled={busy} onClick={() => unignore(c)}
                          className={`text-xs px-2 py-1 rounded border ${themeClasses.border.primary} ${themeClasses.text.primary} min-h-[32px]`}>
                          Un-ignore
                        </button>
                      )
                    ) : (
                      <button type="button" disabled={busy} onClick={() => { setPending(c); setReason(''); setError(null); }}
                        className={`text-xs px-2 py-1 rounded border ${themeClasses.border.primary} ${themeClasses.text.primary} min-h-[32px]`}>
                        Ignore this certificate
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {pending && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4" role="dialog" aria-modal="true" aria-label="Ignore certificate">
          <div className={`w-full max-w-md max-h-[90vh] overflow-y-auto break-words rounded-lg p-4 space-y-3 ${themeClasses.bg.card} ${themeClasses.text.primary} border ${themeClasses.border.primary}`}>
            <div className="font-semibold">Ignore this certificate?</div>
            <p className="text-sm">
              This certificate will stay listed but will no longer count toward this device&apos;s certificate expiry
              severity or raise certificate alerts. Open alerts for it will be resolved. You can undo this later.
            </p>
            <div className="text-xs font-mono break-all">{pending.subject}</div>
            <div className="text-xs font-mono break-all">Serial: {pending.serial_number}</div>
            <label className="block text-sm">
              Reason (optional)
              <input type="text" maxLength={500} value={reason} onChange={e => setReason(e.target.value)}
                className={`mt-1 w-full rounded border px-2 py-1 ${themeClasses.border.primary} ${themeClasses.bg.card} ${themeClasses.text.primary}`} />
            </label>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" disabled={busy} onClick={() => setPending(null)}
                className={`px-3 py-2 rounded border ${themeClasses.border.primary} min-h-[40px]`}>Cancel</button>
              <button type="button" disabled={busy} onClick={confirmIgnore}
                className="px-3 py-2 rounded bg-blue-600 text-white min-h-[40px]">Ignore certificate</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CertificateExpiryView;
