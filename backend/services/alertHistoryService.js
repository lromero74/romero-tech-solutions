/**
 * Alert History Service
 * Manages alert history and lifecycle
 */

import { query } from '../config/database.js';
import { websocketService } from './websocketService.js';
import { alertNotificationService } from './alertNotificationService.js';
import { markAlertIfSuppressed } from './maintenanceWindowService.js';
import { fireIncidentForAlert, fireAlertResolved } from './alertIncidentService.js';

const toNum = (v) => (v === null || v === undefined ? 0 : Number(v));
const toNumOrNull = (v) => (v === null || v === undefined ? null : Number(v));

/**
 * Map the raw getAlertStats SQL row (pg COUNT -> strings) to the response.
 * Keeps the legacy keys (as Numbers) and adds the shape the Alert History page
 * reads: total/active/acknowledged/resolved (mutually exclusive) + by_severity.
 */
export function buildAlertStats(row = {}) {
  return {
    total_alerts: toNum(row.total_alerts),
    critical_count: toNum(row.critical_count),
    high_count: toNum(row.high_count),
    medium_count: toNum(row.medium_count),
    low_count: toNum(row.low_count),
    acknowledged_count: toNum(row.acknowledged_count),
    resolved_count: toNum(row.resolved_count),
    avg_acknowledge_time_seconds: toNumOrNull(row.avg_acknowledge_time_seconds),
    avg_resolution_time_seconds: toNumOrNull(row.avg_resolution_time_seconds),
    total: toNum(row.total_alerts),
    active: toNum(row.active_only_count),
    acknowledged: toNum(row.acknowledged_only_count),
    resolved: toNum(row.resolved_count),
    by_severity: {
      low: toNum(row.low_count),
      medium: toNum(row.medium_count),
      high: toNum(row.high_count),
      critical: toNum(row.critical_count),
    },
  };
}

class AlertHistoryService {
  /**
   * Save a triggered alert to history
   */
  async saveAlert(alertData) {
    try {
      const {
        agent_id,
        configuration_id,
        alert_name,
        alert_type,
        severity,
        indicator_count,
        contributing_indicators,
        metric_values,
        notify_email,
        notify_dashboard,
        notify_websocket,
        metric_type,
      } = alertData;

      // Explicit metric_type (the metric whose series was analyzed) wins;
      // fall back to guessing from metric_values for other callers.
      const metricType = metric_type || this._determineMetricType(metric_values);

      const sql = `
        INSERT INTO alert_history (
          alert_config_id, agent_id, metric_type,
          alert_type, severity, indicator_count,
          indicators_triggered, metric_value,
          alert_title, alert_description
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING *
      `;

      const values = [
        configuration_id || null,
        agent_id,
        metricType,
        alert_type,
        severity,
        indicator_count,
        JSON.stringify(contributing_indicators),
        (metric_type && metric_values[`${metric_type}_percent`]) ||
          metric_values.cpu_percent || metric_values.memory_percent || metric_values.disk_percent || 0,
        alert_name,
        this._generateAlertDescription(alert_type, severity, indicator_count, contributing_indicators),
      ];

      const result = await query(sql, values);
      const savedAlert = result.rows[0];

      // Maintenance window: keep the row (history) but do not notify or route.
      if (await markAlertIfSuppressed(query, savedAlert.id, agent_id)) {
        console.log(`🔕 Alert ${savedAlert.id} recorded but suppressed (maintenance window)`);
        return { ...savedAlert, suppressed_by_maintenance: true };
      }

      // Internal alert incident (opt-in, fire-and-forget, never throws into this path).
      fireIncidentForAlert(query, savedAlert.id);

      // Get agent name for notification
      const agentResult = await query(
        'SELECT device_name FROM agent_devices WHERE id = $1',
        [agent_id]
      );
      const agentName = agentResult.rows[0]?.device_name || 'Unknown Agent';

      // Send WebSocket notification if enabled (legacy - kept for backward compatibility)
      if (notify_websocket) {
        await this._sendWebSocketNotification(savedAlert, agentName, alert_name);
      }

      // Route alert to all appropriate subscribers (email, SMS, WebSocket, etc.)
      // This runs asynchronously and doesn't block alert creation
      alertNotificationService.routeAlert(savedAlert.id).catch(error => {
        console.error('❌ Error routing alert notifications:', error);
        // Don't throw - alert is already saved, notification failure shouldn't break the flow
      });

      console.log(`✅ Alert saved: ${alert_name} (${severity}) - ID: ${savedAlert.id}`);
      return savedAlert;
    } catch (error) {
      console.error('❌ Error saving alert to history:', error);
      throw error;
    }
  }

