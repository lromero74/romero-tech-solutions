import React, { useCallback, useEffect, useState } from 'react';
import { ClipboardList } from 'lucide-react';
import { themeClasses } from '../../contexts/ThemeContext';
import { usePermission } from '../../hooks/usePermission';
import { apiService } from '../../services/apiService';

// Internal-only alert incidents (NOT service requests; nothing here is visible to or billed to clients).
export interface Incident {
  id: string;
  title: string;
  category: string;
  severity: string;
  status: 'open' | 'acknowledged' | 'resolved';
  alert_count: number;
  opened_at: string;
  device_name?: string | null;
  business_name?: string | null;
  assignee_first_name?: string | null;
  assignee_last_name?: string | null;
}
interface IncidentNote { id: string; note: string; is_system: boolean; created_at: string; author_first_name?: string | null; author_last_name?: string | null }
interface Settings { enabled: boolean; minSeverity: string; dedupeHours: number }
interface Envelope<T> { success: boolean; data?: T; message?: string; errors?: string[] }

export const NOTE_MAX = 2000;
const SEVERITIES = ['critical', 'high', 'medium', 'warning', 'low'];
const FILTERS: Array<{ value: string; label: string }> = [
  { value: '', label: 'All' }, { value: 'open', label: 'Open' },
  { value: 'acknowledged', label: 'Acknowledged' }, { value: 'resolved', label: 'Resolved' },
];

export const statusLabel = (s: string): string => (s === 'open' ? 'Open' : s === 'acknowledged' ? 'Acknowledged' : s === 'resolved' ? 'Resolved' : s);
const assignee = (i: Incident) => [i.assignee_first_name, i.assignee_last_name].filter(Boolean).join(' ') || 'Unassigned';
const errMsg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

