import assert from 'node:assert/strict';
import test from 'node:test';
import { configurationPresentation, evidenceHref, modelOrder, hideOlderQwen } from './modelPresentation.ts';
import { recalculateFrontier, filterFrontierSelection } from './components/frontierSelection.ts';
import type { FrontierPoint } from './types';

const points = [64, 128, 256, 512].map((budget, i): FrontierPoint => ({
  model_signature: 'config-'+budget, source_model_signature:'original',
  source_run_id:'run-'+budget, configuration_id:'card-'+budget,
  sampling_policy:'model-card', reasoning_budget:budget,
  model_key:'qwen3.8-27b-ud-q4km-compare-on', family:'qwen3.8',
  parameters_b:27, quantization:'UD-Q4_K_M', artifact_size_bytes:16464440224,
  latency_p50_ms:budget*100, peak_rss_bytes:null, quality:[80,91,90,95][i],
  deployment:'local', compression_group:null,
  pareto_parameters:false, pareto_artifact_size:false, pareto_peak_rss:false, pareto_latency:false,
}));

test('four budgets remain distinct selectable points and link to original run evidence', () => {
  assert.equal(new Set(points.map(p=>configurationPresentation(p).label)).size,4);
  assert.deepEqual([...points].reverse().sort(modelOrder).map(p=>p.reasoning_budget),[64,128,256,512]);
  for(const p of points) assert.equal(evidenceHref(p),'/runs/run-'+p.reasoning_budget);
  assert.deepEqual(filterFrontierSelection(points,['config-64','config-512']).map(p=>p.reasoning_budget),[64,512]);
  const history={...points[0],model_signature:'historical',model_key:'qwen3.8-27b-ud-q4km-thinking',
    source_model_signature:undefined,source_run_id:undefined,reasoning_budget:undefined};
  assert.equal(hideOlderQwen([...points,history],'latency_p50_ms').length,5);
  assert.equal(evidenceHref(history),'/models/historical');
});

test('both dominated and non-dominated budget points stay visible after recalculation', () => {
  const measured = recalculateFrontier(points);
  assert.equal(measured.length,4);
  assert.deepEqual(measured.map(p=>p.pareto_latency),[true,true,false,true]);
  assert.deepEqual(recalculateFrontier(filterFrontierSelection(points,['config-256','config-512']))
    .map(p=>p.pareto_latency),[true,true]);
});
