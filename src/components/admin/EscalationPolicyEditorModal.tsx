import React, { useState, useEffect } from 'react';
import { X, Save, AlertTriangle, Plus, Trash2, Clock, Users, Bell, ChevronUp, ChevronDown } from 'lucide-react';
import { themeClasses } from '../../contexts/ThemeContext';
import { apiService } from '../../services/apiService';

export interface EscalationStep {
  order: number;
  wait_minutes: number;
  escalate_to_roles: string[];
  notify_email: boolean;
  notify_sms: boolean;
  notify_websocket: boolean;
}

export interface EscalationPolicy {
  id?: number;
  policy_name: string;
  description?: string;
  trigger_severity: string[];
  trigger_after_minutes: number;
  escalation_steps: EscalationStep[];
  enabled: boolean;
}

interface RoleOption { name: string; display_name?: string }

interface EscalationPolicyEditorModalProps {
  policy: EscalationPolicy | null;
  onClose: () => void;
  onSave: () => void;
}

// Limits mirror backend/services/escalationSteps.js (MAX_ESCALATION_STEPS / MAX_WAIT_MINUTES).
export const MAX_STEPS = 10;
export const MAX_WAIT_MINUTES = 10080;
const SEVERITIES = ['critical', 'high', 'medium', 'low'];

const clampInt = (raw: string, min: number, max: number): number => {
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
};

const renumber = (steps: EscalationStep[]): EscalationStep[] => steps.map((s, i) => ({ ...s, order: i + 1 }));

const newStep = (order: number): EscalationStep => ({
  order, wait_minutes: order === 1 ? 0 : 30, escalate_to_roles: [], notify_email: true, notify_sms: false, notify_websocket: true,
});

const defaultPolicy: Omit<EscalationPolicy, 'id'> = {
  policy_name: '',
  description: '',
  trigger_severity: ['critical', 'high'],
  trigger_after_minutes: 30,
  escalation_steps: [newStep(1)],
  enabled: true,
};

/** Per-step inline errors (index -> messages) plus form-level errors. Role names must come from the fetched list. */
export function validatePolicy(p: Omit<EscalationPolicy, 'id'>, roleNames: string[]): { form: string[]; steps: Record<number, string[]> } {
  const form: string[] = [];
  const steps: Record<number, string[]> = {};
  if (!p.policy_name.trim()) form.push('Policy name is required');
  else if (p.policy_name.trim().length > 100) form.push('Policy name must be 100 characters or fewer');
  if (p.trigger_severity.length === 0) form.push('Select at least one severity');
  if (p.trigger_after_minutes < 1) form.push('Trigger time must be at least 1 minute');
  if (p.escalation_steps.length === 0) form.push('At least one escalation step is required');
  if (p.escalation_steps.length > MAX_STEPS) form.push(`At most ${MAX_STEPS} steps are allowed`);
  p.escalation_steps.forEach((s, i) => {
    const e: string[] = [];
    if (s.escalate_to_roles.length === 0) e.push('Select at least one role');
    if (s.escalate_to_roles.some(r => !roleNames.includes(r))) e.push('This step references a role that no longer exists; deselect it');
    if (!s.notify_email && !s.notify_sms && !s.notify_websocket) e.push('Enable at least one notification channel');
    if (s.wait_minutes < 0 || s.wait_minutes > MAX_WAIT_MINUTES) e.push(`Wait must be between 0 and ${MAX_WAIT_MINUTES} minutes`);
    if (e.length) steps[i] = e;
  });
  return { form, steps };
}

