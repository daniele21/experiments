export interface GenerationParameters {
  temperature?: number | null;
  max_output_tokens?: number | null;
  seed?: number | null;
  stop?: string[] | null;
  extra?: Record<string, unknown> | null;
}

export interface DashboardModel {
  model_key: string;
  model_id: string;
  effective_model_id: string;
  model_signature: string;
  runtime_key: string;
  provider_key: string;
  deployment: string;
  family?: string | null;
  parameters_b?: number | null;
  quantization?: string | null;
  artifact_format?: string | null;
  tags?: string[] | null;
  execution_profile?: string | null;
  generation_parameters?: GenerationParameters | null;
  artifact_size_bytes?: number | null;
}

export interface ExecutionEnvironment {
  run_id?: string;
  execution_signature?: string;
  system: string | null;
  release: string | null;
  machine: string | null;
  cpu_model: string | null;
  total_memory_bytes: number | null;
}

export interface ResourceSummary {
  source: string;
  scope: string;
  sample_count: number;
  sample_interval_ms: number | null;
  process_cpu_percent_avg: number | null;
  process_rss_bytes_avg: number | null;
  process_rss_bytes_peak: number | null;
  system_available_memory_bytes_min: number | null;
  accelerator_memory_bytes_peak: number | null;
  sampling_error_count: number;
}

export interface CapabilityCell {
  run_id: string;
  model_key: string;
  model_signature: string;
  benchmark_signature: string;
  execution_signature: string;
  capability_id: string;
  task_id: string;
  profile: string;
  sample_count: number;
  status?: string;
  failure_count: number;
  primary_metric: string;
  primary_value: number | null;
  comparison_metric?: string | null;
  practical_delta?: number | null;
  completed_at_utc: string;
  git_commit?: string | null;
  model_id?: string;
  effective_model_id?: string;
  runtime_key?: string;
  provider_key?: string;
  deployment?: string;
  resource_summary?: ResourceSummary | null;
}

export interface ProviderCostPricing {
  price_key: string;
  source: string | null;
  source_url: string | null;
  currency: string | null;
  as_of: string | null;
  processing: string | null;
}

export interface QualityPolicy {
  quality_policy_id: string;
  label: string;
  aggregation: string;
  coverage_requirement: string;
  normalization: string;
}

/** Derived analysis identity only; archive model and run identities stay intact. */
export interface ConfigurationEvidence {
  source_model_signature?: string;
  source_run_id?: string;
  configuration_id?: string;
  run_group?: string;
  sampling_policy?: 'model-card' | 'legacy';
  reasoning_budget?: number | null;
  inference_config?: Record<string, unknown>;
  model_card_profile?: Record<string, unknown>;
}

export interface DecisionModelSummary extends DashboardModel, ConfigurationEvidence {
  requested_thinking?: string | null;
  result_policy?: 'standard' | 'consolidated-latest-attempt' | 'reviewed-sensitivity' | 'reviewed-model-card';
  quality_policy_id: string;
  overall_quality_score: number | null;
  quality_coverage_capabilities: number;
  quality_total_capabilities: number;
  quality_coverage_datasets: number;
  quality_total_datasets: number;
  quality_coverage_complete: boolean;
  observed_case_count: number;
  latency_p50_ms: number | null;
  latency_p95_ms: number | null;
  latency_mean_ms: number | null;
  provider_cost_status: 'complete' | 'partial' | 'unavailable' | 'local_not_applicable';
  provider_cost_known: boolean;
  provider_cost_priced_cases: number;
  provider_cost_total_cases: number;
  provider_cost_coverage_rate: number | null;
  provider_cost_pricing: ProviderCostPricing | null;
  provider_cost_observed_total_usd: number | null;
  provider_cost_total_usd: number | null;
  provider_cost_per_case_usd: number | null;
  provider_cost_per_1k_cases_usd: number | null;
  input_tokens_total: number | null;
  output_tokens_total: number | null;
  failure_count: number;
  failure_rate: number | null;
  execution_count: number;
  execution_environment: ExecutionEnvironment | null;
  execution_environments_observed?: ExecutionEnvironment[];
  resource_summary: {
    process_cpu_percent_avg: number | null;
    process_rss_bytes_avg?: number | null;
    process_rss_bytes_peak: number | null;
    system_available_memory_bytes_min?: number | null;
    accelerator_memory_bytes_peak?: number | null;
    sample_count?: number;
    sampling_error_count?: number;
    scope?: string | null;
    source?: string | null;
    peak_run_id?: string | null;
    peak_execution_signature?: string | null;
    peak_execution_environment?: ExecutionEnvironment | null;
    resource_cell_count?: number;
  };
  latest_completed_at_utc: string | null;
  current_run_ids: string[];
  observed_quality_latency_pareto: boolean;
  observed_quality_parameters_pareto: boolean;
  observed_quality_artifact_size_pareto: boolean;
  known_provider_cost_quality_pareto: boolean;
}

