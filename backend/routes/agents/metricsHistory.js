import {
  isRangeRequest,
  parseRangeParams,
  chooseBucketForSpan,
  MAX_RANGE_POINTS,
} from '../../utils/metricsRange.js';

// Temperature columns for the aggregated (date_bin) queries; raw mode gets them through SELECT *.
// MAX keeps each bucket's peak so spikes survive.
// NULLIF: ingest stores 0 when a host reports no temperature; report that as missing.
const AGGREGATED_TEMPERATURE_COLUMNS = `
          MAX(NULLIF(highest_temperature_c, 0)) AS highest_temperature_c,
          MAX(NULLIF(cpu_temperature_c, 0)) AS cpu_temperature_c,
          MAX(NULLIF(gpu_temperature_c, 0)) AS gpu_temperature_c,
          MAX(NULLIF(motherboard_temperature_c, 0)) AS motherboard_temperature_c`;

/**
 * Handler factory for GET /api/agents/:agent_id/metrics/history.
 * Dependencies are injected so the handler is unit-testable without a database.
 *
 * Two modes:
 *  - legacy (`hours`, `metric_type`): unchanged behaviour, window ending now.
 *  - range  (`from` / `to` / `before` [+ `hours`]): absolute window, aggregation chosen
 *    from the requested span, clamped to the device's data, with metadata.
 */