const AlertIncidents: React.FC = () => {
  const { checkPermission } = usePermission();
  const canView = checkPermission('view.alert_incidents.enable');
  const canManage = checkPermission('manage.alert_incidents.enable');
  const [status, setStatus] = useState('');
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [notes, setNotes] = useState<IncidentNote[]>([]);
  const [noteText, setNoteText] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const q = status ? `?status=${encodeURIComponent(status)}` : '';
      const res = await apiService.get<Envelope<{ incidents: Incident[] }>>(`/admin/alert-incidents${q}`);
      setIncidents(res.data?.incidents || []);
    } catch (e) { setError(errMsg(e, 'Could not load alert incidents')); }
    finally { setLoading(false); }
  }, [status]);

  useEffect(() => { if (canView) void load(); }, [canView, load]);
  useEffect(() => {
    if (!canView) return;
    apiService.get<Envelope<Settings>>('/admin/alert-incidents/settings')
      .then((r) => setSettings(r.data || null)).catch(() => setSettings(null));
  }, [canView]);

  const loadNotes = useCallback(async (id: string) => {
    try {
      const res = await apiService.get<Envelope<{ notes: IncidentNote[] }>>(`/admin/alert-incidents/${encodeURIComponent(id)}`);
      setNotes(res.data?.notes || []);
    } catch (e) { setError(errMsg(e, 'Could not load notes')); }
  }, []);

  if (!canView) return null;

  const act = async (fn: () => Promise<unknown>, id?: string) => {
    setBusy(true); setError(null);
    try { await fn(); await load(); if (id && openId === id) await loadNotes(id); }
    catch (e) { setError(errMsg(e, 'Action failed')); }
    finally { setBusy(false); }
  };
  const base = (id: string) => `/admin/alert-incidents/${encodeURIComponent(id)}`;

  const toggleSetting = () => settings && act(async () => {
    const res = await apiService.put<Envelope<Settings>>('/admin/alert-incidents/settings', { ...settings, enabled: !settings.enabled });
    if (res.data) setSettings(res.data);
  });
  const changeSetting = (patch: Partial<Settings>) => settings && act(async () => {
    const res = await apiService.put<Envelope<Settings>>('/admin/alert-incidents/settings', { ...settings, ...patch });
    if (res.data) setSettings(res.data);
  });

  const toggleOpen = (id: string) => {
    if (openId === id) { setOpenId(null); return; }
    setOpenId(id); setNotes([]); setNoteText(''); void loadNotes(id);
  };
  const submitNote = (e: React.FormEvent, id: string) => {
    e.preventDefault();
    const t = noteText.trim();
    if (!t || t.length > NOTE_MAX) { setError(`Note must be 1-${NOTE_MAX} characters`); return; }
    void act(async () => { await apiService.post(`${base(id)}/notes`, { note: t }); setNoteText(''); }, id);
  };

  const btn = `px-3 py-2 min-h-[40px] text-sm rounded border ${themeClasses.border.primary} ${themeClasses.text.primary} ${themeClasses.bg.hover} disabled:opacity-50`;

  return (
    <section data-testid="alert-incidents" className={`rounded-lg border p-4 ${themeClasses.bg.card} ${themeClasses.border.primary}`}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <h2 className={`flex items-center text-lg font-semibold ${themeClasses.text.primary}`}>
          <ClipboardList className="w-5 h-5 mr-2" /> Alert Incidents
        </h2>
        <label className={`text-sm ${themeClasses.text.secondary}`}>
          Status{' '}
          <select aria-label="Status filter" value={status} onChange={(e) => setStatus(e.target.value)}
            className={`ml-1 px-2 py-2 rounded border ${themeClasses.border.primary} ${themeClasses.bg.primary} ${themeClasses.text.primary}`}>
            {FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
        </label>
      </div>
      <p className={`text-xs mb-3 ${themeClasses.text.tertiary}`}>
        Internal only: incidents group serious monitoring alerts for staff follow-up. They are not service requests and are never shown to or billed to clients.
      </p>

      {settings && (
        <div data-testid="incident-settings" className={`flex flex-wrap items-center gap-3 mb-3 text-sm ${themeClasses.text.secondary}`}>
          <span>Automatic incidents: <strong data-testid="incident-enabled">{settings.enabled ? 'On' : 'Off'}</strong></span>
          {canManage && (
            <>
              <button type="button" className={btn} disabled={busy} onClick={toggleSetting}>
                {settings.enabled ? 'Turn off' : 'Turn on'}
              </button>
              <label>Min severity{' '}
                <select aria-label="Minimum severity" value={settings.minSeverity} disabled={busy}
                  onChange={(e) => void changeSetting({ minSeverity: e.target.value })}
                  className={`px-2 py-2 rounded border ${themeClasses.border.primary} ${themeClasses.bg.primary} ${themeClasses.text.primary}`}>
                  {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
            </>
          )}
        </div>
      )}

      {error && <p role="alert" className={`text-sm mb-2 ${themeClasses.text.error}`}>{error}</p>}
      {loading && <p className={`text-sm ${themeClasses.text.tertiary}`}>Loading incidents...</p>}
      {!loading && incidents.length === 0 && !error && (
        <p data-testid="incidents-empty" className={`text-sm ${themeClasses.text.tertiary}`}>No alert incidents.</p>
      )}

      <ul className="space-y-2">
        {incidents.map((i) => (
          <li key={i.id} data-testid="incident-row" className={`rounded border p-3 ${themeClasses.border.primary}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className={`font-medium break-words ${themeClasses.text.primary}`}>{i.title}</p>
                <p className={`text-xs break-words ${themeClasses.text.tertiary}`}>
                  {[i.business_name, i.device_name].filter(Boolean).join(' / ')} - {i.severity} - {i.alert_count} alert{i.alert_count === 1 ? '' : 's'} - {new Date(i.opened_at).toLocaleString()}
                </p>
                <p className={`text-xs ${themeClasses.text.secondary}`}>
                  <span data-testid="incident-status">{statusLabel(i.status)}</span> - {assignee(i)}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btn} onClick={() => toggleOpen(i.id)}>{openId === i.id ? 'Hide notes' : 'Notes'}</button>
                {canManage && i.status === 'open' && (
                  <button type="button" className={btn} disabled={busy} onClick={() => void act(() => apiService.post(`${base(i.id)}/acknowledge`, {}))}>Acknowledge</button>
                )}
                {canManage && i.status !== 'resolved' && (
                  <>
                    <button type="button" className={btn} disabled={busy} onClick={() => void act(() => apiService.put(`${base(i.id)}/assign`, { to_me: true }))}>Assign to me</button>
                    <button type="button" className={btn} disabled={busy} onClick={() => void act(() => apiService.post(`${base(i.id)}/resolve`, {}))}>Resolve</button>
                  </>
                )}
              </div>
            </div>
            {openId === i.id && (
              <div className="mt-3" data-testid="incident-notes">
                <ul className="space-y-1">
                  {notes.map((n) => (
                    <li key={n.id} className={`text-sm break-words ${n.is_system ? themeClasses.text.tertiary : themeClasses.text.primary}`}>
                      {/* React escapes note text; never rendered as HTML. */}
                      <span className="text-xs mr-2">{new Date(n.created_at).toLocaleString()}</span>
                      {[n.author_first_name, n.author_last_name].filter(Boolean).join(' ')} {n.note}
                    </li>
                  ))}
                </ul>
                {canManage && (
                  <form onSubmit={(e) => submitNote(e, i.id)} className="mt-2 flex flex-col sm:flex-row gap-2">
                    <input aria-label="Add note" value={noteText} maxLength={NOTE_MAX} onChange={(e) => setNoteText(e.target.value)}
                      className={`flex-1 px-3 py-2 rounded border ${themeClasses.border.primary} ${themeClasses.bg.primary} ${themeClasses.text.primary}`} />
                    <button type="submit" className={btn} disabled={busy || !noteText.trim()}>Add note</button>
                  </form>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
};

export default AlertIncidents;
