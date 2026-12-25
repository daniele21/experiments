import assert from 'node:assert/strict';
import test from 'node:test';
import { configurationPresentation, configurationShortLabel, configurationOptionLabel, sensitivityConfigurationLabel, sensitivityDimensionLabel, sensitivityCampaignLabel, qwenBudgetRunIndex, recordedBudgetLabel, evidenceHref, modelOrder, hideOlderQwen } from './modelPresentation.ts';
import { shortFamilyLabel, familyLayout } from './components/frontierFamilyLayout.ts';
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

test('Qwen budget nomenclature is consistent, human-readable, and distinct in plots and selectors', () => {
  for(const p of points){
    const budget=p.reasoning_budget;
    assert.equal(configurationPresentation(p).label,'Qwen 3.8 27B · Budget '+budget+' tokens');
    assert.equal(configurationShortLabel(p),'Qwen 3.8 · Budget '+budget);
    assert.equal(configurationOptionLabel(p,points),configurationPresentation(p).label);
    assert.equal(shortFamilyLabel(p,points),'Budget '+budget);
  }
  const layout=familyLayout(points.map((point,i)=>({point,x:100+i*140,y:100+i*10})),
    {left:20,right:800,top:10,bottom:400},false,null,null,()=>false);
  assert.deepEqual([...layout.names.values()],points.map(p=>'Qwen 3.8 · Budget '+p.reasoning_budget));
  const history={...points[0],source_model_signature:undefined,reasoning_budget:undefined};
  assert.equal(configurationPresentation(history).label,'Qwen 3.8 27B · Thinking on');
  const unrelated={...points[0],model_key:'unrelated',source_model_signature:undefined};
  assert.equal(configurationPresentation(unrelated).label,'unrelated');
});

test('sensitivity and audit labels track actual recorded budgets instead of run IDs or campaign strings', () => {
  const records=points.map(p=>({run_id:p.source_run_id!,model_key:p.model_key,sweep_id:'reasoning-budget',
    inference_config:{reasoning_budget:p.reasoning_budget},label:'inference.reasoning_budget='+p.reasoning_budget,is_baseline:p.reasoning_budget===64}));
  const index=qwenBudgetRunIndex(records,points);
  assert.equal(sensitivityConfigurationLabel(records[0]),'Qwen 3.8 27B · Budget 64 tokens · Baseline');
  assert.equal(sensitivityConfigurationLabel(records[1]),'Qwen 3.8 27B · Budget 128 tokens');
  assert.equal(sensitivityDimensionLabel('inference.reasoning_budget'),'Thinking budget (tokens)');
  assert.equal(sensitivityCampaignLabel('qwen38-model-card-budget-advanced-v1 · advanced · seed 42 · suite 1'),'Qwen 3.8 · Model card budget sweep (v1) · advanced · seed 42 · suite 1');
  for(const p of points)assert.equal(recordedBudgetLabel(index,p.source_run_id!,p.model_key),configurationPresentation(p).label);
  assert.equal(recordedBudgetLabel(index,'missing',points[0].model_key),null);
  const conflict=qwenBudgetRunIndex([...records,{...records[0],inference_config:{reasoning_budget:512}}]);
  assert.equal(recordedBudgetLabel(conflict,records[0].run_id,records[0].model_key),null);
});

