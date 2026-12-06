import React, { useEffect, useMemo, useState } from 'react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { adminService } from '../../../services/adminService';

export const MAX_TITLE = 200;
export const MAX_DESCRIPTION = 5000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface BusinessOption { id: string; businessName: string; isActive?: boolean; softDelete?: boolean; isIndividual?: boolean }
interface ClientOption {
  id: string; firstName: string; lastName: string; email: string; phone?: string; businessName?: string;
  businessId?: string; isActive?: boolean; softDelete?: boolean;
}
interface LocationOption {
  id: string; business_id: string; address_label?: string; location_name?: string;
  city?: string; is_active?: boolean; soft_delete?: boolean; is_headquarters?: boolean;
}

interface LookupOption { id: string; name?: string; level_name?: string; name_current?: string; type_code?: string; is_active?: boolean }

interface AddServiceRequestModalProps {
  show: boolean;
  businesses: BusinessOption[];
  clients: ClientOption[];
  serviceLocations: LocationOption[];
  /** Optional lookups; when empty/missing the selects are disabled and the server defaults apply. */
  urgencyLevels?: LookupOption[];
  priorityLevels?: LookupOption[];
  serviceTypes?: LookupOption[];
  onClose: () => void;
  onCreated: (created: { id: string; request_number: string }) => void | Promise<void>;
}

const MAX_RESULTS = 8;

// Strip control characters (except newline/tab in the description); React renders
// everything as text, and the server re-validates and uses parameterized SQL.
const clean = (v: string, multiline = false) =>
  // eslint-disable-next-line no-control-regex
  v.replace(multiline ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, '');

const isIndividualBusiness = (b?: BusinessOption, fallbackName?: string) =>
  b ? (b.isIndividual === true || b.businessName.startsWith('Individual:')) : !!fallbackName?.startsWith('Individual:');

const lookupLabel = (o: LookupOption) => o.name_current || o.name || o.level_name || o.type_code || o.id;
const findByName = (list: LookupOption[], name: string) =>
  list.find(o => lookupLabel(o).toLowerCase() === name.toLowerCase())?.id || '';

const locationLabel = (l: LocationOption) =>
  `${l.location_name || l.address_label || l.id}${l.city ? ` - ${l.city}` : ''}`;