export function createMetricsHistoryHandler({ query, logger }) {
  return async function getMetricsHistory(req, res) {
    try {
      const { agent_id } = req.params;
      const { hours = 24 } = req.query;
      const isEmployee = req.user.role !== 'customer' && req.user.role !== 'client';

      // Verify access to this agent (authorization unchanged)
      let accessCheckQuery = `
        SELECT business_id FROM agent_devices
        WHERE id = $1 AND soft_delete = false
      `;
      const accessParams = [agent_id];

      if (!isEmployee) {
        accessCheckQuery += ' AND business_id = $2';
        accessParams.push(req.user.business_id);
      }

      const accessResult = await query(accessCheckQuery, accessParams);

      if (accessResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'Agent not found or access denied',
          code: 'AGENT_NOT_FOUND'
        });
      }

      if (isRangeRequest(req.query)) {
        return await respondWithRange(req, res, agent_id);
      }

      // Determine aggregation interval based on time range for performance optimization
      // This reduces payload size by 93-98% for longer time ranges
      const hoursInt = parseInt(hours);
      let aggregationInterval = null;
      let expectedPoints = 0;

      if (hoursInt <= 24) {
        // 1-24 hours: Raw 1-minute data (up to 1,440 points)
        aggregationInterval = null;
        expectedPoints = hoursInt * 60;
      } else if (hoursInt <= 168) {
        // 1-7 days: 5-minute averages (up to 2,016 points for 7 days)
        aggregationInterval = '5 minutes';
        expectedPoints = (hoursInt * 60) / 5;
      } else {
        // 7-30 days: 15-minute averages (up to 2,880 points for 30 days)
        aggregationInterval = '15 minutes';
        expectedPoints = (hoursInt * 60) / 15;
      }

      // Fetch metrics history with intelligent aggregation
      // Only select columns needed for charts (usage percentages and temperatures)
      // This reduces payload from 70+ columns to a handful
      let metricsQuery;

      if (aggregationInterval) {
        // Aggregated data with time-bucketing using date_bin() for custom intervals
        metricsQuery = `
          SELECT
            date_bin('${aggregationInterval}'::interval, collected_at, TIMESTAMP '2000-01-01') as collected_at,
            ROUND(AVG(cpu_percent)::numeric, 2) as cpu_percent,
            ROUND(AVG(memory_percent)::numeric, 2) as memory_percent,
            ROUND(AVG(disk_percent)::numeric, 2) as disk_percent,${AGGREGATED_TEMPERATURE_COLUMNS}
          FROM agent_metrics
          WHERE agent_device_id = $1
            AND collected_at >= NOW() - INTERVAL '${hoursInt} hours'
          GROUP BY date_bin('${aggregationInterval}'::interval, collected_at, TIMESTAMP '2000-01-01')
          ORDER BY collected_at ASC
        `;
      } else {
        // Raw data for short time ranges (1-24 hours) - return ALL columns for full metric display
        metricsQuery = `
          SELECT *
          FROM agent_metrics
          WHERE agent_device_id = $1
            AND collected_at >= NOW() - INTERVAL '${hoursInt} hours'
          ORDER BY collected_at ASC
        `;
      }

      const metricsResult = await query(metricsQuery, [agent_id]);

      // If using aggregation, also fetch the latest full metric for overview display
      // (aggregated data doesn't include patch status, EOL info, disk health, etc.)
      let latestMetric = null;
      if (aggregationInterval) {
        const latestMetricResult = await query(
          `SELECT * FROM agent_metrics
           WHERE agent_device_id = $1
           ORDER BY collected_at DESC
           LIMIT 1`,
          [agent_id]
        );
        latestMetric = latestMetricResult.rows[0] || null;
      }

      // Log performance metrics for monitoring
      const actualPoints = metricsResult.rows.length;
      const reductionPercent = expectedPoints > 0
        ? Math.round((1 - actualPoints / (hoursInt * 60)) * 100)
        : 0;

      logger.debug(`📊 Metrics query for agent ${agent_id}: ${hoursInt}h range, ` +
                  `${aggregationInterval ? aggregationInterval + ' aggregation' : 'raw data'}, ` +
                  `${actualPoints} points returned (${reductionPercent}% reduction)`);


      res.json({
        success: true,
        data: {
          metrics: metricsResult.rows,
          latest_metric: latestMetric, // Full metric data for overview (null if no aggregation)
          count: metricsResult.rows.length,
          time_range_hours: hoursInt,
          aggregation_interval: aggregationInterval || 'raw',
          payload_reduction_percent: reductionPercent
        }
      });

    } catch (error) {
      logger.error('Get metrics history error:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to fetch metrics history',
        error: process.env.NODE_ENV === 'development' ? error.message : undefined
      });
    }
  };

  async function respondWithRange(req, res, agentId) {
    const parsed = parseRangeParams(req.query);
    if (parsed.error) {
      return res.status(400).json({
        success: false,
        message: parsed.error,
        code: 'INVALID_RANGE'
      });
    }

    // Data bounds for this device (min/max on (agent_device_id, collected_at) are index-friendly)
    const boundsResult = await query(
      `SELECT MIN(collected_at) AS earliest, MAX(collected_at) AS latest
       FROM agent_metrics WHERE agent_device_id = $1`,
      [agentId]
    );
    const bounds = boundsResult.rows[0] || {};
    const earliestMs = bounds.earliest ? new Date(bounds.earliest).getTime() : null;
    const latestMs = bounds.latest ? new Date(bounds.latest).getTime() : null;

    const toMs = parsed.toMs;
    // Clamp the start to the device's first sample so the span (and bucket) reflect real data
    const fromMs = earliestMs !== null ? Math.max(parsed.fromMs, earliestMs) : parsed.fromMs;
    const toIso = (ms) => (ms === null ? null : new Date(ms).toISOString());

    const meta = {
      earliest_available: toIso(earliestMs),
      latest_available: toIso(latestMs),
    };

    // Nothing to return: no data at all, or the window is entirely before/after the data
    if (earliestMs === null || fromMs >= toMs || fromMs > latestMs) {
      return res.json({
        success: true,
        data: {
          metrics: [],
          latest_metric: null,
          count: 0,
          range: { from: toIso(fromMs), to: toIso(toMs) },
          aggregation_interval: 'raw',
          bucket_seconds: 60,
          ...meta,
        }
      });
    }

    // Bucket chosen from the REQUESTED span (not the clamped one) so a chunk keeps a
    // predictable resolution even when it only partially overlaps the device's data.
    const { interval, bucketSeconds, raw } = chooseBucketForSpan(parsed.spanHours);
    let sql;
    if (raw) {
      sql = `
        SELECT *
        FROM agent_metrics
        WHERE agent_device_id = $1 AND collected_at >= $2::timestamptz AND collected_at < $3::timestamptz
        ORDER BY collected_at ASC
        LIMIT $4`;
    } else {
      // interval comes from a fixed internal ladder (never from user input)
      sql = `
        SELECT
          date_bin('${interval}'::interval, collected_at, TIMESTAMP '2000-01-01') AS collected_at,
          ROUND(AVG(cpu_percent)::numeric, 2) AS cpu_percent,
          ROUND(AVG(memory_percent)::numeric, 2) AS memory_percent,
          ROUND(AVG(disk_percent)::numeric, 2) AS disk_percent,${AGGREGATED_TEMPERATURE_COLUMNS}
        FROM agent_metrics
        WHERE agent_device_id = $1 AND collected_at >= $2::timestamptz AND collected_at < $3::timestamptz
        GROUP BY 1
        ORDER BY 1 ASC
        LIMIT $4`;
    }
    const result = await query(sql, [agentId, new Date(fromMs).toISOString(), new Date(toMs).toISOString(), MAX_RANGE_POINTS]);

    logger.debug(`📊 Metrics range query for agent ${agentId}: ${parsed.spanHours.toFixed(1)}h span, ` +
                `${interval || 'raw'}, ${result.rows.length} points`);

    return res.json({
      success: true,
      data: {
        metrics: result.rows,
        latest_metric: null,
        count: result.rows.length,
        range: { from: toIso(fromMs), to: toIso(toMs) },
        aggregation_interval: interval || 'raw',
        bucket_seconds: bucketSeconds,
        ...meta,
      }
    });
  }
}
