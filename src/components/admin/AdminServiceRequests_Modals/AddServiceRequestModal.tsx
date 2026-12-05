import React, { useEffect, useMemo, useState } from 'react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { adminService } from '../../../services/adminService';

export const MAX_TITLE = 200;
export const MAX_DESCRIPTION = 5000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface BusinessOption { id: string; businessName: string; isActive?: boolean; softDelete?: boolean }
interface ClientOption {
  id: string; firstName: string; lastName: string; email: string; businessName?: string;
  businessId?: string; isActive?: boolean; softDelete?: boolean;
}
interface LocationOption {
  id: string; business_id: string; address_label?: string; location_name?: string;
  city?: string; is_active?: boolean; soft_delete?: boolean;
}

interface AddServiceRequestModalProps {
  show: boolean;
  businesses: BusinessOption[];
  clients: ClientOption[];
  serviceLocations: LocationOption[];
  onClose: () => void;
  onCreated: (created: { id: string; request_number: string }) => void | Promise<void>;
}

// Strip control characters (except newline/tab in the description); React renders
// everything as text, and the server re-validates and uses parameterized SQL.
const clean = (v: string, multiline = false) =>
  // eslint-disable-next-line no-control-regex
  v.replace(multiline ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, '');

const AddServiceRequestModal: React.FC<AddServiceRequestModalProps> = ({
  show, businesses, clients, serviceLocations, onClose, onCreated
}) => {
  const [businessId, setBusinessId] = useState('');
  const [clientId, setClientId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [preferred, setPreferred] = useState('');
  const [duration, setDuration] = useState('60');
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (show) {
      setBusinessId(''); setClientId(''); setLocationId(''); setTitle(''); setDescription('');
      setPreferred(''); setDuration('60'); setContactName(''); setContactPhone(''); setContactEmail('');
      setSaving(false); setError(null);
    }
  }, [show]);

  const activeBusinesses = useMemo(
    () => businesses.filter(b => b.isActive !== false && !b.softDelete),
    [businesses]
  );
  const businessName = activeBusinesses.find(b => b.id === businessId)?.businessName;
  const businessClients = useMemo(
    () => clients.filter(c =>
      c.isActive !== false && !c.softDelete &&
      (c.businessId ? c.businessId === businessId : !!businessName && c.businessName === businessName)
    ),
    [clients, businessId, businessName]
  );
  const businessLocations = useMemo(
    () => serviceLocations.filter(l => l.business_id === businessId && l.is_active !== false && !l.soft_delete),
    [serviceLocations, businessId]
  );

  const durationNum = duration.trim() === '' ? null : Number(duration);
  const durationValid = durationNum === null || (Number.isInteger(durationNum) && durationNum >= 1 && durationNum <= 1440);
  const preferredDate = preferred ? new Date(preferred) : null;
  const preferredValid = !preferred || (!!preferredDate && !Number.isNaN(preferredDate.getTime()) &&
    preferredDate.getTime() >= Date.now() - 5 * 60 * 1000);
  const emailValid = !contactEmail.trim() || EMAIL_RE.test(contactEmail.trim());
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
        requested_datetime: preferredDate ? preferredDate.toISOString() : undefined,
        requested_duration_minutes: durationNum ?? undefined,
        primary_contact_name: contactName.trim() || undefined,
        primary_contact_phone: contactPhone.trim() || undefined,
        primary_contact_email: contactEmail.trim() || undefined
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
  const field = `w-full px-3 py-2 rounded-lg ${themeClasses.input}`;
  const fieldError = 'mt-1 text-xs text-red-600 dark:text-red-400';

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <form
        onSubmit={submit}
        role="dialog"
        aria-label="Add Service Request"
        className={`${themeClasses.bg.card} rounded-lg max-w-lg w-full p-4 sm:p-6 max-h-[90vh] overflow-y-auto`}
      >
        <h2 className={`text-xl font-bold ${themeClasses.text.primary} mb-4`}>Add Service Request</h2>

        {error && (
          <div role="alert" className="mb-4 p-3 bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 rounded-lg text-sm">
            {error}
          </div>
        )}

        <div className="mb-3">
          <label htmlFor="asr-business" className={label}>Business *</label>
          <select
            id="asr-business" value={businessId} className={field}
            onChange={(e) => { setBusinessId(e.target.value); setClientId(''); setLocationId(''); }}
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
        </div>

        <div className="mb-3">
          <label htmlFor="asr-location" className={label}>Service location *</label>
          <select
            id="asr-location" value={locationId} className={field} disabled={!businessId}
            onChange={(e) => setLocationId(e.target.value)}
          >
            <option value="">-- Select Location --</option>
            {businessLocations.map(l => (
              <option key={l.id} value={l.id}>
                {l.location_name || l.address_label || l.id}{l.city ? ` - ${l.city}` : ''}
              </option>
            ))}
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
            id="asr-description" rows={3} value={description} maxLength={MAX_DESCRIPTION}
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
        <div className="mb-5">
          <label htmlFor="asr-contact-email" className={label}>Contact email (optional)</label>
          <input
            id="asr-contact-email" type="email" value={contactEmail} maxLength={255} className={field}
            onChange={(e) => setContactEmail(clean(e.target.value))}
          />
          {!emailValid && <p className={fieldError}>Enter a valid email address.</p>}
        </div>

        <div className="flex space-x-3">
          <button
            type="submit" disabled={!valid || saving}
            className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {saving ? 'Creating...' : 'Create Request'}
          </button>
          <button
            type="button" onClick={onClose} disabled={saving}
            className={`flex-1 px-4 py-2 ${themeClasses.bg.secondary} rounded-lg hover:opacity-80 disabled:opacity-50`}
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
};

export default AddServiceRequestModal;