const AddServiceRequestModal: React.FC<AddServiceRequestModalProps> = ({
  show, businesses, clients, serviceLocations, urgencyLevels = [], priorityLevels = [], serviceTypes = [], onClose, onCreated
}) => {
  const [mode, setMode] = useState<'client' | 'business'>('client');
  const [businessId, setBusinessId] = useState('');
  const [clientId, setClientId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [preferred, setPreferred] = useState('');
  const [duration, setDuration] = useState('60');
  const [showContact, setShowContact] = useState(false);
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [urgencyId, setUrgencyId] = useState('');
  const [priorityId, setPriorityId] = useState('');
  const [serviceTypeId, setServiceTypeId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (show) {
      setMode('client'); setBusinessId(''); setClientId(''); setLocationId(''); setQuery(''); setOpen(false);
      setActiveIdx(-1); setTitle(''); setDescription(''); setPreferred(''); setDuration('60');
      setShowContact(false); setContactName(''); setContactPhone(''); setContactEmail('');
      setUrgencyId(findByName(urgencyLevels, 'Normal')); setPriorityId(findByName(priorityLevels, 'Medium')); setServiceTypeId('');
      setSaving(false); setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show]);

  useEffect(() => {
    if (!show) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [show, onClose]);

  // Lookups can arrive after the modal opens; apply the defaults once they do.
  useEffect(() => { if (!urgencyId) setUrgencyId(findByName(urgencyLevels, 'Normal')); }, [urgencyLevels, urgencyId]);
  useEffect(() => { if (!priorityId) setPriorityId(findByName(priorityLevels, 'Medium')); }, [priorityLevels, priorityId]);

  const activeBusinesses = useMemo(
    () => businesses.filter(b => b.isActive !== false && !b.softDelete),
    [businesses]
  );
  const activeClients = useMemo(
    () => clients.filter(c => c.isActive !== false && !c.softDelete),
    [clients]
  );

  // Prefer ids; fall back to matching the business name when the client has no businessId.
  const resolveBusinessId = (c: ClientOption) =>
    c.businessId || activeBusinesses.find(b => b.businessName === c.businessName)?.id || '';

  const locationsFor = (bid: string) =>
    serviceLocations.filter(l => l.business_id === bid && l.is_active !== false && !l.soft_delete);
  const defaultLocationFor = (bid: string) => {
    const locs = locationsFor(bid);
    if (locs.length === 1) return locs[0].id;
    return locs.find(l => l.is_headquarters)?.id || '';
  };

  const businessClients = useMemo(
    () => activeClients.filter(c => {
      const bName = activeBusinesses.find(b => b.id === businessId)?.businessName;
      return c.businessId ? c.businessId === businessId : !!bName && c.businessName === bName;
    }),
    [activeClients, activeBusinesses, businessId]
  );
  const businessLocations = useMemo(
    () => serviceLocations.filter(l => l.business_id === businessId && l.is_active !== false && !l.soft_delete),
    [serviceLocations, businessId]
  );

  const business = businesses.find(b => b.id === businessId);
  const selectedClient = clients.find(c => c.id === clientId);
  const individual = isIndividualBusiness(business, selectedClient?.businessName);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    const list = !q ? activeClients : activeClients.filter(c => {
      const hay = `${c.firstName} ${c.lastName} ${c.email} ${c.businessName || ''}`.toLowerCase();
      const phone = (c.phone || '').toLowerCase();
      return hay.includes(q) || phone.includes(q) || (qDigits.length >= 3 && (c.phone || '').replace(/\D/g, '').includes(qDigits));
    });
    return list.slice(0, MAX_RESULTS);
  }, [activeClients, query]);

  const clientBusinessLabel = (c: ClientOption) => {
    const b = businesses.find(x => x.id === resolveBusinessId(c));
    return isIndividualBusiness(b, c.businessName) ? 'Individual' : (b?.businessName || c.businessName || 'Unknown business');
  };

  const pickClient = (c: ClientOption) => {
    const bid = resolveBusinessId(c);
    setClientId(c.id); setBusinessId(bid); setLocationId(defaultLocationFor(bid));
    setQuery(''); setOpen(false); setActiveIdx(-1);
  };
  const clearClient = () => { setClientId(''); setBusinessId(''); setLocationId(''); setQuery(''); };
  const switchMode = (m: 'client' | 'business') => { clearClient(); setOpen(false); setMode(m); };

  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault(); setOpen(true);
      setActiveIdx(i => (matches.length ? (i + 1) % matches.length : -1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault(); setOpen(true);
      setActiveIdx(i => (matches.length ? (i <= 0 ? matches.length - 1 : i - 1) : -1));
    } else if (e.key === 'Enter') {
      if (open && matches[activeIdx]) { e.preventDefault(); pickClient(matches[activeIdx]); }
    } else if (e.key === 'Escape') {
      if (open) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
    }
  };

  const durationNum = duration.trim() === '' ? null : Number(duration);
  const durationValid = durationNum === null || (Number.isInteger(durationNum) && durationNum >= 1 && durationNum <= 1440);
  const preferredDate = preferred ? new Date(preferred) : null;
  const preferredValid = !preferred || (!!preferredDate && !Number.isNaN(preferredDate.getTime()) &&
    preferredDate.getTime() >= Date.now() - 5 * 60 * 1000);
  const emailValid = !showContact || !contactEmail.trim() || EMAIL_RE.test(contactEmail.trim());
  const titleValid = title.trim().length >= 1 && title.trim().length <= MAX_TITLE;
  const valid = !!businessId && !!clientId && !!locationId && titleValid &&
    description.length <= MAX_DESCRIPTION && durationValid && preferredValid && emailValid;

  if (!show) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setError(null);
    try {
      const created = await adminService.createServiceRequest({
        title: title.trim(),
        description: description.trim() || undefined,
        business_id: businessId,
        client_id: clientId,
        service_location_id: locationId,
        urgency_level_id: urgencyId || undefined,
        priority_level_id: priorityId || undefined,
        service_type_id: serviceTypeId || undefined,
        requested_datetime: preferredDate ? preferredDate.toISOString() : undefined,
        requested_duration_minutes: durationNum ?? undefined,
        primary_contact_name: (showContact && contactName.trim()) || undefined,
        primary_contact_phone: (showContact && contactPhone.trim()) || undefined,
        primary_contact_email: (showContact && contactEmail.trim()) || undefined
      });
      await onCreated(created);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create service request');
    } finally {
      setSaving(false);
    }
  };

  const label = `block text-sm font-medium ${themeClasses.text.secondary} mb-1`;
  const field = `w-full px-3 py-2 leading-normal rounded-lg ${themeClasses.input}`;
  const fieldError = 'mt-1 text-xs text-red-600 dark:text-red-400';
  const readOnly = `px-3 py-2 rounded-lg text-sm ${themeClasses.bg.secondary} ${themeClasses.text.primary}`;
  const locLabel = individual ? 'Service address' : 'Service location';
  const hasClient = !!clientId;
  const listId = 'asr-client-listbox';

  const locationBlock = businessId && (hasClient || mode === 'business') && (
    <div className="mb-3">
      {businessLocations.length === 0 ? (
        <p role="status" className={fieldError}>
          This {individual ? 'client' : 'business'} has no active service location. Add one before creating a request.
        </p>
      ) : businessLocations.length === 1 ? (
        <>
          <span className={label}>{locLabel}</span>
          <div className={readOnly}>{locationLabel(businessLocations[0])}</div>
        </>
      ) : (
        <>
          <label htmlFor="asr-location" className={label}>{locLabel} *</label>
          <select id="asr-location" value={locationId} className={field} onChange={(e) => setLocationId(e.target.value)}>
            <option value="">-- Select {individual ? 'Address' : 'Location'} --</option>
            {businessLocations.map(l => <option key={l.id} value={l.id}>{locationLabel(l)}</option>)}
          </select>
        </>
      )}
    </div>
  );

  return (
    <div
      className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <form
        onSubmit={submit}
        role="dialog"
        aria-label="Add Service Request"
        className={`${themeClasses.bg.card} rounded-lg max-w-lg w-full max-h-[90vh] flex flex-col`}
      >
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="flex items-start justify-between mb-4">
            <h2 className={`text-xl font-bold ${themeClasses.text.primary}`}>Add Service Request</h2>
            <button
              type="button" onClick={onClose} aria-label="Close"
              className={`-mt-1 -mr-1 px-2 text-2xl leading-none rounded ${themeClasses.text.tertiary} hover:opacity-70`}
            >
              &times;
            </button>
          </div>

          {error && (
            <div role="alert" className="mb-4 p-3 bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 rounded-lg text-sm">
              {error}
            </div>
          )}

          {mode === 'client' ? (
            <div className="mb-3">
              {!hasClient ? (
                <div
                  className="relative"
                  onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}
                >
                  <label htmlFor="asr-client-search" className={label}>Client *</label>
                  <input
                    id="asr-client-search" type="text" role="combobox" autoComplete="off"
                    aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
                    aria-activedescendant={open && activeIdx >= 0 ? `asr-client-opt-${activeIdx}` : undefined}
                    placeholder="Search name, email, phone or business" maxLength={200}
                    value={query} className={field}
                    onFocus={() => setOpen(true)}
                    onChange={(e) => { setQuery(clean(e.target.value)); setOpen(true); setActiveIdx(-1); }}
                    onKeyDown={onSearchKey}
                  />
                  {open && (
                    <ul
                      id={listId} role="listbox" aria-label="Matching clients"
                      className={`absolute z-10 mt-1 w-full max-h-60 overflow-y-auto rounded-lg border shadow-lg ${themeClasses.bg.card} ${themeClasses.border.primary}`}
                    >
                      {matches.length === 0 ? (
                        <li className={`px-3 py-2 text-sm ${themeClasses.text.tertiary}`}>No matching clients</li>
                      ) : matches.map((c, i) => (
                        <li
                          key={c.id} id={`asr-client-opt-${i}`} role="option" aria-selected={i === activeIdx}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => pickClient(c)}
                          onMouseEnter={() => setActiveIdx(i)}
                          className={`px-3 py-2 text-sm cursor-pointer ${themeClasses.text.primary} ${i === activeIdx ? 'bg-blue-100 dark:bg-blue-900/40' : ''}`}
                        >
                          {`${c.firstName} ${c.lastName} — ${c.email} — (${clientBusinessLabel(c)})`}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <>
                  <span className={label}>Client *</span>
                  <div className={`${readOnly} flex items-center justify-between gap-2`}>
                    <span className="min-w-0 break-words">
                      {selectedClient?.firstName} {selectedClient?.lastName} — {selectedClient?.email}
                    </span>
                    <button
                      type="button" onClick={clearClient} aria-label="Change client"
                      className={`shrink-0 text-xs underline ${themeClasses.text.link}`}
                    >
                      Change
                    </button>
                  </div>
                  <div className="mt-2 text-sm">
                    {individual ? (
                      <span className="inline-block px-2 py-0.5 rounded-full text-xs font-medium bg-purple-100 dark:bg-purple-900/40 text-purple-800 dark:text-purple-200">
                        Individual client
                      </span>
                    ) : (
                      <>
                        <span className={`${themeClasses.text.tertiary} mr-2`}>Business</span>
                        <span className={themeClasses.text.primary}>{business?.businessName || selectedClient?.businessName}</span>
                      </>
                    )}
                  </div>
                </>
              )}
              {!hasClient && (
                <button
                  type="button" onClick={() => switchMode('business')}
                  className={`mt-2 text-xs underline ${themeClasses.text.link}`}
                >
                  Look up by business instead
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="mb-3">
                <label htmlFor="asr-business" className={label}>Business *</label>
                <select
                  id="asr-business" value={businessId} className={field}
                  onChange={(e) => { setBusinessId(e.target.value); setClientId(''); setLocationId(defaultLocationFor(e.target.value)); }}
                >
                  <option value="">-- Select Business --</option>
                  {activeBusinesses.map(b => <option key={b.id} value={b.id}>{b.businessName}</option>)}
                </select>
              </div>
              <div className="mb-3">
                <label htmlFor="asr-client" className={label}>Client *</label>
                <select
                  id="asr-client" value={clientId} className={field} disabled={!businessId}
                  onChange={(e) => setClientId(e.target.value)}
                >
                  <option value="">-- Select Client --</option>
                  {businessClients.map(c => (
                    <option key={c.id} value={c.id}>{`${c.firstName} ${c.lastName} (${c.email})`}</option>
                  ))}
                </select>
                {businessId && businessClients.length === 0 && (
                  <p className={fieldError}>This business has no active clients.</p>
                )}
                <button
                  type="button" onClick={() => switchMode('client')}
                  className={`mt-2 text-xs underline ${themeClasses.text.link}`}
                >
                  Look up by client instead
                </button>
              </div>
            </>
          )}

          {locationBlock}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-1">
            {([
              ['asr-urgency', 'Urgency *', urgencyLevels, urgencyId, setUrgencyId],
              ['asr-priority', 'Priority *', priorityLevels, priorityId, setPriorityId],
            ] as const).map(([id, text, list, val, set]) => (
              <div key={id}>
                <label htmlFor={id} className={label}>{text}</label>
                <select id={id} value={val} disabled={list.length === 0} className={field} onChange={(e) => set(e.target.value)}>
                  {list.length === 0 && <option value="">Using defaults</option>}
                  {list.map(o => <option key={o.id} value={o.id}>{lookupLabel(o)}</option>)}
                </select>
              </div>
            ))}
          </div>
          <div className="mb-3 mt-2">
            <label htmlFor="asr-service-type" className={label}>Service type (optional)</label>
            <select
              id="asr-service-type" value={serviceTypeId} disabled={serviceTypes.length === 0} className={field}
              onChange={(e) => setServiceTypeId(e.target.value)}
            >
              <option value="">{serviceTypes.length === 0 ? 'Using defaults' : '-- None --'}</option>
              {serviceTypes.filter(t => t.is_active !== false).map(t => <option key={t.id} value={t.id}>{lookupLabel(t)}</option>)}
            </select>
          </div>

          <div className="mb-3">
            <label htmlFor="asr-title" className={label}>Title *</label>
            <input
              id="asr-title" type="text" value={title} maxLength={MAX_TITLE} className={field}
              onChange={(e) => setTitle(clean(e.target.value))}
            />
          </div>

          <div className="mb-3">
            <label htmlFor="asr-description" className={label}>Description</label>
            <textarea
              id="asr-description" rows={4} value={description} maxLength={MAX_DESCRIPTION}
              className={`${field} resize-none`}
              onChange={(e) => setDescription(clean(e.target.value, true))}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-1">
            <div>
              <label htmlFor="asr-preferred" className={label}>Preferred date/time (optional)</label>
              <input
                id="asr-preferred" type="datetime-local" value={preferred} className={field}
                onChange={(e) => setPreferred(e.target.value)}
              />
              {!preferredValid && <p className={fieldError}>Preferred time cannot be in the past.</p>}
            </div>
            <div>
              <label htmlFor="asr-duration" className={label}>Duration (minutes)</label>
              <input
                id="asr-duration" type="number" min={1} max={1440} step={1} value={duration} className={field}
                onChange={(e) => setDuration(e.target.value)}
              />
              {!durationValid && <p className={fieldError}>Enter a whole number from 1 to 1440.</p>}
            </div>
          </div>
          <p className={`text-xs ${themeClasses.text.muted} mb-3`}>A 1-hour minimum is billed.</p>

          <button
            type="button" aria-expanded={showContact} onClick={() => setShowContact(v => !v)}
            className={`text-sm underline mb-3 ${themeClasses.text.link}`}
          >
            {showContact ? 'Hide different contact' : 'Add a different contact (optional)'}
          </button>
          {showContact && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                <div>
                  <label htmlFor="asr-contact-name" className={label}>Contact name (optional)</label>
                  <input
                    id="asr-contact-name" type="text" value={contactName} maxLength={200} className={field}
                    onChange={(e) => setContactName(clean(e.target.value))}
                  />
                </div>
                <div>
                  <label htmlFor="asr-contact-phone" className={label}>Contact phone (optional)</label>
                  <input
                    id="asr-contact-phone" type="tel" value={contactPhone} maxLength={40} className={field}
                    onChange={(e) => setContactPhone(clean(e.target.value))}
                  />
                </div>
              </div>
              <div className="mb-3">
                <label htmlFor="asr-contact-email" className={label}>Contact email (optional)</label>
                <input
                  id="asr-contact-email" type="email" value={contactEmail} maxLength={255} className={field}
                  onChange={(e) => setContactEmail(clean(e.target.value))}
                />
                {!emailValid && <p className={fieldError}>Enter a valid email address.</p>}
              </div>
            </>
          )}
        </div>

        <div className={`flex gap-3 p-4 sm:px-6 border-t ${themeClasses.border.primary} ${themeClasses.bg.card} rounded-b-lg`}>
          <button
            type="submit" disabled={!valid || saving}
            className={`flex-1 px-4 py-2 rounded-lg ${themeClasses.button.primary} disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {saving ? 'Creating...' : 'Create Request'}
          </button>
          <button
            type="button" onClick={onClose}
            className={`flex-1 px-4 py-2 rounded-lg ${themeClasses.button.secondary}`}
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
};

export default AddServiceRequestModal;