test('publisher standard configurations and legacy aliases remain distinguishable', () => {
  const off:FrontierPoint={...points[0],model_signature:'loyal-off-card',
    source_model_signature:'loyal-off',source_run_id:'loyal-off-run',model_key:'loyal-6gb',
    family:'loyal',reasoning_budget:null,quantization:'TQ1_0'};
  const on:FrontierPoint={...off,model_signature:'loyal-on-card',source_model_signature:'loyal-on',
    source_run_id:'loyal-on-run',model_key:'loyal-6gb-thinking'};
  const legacy:FrontierPoint={...off,model_signature:'loyal-off',source_model_signature:undefined,
    source_run_id:undefined,sampling_policy:undefined};
  const peers=[off,on,legacy];
  assert.equal(configurationPresentation(off).label,'Loyal 6GB · Thinking off · Model card');
  assert.equal(configurationPresentation(on).label,'Loyal 6GB · Thinking on · Model card');
  assert.equal(configurationPresentation(legacy).label,'Loyal 6GB · Thinking off');
  assert.equal(configurationOptionLabel(off,peers),configurationPresentation(off).label);
  assert.equal(configurationOptionLabel(on,peers),configurationPresentation(on).label);
  assert.equal(configurationShortLabel(on),'Loyal 6GB · On · Card');
  assert.equal(shortFamilyLabel(off,peers),'Off · Card');
  assert.equal(evidenceHref(off),'/runs/loyal-off-run');
  assert.equal(filterFrontierSelection(peers,['loyal-on-card']).length,1);
  const other={...off,model_key:'lfm3-1.7b-q8',family:'lfm3'};
  assert.equal(configurationPresentation(other).label,'lfm3-1.7b-q8 · Model card');
  const budget={...on,reasoning_budget:128};
  assert.equal(configurationPresentation(budget).label,'Loyal 6GB · Thinking on · Budget 128 tokens');
});

test('Muse 128 conditioning has its own comparable point, not a budget', () => {
  const key='muse-glimmer-1.5-30b-q4k-lmstudio-thinking-medium-';
  const arms = [64,128].map(strength=>({...points[0],model_signature:'muse-config-'+strength,
    source_model_signature:'muse-'+strength,source_run_id:'muse-run-'+strength,
    model_key:key+strength,family:'muse-glimmer',reasoning_budget:null}));
  assert.equal(configurationPresentation(arms[1]).label,'Muse Glimmer 1.5 30B · Thinking Medium (128) · Model card');
  assert.match(configurationShortLabel(arms[1]), /128/);
  assert.notEqual(configurationPresentation(arms[0]).label,configurationPresentation(arms[1]).label);
  assert.equal(recalculateFrontier(arms).length,2);
  assert.deepEqual(filterFrontierSelection(arms,['muse-config-128']),[arms[1]]);
  assert.equal(evidenceHref(arms[1]),'/runs/muse-run-128');
});

test('Qwen 4 Low, High and XHigh publisher runs remain distinct Pareto points', () => {
  const arms = ['low','high','xhigh'].map((mode,i)=>({...points[0],
    model_signature:'q4-config-'+mode,source_model_signature:'q4-'+mode,
    source_run_id:'q4-run-'+mode,model_key:'qwen4-35b-a3b-native-static2-'+mode,
    family:'qwen4',reasoning_budget:null,latency_p50_ms:1000+1000*i,
    quality:80+i,parameters_b:35,artifact_size_bytes:66253568128}));
  assert.deepEqual(arms.map(p=>configurationPresentation(p).label),
    ['Qwen 4 · Low · Model card','Qwen 4 · High · Model card','Qwen 4 · XHigh · Model card']);
  assert.equal(new Set(arms.map(p=>configurationShortLabel(p))).size,3);
  assert.equal(recalculateFrontier(arms).length,3);
  assert.deepEqual(filterFrontierSelection(arms,['q4-config-xhigh']),[arms[2]]);
  assert.equal(evidenceHref(arms[2]),'/runs/q4-run-xhigh');
});


test('Gemma MoE QAT has distinct named budget points, not native effort presets', () => {
  const arms = points.slice(0,3).map(p=>({...p,model_key:'gemma-4-26b-a4b-qat-q4_0-thinking',family:'gemma4',quantization:'QAT-Q4_0'}));
  assert.deepEqual(arms.map(p=>configurationPresentation(p).label),
    ['Gemma 4 MoE QAT · Low (64 tokens)','Gemma 4 MoE QAT · Medium (128 tokens)','Gemma 4 MoE QAT · High (256 tokens)']);
  assert.equal(new Set(arms.map(p=>configurationShortLabel(p))).size,3);
  assert.equal(recalculateFrontier(arms).length,3);
  assert.deepEqual(filterFrontierSelection(arms,['config-128']),[arms[1]]);
  assert.equal(evidenceHref(arms[1]),'/runs/run-128');
  assert.equal(sensitivityConfigurationLabel({...arms[1],run_id:'run-128',sweep_id:'reasoning-budget',
    inference_config:{reasoning_budget:128},label:'budget=128',is_baseline:false}),configurationPresentation(arms[1]).label);
});