  /**
   * Determine primary metric type from metric values
   */
  _determineMetricType(metricValues) {
    if (!metricValues) return 'cpu';

    const cpu = metricValues.cpu_percent || 0;
    const memory = metricValues.memory_percent || 0;
    const disk = metricValues.disk_percent || 0;

    // Return the metric with highest value
    if (cpu >= memory && cpu >= disk) return 'cpu';
    if (memory >= disk) return 'memory';
    return 'disk';
  }

  /**
   * Generate human-readable alert description
   */
  _generateAlertDescription(alertType, severity, indicatorCount, contributingIndicators) {
    const indicators = Object.keys(contributingIndicators || {}).join(', ');
    return `${severity.toUpperCase()} alert: ${alertType.replace(/_/g, ' ')} detected with ${indicatorCount} indicator(s) in confluence (${indicators})`;
  }

  /**
   * Send WebSocket notification to all admins
   */
  async _sendWebSocketNotification(alert, agentName, alertName) {
    try {
      console.log('📡 Broadcasting alert via WebSocket:', alert.id);

      websocketService.broadcastToAdmins({
        type: 'alert:created',
        data: {
          alert: {
            id: alert.id,
            agent_id: alert.agent_id,
            agent_name: agentName,
            configuration_id: alert.alert_config_id,
            alert_name: alertName,
            alert_type: alert.alert_type,
            severity: alert.severity,
            indicator_count: alert.indicator_count,
            contributing_indicators: alert.indicators_triggered,
            triggered_at: alert.triggered_at,
            acknowledged_at: alert.acknowledged_at,
            resolved_at: alert.resolved_at,
          }
        }
      });

      console.log('✅ WebSocket alert notification sent');
    } catch (error) {
      console.error('❌ Error sending WebSocket alert notification:', error);
      // Don't throw - alert is already saved, notification failure shouldn't break the flow
    }
  }