export interface DecisionCapabilitySummary {
  run_id: string;
  model_key: string;
  model_signature: string;
  capability_id: string;
  benchmark_signature: string;
  source_benchmark_signature?: string;
  execution_signature: string;
  primary_metric: string;
  primary_value: number | null;
  normalized_quality_score: number | null;
  sample_count: number;
  failure_count: number;
  observed_case_count: number;
  latency_p50_ms: number | null;
  latency_p95_ms: number | null;
  latency_mean_ms: number | null;
  provider_cost_status: 'complete' | 'partial' | 'unavailable' | 'local_not_applicable';
  provider_cost_known: boolean;
  provider_cost_priced_cases: number;
  provider_cost_total_cases: number;
  provider_cost_coverage_rate: number | null;
  provider_cost_pricing: ProviderCostPricing | null;
  provider_cost_observed_total_usd: number | null;
  provider_cost_total_usd: number | null;
  provider_cost_per_case_usd: number | null;
  provider_cost_per_1k_cases_usd: number | null;
  input_tokens_total: number | null;
  output_tokens_total: number | null;
  failure_rate: number | null;
  observed_quality_latency_pareto: boolean;
  known_provider_cost_quality_pareto: boolean;
}

export interface DecisionDatasetSummary {
  model_key: string;
  model_signature: string;
  capability_id: string;
  dataset_id: string;
  primary_metric: string;
  primary_value: number | null;
  normalized_quality_score: number | null;
  sample_count: number;
  observed_case_count: number;
  latency_p50_ms: number | null;
  latency_p95_ms: number | null;
  latency_mean_ms: number | null;
  provider_cost_status: 'complete' | 'partial' | 'unavailable' | 'local_not_applicable';
  provider_cost_known: boolean;
  provider_cost_priced_cases: number;
  provider_cost_total_cases: number;
  provider_cost_coverage_rate: number | null;
  provider_cost_pricing: ProviderCostPricing | null;
  provider_cost_observed_total_usd: number | null;
  provider_cost_total_usd: number | null;
  provider_cost_per_case_usd: number | null;
  provider_cost_per_1k_cases_usd: number | null;
  input_tokens_total: number | null;
  output_tokens_total: number | null;
  failure_count: number;
  failure_rate: number | null;
  observed_quality_latency_pareto: boolean;
  known_provider_cost_quality_pareto: boolean;
}

export interface DecisionPayload {
  schema_version: string;
  quality_policy: QualityPolicy;
  cohort_policy: {
    policy_id: string;
    description: string;
    benchmark_signatures: Record<string, string>;
  };
  model_summaries: DecisionModelSummary[];
  capability_summaries: DecisionCapabilitySummary[];
  dataset_summaries: DecisionDatasetSummary[];
}

export interface FrontierPoint extends ConfigurationEvidence {
  requested_thinking?: string | null;
  model_key: string;
  model_signature: string;
  family: string | null;
  parameters_b: number | null;
  quantization: string | null;
  artifact_size_bytes: number | null;
  peak_rss_bytes: number | null;
  latency_p50_ms: number | null;
  quality: number | null;
  deployment: string;
  compression_group: string | null;
  pareto_parameters: boolean;
  pareto_artifact_size: boolean;
  pareto_peak_rss: boolean;
  pareto_latency: boolean;
}

export interface FrontierPayload {
  schema_version: string;
  points: FrontierPoint[];
  families: string[];
  compression_groups: string[];
}

export interface SensitivityPoint {
  campaign?: string;
  run_id: string;
  configuration_id: string;
  sweep_id: string;
  label: string;
  changed_dimension: string | null;
  is_baseline: boolean;
  inference_config: Record<string, unknown>;
  runtime_config: Record<string, unknown>;
  parameter_value: unknown;
  model_key: string;
  model_signature: string;
  capability_id: string;
  primary_metric: string;
  primary_value: number | null;
  sample_count: number;
  failure_count: number;
  completed_at_utc: string;
  latency_p50_ms: number | null;
  latency_mean_ms: number | null;
  output_tokens_avg: number | null;
  process_rss_bytes_peak: number | null;
  quality_delta_vs_baseline: number | null;
  latency_delta_pct_vs_baseline: number | null;
  rss_delta_pct_vs_baseline: number | null;
}

