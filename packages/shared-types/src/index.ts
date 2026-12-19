/**
 * Shared contracts between the Mag3Lab web application, Edge Functions and
 * the Windows collector. These types describe stored data only; they do not
 * contain credentials.
 */

export type DealEntryType = "in" | "out" | "inout" | "out_by" | "unknown";
export type PositionType = "buy" | "sell" | "unknown";
export type CollectorStatus =
  | "offline"
  | "connected"
  | "delayed"
  | "syncing"
  | "error";
export type ConnectionState = "connected" | "delayed" | "offline" | "synchronising";
export type AlertSeverity = "info" | "warning" | "error" | "critical";
export type AlertRuleType =
  | "drawdown_pct"
  | "consecutive_losses"
  | "collector_offline_seconds"
  | "stale_data_seconds"
  | "new_trade"
  | "trade_closed";

export interface Profile {
  id: string;
  email: string | null;
  display_name: string | null;
  timezone: string;
  created_at: string;
  updated_at: string;
}

export interface Collector {
  id: string;
  owner_id: string;
  name: string;
  hostname: string | null;
  platform: string | null;
  version: string | null;
  token_prefix: string;
  status: CollectorStatus;
  last_seen_at: string | null;
  last_latency_ms: number | null;
  last_error: string | null;
  paired_at: string;
  revoked_at: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface Account {
  id: string;
  owner_id: string;
  collector_id: string | null;
  login: number;
  broker_server: string;
  broker_name: string | null;
  currency: string;
  leverage: number | null;
  is_active: boolean;
  last_snapshot_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AccountSnapshot {
  id: string;
  owner_id: string;
  account_id: string;
  collector_id: string | null;
  captured_at: string;
  received_at: string;
  balance: number;
  equity: number;
  profit: number;
  credit: number;
  margin: number | null;
  margin_free: number | null;
  margin_level: number | null;
  leverage: number | null;
  currency: string | null;
  raw: Record<string, unknown>;
}

export interface Position {
  id: string;
  owner_id: string;
  account_id: string;
  collector_id: string | null;
  ticket: number;
  symbol: string;
  position_type: PositionType;
  volume: number;
  price_open: number;
  price_current: number;
  sl: number | null;
  tp: number | null;
  profit: number;
  swap: number;
  commission: number;
  magic: number;
  comment: string | null;
  opened_at: string;
  updated_at: string;
  closed_at: string | null;
  is_open: boolean;
  raw: Record<string, unknown>;
}

export interface Order {
  id: string;
  owner_id: string;
  account_id: string;
  ticket: number;
  position_id: number | null;
  symbol: string;
  order_type: string;
  volume_initial: number;
  volume_current: number;
  price_open: number;
  sl: number | null;
  tp: number | null;
  state: string;
  magic: number;
  comment: string | null;
  setup_at: string;
  updated_at: string;
  raw: Record<string, unknown>;
}

export interface Deal {
  id: string;
  owner_id: string;
  account_id: string;
  ticket: number;
  order_ticket: number | null;
  position_id: number;
  symbol: string | null;
  deal_type: string;
  entry_type: DealEntryType;
  volume: number;
  price: number;
  profit: number;
  commission: number;
  swap: number;
  fee: number;
  magic: number;
  comment: string | null;
  executed_at: string;
  raw: Record<string, unknown>;
  created_at: string;
}

export interface Strategy {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  description: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface StrategyVersion {
  id: string;
  owner_id: string;
  strategy_id: string;
  version: string;
  notes: string | null;
  parameters: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface StrategyAssignment {
  id: string;
  owner_id: string;
  strategy_id: string;
  strategy_version_id: string | null;
  account_id: string | null;
  magic_number: number | null;
  symbol: string | null;
  comment_pattern: string | null;
  priority: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface AlertRule {
  id: string;
  owner_id: string;
  rule_type: AlertRuleType;
  enabled: boolean;
  threshold: number | null;
  params: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface Alert {
  id: string;
  owner_id: string;
  account_id: string | null;
  collector_id: string | null;
  alert_type: string;
  severity: AlertSeverity;
  title: string;
  message: string;
  data: Record<string, unknown>;
  status: "unread" | "read" | "resolved";
  dedupe_key: string;
  triggered_at: string;
  read_at: string | null;
  resolved_at: string | null;
  created_at: string;
}

export interface CollectorEvent {
  id: string;
  owner_id: string;
  collector_id: string;
  account_id: string | null;
  event_id: string;
  event_type: string;
  severity: AlertSeverity;
  message: string;
  payload: Record<string, unknown>;
  occurred_at: string;
  received_at: string;
}

export interface Backtest {
  id: string;
  owner_id: string;
  strategy_id: string;
  strategy_version_id: string | null;
  name: string;
  source_format: "mt5_html" | "csv_trades" | "csv_deals";
  source_filename: string | null;
  file_path: string | null;
  file_sha256: string | null;
  symbol: string | null;
  timeframe: string | null;
  period_start: string | null;
  period_end: string | null;
  initial_deposit: number | null;
  currency: string | null;
  net_profit: number | null;
  gross_profit: number | null;
  gross_loss: number | null;
  profit_factor: number | null;
  expected_payoff: number | null;
  win_rate: number | null;
  max_drawdown_abs: number | null;
  max_drawdown_pct: number | null;
  recovery_factor: number | null;
  sharpe_ratio: number | null;
  total_trades: number | null;
  metrics: Record<string, unknown>;
  equity_curve: Array<{ time: string; value: number }>;
  imported_at: string;
  created_at: string;
}

export interface BacktestTrade {
  id: string;
  owner_id: string;
  backtest_id: string;
  trade_index: number;
  ticket: number | null;
  symbol: string | null;
  side: string | null;
  volume: number | null;
  open_time: string | null;
  close_time: string | null;
  open_price: number | null;
  close_price: number | null;
  profit: number;
  commission: number;
  swap: number;
  net_profit: number;
  raw: Record<string, unknown>;
}

/** Payload sent by the collector to collector-account. */
export interface AccountIngestPayload {
  collected_at: string;
  login: number;
  server: string;
  broker?: string | null;
  currency: string;
  leverage?: number | null;
  balance: number;
  equity: number;
  profit: number;
  credit?: number;
  margin?: number | null;
  margin_free?: number | null;
  margin_level?: number | null;
  raw?: Record<string, unknown>;
}

export interface PositionIngestPayload {
  ticket: number;
  symbol: string;
  type: PositionType;
  volume: number;
  price_open: number;
  price_current: number;
  sl?: number | null;
  tp?: number | null;
  profit: number;
  swap: number;
  commission?: number;
  magic: number;
  comment?: string | null;
  time: string;
  raw?: Record<string, unknown>;
}

export interface DealIngestPayload {
  ticket: number;
  order_ticket?: number | null;
  position_id: number;
  symbol?: string | null;
  type: string;
  entry: DealEntryType;
  volume: number;
  price: number;
  profit: number;
  commission: number;
  swap: number;
  fee?: number;
  magic: number;
  comment?: string | null;
  time: string;
  raw?: Record<string, unknown>;
}

export interface OrderIngestPayload {
  ticket: number;
  position_id?: number | null;
  symbol: string;
  type: string;
  volume_initial: number;
  volume_current: number;
  price_open: number;
  sl?: number | null;
  tp?: number | null;
  state: string;
  magic: number;
  comment?: string | null;
  setup_time: string;
}

export interface CollectorEventPayload {
  event_id: string;
  event_type: string;
  severity: AlertSeverity;
  message: string;
  occurred_at: string;
  payload?: Record<string, unknown>;
}

export interface RealtimeSnapshotPayload {
  account_id: string;
  snapshot_id: string;
  captured_at: string;
  balance: number;
  equity: number;
  profit: number;
  margin: number | null;
  margin_level: number | null;
  currency: string;
}

export interface AnalyticsSummary {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  breakEvenTrades: number;
  winRate: number | null;
  grossProfit: number;
  grossLoss: number;
  netProfit: number;
  profitFactor: number | null;
  expectancy: number | null;
  averageWin: number | null;
  averageLoss: number | null;
  maxDrawdownAbs: number;
  maxDrawdownPct: number | null;
  recoveryFactor: number | null;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  averageHoldingMinutes: number | null;
  tradesPerWeek: number | null;
  totalCommission: number;
  totalSwap: number;
  totalFees: number;
}
