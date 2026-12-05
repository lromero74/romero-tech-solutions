import React, { useEffect, useState } from 'react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { useEnhancedAuth } from '../../../contexts/EnhancedAuthContext';
import { adminService } from '../../../services/adminService';
import { RoleBasedStorage } from '../../../utils/roleBasedStorage';
import { PhotoUploadInterface } from '../../shared/PhotoUploadInterface';
import {
  formatPhoneNumberInput,
  extractRawPhoneNumber,
} from './EditEmployeeModal';

interface EmployeeSelfProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const PRONOUN_OPTIONS = [
  'he/him/his',
  'she/her/hers',
  'they/them/their',
  'ze/zir/zirs',
  'xe/xem/xyr',
  'ey/em/eir',
  'fae/faer/faers',
  'any pronouns',
  'ask me',
];

const inputClass = `mt-1 block w-full ${themeClasses.bg.primary} ${themeClasses.text.primary} border ${themeClasses.border.primary} rounded-md shadow-sm focus:ring-blue-500 focus:border-blue-500`;
const labelClass = `block text-sm font-medium ${themeClasses.text.secondary}`;

/**
 * EmployeeSelfProfileModal — self-editable profile fields ONLY (§1.4).
 * Allowlist mirrors the backend self-strip (§1.3): name fields, pronouns,
 * email, phone, photo, address, emergency contact. No roles, status, dates,
 * IDs, or leave controls — and the PUT payload is built from the allowlist
 * (defense in depth; the server strip is authoritative).
 */