export interface SensitivityPayload {
  schema_version: string;
  points: SensitivityPoint[];
  models: string[];
  sweeps: string[];
  capabilities: string[];
  dimensions: string[];
}

export interface OverviewPayload {
  schema_version: string;
  result_view?: 'latest' | 'standard';
  consolidations?: Array<{
    run_id: string;
    model_key: string;
    capability_id: string;
    generation_policy: { mixed_generation?: boolean; generation_configs?: unknown[] };
  }>;
  fixture?: boolean;
  models: DashboardModel[];
  capabilities: string[];
  cells: CapabilityCell[];
  runs: Array<Record<string, unknown>>;
  decision?: DecisionPayload;
  frontier?: FrontierPayload;
  comparison_scopes?: Record<"core" | "advanced", ComparisonScope> & Partial<Record<"advanced-v2" | "advanced-v2-extended", ComparisonScope>>;
  sensitivity?: SensitivityPayload;
}

export interface DashboardBundle {
  schema_version: '1';
  generated_at_utc: string;
  overview: OverviewPayload;
  capabilities: Record<string, CapabilityPayload>;
  models: Record<string, ModelPayload>;
  runs: Record<string, RunPayload>;
}

export interface FamilyBreakdown {
  model_key: string;
  family: string;
  value: number;
  sample_count: number;
}

export type DisagreementOutcome =
  | 'both_correct'
  | 'a_only_correct'
  | 'b_only_correct'
  | 'both_wrong'
  | 'pipeline_failure';

export interface Disagreement {
  sample_id: string;
  model_a: string;
  model_b: string;
  outcome: DisagreementOutcome;
  family: string | null;
  difficulty: string | null;
  challenge_type: string | null;
  dataset_id: string;
  case_a: string;
  case_b: string;
  value_a: number | null;
  value_b: number | null;
  expected?: unknown;
  prediction_a?: unknown;
  prediction_b?: unknown;
}

export interface PairwiseComparison {
  model_a: string;
  model_b: string;
  paired_count: number;
  delta_b_minus_a: number | null;
  ci95_low: number | null;
  ci95_high: number | null;
  both_correct: number;
  model_a_only: number;
  model_b_only: number;
  both_wrong: number;
  mcnemar_exact_p: number | null;
  practical_delta: number | null;
  exceeds_practical_delta: boolean | null;
}

export interface CapabilityPayload {
  schema_version: string;
  fixture?: boolean;
  capability_id: string;
  cells: CapabilityCell[];
  benchmark_signatures: string[];
  family_breakdown: FamilyBreakdown[];
  disagreements: Disagreement[];
  comparison?: PairwiseComparison;
  decision?: {
    capability_summaries: DecisionCapabilitySummary[];
    dataset_summaries: DecisionDatasetSummary[];
  };
}

export interface ModelPayload {
  schema_version: string;
  model_signature: string;
  model: (DashboardModel & {
    run_id?: string;
    completed_at_utc?: string;
    run_status?: string;
    git_commit?: string | null;
    quantization?: string | null;
    artifact_format?: string | null;
  }) | null;
  current_cells: CapabilityCell[];
  history: Array<CapabilityCell & { result_state: string }>;
  decision_summary?: DecisionModelSummary | null;
}

export interface RunPayload {
  schema_version: string;
  run: {
    run_id: string;
    run_group?: string;
    created_at_utc?: string;
    completed_at_utc?: string;
    status: string;
    suite_id?: string;
    suite_version?: string;
    profile?: string;
    git_commit?: string | null;
  };
  models: Array<DashboardModel & {
    run_id?: string;
    execution_signature?: string;
    quantization?: string | null;
  }>;
  cells: Array<CapabilityCell & { status: string }>;
  resources: Array<ResourceSummary & {
    model_key: string;
    capability_id: string;
    execution_signature?: string | null;
  }>;
  timeline: Array<{
    event_type: string;
    timestamp_utc: string;
    model_key?: string | null;
    capability_id?: string | null;
    status?: string | null;
    duration_ms?: number | null;
    error_type?: string | null;
    error_message?: string | null;
  }>;
  failure_summary: Array<{
    event_type: string;
    error_type: string;
    count: number;
    first_at: string;
    last_at: string;
  }>;
}

