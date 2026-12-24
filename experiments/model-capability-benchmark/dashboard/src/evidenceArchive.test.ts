import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { archiveModels, archiveRuns, matchesArchive, sameRecordedCohort, capabilityScope } from './evidenceArchive.ts';
import type { CapabilityCell, ComparisonScope, DashboardModel, DashboardBundle, OverviewPayload, ModelPayload, RunPayload } from './types';
const model=(id:string)=>({model_signature:id,model_key:id,runtime_key:'local',model_id:id,effective_model_id:id,provider_key:'local',deployment:'local'}) as DashboardModel;
const cell=(id:string,run:string,signature='v3')=>({model_signature:id,model_key:id,run_id:run,benchmark_signature:signature,execution_signature:'exec',capability_id:'qa',task_id:'qa',profile:'core',sample_count:60,primary_metric:'accuracy',primary_value:0.5,failure_count:0,completed_at_utc:'2026-01-01'}) as CapabilityCell;
const base={models:[model('A')],runs:[{run_id:'latest'}],cells:[cell('A','latest')]} as unknown as OverviewPayload;
const models={B:{model_signature:'B',model:model('B'),current_cells:[],history:[{...cell('B','old','v1'),result_state:'HISTORICAL'}],decision_summary:null}} as unknown as Record<string,ModelPayload>;
const runs={old:{run:{run_id:'old',status:'COMPLETED'},models:[model('B'),model('C')],cells:[cell('C','old')]},latest:{run:{run_id:'latest',status:'PARTIAL'},models:[model('A')],cells:[cell('A','latest')]}} as unknown as Record<string,RunPayload>;
const scope={scope:'core',profile:'core',coverage:[],expected_cases:{qa:60},benchmark_signatures:{qa:'v3'},decision:{model_summaries:[model('A')],capability_summaries:[],dataset_summaries:[]}} as unknown as ComparisonScope;
test('archive preserves summary-less models and historical runs, deduplicating by identity',()=>{
  const rows=archiveModels(base,models,runs);
  assert.deepEqual(rows.map(r=>r.model.model_signature),['A','B','C']);
  assert.equal(rows[0].cells.length,1);
  assert.equal(rows[1].cells[0].result_state,'HISTORICAL');
  assert.equal(rows[2].cells[0].run_id,'old');
  assert.equal(rows[1].summary,null);
  assert.deepEqual(rows.filter(r=>matchesArchive(r,scope,'all')).map(r=>r.model.model_signature),['A','B','C']);
  assert.deepEqual(rows.filter(r=>matchesArchive(r,scope,'comparable')).map(r=>r.model.model_signature),['A']);
  assert.equal(archiveRuns(base,runs).length,2);
});
test('historical observations never imply a paired comparison',()=>{
  assert.equal(sameRecordedCohort(cell('A','1'),cell('B','2','v1')),false);
  assert.equal(sameRecordedCohort(cell('A','1'),{...cell('B','2'),sample_count:20}),false);
  assert.equal(sameRecordedCohort(cell('A','1'),cell('B','2')),true);
});
test('capability eligibility does not relax overall scope or permit different signatures',()=>{
  const good={model_signature:'B',model_key:'B',capability_id:'qa',benchmark_signature:'v3',run_id:'b',sample_count:60,observed_case_count:60,normalized_quality_score:80};
  const bad={...good,model_signature:'C',model_key:'C',run_id:'c',benchmark_signature:'v1'};
  const raw={...base,cells:[cell('B','b'),cell('C','c','v1')],decision:{model_summaries:[model('B'),model('C')],capability_summaries:[good,bad],dataset_summaries:[]}} as unknown as OverviewPayload;
  const legacy={...scope,legacy_snapshot:true};
  assert.equal(capabilityScope(legacy,raw,'all'),legacy);
  assert.deepEqual(capabilityScope(legacy,raw,'qa').decision.model_summaries.map(m=>m.model_signature),['B']);
  assert.equal(capabilityScope(scope,raw,'qa'),scope);
});

test('current published snapshot: every model and run identity stays browsable',()=>{
  const data=JSON.parse(readFileSync(new URL('../../results/published/dashboard-data.json',import.meta.url),'utf8')) as DashboardBundle;
  const catalogue=archiveModels(data.overview,data.models,data.runs);
  const archived=archiveRuns(data.overview,data.runs);
  const modelIds=new Set(catalogue.map(row=>row.model.model_signature));
  const runIds=new Set(archived.map(row=>row.run_id));
  for(const id of Object.keys(data.models)) assert.ok(modelIds.has(id), 'Missing model '+id);
  for(const run of Object.values(data.runs)){
    assert.ok(runIds.has(run.run.run_id),'Missing run '+run.run.run_id);
    for(const m of run.models) assert.ok(modelIds.has(m.model_signature),'Missing run model '+m.model_signature);
    for(const cell of run.cells) assert.ok(catalogue.find(r=>r.model.model_signature===cell.model_signature)?.cells.some(c=>c.run_id===cell.run_id&&c.capability_id===cell.capability_id&&c.benchmark_signature===cell.benchmark_signature&&c.execution_signature===cell.execution_signature&&c.task_id===cell.task_id),'Missing result '+cell.run_id+' '+cell.model_signature+' '+cell.capability_id);
  }
  assert.equal(archived.length,runIds.size);
  assert.equal(catalogue.length,modelIds.size);
});