const EscalationPolicyEditorModal: React.FC<EscalationPolicyEditorModalProps> = ({ policy, onClose, onSave }) => {
  const [formData, setFormData] = useState<Omit<EscalationPolicy, 'id'>>(policy || defaultPolicy);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [rolesLoaded, setRolesLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (policy) setFormData(policy);
  }, [policy]);

  useEffect(() => {
    let cancelled = false;
    apiService.get<{ data?: RoleOption[] }>('/admin/roles')
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res?.data) ? res.data.filter(r => r && typeof r.name === 'string') : [];
        setRoles(list);
        setRolesLoaded(true);
      })
      .catch(() => { if (!cancelled) setError('Could not load roles'); });
    return () => { cancelled = true; };
  }, []);

  const roleNames = roles.map(r => r.name);
  const validation = validatePolicy(formData, roleNames);
  const hasErrors = validation.form.length > 0 || Object.keys(validation.steps).length > 0;

  const setSteps = (steps: EscalationStep[]) => setFormData({ ...formData, escalation_steps: renumber(steps) });
  const updateStep = (i: number, patch: Partial<EscalationStep>) =>
    setSteps(formData.escalation_steps.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));

  const toggleRole = (i: number, role: string) => {
    const cur = formData.escalation_steps[i].escalate_to_roles;
    updateStep(i, { escalate_to_roles: cur.includes(role) ? cur.filter(r => r !== role) : [...cur, role] });
  };

  const handleSeverityToggle = (severity: string) => {
    const next = formData.trigger_severity.includes(severity)
      ? formData.trigger_severity.filter(s => s !== severity)
      : [...formData.trigger_severity, severity];
    setFormData({ ...formData, trigger_severity: next });
  };

  const addStep = () => {
    if (formData.escalation_steps.length >= MAX_STEPS) return;
    setSteps([...formData.escalation_steps, newStep(formData.escalation_steps.length + 1)]);
  };

  const removeStep = (i: number) => setSteps(formData.escalation_steps.filter((_, idx) => idx !== i));

  const moveStep = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= formData.escalation_steps.length) return;
    const steps = [...formData.escalation_steps];
    [steps[i], steps[j]] = [steps[j], steps[i]];
    setSteps(steps);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (hasErrors || !rolesLoaded) return;

    setSaving(true);
    setError(null);
    const body = {
      policy_name: formData.policy_name.trim(),
      description: formData.description || '',
      trigger_severity: formData.trigger_severity,
      trigger_after_minutes: formData.trigger_after_minutes,
      enabled: formData.enabled,
      escalation_steps: formData.escalation_steps.map((s, i) => ({
        order: i + 1,
        wait_minutes: i === 0 ? 0 : s.wait_minutes,
        escalate_to_roles: s.escalate_to_roles,
        notify_email: s.notify_email,
        notify_sms: s.notify_sms,
        notify_websocket: s.notify_websocket,
      })),
    };
    try {
      if (policy?.id) await apiService.put(`/admin/alerts/escalation-policies/${policy.id}`, body);
      else await apiService.post('/admin/alerts/escalation-policies', body);
      onSave();
    } catch (err) {
      console.error('Failed to save escalation policy:', err);
      setError(err instanceof Error && err.message ? err.message : 'Failed to save escalation policy');
      setSaving(false);
    }
  };

  const field = `block w-full rounded-md shadow-sm px-3 py-2 min-h-[40px] focus:ring-blue-500 focus:border-blue-500 ${themeClasses.bg.card} ${themeClasses.text.primary} border ${themeClasses.border.secondary}`;
  const label = `block text-sm font-medium ${themeClasses.text.secondary} mb-2`;
  const iconBtn = `p-2 min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded ${themeClasses.bg.hover} disabled:opacity-40`;
  const cannotSave = saving || !rolesLoaded || !formData.policy_name.trim();

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-2 sm:p-4" role="dialog" aria-modal="true" aria-label="Escalation policy editor">
      <div className={`${themeClasses.bg.modal} rounded-lg shadow-xl max-w-4xl w-full max-h-[95vh] overflow-hidden flex flex-col`}>
        <div className={`px-4 sm:px-6 py-4 border-b ${themeClasses.border.primary} flex items-center justify-between gap-2`}>
          <div className="flex items-center min-w-0">
            <AlertTriangle className="w-6 h-6 text-orange-500 mr-3 flex-shrink-0" />
            <div className="min-w-0">
              <h2 className={`text-lg sm:text-xl font-semibold ${themeClasses.text.primary}`}>
                {policy ? 'Edit Escalation Policy' : 'New Escalation Policy'}
              </h2>
              <p className={`text-sm ${themeClasses.text.tertiary}`}>Configure automatic escalation for unacknowledged alerts</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`${iconBtn} ${themeClasses.text.tertiary}`}>
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto" noValidate>
          <div className="p-4 sm:p-6 space-y-6">
            {error && (
              <div role="alert" className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4 flex items-start">
                <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400 mr-2 flex-shrink-0 mt-0.5" />
                <p className="text-sm text-red-800 dark:text-red-200">{error}</p>
              </div>
            )}
            {showErrors && validation.form.length > 0 && (
              <ul data-testid="form-errors" className="text-sm text-red-700 dark:text-red-300 list-disc pl-5">
                {validation.form.map(m => <li key={m}>{m}</li>)}
              </ul>
            )}

            <div className="space-y-4">
              <h3 className={`text-lg font-medium ${themeClasses.text.primary}`}>Basic Information</h3>
              <div>
                <label htmlFor="esc-name" className={label}>Policy Name</label>
                <input id="esc-name" type="text" maxLength={100} value={formData.policy_name}
                  onChange={(e) => setFormData({ ...formData, policy_name: e.target.value })}
                  className={field} placeholder="e.g., Critical Alert Escalation" />
              </div>
              <div>
                <label htmlFor="esc-desc" className={label}>Description (Optional)</label>
                <textarea id="esc-desc" rows={2} maxLength={2000} value={formData.description || ''}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  className={field} placeholder="Describe when this policy applies..." />
              </div>
            </div>

            <div className="space-y-4">
              <h3 className={`text-lg font-medium ${themeClasses.text.primary}`}>Trigger Conditions</h3>
              <div>
                <span className={label}>Trigger for Severity Levels</span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {SEVERITIES.map(sev => (
                    <label key={sev} className={`flex items-center p-3 min-h-[44px] rounded-lg border-2 cursor-pointer ${
                      formData.trigger_severity.includes(sev) ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20' : `${themeClasses.border.secondary} ${themeClasses.bg.card}`}`}>
                      <input type="checkbox" checked={formData.trigger_severity.includes(sev)} onChange={() => handleSeverityToggle(sev)}
                        className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 mr-2" />
                      <span className={`text-sm font-medium capitalize ${themeClasses.text.primary}`}>{sev}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <label htmlFor="esc-trigger" className={label}>Trigger After (minutes unacknowledged)</label>
                <div className="flex items-center">
                  <Clock className="w-5 h-5 text-gray-400 mr-2" />
                  <input id="esc-trigger" type="number" inputMode="numeric" min={1} max={MAX_WAIT_MINUTES} value={formData.trigger_after_minutes}
                    onChange={(e) => setFormData({ ...formData, trigger_after_minutes: clampInt(e.target.value, 1, MAX_WAIT_MINUTES) })}
                    className={`${field} !w-32`} />
                  <span className={`ml-2 text-sm ${themeClasses.text.primary}`}>minutes</span>
                </div>
                <p className={`text-xs ${themeClasses.text.tertiary} mt-1`}>Step 1 fires this long after the alert is raised.</p>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className={`text-lg font-medium ${themeClasses.text.primary}`}>Escalation Steps</h3>
                <button type="button" onClick={addStep} disabled={formData.escalation_steps.length >= MAX_STEPS}
                  className="flex items-center px-3 py-2 min-h-[40px] text-sm bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50">
                  <Plus className="w-4 h-4 mr-1" /> Add Step
                </button>
              </div>
              <p className={`text-sm ${themeClasses.text.tertiary}`}>
                Each step notifies the selected roles. Later steps fire after their wait if the alert is still unacknowledged (up to {MAX_STEPS} steps).
              </p>

              <div className="space-y-4">
                {formData.escalation_steps.map((step, i) => (
                  <div key={i} data-testid={`step-${i + 1}`} className={`${themeClasses.bg.card} border-2 ${themeClasses.border.primary} rounded-lg p-3 sm:p-4`}>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-3 py-1 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 text-sm font-medium rounded">Step {step.order}</span>
                        {i > 0 && (
                          <label className="flex items-center">
                            <Clock className="w-4 h-4 text-gray-400 mr-1" />
                            <input type="number" inputMode="numeric" min={0} max={MAX_WAIT_MINUTES} value={step.wait_minutes}
                              aria-label={`Step ${step.order} wait minutes`}
                              onChange={(e) => updateStep(i, { wait_minutes: clampInt(e.target.value, 0, MAX_WAIT_MINUTES) })}
                              className={`w-24 rounded-md shadow-sm px-2 py-2 min-h-[40px] text-sm ${themeClasses.bg.card} ${themeClasses.text.primary} border ${themeClasses.border.secondary}`} />
                            <span className={`ml-1 text-sm ${themeClasses.text.tertiary}`}>min after previous</span>
                          </label>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <button type="button" className={`${iconBtn} ${themeClasses.text.secondary}`} aria-label={`Move step ${step.order} up`}
                          disabled={i === 0} onClick={() => moveStep(i, -1)}><ChevronUp className="w-4 h-4" /></button>
                        <button type="button" className={`${iconBtn} ${themeClasses.text.secondary}`} aria-label={`Move step ${step.order} down`}
                          disabled={i === formData.escalation_steps.length - 1} onClick={() => moveStep(i, 1)}><ChevronDown className="w-4 h-4" /></button>
                        <button type="button" className={`${iconBtn} text-red-600 dark:text-red-400`} aria-label={`Remove step ${step.order}`}
                          disabled={formData.escalation_steps.length <= 1} onClick={() => removeStep(i)}><Trash2 className="w-4 h-4" /></button>
                      </div>
                    </div>

                    <div className="mb-4">
                      <span className={`flex items-center text-sm font-medium ${themeClasses.text.secondary} mb-2`}><Users className="w-4 h-4 mr-1" /> Escalate to Roles</span>
                      <div className="grid grid-cols-1 min-[420px]:grid-cols-2 md:grid-cols-4 gap-2">
                        {roles.map(role => (
                          <label key={role.name} className={`flex items-center p-2 min-h-[40px] rounded border cursor-pointer ${
                            step.escalate_to_roles.includes(role.name) ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20' : `${themeClasses.border.secondary} ${themeClasses.bg.card}`}`}>
                            <input type="checkbox" checked={step.escalate_to_roles.includes(role.name)} onChange={() => toggleRole(i, role.name)}
                              aria-label={`Step ${step.order} role ${role.display_name || role.name}`}
                              className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 mr-2" />
                            <span className={`text-xs font-medium ${themeClasses.text.primary}`}>{role.display_name || role.name}</span>
                          </label>
                        ))}
                      </div>
                      {rolesLoaded && roles.length === 0 && <p className={`text-xs ${themeClasses.text.tertiary} mt-1`}>No roles available.</p>}
                    </div>

                    <div>
                      <span className={`flex items-center text-sm font-medium ${themeClasses.text.secondary} mb-2`}><Bell className="w-4 h-4 mr-1" /> Notification Channels</span>
                      <div className="flex flex-wrap gap-4">
                        {([['notify_email', 'Email'], ['notify_sms', 'SMS'], ['notify_websocket', 'Real-time Dashboard']] as const).map(([key, text]) => (
                          <label key={key} className="flex items-center min-h-[40px]">
                            <input type="checkbox" checked={step[key]} onChange={(e) => updateStep(i, { [key]: e.target.checked })}
                              aria-label={`Step ${step.order} ${text}`} className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 mr-2" />
                            <span className={`text-sm ${themeClasses.text.primary}`}>{text}</span>
                          </label>
                        ))}
                      </div>
                    </div>

                    {showErrors && validation.steps[i] && (
                      <ul role="alert" data-testid={`step-errors-${i + 1}`} className="mt-3 text-sm text-red-700 dark:text-red-300 list-disc pl-5">
                        {validation.steps[i].map(m => <li key={m}>{m}</li>)}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className={`${themeClasses.bg.card} border ${themeClasses.border.primary} rounded-lg p-4`}>
              <label className="flex items-center justify-between cursor-pointer gap-3">
                <div>
                  <span className={`text-sm font-medium ${themeClasses.text.primary}`}>Enable Policy</span>
                  <p className={`text-xs ${themeClasses.text.tertiary} mt-1`}>Temporarily disable this policy without deleting it</p>
                </div>
                <input type="checkbox" checked={formData.enabled} aria-label="Enable policy"
                  onChange={(e) => setFormData({ ...formData, enabled: e.target.checked })}
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 h-5 w-5" />
              </label>
            </div>
          </div>

          <div className={`px-4 sm:px-6 py-4 border-t ${themeClasses.border.primary} flex flex-wrap items-center justify-end gap-3 ${themeClasses.bg.secondary}`}>
            <button type="button" onClick={onClose}
              className={`px-4 py-2 min-h-[40px] text-sm font-medium rounded-md ${themeClasses.text.secondary} ${themeClasses.bg.card} border ${themeClasses.border.secondary}`}>
              Cancel
            </button>
            <button type="submit" disabled={cannotSave}
              className={`inline-flex items-center px-4 py-2 min-h-[40px] text-sm font-medium rounded-md text-white ${cannotSave ? 'bg-gray-400 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-700'}`}>
              <Save className="w-4 h-4 mr-2" /> {saving ? 'Saving...' : 'Save Policy'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default EscalationPolicyEditorModal;