export interface ComparisonCoverage extends ConfigurationEvidence {
  model_signature: string;
  model_key: string;
  eligible: boolean;
  matched_capabilities: number;
  expected_capabilities: number;
  issues: Array<{capability_id: string; reason: string; observed?: number; expected?: number}>;
}

export interface BinaryEvidence {
  model_signature: string;
  model_key: string;
  capability_id: string;
  benchmark_signature: string;
  source_benchmark_signature?: string;
  metric: string;
  metric_matches_primary: boolean;
  outcomes: Record<string, number>;
  ci95: [number, number] | null;
  difficulty: Array<{difficulty: string; n: number; score: number; ci95: [number, number] | null}>;
}

export interface ComparisonScope {
  scope: 'core' | 'advanced' | 'advanced-v2' | 'advanced-v2-extended';
  profile: string;
  expected_cases: Record<string, number>;
  benchmark_signatures: Record<string, string>;
  coverage: ComparisonCoverage[];
  decision: DecisionPayload;
  frontier: FrontierPayload;
  binary_evidence: BinaryEvidence[];
  diagnostics?: DiagnosticsPayload;
  /** Advanced v2 only: cross-capability skill profile (analysis lens, never part of scoring). */
  skills?: SkillPayload;
  legacy_snapshot?: boolean;
}

export interface SkillMeta { id: string; label: string; description: string; n_cases: number; capabilities: string[] }
export interface SkillTwin { id: string; cases: [string, string]; note?: string }
export interface SkillRow {
  skill: string; n: number; correct: number; score: number | null; ci95: [number, number] | null;
  rest_score: number | null; lift: number | null; n_adjusted: number; expected_score: number | null;
  adjusted_lift: number | null; p_weak: number; p_strong: number; signal: 'weak' | 'strong' | 'inconclusive';
  by_capability: Record<string, {correct: number; n: number}>; failed_cases: string[]; failed_capabilities: string[];
}
export interface OosBreakdown {
  oos_n: number; oos_detected: number; oos_recall: number | null; in_scope_n: number; in_scope_kept: number;
  in_scope_rate: number | null; pairs_n: number; pairs_correct: number; pair_accuracy: number | null;
  pattern: 'never_oos' | 'always_oos' | 'mixed';
}
export interface SkillProfile {
  model_signature: string; n: number; overall: number; skills: SkillRow[]; oos?: OosBreakdown | null;
  twins: Array<{twin: string; cases: [string, string]; outcomes: [number, number]; pattern: 'both' | 'neither' | 'first_only' | 'second_only'}>;
}
export interface SkillInsight { kind: 'weak_skill' | 'strong_skill' | 'twin_gap' | 'oos_pattern'; pattern?: string; model_signature: string; skill: string | null; severity: string; cases: string[]; text: string }
export interface SkillPayload {
  taxonomy_id: string; taxonomy_version: string; min_cases_for_signal: number; signal_policy: string;
  skills: SkillMeta[]; case_skills: Record<string, string[]>; twins: SkillTwin[];
  profiles: SkillProfile[]; insights: SkillInsight[];
}

export interface DiagnosticCase {
  correct: 0 | 1;
  category: 'correct' | 'wrong_answer' | 'invalid_output' | 'truncated' | 'timeout' | 'technical' | 'unknown_failure';
  latency_ms: number | null;
  output_tokens: number | null;
  reasoning_tokens: number | null;
  difficulty: string;
  dataset_id?: string;
  case_family?: string;
  challenge_type?: string;
  secondary?: Record<string, number>;
}
export interface DiagnosticSummary {
  n: number; correct: number; error_counts: Record<string, number>;
  latency_observed: number; output_tokens_observed: number; reasoning_tokens_observed: number;
  reasoning_tokens_mean_observed: number | null; latency_total_ms: number | null;
  output_tokens_total: number | null; correct_per_hour: number | null;
  seconds_per_correct: number | null; output_tokens_per_correct: number | null;
  sla: Record<string, number>;
  latency_p90_ms_observed?: number | null;
  latency_p99_ms_observed?: number | null;
  secondary_metrics?: Record<string,{n:number;mean:number}>;
  confidence_observed?: number;
  risk_coverage?: Array<{threshold:number;accepted:number;coverage:number;risk:number|null}>;
}
export interface DiagnosticCell {
  model_signature: string; capability_id: string; benchmark_signature: string; metric: string;
  cases: Record<string, DiagnosticCase>; summary: DiagnosticSummary;
}
export interface DiagnosticsPayload {
  schema_version: '1'; policy: string; cells: DiagnosticCell[];
  models: Array<DiagnosticSummary & {model_signature: string}>;
}
