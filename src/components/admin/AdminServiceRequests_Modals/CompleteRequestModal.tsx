import React, { useEffect, useState } from 'react';
import { useTheme, themeClasses } from '../../../contexts/ThemeContext';
import { ServiceRequest, ClosureReason } from './types';
import PricingOverridePanel, { StoredPricingOverride } from './PricingOverridePanel';

interface TimeBreakdown {
  isFirstServiceRequest: boolean;
  waivedHours: string;
  standardBillableHours: number;
  premiumBillableHours: number;
  emergencyBillableHours: number;
  totalBillableHours: number;
  // Full billed quantity in minutes (incl. the flat first hour); absent on older responses
  totalMinutes?: number;
  baseRate: number;
  standardRate: number;
  premiumRate: number;
  emergencyRate: number;
  standardCost: number;
  premiumCost: number;
  emergencyCost: number;
  totalCost: number;
  // First-engagement offer (flat first-hour price); absent on older responses
  firstHourCharge?: number;
  // Per-request pricing override (set by an authorized employee); absent when none
  pricingOverride?: StoredPricingOverride | null;
}

interface CompleteRequestModalProps {
  show: boolean;
  selectedRequest: ServiceRequest | null;
  closureReasons: ClosureReason[];
  selectedClosureReasonId: string;
  resolutionSummary: string;
  actualDurationMinutes: string;
  equipmentUsed: string;
  timeBreakdown: TimeBreakdown | null;
  actionLoading: boolean;
  actionError: string | null;
  onClosureReasonIdChange: (reasonId: string) => void;
  onResolutionSummaryChange: (summary: string) => void;
  onActualDurationChange: (duration: string) => void;
  onEquipmentUsedChange: (equipment: string) => void;
  onComplete: () => void;
  onClose: () => void;
  formatDuration: (minutes: number | null) => string;
}