const EmployeeSelfProfileModal: React.FC<EmployeeSelfProfileModalProps> = ({ isOpen, onClose }) => {
  const { user, refreshUser } = useEnhancedAuth();
  // Stable primitives for the load effect (the context value identity is not
  // guaranteed stable across parent re-renders; keying on it would refetch).
  const authUserId = user?.id;
  const authUserEmail = user?.email ?? '';
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [employeeId, setEmployeeId] = useState<string | null>(null);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [middleInitial, setMiddleInitial] = useState('');
  const [preferredName, setPreferredName] = useState('');
  const [pronouns, setPronouns] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [photo, setPhoto] = useState('');
  const [photoPositionX, setPhotoPositionX] = useState(50);
  const [photoPositionY, setPhotoPositionY] = useState(50);
  const [photoScale, setPhotoScale] = useState(100);
  const [photoBackgroundColor, setPhotoBackgroundColor] = useState<string | undefined>(undefined);
  const [address, setAddress] = useState({ street: '', street2: '', city: '', state: '', zipCode: '', country: '' });
  const [emergencyContact, setEmergencyContact] = useState({
    firstName: '',
    lastName: '',
    relationship: '',
    phone: '',
    email: '',
  });

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const emailToFind = authUserEmail;
        let record: Record<string, unknown> | null = null;
        if (emailToFind) {
          const { users } = await adminService.getUsers({ search: emailToFind.trim().toLowerCase(), limit: 1 });
          const match = (users ?? []).find(
            (u: { email?: string }) => (u.email ?? '').toLowerCase() === emailToFind.toLowerCase()
          ) as Record<string, unknown> | undefined;
          record = match ?? null;
        }
        if (cancelled) return;
        if (record) {
          setEmployeeId(String(record.id ?? ''));
          setFirstName(String(record.firstName ?? ''));
          setLastName(String(record.lastName ?? ''));
          setMiddleInitial(String(record.middleInitial ?? ''));
          setPreferredName(String(record.preferredName ?? ''));
          setPronouns(String(record.pronouns ?? ''));
          setEmail(String(record.email ?? ''));
          setPhone(String(record.phone ?? ''));
          setPhoto(String(record.photo ?? ''));
          setPhotoPositionX(Number(record.photoPositionX ?? 50));
          setPhotoPositionY(Number(record.photoPositionY ?? 50));
          setPhotoScale(Number(record.photoScale ?? 100));
          setPhotoBackgroundColor((record.photoBackgroundColor as string | undefined) ?? undefined);
          const addr = (record.address ?? {}) as Record<string, string>;
          setAddress({
            street: addr.street ?? '',
            street2: addr.street2 ?? '',
            city: addr.city ?? '',
            state: addr.state ?? '',
            zipCode: addr.zipCode ?? '',
            country: addr.country ?? '',
          });
          const ec = (record.emergencyContact ?? {}) as Record<string, string>;
          setEmergencyContact({
            firstName: ec.firstName ?? '',
            lastName: ec.lastName ?? '',
            relationship: ec.relationship ?? '',
            phone: ec.phone ?? '',
            email: ec.email ?? '',
          });
        } else if (authUserId) {
          setEmployeeId(authUserId);
          setEmail(authUserEmail);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load profile');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [isOpen, authUserId, authUserEmail]);

  if (!isOpen) return null;

  const handleSave = async () => {
    if (!employeeId) {
      setError('Could not resolve your employee record.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // Allowlisted payload only — privileged keys are never sent (§1.3).
      const payload = {
        firstName,
        lastName,
        middleInitial,
        preferredName,
        pronouns,
        email,
        phone,
        photo,
        photoPositionX,
        photoPositionY,
        photoScale,
        photoBackgroundColor,
        address: {
          street: address.street,
          street2: address.street2,
          city: address.city,
          state: address.state,
          zipCode: address.zipCode,
          country: address.country,
        },
        emergencyContact: {
          firstName: emergencyContact.firstName,
          lastName: emergencyContact.lastName,
          relationship: emergencyContact.relationship,
          phone: emergencyContact.phone,
          email: emergencyContact.email,
        },
      };
      await adminService.updateUser(employeeId, payload);

      // Refresh the header/auth user the same way saveUserTimezone refreshes
      // RoleBasedStorage authUser (§1.4), then revalidate the session.
      try {
        const stored = RoleBasedStorage.getItem('authUser');
        if (stored) {
          const authUser = JSON.parse(stored);
          RoleBasedStorage.setItem(
            'authUser',
            JSON.stringify({
              ...authUser,
              name: preferredName || `${firstName} ${lastName}`.trim() || authUser.name,
              photo: photo || authUser.photo,
            })
          );
        }
      } catch {
        // Storage refresh is best-effort; session revalidation follows.
      }
      try {
        await refreshUser();
      } catch {
        // Session revalidation is best-effort.
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save profile');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {loading && <p className={`text-sm ${themeClasses.text.secondary}`}>Loading your profile…</p>}
      {error && (
        <div className="p-3 rounded-md border border-red-200 bg-red-50 text-red-800 text-sm">{error}</div>
      )}
      {!loading && (
        <>
          <div className={`${themeClasses.bg.card} p-4 rounded-lg`}>
            <h4 className={`text-md font-semibold ${themeClasses.text.primary} mb-4`}>Name</h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="self-first-name" className={labelClass}>First name</label>
                <input
                  id="self-first-name"
                  type="text"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="self-last-name" className={labelClass}>Last name</label>
                <input
                  id="self-last-name"
                  type="text"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="self-middle-initial" className={labelClass}>Middle initial</label>
                <input
                  id="self-middle-initial"
                  type="text"
                  value={middleInitial}
                  onChange={(e) => setMiddleInitial(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="self-preferred-name" className={labelClass}>Preferred name</label>
                <input
                  id="self-preferred-name"
                  type="text"
                  value={preferredName}
                  onChange={(e) => setPreferredName(e.target.value)}
                  className={inputClass}
                  placeholder="Nickname"
                />
              </div>
              <div className="md:col-span-2">
                <label htmlFor="self-pronouns" className={labelClass}>Preferred pronouns</label>
                <select
                  id="self-pronouns"
                  value={pronouns}
                  onChange={(e) => setPronouns(e.target.value)}
                  className={inputClass}
                >
                  <option value="">Select pronouns</option>
                  {PRONOUN_OPTIONS.map((option) => (
                    <option key={option} value={option}>{option}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className={`${themeClasses.bg.card} p-4 rounded-lg`}>
            <h4 className={`text-md font-semibold ${themeClasses.text.primary} mb-4`}>Contact</h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="self-email" className={labelClass}>Email</label>
                <input
                  id="self-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="self-phone" className={labelClass}>Phone</label>
                <input
                  id="self-phone"
                  type="tel"
                  value={formatPhoneNumberInput(phone)}
                  onChange={(e) => setPhone(extractRawPhoneNumber(e.target.value))}
                  className={inputClass}
                  placeholder="(555) 123-4567"
                />
              </div>
            </div>
          </div>

          <div className={`${themeClasses.bg.card} p-4 rounded-lg`}>
            <h4 className={`text-md font-semibold ${themeClasses.text.primary} mb-4`}>Profile photo</h4>
            <PhotoUploadInterface
              photo={photo}
              photoPositionX={photoPositionX}
              photoPositionY={photoPositionY}
              photoScale={photoScale}
              photoBackgroundColor={photoBackgroundColor}
              onPhotoChange={setPhoto}
              onPositionChange={(x, y) => {
                setPhotoPositionX(x);
                setPhotoPositionY(y);
              }}
              onScaleChange={setPhotoScale}
              onBackgroundColorChange={(color) => setPhotoBackgroundColor(color ?? undefined)}
            />
          </div>

          <div className={`${themeClasses.bg.card} p-4 rounded-lg`}>
            <h4 className={`text-md font-semibold ${themeClasses.text.primary} mb-4`}>Address</h4>
            <div className="space-y-4">
              <div>
                <label htmlFor="self-street" className={labelClass}>Street address</label>
                <input
                  id="self-street"
                  type="text"
                  value={address.street}
                  onChange={(e) => setAddress({ ...address, street: e.target.value })}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="self-street2" className={labelClass}>Address line 2</label>
                <input
                  id="self-street2"
                  type="text"
                  value={address.street2}
                  onChange={(e) => setAddress({ ...address, street2: e.target.value })}
                  className={inputClass}
                  placeholder="Apt 4B, Suite 100, etc. (optional)"
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="self-city" className={labelClass}>City</label>
                  <input
                    id="self-city"
                    type="text"
                    value={address.city}
                    onChange={(e) => setAddress({ ...address, city: e.target.value })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor="self-state" className={labelClass}>State</label>
                  <input
                    id="self-state"
                    type="text"
                    value={address.state}
                    onChange={(e) => setAddress({ ...address, state: e.target.value })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor="self-zip" className={labelClass}>ZIP code</label>
                  <input
                    id="self-zip"
                    type="text"
                    value={address.zipCode}
                    onChange={(e) => setAddress({ ...address, zipCode: e.target.value })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor="self-country" className={labelClass}>Country</label>
                  <input
                    id="self-country"
                    type="text"
                    value={address.country}
                    onChange={(e) => setAddress({ ...address, country: e.target.value })}
                    className={inputClass}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className={`${themeClasses.bg.card} p-4 rounded-lg`}>
            <h4 className={`text-md font-semibold ${themeClasses.text.primary} mb-4`}>Emergency contact</h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="self-ec-first" className={labelClass}>Emergency contact first name</label>
                <input
                  id="self-ec-first"
                  type="text"
                  value={emergencyContact.firstName}
                  onChange={(e) => setEmergencyContact({ ...emergencyContact, firstName: e.target.value })}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="self-ec-last" className={labelClass}>Emergency contact last name</label>
                <input
                  id="self-ec-last"
                  type="text"
                  value={emergencyContact.lastName}
                  onChange={(e) => setEmergencyContact({ ...emergencyContact, lastName: e.target.value })}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="self-ec-rel" className={labelClass}>Relationship</label>
                <select
                  id="self-ec-rel"
                  value={emergencyContact.relationship}
                  onChange={(e) => setEmergencyContact({ ...emergencyContact, relationship: e.target.value })}
                  className={inputClass}
                >
                  <option value="">Select relationship</option>
                  <option value="spouse">Spouse</option>
                  <option value="parent">Parent</option>
                  <option value="child">Child</option>
                  <option value="sibling">Sibling</option>
                  <option value="partner">Partner</option>
                  <option value="friend">Friend</option>
                  <option value="other_family">Other Family Member</option>
                  <option value="guardian">Guardian</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div>
                <label htmlFor="self-ec-phone" className={labelClass}>Emergency contact phone</label>
                <input
                  id="self-ec-phone"
                  type="tel"
                  value={formatPhoneNumberInput(emergencyContact.phone)}
                  onChange={(e) =>
                    setEmergencyContact({ ...emergencyContact, phone: extractRawPhoneNumber(e.target.value) })
                  }
                  className={inputClass}
                  placeholder="(555) 123-4567"
                />
              </div>
              <div className="md:col-span-2">
                <label htmlFor="self-ec-email" className={labelClass}>Emergency contact email</label>
                <input
                  id="self-ec-email"
                  type="email"
                  value={emergencyContact.email}
                  onChange={(e) => setEmergencyContact({ ...emergencyContact, email: e.target.value })}
                  className={inputClass}
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-md bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </>
      )}
    </div>
  );
};

export default EmployeeSelfProfileModal;
