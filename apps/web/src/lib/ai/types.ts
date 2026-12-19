/** Client-visible shapes for the /api/analyst route. No secrets. */

export interface AnalystConfig {
  configured: boolean;
  provider: string | null;
  provider_label: string | null;
  model: string | null;
  base_url_set: boolean;
  missing: string[];
  issue: string | null;
  not_configured_code?: "ai_not_configured" | null;
}

export interface AnalystContextSummary {
  account: string | null;
  closed_trades_analyzed: number;
  deals_basis: string;
  open_positions: number;
  snapshots_basis: string;
  backtests_considered: number;
  strategies_considered: number;
  question: string;
}

export interface AnalysisResult {
  ok: true;
  analysis: string;
  provider: string;
  model: string;
  generated_at: string;
  context_summary: AnalystContextSummary;
  disclaimer: string;
}
