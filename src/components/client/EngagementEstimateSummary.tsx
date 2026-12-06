import React from 'react';
import {
  EngagementEstimate,
  fillTemplate,
  formatHours,
  formatMoney,
  getFirstHourLine,
  getLaterHours
} from '../../utils/engagementEstimate';

type TFn = (key: string, params?: any, fallback?: string) => string;

interface Props {
  estimate: EngagementEstimate | null;
  loading?: boolean;
  error?: boolean;
  t: TFn;
  /** Append '*' to the total label (used with an external disclaimer) */
  totalAsterisk?: boolean;
}

const BOX = 'flex flex-col px-3 sm:px-4 py-2 bg-green-100 dark:bg-green-900/30 border border-green-300 dark:border-green-600 rounded-md';
const LINE = 'text-xs text-green-700 dark:text-green-400';
const RULE = 'mt-1 pt-1 border-t border-green-300 dark:border-green-600';

/**
 * Renders a server-computed engagement estimate (or invoice cost snapshot).
 * Pure display: every number comes from the estimate, nothing is recomputed.
 */
const EngagementEstimateSummary: React.FC<Props> = ({ estimate, loading = false, error = false, t, totalAsterisk = false }) => {
  if (loading) {
    return (
      <div className={BOX} role="status" data-testid="estimate-loading">
        <div className={LINE}>{t('scheduler.estimateLoading', undefined, 'Calculating price...')}</div>
      </div>
    );
  }
  if (error || !estimate) {
    return error ? (
      <div className={BOX} role="alert" data-testid="estimate-error">
        <div className="text-xs text-red-700 dark:text-red-400">
          {t('scheduler.estimateError', undefined, 'Could not calculate the price. Please try again.')}
        </div>
      </div>
    ) : null;
  }

  const first = getFirstHourLine(estimate);
  const billableHours =
    estimate.billableHours ?? (estimate.billableMinutes !== undefined ? estimate.billableMinutes / 60 : undefined);
  const tierName = (name: string) => t(`scheduler.tier.${name.toLowerCase()}`, undefined, name);
  const later = getLaterHours(estimate);
  const fe = estimate.firstEngagement;
  const referralApplied = (estimate as EngagementEstimate & { referralRewardApplied?: boolean }).referralRewardApplied === true;

  return (
    <div className={BOX} data-testid="estimate-summary">
      {estimate.baseRate !== undefined && (
        <div className="text-xs text-green-600 dark:text-green-500 mb-1">
          {t('scheduler.baseRate', undefined, 'Base Rate')} ({estimate.rateCategoryName || 'Standard'}): ${estimate.baseRate}/hr
        </div>
      )}
      {billableHours !== undefined && (
        <div className={LINE}>
          {fillTemplate(
            t('scheduler.billedTime', undefined, 'Billed: {hours} hr (1 hr minimum, 15-min increments)'),
            { hours: formatHours(billableHours) }
          )}
        </div>
      )}

      {(first.kind === 'paid' || first.kind === 'free') ? (
        <>
          <div className={`${LINE} font-medium mt-1`}>
            {first.kind === 'paid'
              ? fillTemplate(
                  t('scheduler.firstEngagementHour', undefined, 'First hour of your first engagement: {price}'),
                  { price: first.priceLabel }
                )
              : t('scheduler.firstEngagementHourFree', undefined, 'First hour free')}
          </div>
          {later.hours > 0 && (
            <div className={LINE}>
              {fe?.laterHourRate !== null && fe?.laterHourRate !== undefined
                ? fillTemplate(
                    t('scheduler.laterHoursBase', undefined, 'Remaining {hours}h at base rate (${rate}/hr)'),
                    { hours: formatHours(later.hours), rate: String(fe.laterHourRate) }
                  )
                : fillTemplate(
                    t('scheduler.laterHoursSlot', undefined, 'Remaining {hours}h at time-slot rates'),
                    { hours: formatHours(later.hours) }
                  )}
              {' = '}{formatMoney(later.cost)}
            </div>
          )}
        </>
      ) : (
        <>
          {(estimate.breakdown || []).map((block, idx) => (
            <div key={idx} className={LINE}>
              {block.hours}h {tierName(block.tierName)} @ {block.multiplier}x = {formatMoney(block.cost)}
            </div>
          ))}
          {first.kind === 'legacyComp' && estimate.firstHourDiscount !== undefined && (
            <>
              <div className={`${LINE} ${RULE}`}>
                {t('scheduler.subtotal', undefined, 'Subtotal')}: {formatMoney(estimate.subtotal ?? estimate.total + estimate.firstHourDiscount)}
              </div>
              <div className={`${LINE} font-medium mb-1`}>
                {t('scheduler.firstHourComp', undefined, 'First Hour Comp (New Client)')}:
              </div>
              {estimate.firstHourCompBreakdown?.map((compBlock, idx) => (
                <div key={idx} className={`${LINE} ml-4`}>
                  • {compBlock.hours}h {tierName(compBlock.tierName)} @ {compBlock.multiplier}x = -{formatMoney(compBlock.discount)}
                </div>
              ))}
              {estimate.firstHourCompBreakdown && estimate.firstHourCompBreakdown.length > 1 && (
                <div className={`${LINE} font-medium ml-4`}>
                  {t('scheduler.totalDiscount', undefined, 'Total Discount')}: -{formatMoney(estimate.firstHourDiscount)}
                </div>
              )}
            </>
          )}
        </>
      )}

      {referralApplied && (
        <div className={`${LINE} font-medium mt-1`} data-testid="estimate-referral-reward">
          {t('client.estimate.referralRewardApplied', undefined, 'Referral reward applied to your next invoice')}
        </div>
      )}

      <div className={`text-xs sm:text-sm font-semibold text-green-800 dark:text-green-300 ${RULE}`}>
        {t('scheduler.total', undefined, 'Total')}{totalAsterisk ? '*' : ''}: {formatMoney(estimate.total)}
      </div>
    </div>
  );
};

export default EngagementEstimateSummary;
