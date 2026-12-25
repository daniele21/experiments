import { legacyScopes, emptyAdvancedV2Scope } from './comparisonScopes';
import { modelDisplayLabel, qwenBudgetRunIndex, recordedBudgetLabel } from './modelPresentation';
import overviewFixture from './data/overview.fixture.json';
import capabilityFixture from './data/structured-output.fixture.json';
import type {
  CapabilityPayload,
  DashboardBundle,
  ModelPayload,
  OverviewPayload,
  RunPayload,
} from './types';

declare global {
  interface Window {
    __MCB_DATA_URL__?: string;
    __MCB_DASHBOARD_DATA__?: DashboardBundle;
    __MCB_OVERVIEW__?: OverviewPayload;
    __MCB_CAPABILITY__?: CapabilityPayload;
    __MCB_CAPABILITIES__?: Record<string, CapabilityPayload>;
    __MCB_MODELS__?: Record<string, ModelPayload>;
    __MCB_RUNS__?: Record<string, RunPayload>;
  }
}

export const rawOverview =
  (window.__MCB_DASHBOARD_DATA__?.overview ?? window.__MCB_OVERVIEW__ ?? overviewFixture) as OverviewPayload;

export const comparisonScopes = {...legacyScopes(rawOverview), "advanced-v2":emptyAdvancedV2Scope(), "advanced-v2-extended":emptyAdvancedV2Scope('advanced-v2-extended'), ...rawOverview.comparison_scopes};
// Fixture-only demo retains the embedded example; live published evidence uses aligned cohorts.
export const overview: OverviewPayload = rawOverview.fixture ? rawOverview : {
  ...rawOverview, decision: comparisonScopes.core.decision, frontier: comparisonScopes.core.frontier,
};

export const capability =
  (window.__MCB_DASHBOARD_DATA__?.capabilities['structured-output']
    ?? Object.values(window.__MCB_DASHBOARD_DATA__?.capabilities ?? {})[0]
    ?? window.__MCB_CAPABILITY__ ?? capabilityFixture) as CapabilityPayload;

export const capabilityPayloads: Record<string, CapabilityPayload> =
  window.__MCB_DASHBOARD_DATA__?.capabilities ?? window.__MCB_CAPABILITIES__ ?? {
    [capability.capability_id]: capability,
  };

export const modelPayloads = window.__MCB_DASHBOARD_DATA__?.models ?? window.__MCB_MODELS__ ?? {};
export const runPayloads = window.__MCB_DASHBOARD_DATA__?.runs ?? window.__MCB_RUNS__ ?? {};

// Read recorded sweep parameters, not UUIDs or inferred name suffixes. The
// underlying archive retains its original model and execution identities.
const budgetRuns=qwenBudgetRunIndex(rawOverview.sensitivity?.points??[],comparisonScopes.advanced.decision.model_summaries);
export const runModelLabel=(runId:string,modelKey:string)=>recordedBudgetLabel(budgetRuns,runId,modelKey)??modelDisplayLabel(modelKey);
export function runBudgetLabel(runId:string):string|null {
  const models=runPayloads[runId]?.models;
  return models?.length===1?recordedBudgetLabel(budgetRuns,runId,models[0].model_key):null;
}

// Full immutable evidence catalogue; never derive it from a comparison cohort.
import { archiveModels, archiveRuns } from './evidenceArchive';
export const archiveConfigurations = archiveModels(rawOverview, modelPayloads, runPayloads);
export const archivedRuns = archiveRuns(rawOverview, runPayloads);