  /**
   * Get alert history with filters
   */
  async getAlertHistory(filters = {}) {
    try {
      const {
        agentId,
        metricType,
        alertType,
        severity,
        startDate,
        endDate,
        acknowledged,
        resolved,
        limit = 100,
        offset = 0,
      } = filters;

      const conditions = [];
      const values = [];
      let paramCount = 1;

      if (agentId) {
        conditions.push(`agent_id = $${paramCount}`);
        values.push(agentId);
        paramCount++;
      }

      if (metricType) {
        conditions.push(`metric_type = $${paramCount}`);
        values.push(metricType);
        paramCount++;
      }

      if (alertType) {
        conditions.push(`alert_type = $${paramCount}`);
        values.push(alertType);
        paramCount++;
      }

      if (severity) {
        conditions.push(`severity = $${paramCount}`);
        values.push(severity);
        paramCount++;
      }

      if (startDate) {
        conditions.push(`triggered_at >= $${paramCount}`);
        values.push(startDate);
        paramCount++;
      }

      if (endDate) {
        conditions.push(`triggered_at <= $${paramCount}`);
        values.push(endDate);
        paramCount++;
      }

      if (acknowledged === true) {
        conditions.push('acknowledged_at IS NOT NULL');
      } else if (acknowledged === false) {
        conditions.push('acknowledged_at IS NULL');
      }

      if (resolved === true) {
        conditions.push('resolved_at IS NOT NULL');
      } else if (resolved === false) {
        conditions.push('resolved_at IS NULL');
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      values.push(limit, offset);

      const sql = `
        SELECT
          ah.*,
          ah.alert_title as alert_name,
          ah.indicators_triggered as contributing_indicators,
          ad.device_name as agent_name,
          ad.os_type as agent_os,
          ac.alert_name as config_name
        FROM alert_history ah
        LEFT JOIN agent_devices ad ON ah.agent_id = ad.id
        LEFT JOIN alert_configurations ac ON ah.alert_config_id = ac.id
        ${whereClause}
        ORDER BY ah.triggered_at DESC
        LIMIT $${paramCount} OFFSET $${paramCount + 1}
      `;

      const result = await query(sql, values);
      return result.rows;
    } catch (error) {
      console.error('❌ Error fetching alert history:', error);
      throw error;
    }
  }

  /**
   * Get active (unresolved) alerts
   */
  async getActiveAlerts(agentId = null) {
    try {
      let sql = 'SELECT * FROM active_alerts';
      const values = [];

      if (agentId) {
        sql += ' WHERE agent_id = $1';
        values.push(agentId);
      }

      const result = await query(sql, values);
      return result.rows;
    } catch (error) {
      console.error('❌ Error fetching active alerts:', error);
      throw error;
    }
  }

  /**
   * Acknowledge an alert
   */
  async acknowledgeAlert(alertId, employeeId) {
    try {
      const result = await query(
        `UPDATE alert_history
         SET acknowledged_at = NOW(),
             acknowledged_by = $2,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [alertId, employeeId]
      );

      return result.rows[0];
    } catch (error) {
      console.error('❌ Error acknowledging alert:', error);
      throw error;
    }
  }

  /**
   * Resolve an alert
   */
  async resolveAlert(alertId, employeeId, notes = null) {
    try {
      const result = await query(
        `UPDATE alert_history
         SET resolved_at = NOW(),
             resolved_by = $2,
             notes = COALESCE($3, notes),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [alertId, employeeId, notes]
      );

      // Record the resolution on the alert's incident (note only; incident stays open).
      if (result.rows[0]) fireAlertResolved(query, alertId);

      return result.rows[0];
    } catch (error) {
      console.error('❌ Error resolving alert:', error);
      throw error;
    }
  }

  /**
   * Get alert statistics
   */
  async getAlertStats(startDate = null, endDate = null, deps = {}) {
    const run = deps.query || query;
    try {
      const conditions = [];
      const values = [];
      let paramCount = 1;

      if (startDate) {
        conditions.push(`triggered_at >= $${paramCount}`);
        values.push(startDate);
        paramCount++;
      }

      if (endDate) {
        conditions.push(`triggered_at <= $${paramCount}`);
        values.push(endDate);
        paramCount++;
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const sql = `
        SELECT
          COUNT(*) as total_alerts,
          COUNT(CASE WHEN severity = 'critical' THEN 1 END) as critical_count,
          COUNT(CASE WHEN severity = 'high' THEN 1 END) as high_count,
          COUNT(CASE WHEN severity = 'medium' THEN 1 END) as medium_count,
          COUNT(CASE WHEN severity = 'low' THEN 1 END) as low_count,
          COUNT(CASE WHEN acknowledged_at IS NOT NULL THEN 1 END) as acknowledged_count,
          COUNT(CASE WHEN resolved_at IS NOT NULL THEN 1 END) as resolved_count,
          COUNT(CASE WHEN acknowledged_at IS NULL AND resolved_at IS NULL THEN 1 END) as active_only_count,
          COUNT(CASE WHEN acknowledged_at IS NOT NULL AND resolved_at IS NULL THEN 1 END) as acknowledged_only_count,
          AVG(EXTRACT(EPOCH FROM (COALESCE(acknowledged_at, NOW()) - triggered_at))) as avg_acknowledge_time_seconds,
          AVG(EXTRACT(EPOCH FROM (COALESCE(resolved_at, NOW()) - triggered_at))) as avg_resolution_time_seconds
        FROM alert_history
        ${whereClause}
      `;

      const result = await run(sql, values);
      return buildAlertStats(result.rows[0]);
    } catch (error) {
      console.error('❌ Error fetching alert statistics:', error);
      throw error;
    }
  }

  /**
   * Dedupe check. True when a new (agent, metric_type, alert_type, severity) alert
   * should be suppressed because either:
   *  - an UNRESOLVED alert with the same key triggered within the last openHours
   *    (condition persists = one open alert, re-raised at most once per window), or
   *  - one with the same key was RESOLVED within the last cooldownMinutes.
   * A different severity is a different key, so escalations still fire.
   * Fails open (returns false) on DB error, but logs loudly.
   * @param {object} [deps] - { query } override for tests
   */
  async hasRecentSimilarAlert(agentId, metricType, alertType, severity, deps = {}) {
    const run = deps.query || query;
    const openHours = deps.openHours ?? 24;
    const cooldownMinutes = deps.cooldownMinutes ?? 60;
    try {
      const result = await run(
        `SELECT id FROM alert_history
         WHERE agent_id = $1
           AND metric_type = $2
           AND alert_type = $3
           AND severity = $4
           AND (
             (resolved_at IS NULL AND triggered_at > NOW() - make_interval(hours => $5::int))
             OR
             (resolved_at IS NOT NULL AND resolved_at > NOW() - make_interval(mins => $6::int))
           )
         LIMIT 1`,
        [agentId, metricType, alertType, severity, openHours, cooldownMinutes]
      );

      return result.rows.length > 0;
    } catch (error) {
      console.error('🚨 ALERT DEDUPE CHECK FAILED - failing open, duplicate alerts may be created:', error);
      return false; // Assume no recent alert on error
    }
  }
}

// Export singleton instance
export const alertHistoryService = new AlertHistoryService();