const CompleteRequestModal: React.FC<CompleteRequestModalProps> = ({
  show,
  selectedRequest,
  closureReasons,
  selectedClosureReasonId,
  resolutionSummary,
  actualDurationMinutes,
  equipmentUsed,
  timeBreakdown,
  actionLoading,
  actionError,
  onClosureReasonIdChange,
  onResolutionSummaryChange,
  onActualDurationChange,
  onEquipmentUsedChange,
  onComplete,
  onClose,
  formatDuration
}) => {
  // Fresher breakdown reported by the pricing-override panel (apply/clear/load)
  const [liveBreakdown, setLiveBreakdown] = useState<TimeBreakdown | null>(null);
  const requestId = selectedRequest?.id;
  useEffect(() => { setLiveBreakdown(null); }, [requestId, show]);

  if (!show || !selectedRequest) return null;
  const tb = liveBreakdown ?? timeBreakdown;
  const override = tb?.pricingOverride ?? null;
  // Flat first hour (offer or override): tier hours below only cover time AFTER it
  const hasFlatFirstHour = !!tb && ((tb.firstHourCharge ?? 0) > 0 || !!override);
  const billedHours = tb
    ? (tb.totalMinutes != null ? tb.totalMinutes / 60 : tb.totalBillableHours + (parseFloat(tb.waivedHours) || 0))
    : 0;

  // Check if selected closure reason is "Complete" - only show billing for completed requests
  const selectedReason = closureReasons.find(r => r.id === selectedClosureReasonId);
  const isCompleteReason = selectedReason?.reason?.toLowerCase() === 'complete';

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className={`${themeClasses.bg.card} rounded-lg max-w-2xl w-full max-h-[90vh] overflow-hidden flex flex-col`}>
        <div className="p-6 overflow-y-auto flex-1">
          <h2 className={`text-xl font-bold ${themeClasses.text.primary} mb-4`}>
            Complete Service Request
          </h2>

          <p className={`text-sm ${themeClasses.text.secondary} mb-4`}>
            Complete and close service request <span className="font-mono">{selectedRequest.request_number}</span>
          </p>

          {actionError && (
            <div className="mb-4 p-3 bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 rounded-lg text-sm">
              {actionError}
            </div>
          )}

          {/* Closure Reason */}
          <div className="mb-4">
            <label className={`block text-sm font-medium ${themeClasses.text.secondary} mb-2`}>
              Closure Reason <span className="text-red-500">*</span>
            </label>
            <select
              value={selectedClosureReasonId}
              onChange={(e) => onClosureReasonIdChange(e.target.value)}
              className={`w-full px-3 py-2 rounded-lg ${themeClasses.input}`}
            >
              <option value="">-- Select Closure Reason --</option>
              {closureReasons.map((reason) => (
                <option key={reason.id} value={reason.id}>
                  {reason.reason} {reason.description && `- ${reason.description}`}
                </option>
              ))}
            </select>
          </div>

          {/* Resolution Summary */}
          <div className="mb-4">
            <label className={`block text-sm font-medium ${themeClasses.text.secondary} mb-2`}>
              Resolution Summary <span className="text-red-500">*</span>
            </label>
            <textarea
              value={resolutionSummary}
              onChange={(e) => onResolutionSummaryChange(e.target.value)}
              placeholder="Describe what was done to resolve this service request..."
              rows={4}
              className={`w-full px-3 py-2 rounded-lg ${themeClasses.input} resize-none`}
            />
          </div>

          {/* Actual Duration */}
          <div className="mb-4">
            <label className={`block text-sm font-medium ${themeClasses.text.secondary} mb-2`}>
              Actual Duration (minutes)
            </label>
            <div className={`px-3 py-2 rounded-lg ${themeClasses.bg.secondary} border ${themeClasses.border}`}>
              <p className={`text-lg font-semibold ${themeClasses.text.primary}`}>
                {actualDurationMinutes || '0'} minutes
              </p>
              {actualDurationMinutes && parseFloat(actualDurationMinutes) > 0 && (
                <p className={`text-xs ${themeClasses.text.muted} mt-1`}>
                  ({formatDuration(parseFloat(actualDurationMinutes))})
                </p>
              )}
            </div>
            {tb && isCompleteReason && (
              <div className={`mt-3 p-3 rounded-lg ${themeClasses.bg.secondary} border ${themeClasses.border}`}>
                {/* Total Time Calculation */}
                <div className={`mb-3 pb-3 border-b ${themeClasses.border}`}>
                  <p className={`text-sm font-medium ${themeClasses.text.primary} mb-2`}>
                    Time Calculation:
                  </p>
                  <div className="space-y-1 text-xs">
                    <div className="flex justify-between">
                      <span className={themeClasses.text.secondary}>Total time tracked:</span>
                      <span className={`font-semibold ${themeClasses.text.primary}`}>
                        {(tb.totalBillableHours + parseFloat(tb.waivedHours)).toFixed(2)} hours
                      </span>
                    </div>
                    {((tb.firstHourCharge ?? 0) > 0 || override) && (
                      <div className="flex justify-between">
                        <span className="text-green-600 dark:text-green-400">
                          {override ? 'First hour (price overridden):' : 'First hour of first engagement (flat price):'}
                        </span>
                        <span className="font-semibold text-green-600 dark:text-green-400">
                          ${(tb.firstHourCharge ?? 0).toFixed(2)}
                        </span>
                      </div>
                    )}
                    {!override && !((tb.firstHourCharge ?? 0) > 0) && tb.isFirstServiceRequest && parseFloat(tb.waivedHours) > 0 && (
                      <div className="flex justify-between">
                        <span className="text-green-600 dark:text-green-400">
                          First hour of first engagement (flat price, no charge):
                        </span>
                        <span className="font-semibold text-green-600 dark:text-green-400">
                          -{tb.waivedHours} hours
                        </span>
                      </div>
                    )}
                    <div className={`flex justify-between pt-1 border-t ${themeClasses.border}`}>
                      <span className={`font-semibold ${themeClasses.text.primary}`}>Billable time:</span>
                      <span className={`font-bold ${themeClasses.text.primary}`}>
                        {(hasFlatFirstHour ? billedHours : tb.totalBillableHours).toFixed(2)} hours
                      </span>
                    </div>
                  </div>
                </div>

                {/* Billable hours breakdown by tier */}
                <p className={`text-sm font-medium ${themeClasses.text.primary} mb-2`}>
                  {hasFlatFirstHour ? 'Billable hours by rate tier (after the first hour):' : 'Billable Hours by Rate Tier:'}
                </p>
                {hasFlatFirstHour && (
                  <p className={`text-xs ${themeClasses.text.muted} mb-2`}>
                    The first hour is covered by the flat price above.
                  </p>
                )}
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div className="text-center">
                    <div className={`${themeClasses.text.secondary} mb-1`}>Standard</div>
                    <div className={`font-bold ${themeClasses.text.primary}`}>
                      {tb.standardBillableHours.toFixed(2)} hrs
                    </div>
                    <div className={`text-xs ${themeClasses.text.muted}`}>1.0x rate</div>
                  </div>
                  <div className="text-center">
                    <div className={`${themeClasses.text.secondary} mb-1`}>Premium</div>
                    <div className={`font-bold ${themeClasses.text.primary}`}>
                      {tb.premiumBillableHours.toFixed(2)} hrs
                    </div>
                    <div className={`text-xs ${themeClasses.text.muted}`}>1.5x rate</div>
                  </div>
                  <div className="text-center">
                    <div className={`${themeClasses.text.secondary} mb-1`}>Emergency</div>
                    <div className={`font-bold ${themeClasses.text.primary}`}>
                      {tb.emergencyBillableHours.toFixed(2)} hrs
                    </div>
                    <div className={`text-xs ${themeClasses.text.muted}`}>2.0x rate</div>
                  </div>
                </div>
                <div className={`mt-2 pt-2 border-t ${themeClasses.border} text-center`}>
                  <span className={`text-xs ${themeClasses.text.secondary}`}>Total Billable: </span>
                  <span className={`text-sm font-bold ${themeClasses.text.primary}`}>
                    {(hasFlatFirstHour ? billedHours : tb.totalBillableHours).toFixed(2)} hours
                  </span>
                  {hasFlatFirstHour && (
                    <span className={`block text-xs ${themeClasses.text.muted}`}>
                      (first hour flat + {tb.totalBillableHours.toFixed(2)} hrs at tier rates)
                    </span>
                  )}
                </div>

                {/* Cost Breakdown */}
                <div className={`mt-4 pt-4 border-t ${themeClasses.border}`}>
                  <p className={`text-sm font-medium ${themeClasses.text.primary} mb-3`}>
                    Cost Breakdown:
                  </p>
                  <div className="space-y-2 text-xs">
                    {/* First hour of first engagement (flat price) */}
                    {((tb.firstHourCharge ?? 0) > 0 || override) && (
                      <div className="flex justify-between items-center">
                        <span className={themeClasses.text.secondary}>
                          {override ? 'First hour (price overridden)' : 'First hour of your first engagement'}
                        </span>
                        <span className={`font-semibold ${themeClasses.text.primary}`}>
                          ${(tb.firstHourCharge ?? 0).toFixed(2)}
                        </span>
                      </div>
                    )}
                    {/* Standard Cost */}
                    {tb.standardBillableHours > 0 && (
                      <div className="flex justify-between items-center">
                        <span className={themeClasses.text.secondary}>
                          Standard ({tb.standardBillableHours.toFixed(2)} hrs × ${tb.standardRate.toFixed(2)})
                        </span>
                        <span className={`font-semibold ${themeClasses.text.primary}`}>
                          ${tb.standardCost.toFixed(2)}
                        </span>
                      </div>
                    )}
                    {/* Premium Cost */}
                    {tb.premiumBillableHours > 0 && (
                      <div className="flex justify-between items-center">
                        <span className={themeClasses.text.secondary}>
                          Premium ({tb.premiumBillableHours.toFixed(2)} hrs × ${tb.premiumRate.toFixed(2)})
                        </span>
                        <span className={`font-semibold ${themeClasses.text.primary}`}>
                          ${tb.premiumCost.toFixed(2)}
                        </span>
                      </div>
                    )}
                    {/* Emergency Cost */}
                    {tb.emergencyBillableHours > 0 && (
                      <div className="flex justify-between items-center">
                        <span className={themeClasses.text.secondary}>
                          Emergency ({tb.emergencyBillableHours.toFixed(2)} hrs × ${tb.emergencyRate.toFixed(2)})
                        </span>
                        <span className={`font-semibold ${themeClasses.text.primary}`}>
                          ${tb.emergencyCost.toFixed(2)}
                        </span>
                      </div>
                    )}
                  </div>
                  {override && (
                    <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                      Price overridden by {override.setByName || 'an employee'}: {override.reason}
                    </p>
                  )}
                  {/* Total Cost */}
                  <div className={`mt-3 pt-3 border-t ${themeClasses.border} flex justify-between items-center`}>
                    <span className={`text-sm font-bold ${themeClasses.text.primary}`}>Total Cost:</span>
                    <span className={`text-lg font-bold text-teal-600 dark:text-teal-400`}>
                      ${tb.totalCost.toFixed(2)}
                    </span>
                  </div>
                </div>

                <PricingOverridePanel requestId={selectedRequest.id} onBreakdownChange={(d) => setLiveBreakdown(d)} />
              </div>
            )}
          </div>

          {/* Equipment Used */}
          <div className="mb-6">
            <label className={`block text-sm font-medium ${themeClasses.text.secondary} mb-2`}>
              Equipment/Materials Used (Optional)
            </label>
            <textarea
              value={equipmentUsed}
              onChange={(e) => onEquipmentUsedChange(e.target.value)}
              placeholder="List any equipment or materials used..."
              rows={3}
              className={`w-full px-3 py-2 rounded-lg ${themeClasses.input} resize-none`}
            />
          </div>

          <div className="flex space-x-3">
            <button
              onClick={onComplete}
              disabled={!selectedClosureReasonId || !resolutionSummary || actionLoading}
              className="flex-1 px-4 py-2 bg-teal-600 text-white rounded-lg hover:bg-teal-700 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {actionLoading ? 'Completing...' : 'Complete Request'}
            </button>
            <button
              onClick={onClose}
              disabled={actionLoading}
              className={`flex-1 px-4 py-2 ${themeClasses.bg.secondary} ${themeClasses.text.primary} rounded-lg hover:opacity-80 disabled:opacity-50`}
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default CompleteRequestModal;
