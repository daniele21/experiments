import type { ReactNode } from 'react';
import { capabilityPayloads } from './data';
import { usePathname } from './router';
import { Shell } from './components/Shell';
import { DatasetCatalogPage } from './components/DatasetGuide';
import { MethodologyPage } from './pages/MethodologyPage';
import { InsightScopeProvider } from './InsightScope';
import { InsightsPage } from './pages/InsightsPages';
import { ErrorAnalysisPage } from './pages/ErrorAnalysis';
import { DatasetResultsPage } from './pages/DatasetResults';
import { BudgetPage, FailureModesPage } from './pages/DiagnosePages';
import { SkillsPage } from './pages/SkillsPage';
import { AdvisorPage } from './pages/AdvisorPage';
import { ModelInfoProvider } from './components/ModelInfo';
import { FrontierPage, SensitivityPage } from './pages/ExperimentPages';
import { ExecutivePage, type ExecutiveView } from './pages/ExecutivePages';
import {
  CapabilityPage,
  DatasetPage,
  DisagreementsPage,
  ModelPage,
  ModelsPage,
  PlaceholderPage,
  RunPage,
  RunsPage,
  SharePage,
} from './pages/ExplorerPages';

/** Remount query-driven pages when a link changes their parameters. */
const routeQuery = () => location.search || (location.hash.split('?')[1] ?? '');

export function App() {
  const pathname = usePathname();
  const disagreementMatch = pathname.match(
    /^\/capabilities\/([^/]+)\/disagreements$/,
  );
  const capabilityMatch = pathname.match(/^\/capabilities\/([^/]+)$/);
  const modelMatch = pathname.match(/^\/models\/([^/]+)$/);
  const datasetMatch = pathname.match(/^\/datasets\/([^/]+)$/);
  const runMatch = pathname.match(/^\/runs\/([^/]+)$/);
  const executiveMatch = pathname.match(/^\/executive\/(scorecard|quality|speed|size|cost|capabilities|dataset-fit|reliability)$/);

  let page: ReactNode;
  if (pathname === '/' || pathname === '/overview' || pathname === '/landscape') {
    page = <InsightsPage view="landscape" />;
  } else if (pathname === '/errors') {
    page = <ErrorAnalysisPage key={'errors'+routeQuery()} />;
  } else if (pathname === '/by-dataset') {
    page = <DatasetResultsPage key={'by-dataset'+routeQuery()} />;
  } else if (pathname === '/advisor') {
    page = <AdvisorPage />;
  } else if (pathname === '/failures') {
    page = <FailureModesPage />;
  } else if (pathname === '/skills') {
    page = <SkillsPage />;
  } else if (pathname === '/budget') {
    page = <BudgetPage />;
  } else if (pathname === '/reliability') {
    page = <InsightsPage view="reliability" />;
  } else if (pathname === '/intelligence') {
    page = <InsightsPage view="intelligence" />;
  } else if (pathname === '/benchmarks') {
    page = <MethodologyPage />;
  } else if (pathname === '/executive') {
    page = <ExecutivePage view="scorecard" />;
  } else if (executiveMatch) {
    page = <ExecutivePage view={executiveMatch[1] as ExecutiveView} />;
  } else if (pathname === '/models') {
    page = <ModelsPage />;
  } else if (modelMatch) {
    page = <ModelPage signature={decodeURIComponent(modelMatch[1])} />;
  } else if (disagreementMatch) {
    const capabilityId = decodeURIComponent(disagreementMatch[1]);
    const payload = capabilityPayloads[capabilityId];
    page = payload ? (
      <DisagreementsPage payload={payload} />
    ) : (
      <PlaceholderPage title="Capability not found" />
    );
  } else if (capabilityMatch) {
    const capabilityId = decodeURIComponent(capabilityMatch[1]);
    const payload = capabilityPayloads[capabilityId];
    page = payload ? (
      <CapabilityPage key={capabilityId} payload={payload} />
    ) : (
      <PlaceholderPage title="Capability not found" />
    );
  } else if (pathname === '/datasets') {
    page = <DatasetCatalogPage />;
  } else if (datasetMatch) {
    page = <DatasetPage key={datasetMatch[1]} datasetId={decodeURIComponent(datasetMatch[1])} />;
  } else if (pathname === '/frontier') {
    page = <FrontierPage />;
  } else if (pathname === '/sensitivity') {
    page = <SensitivityPage />;
  } else if (pathname === '/compare') {
    page = <InsightsPage key={"compare"+routeQuery()} view="comparison" />;
  } else if (pathname === '/runs') {
    page = <RunsPage />;
  } else if (runMatch) {
    page = <RunPage runId={decodeURIComponent(runMatch[1])} />;
  } else if (pathname === '/share') {
    page = <SharePage />;
  } else {
    page = <PlaceholderPage title="Not found" />;
  }

  return <InsightScopeProvider><ModelInfoProvider><Shell>{page}</Shell></ModelInfoProvider></InsightScopeProvider>;
}
