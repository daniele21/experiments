import { modelDisplayLabel } from '../modelPresentation';
import { matchesThinking, type ThinkingFilter as ThinkingMode } from '../modelPresentation';
import { ThinkingFilter } from '../components/ThinkingFilter';
import {
  BadgeDollarSign,
  Cpu,
  Database,
  Laptop,
  MemoryStick,
  Trophy,
  Zap,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { overview } from '../data';
import type {
  DecisionModelSummary,
  DecisionPayload,
  OverviewPayload,
} from '../types';
import { bytes, cpu, milliseconds, providerCostCoverage, providerCostValue, score } from '../utils';
import {
  DatasetHeatmap,
  DeploymentBadge,
  MethodologyAccordion,
  MetricCard,
  QualityLeaderboard,
  TradeoffScatter,
} from '../components/DecisionComponents';
import {
  ModelParamBadge,
  ModelQuantBadge,
  ModelSamplingMiniGrid,
  ModelTagList,
} from '../components/ModelParameters';
import { AppLink, PageHeader } from '../components/Shell';
import { ModelFilterBar, ModelMarker, type DeploymentFilter } from '../components/ModelExplorerControls';
import { currentQuery, updateQuery } from '../queryState';

function fallbackDecision(payload: OverviewPayload): DecisionPayload {
  const byModel = new Map<string, typeof payload.cells>();
  for (const cell of payload.cells) {
    byModel.set(cell.model_signature, [
      ...(byModel.get(cell.model_signature) ?? []),
      cell,
    ]);
  }
  const modelSummaries: DecisionModelSummary[] = payload.models.map((model) => {
    const cells = byModel.get(model.model_signature) ?? [];
    const values = cells
      .map((cell) => cell.primary_value)
      .filter((value): value is number => value != null);
    const quality = values.length
      ? (values.reduce((total, value) => total + value, 0) / values.length) * 100
      : null;
    const resources = cells
      .map((cell) => cell.resource_summary)
      .filter((value) => value != null);
    return {
      ...model,
      quality_policy_id: 'fixture-fallback',
      overall_quality_score: quality,
      quality_coverage_capabilities: cells.length,
      quality_total_capabilities: payload.capabilities.length,
      quality_coverage_datasets: 0,
      quality_total_datasets: 0,
      quality_coverage_complete: cells.length === payload.capabilities.length,
      observed_case_count: cells.reduce((total, cell) => total + cell.sample_count, 0),
      latency_p50_ms: null,
      latency_p95_ms: null,
      latency_mean_ms: null,
      provider_cost_status: model.deployment === 'local' ? 'local_not_applicable' : 'unavailable',
      provider_cost_known: false,
      provider_cost_priced_cases: 0,
      provider_cost_total_cases: cells.reduce((total, cell) => total + cell.sample_count, 0),
      provider_cost_coverage_rate: 0,
      provider_cost_pricing: null,
      provider_cost_observed_total_usd: null,
      provider_cost_total_usd: null,
      provider_cost_per_case_usd: null,
      provider_cost_per_1k_cases_usd: null,
      input_tokens_total: null,
      output_tokens_total: null,
      failure_count: cells.reduce((total, cell) => total + cell.failure_count, 0),
      failure_rate: null,
      execution_count: new Set(cells.map((cell) => cell.execution_signature)).size,
      execution_environment: null,
      resource_summary: {
        process_cpu_percent_avg:
          resources[0]?.process_cpu_percent_avg ?? null,
        process_rss_bytes_peak:
          resources[0]?.process_rss_bytes_peak ?? null,
      },
      latest_completed_at_utc: cells[0]?.completed_at_utc ?? null,
      current_run_ids: cells.map((cell) => cell.run_id),
      observed_quality_latency_pareto: false,
      observed_quality_parameters_pareto: false,
      observed_quality_artifact_size_pareto: false,
      known_provider_cost_quality_pareto: false,
    };
  });
  return {
    schema_version: 'fixture',
    quality_policy: {
      quality_policy_id: 'fixture-fallback',
      label: 'Fixture fallback',
      aggregation: 'mean',
      coverage_requirement: 'complete',
      normalization: 'unit metrics to 0-100',
    },
    cohort_policy: {
      policy_id: 'fixture',
      description: 'Fixture payload',
      benchmark_signatures: {},
    },
    model_summaries: modelSummaries,
    capability_summaries: [],
    dataset_summaries: [],
  };
}

export function OverviewPage() {
  const decision = overview.decision ?? fallbackDecision(overview);
  const initialQuery = currentQuery();
  const [thinking, setThinking] = useState<ThinkingMode>('all');
  const thinkingModels = useMemo(() => decision.model_summaries.filter(model => matchesThinking(model.model_key, thinking)), [decision.model_summaries, thinking]);
  const [deployment, setDeployment] = useState<DeploymentFilter>(() => {
    const value = initialQuery.get('deployment');
    return value === 'local' || value === 'api' ? value : 'all';
  });
  const [visibleSignatures, setVisibleSignatures] = useState<string[]>(() => {
    const value = initialQuery.get('models');
    return value ? value.split(',').filter(Boolean) : [];
  });
  const [hoveredSignature, setHoveredSignature] = useState<string | null>(null);

  const deploymentModels = useMemo(
    () =>
      thinkingModels.filter(
        (model) => deployment === 'all' || model.deployment === deployment,
      ),
    [thinkingModels, deployment],
  );
  const visibleModels = useMemo(() => {
    if (visibleSignatures.length === 0) return deploymentModels;
    const requested = new Set(visibleSignatures);
    return deploymentModels.filter((model) => requested.has(model.model_signature));
  }, [deploymentModels, visibleSignatures]);
  const ranked = [...visibleModels].sort(
    (a, b) => (b.overall_quality_score ?? -1) - (a.overall_quality_score ?? -1),
  );
  const bestQuality = ranked.find((model) => model.quality_coverage_complete) ?? ranked[0];
  const bestLocal = ranked.find((model) => model.deployment === 'local');
  const fastest = [...visibleModels]
    .filter((model) => model.latency_p50_ms != null)
    .sort((a, b) => Number(a.latency_p50_ms) - Number(b.latency_p50_ms))[0];
  const pricedApiModels = [...visibleModels].filter(
    (model) =>
      model.deployment !== 'local' &&
      model.provider_cost_known &&
      model.provider_cost_per_1k_cases_usd != null,
  );
  const cheapest =
    pricedApiModels
      .filter((model) => model.provider_cost_status === 'complete')
      .sort(
        (a, b) =>
          Number(a.provider_cost_per_1k_cases_usd) -
          Number(b.provider_cost_per_1k_cases_usd),
      )[0] ??
    pricedApiModels.sort(
      (a, b) =>
        Number(a.provider_cost_per_1k_cases_usd) -
        Number(b.provider_cost_per_1k_cases_usd),
    )[0];
  const [selectedSignatures, setSelectedSignatures] = useState<string[]>(() => {
    const fromQuery = initialQuery.get('selected');
    if (fromQuery) {
      return fromQuery.split(',').filter(Boolean);
    }
    const fallback = bestLocal?.model_signature ?? bestQuality?.model_signature;
    return fallback ? [fallback] : [];
  });

  const selectedSignature = selectedSignatures[0] ?? null;

  const selected =
    visibleModels.find((model) => model.model_signature === selectedSignature) ??
    ranked[0] ??
    null;

  const selectedCohort = useMemo(() => {
    if (!selectedSignatures.length) return selected ? [selected] : [];
    return visibleModels.filter((m) => selectedSignatures.includes(m.model_signature));
  }, [selectedSignatures, visibleModels, selected]);

  const selectModel = (signature: string) => {
    setSelectedSignatures([signature]);
    updateQuery({ selected: signature });
  };

  const toggleSelectedModel = (signature: string, isMultiToggle: boolean) => {
    if (!isMultiToggle) {
      selectModel(signature);
      return;
    }
    const current = new Set(selectedSignatures);
    if (current.has(signature)) {
      current.delete(signature);
    } else {
      current.add(signature);
    }
    const next = visibleModels
      .filter((m) => current.has(m.model_signature))
      .map((m) => m.model_signature);
    const finalSelection = next.length > 0 ? next : [signature];
    setSelectedSignatures(finalSelection);
    updateQuery({ selected: finalSelection.join(',') });
  };

  const clearSelection = () => {
    if (selected) {
      setSelectedSignatures([selected.model_signature]);
      updateQuery({ selected: selected.model_signature });
    }
  };

  const changeDeployment = (value: DeploymentFilter) => {
    setDeployment(value);
    setVisibleSignatures([]);
    setHoveredSignature(null);
    updateQuery({
      deployment: value === 'all' ? null : value,
      models: null,
    });
  };
  const changeVisibleModels = (signatures: string[]) => {
    setVisibleSignatures(signatures);
    setHoveredSignature(null);
    updateQuery({ models: signatures.length ? signatures.join(',') : null });
  };

  return (
    <>
      {overview.fixture ? (
        <div className="fixture-banner">
          Fixture preview · run a projected benchmark to populate measured latency,
          cost and dataset analytics.
        </div>
      ) : null}

      <PageHeader
        eyebrow="Current comparable results"
        title="Model Capability Benchmark"
        description="Decision-first analysis across quality, observed latency, known provider cost and dataset-level strengths."
        actions={
          <>
            <span className="header-chip">MCB v2</span>
            <span className="header-chip current">CURRENT only</span>
          </>
        }
      />

      <ThinkingFilter value={thinking} onChange={mode => {setThinking(mode); changeVisibleModels([]); setSelectedSignatures([]);}} />
      <ModelFilterBar
        models={thinkingModels}
        visibleSignatures={visibleSignatures}
        deployment={deployment}
        onVisibleSignaturesChange={changeVisibleModels}
        onDeploymentChange={changeDeployment}
        hoveredModel={hoveredSignature}
        selectedModel={selected?.model_signature}
        selectedModels={selectedSignatures}
        onHover={setHoveredSignature}
        onSelect={selectModel}
        onToggleSelect={toggleSelectedModel}
      />

      <section className="kpi-grid">
        <MetricCard
          icon={<Trophy size={19} />}
          label="Best quality"
          model={bestQuality?.model_key ?? 'No result'}
          value={score(bestQuality?.overall_quality_score)}
          caption="Overall benchmark quality · 0–100"
          tone="blue"
          onClick={() => bestQuality && selectModel(bestQuality.model_signature)}
        />
        <MetricCard
          icon={<Laptop size={19} />}
          label="Best local model"
          model={bestLocal?.model_key ?? 'No local result'}
          value={score(bestLocal?.overall_quality_score)}
          caption="Highest quality among CURRENT local models"
          tone="green"
          onClick={() => bestLocal && selectModel(bestLocal.model_signature)}
        />
        <MetricCard
          icon={<Zap size={19} />}
          label="Fastest observed"
          model={fastest?.model_key ?? 'No latency evidence'}
          value={milliseconds(fastest?.latency_p50_ms)}
          caption="Lowest observed P50 · environment-specific"
          tone="amber"
          onClick={() => fastest && selectModel(fastest.model_signature)}
        />
        <MetricCard
          icon={<BadgeDollarSign size={19} />}
          label="Lowest known API cost"
          model={cheapest?.model_key ?? 'No known provider cost'}
          value={providerCostValue(
            cheapest?.provider_cost_status,
            cheapest?.provider_cost_per_1k_cases_usd,
          )}
          caption={
            cheapest
              ? providerCostCoverage(
                  cheapest.provider_cost_status,
                  cheapest.provider_cost_priced_cases,
                  cheapest.provider_cost_total_cases,
                  cheapest.provider_cost_coverage_rate,
                )
              : 'No priced API evidence'
          }
          tone="violet"
          onClick={() => cheapest && selectModel(cheapest.model_signature)}
        />
      </section>

      <section className="overview-quality-row">
        <QualityLeaderboard
          models={visibleModels}
          selectedModel={selected?.model_signature}
          selectedModels={selectedSignatures}
          hoveredModel={hoveredSignature}
          onSelect={selectModel}
          onToggleSelect={toggleSelectedModel}
          onHover={setHoveredSignature}
        />
      </section>

      <section className="overview-tradeoff-grid">
        <TradeoffScatter
          title="Quality × latency"
          description="Observed trade-off. Higher quality and lower P50 are better."
          models={visibleModels}
          xMetric="latency"
          selectedModel={selected?.model_signature}
          selectedModels={selectedSignatures}
          hoveredModel={hoveredSignature}
          onSelect={selectModel}
          onToggleSelect={toggleSelectedModel}
          onHover={setHoveredSignature}
        />
        <TradeoffScatter
          title="Quality × cost"
          description="Known provider cost only. Local runtime cost is never treated as zero."
          models={visibleModels}
          xMetric="cost"
          selectedModel={selected?.model_signature}
          selectedModels={selectedSignatures}
          hoveredModel={hoveredSignature}
          onSelect={selectModel}
          onToggleSelect={toggleSelectedModel}
          onHover={setHoveredSignature}
        />
      </section>

      <section className="overview-lower-grid">
        <DatasetHeatmap
          datasets={decision.dataset_summaries.filter((dataset) =>
            visibleModels.some((model) => model.model_key === dataset.model_key),
          )}
          models={visibleModels}
          selectedModel={selected?.model_signature}
          selectedModels={selectedSignatures}
          hoveredModel={hoveredSignature}
          onSelect={selectModel}
          onToggleSelect={toggleSelectedModel}
          onHover={setHoveredSignature}
        />

        <aside className="analysis-card selected-model-card">
          {selected ? (
            <>
              <div className="selected-model-heading">
                <div className="selected-model-icon"><Cpu size={22} /></div>
                <div>
                  <div className="selected-model-badges-row">
                    <span>
                      {selectedCohort.length > 1
                        ? `${selectedCohort.length} models selected`
                        : 'Selected model'}
                    </span>
                    <ModelParamBadge parameters_b={selected.parameters_b} deployment={selected.deployment} />
                    <ModelQuantBadge quantization={selected.quantization} deployment={selected.deployment} />
                  </div>
                  <h2>{selected.model_key}</h2>
                  <p>
                    {selectedCohort.length > 1
                      ? `Focus on ${selected.model_key} with ${selectedCohort.length} models highlighted across charts.`
                      : selected.deployment === 'local'
                        ? 'Local execution context and measured efficiency.'
                        : 'API execution context and provider-reported economics.'}
                  </p>
                </div>
                <DeploymentBadge deployment={selected.deployment} />
              </div>

              {selectedCohort.length > 1 ? (
                <div className="selected-cohort-chips">
                  {selectedCohort.map((m) => (
                    <button
                      type="button"
                      key={m.model_signature}
                      className={
                        'selected-cohort-chip ' +
                        (m.model_signature === selected.model_signature ? 'active' : '')
                      }
                      onClick={() => selectModel(m.model_signature)}
                      title={`Focus ${m.model_key}`}
                    >
                      <ModelMarker signature={m.model_signature} size={8} />
                      <span>{modelDisplayLabel(m.model_key)}</span>
                      <span
                        className="cohort-remove"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSelectedModel(m.model_signature, true);
                        }}
                        title={`Deselect ${m.model_key}`}
                      >
                        ×
                      </span>
                    </button>
                  ))}
                  <button
                    type="button"
                    className="clear-cohort-button"
                    onClick={clearSelection}
                    title="Reset to single selection"
                  >
                    Reset
                  </button>
                </div>
              ) : null}

              <div className="model-param-summary">
                <div className="param-item">
                  <span className="param-label">Family</span>
                  <strong className="param-val">{selected.family || '—'}</strong>
                </div>
                <div className="param-item">
                  <span className="param-label">Params</span>
                  <strong className="param-val">
                    {selected.parameters_b != null
                      ? `${selected.parameters_b}B`
                      : selected.deployment === 'api'
                        ? 'Closed'
                        : '—'}
                  </strong>
                </div>
                <div className="param-item">
                  <span className="param-label">Quant</span>
                  <strong className="param-val">
                    {selected.quantization || (selected.deployment === 'api' ? 'FP16' : '—')}
                  </strong>
                </div>
                <div className="param-item">
                  <span className="param-label">Format</span>
                  <strong className="param-val">
                    {selected.artifact_format ? selected.artifact_format.toUpperCase() : (selected.deployment === 'api' ? 'API' : '—')}
                  </strong>
                </div>
              </div>

              <ModelSamplingMiniGrid model={selected} />

              <ModelTagList tags={selected.tags} />

              <dl className="detail-list">
                <div>
                  <dt>Runtime</dt>
                  <dd>{selected.runtime_key || '—'}</dd>
                </div>
                <div>
                  <dt>Hardware</dt>
                  <dd>{selected.deployment === 'local' ? (selected.execution_environment?.cpu_model ?? 'Unavailable') : 'Provider managed / unavailable'}</dd>
                </div>
                <div>
                  <dt>Memory</dt>
                  <dd>{bytes(selected.execution_environment?.total_memory_bytes)}</dd>
                </div>
                <div>
                  <dt>P50 / P95</dt>
                  <dd>
                    {milliseconds(selected.latency_p50_ms)}
                    <span> / </span>
                    {milliseconds(selected.latency_p95_ms)}
                  </dd>
                </div>
                <div>
                  <dt><MemoryStick size={14} /> Peak RSS</dt>
                  <dd>{bytes(selected.resource_summary.process_rss_bytes_peak)}</dd>
                </div>
                <div>
                  <dt><Cpu size={14} /> CPU avg</dt>
                  <dd>{cpu(selected.resource_summary.process_cpu_percent_avg)}</dd>
                </div>
                <div>
                  <dt><Database size={14} /> Provider cost</dt>
                  <dd>
                    {providerCostValue(
                      selected.provider_cost_status,
                      selected.provider_cost_per_1k_cases_usd,
                    )}
                    {selected.provider_cost_known ? ' / 1k cases' : ''}
                    <small className="cost-coverage-inline">
                      {providerCostCoverage(
                        selected.provider_cost_status,
                        selected.provider_cost_priced_cases,
                        selected.provider_cost_total_cases,
                        selected.provider_cost_coverage_rate,
                      )}
                    </small>
                  </dd>
                </div>
                <div>
                  <dt>Pricing</dt>
                  <dd>
                    {selected.provider_cost_pricing
                      ? [
                          selected.provider_cost_pricing.as_of
                            ? 'as of ' + selected.provider_cost_pricing.as_of
                            : null,
                          selected.provider_cost_pricing.processing,
                        ].filter(Boolean).join(' · ')
                      : selected.deployment === 'local'
                        ? 'Not applicable'
                        : 'No frozen price match'}
                  </dd>
                </div>
              </dl>

              <div className="selected-model-actions">
                <AppLink
                  className="secondary-button"
                  href={'/models/' + encodeURIComponent(selected.model_signature)}
                >
                  Open model
                </AppLink>
                {selectedCohort.length >= 2 ? (
                  <AppLink
                    className="primary-button"
                    href={
                      '/compare?modelA=' +
                      encodeURIComponent(selectedCohort[0].model_key) +
                      '&modelB=' +
                      encodeURIComponent(selectedCohort[1].model_key)
                    }
                  >
                    Compare 2 Selected
                  </AppLink>
                ) : (
                  <AppLink
                    className="primary-button"
                    href={'/compare?modelA=' + encodeURIComponent(selected.model_key)}
                  >
                    Compare
                  </AppLink>
                )}
              </div>
            </>
          ) : (
            <div className="empty-visual">Select a model to inspect its execution context.</div>
          )}
        </aside>
      </section>

      <MethodologyAccordion policyLabel={decision.quality_policy.label} />
    </>
  );
}
