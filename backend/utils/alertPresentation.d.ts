export type MsgParam = string | number | Msg | null | undefined;
export interface Msg {
  key: string;
  params: Record<string, MsgParam>;
  /** English template with {param} placeholders */
  template: string;
}
export type AlertIconName =
  | 'cpu' | 'memory' | 'disk' | 'trend-up' | 'trend-down' | 'activity' | 'alert' | 'gauge' | 'target'
  | 'timer' | 'backup' | 'server' | 'certificate' | 'calendar' | 'shield' | 'clock' | 'refresh'
  | 'check' | 'note';
export type FactTone = 'ok' | 'warn' | 'bad' | 'neutral';
export type SeverityId = 'critical' | 'high' | 'medium' | 'warning' | 'low' | 'info' | 'unknown';
export type AlertTone = 'critical' | 'high' | 'warning' | 'info' | 'neutral';

export interface AlertFact {
  id: string;
  icon: AlertIconName;
  label: Msg;
  value: Msg;
  tone: FactTone;
  /** hidden from the client variant */
  staffOnly: boolean;
}
export interface AlertBar { value: number; limit: number; unit: string; tone: FactTone }
export interface AlertIndicator {
  key: string; indicator: string; signal: string; resource: string; value: string; threshold: string;
  resourceValue: number | null; timestamp: string; clickable: boolean; agentId: string;
}
export interface TimelineEvent { id: string; icon: AlertIconName; at: string | null; title: Msg; detail: Msg | null }
export interface AlertPresentation {
  kind: 'confluence' | 'stat_anomaly' | 'stat_trend' | 'metric_anomaly' | 'backup' | 'certificate' | 'health_check' | 'agent_rule' | 'unknown';
  severity: SeverityId;
  tone: AlertTone;
  severityLabel: Msg;
  icon: AlertIconName;
  title: Msg;
  summary: Msg;
  facts: AlertFact[];
  bar: AlertBar | null;
  status: { state: 'open' | 'acknowledged' | 'resolved'; text: Msg; openedAt: string | null; ageMs: number | null };
  technical: Array<{ label: string; value: string }>;
  indicators: AlertIndicator[];
  timeline: TimelineEvent[];
  nextStep: Msg;
  device: string | null;
  business: string | null;
  triggeredAt: string | null;
  age: string | null;
  row: { now: string | null; limit: string | null };
  isTest: boolean;
}

export const CATALOG: Readonly<Record<string, Readonly<{ en: string; es: string }>>>;
export const HEALTH_CHECK_LABELS: Readonly<Record<string, string>>;
export function renderMsg(msg: Msg | string | null | undefined, lookup?: (key: string, template: string) => string): string;
export function lookupFor(lang: string): (key: string, template: string) => string;
export function msgText(msg: Msg | string | null | undefined, lang?: string): string;
export function formatDuration(ms: number): string | null;
export function describeAlert(alert: unknown, opts?: { now?: number | Date | string }): AlertPresentation;
export function alertSmsLine(alert: unknown, opts?: { lang?: string; now?: number | Date | string }): string;
