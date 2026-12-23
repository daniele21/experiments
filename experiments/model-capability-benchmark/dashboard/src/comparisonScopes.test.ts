import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { legacyScopes, paired, reasoningAudit } from './comparisonScopes.ts';
import type { BinaryEvidence, DashboardBundle } from './types.ts';

const payload = JSON.parse(readFileSync(new URL('../..'+'/results/published/dashboard-data.json',import.meta.url),'utf8')) as DashboardBundle;
test('legacy Core snapshot gates ranking without deleting historical evidence',()=>{
  const core=legacyScopes(payload.overview).core;
  assert.ok(core.coverage.length>0);
  assert.ok(core.decision.model_summaries.some(m=>m.model_key==="muse-glimmer-1.5-30b-q4k-lmstudio-thinking-medium-64"));
  assert.ok(core.decision.model_summaries.every(m=>m.observed_case_count===468));
  assert.ok(core.frontier.points.every(p=>core.coverage.some(c=>c.eligible&&c.model_signature===p.model_signature)));
  assert.ok(!core.frontier.points.some(p=>p.model_key==='qwen3.5-2b-q4km-compare-on'));
});
test('paired comparison requires same signature and identical sample identities',()=>{
  const evidence:BinaryEvidence={model_signature:'a',model_key:'a',capability_id:'c',benchmark_signature:'v',
    metric:'accuracy',metric_matches_primary:true,outcomes:{x:1,y:0,z:0},ci95:null,difficulty:[]};
  const b={...evidence,model_key:'b',model_signature:'b',outcomes:{x:1,y:1,z:0}};
  const result=paired(evidence,b);
  assert.ok(result);
  assert.equal(result.n,3); assert.equal(result.delta,1/3); assert.equal(result.bOnly,1);
  assert.equal(result.p,1);
  assert.equal(paired(evidence,{...b,benchmark_signature:'other'}),null);
  assert.equal(paired(evidence,{...b,outcomes:{x:1,y:1,q:0}}),null);
});
test('identical requested Qwen effort evidence is surfaced as an audit, not a bug claim',()=>{
  const scope=legacyScopes(payload.overview).core;
  const modelKeys=scope.decision.model_summaries.map(m=>m.model_key);
  if(modelKeys.includes('qwen4-35b-a3b-native-static2-high')&&modelKeys.includes('qwen4-35b-a3b-native-static2-medium'))
    assert.ok(reasoningAudit(scope).some(w=>w.a.includes('native-static2')&&w.b.includes('native-static2')));
});
