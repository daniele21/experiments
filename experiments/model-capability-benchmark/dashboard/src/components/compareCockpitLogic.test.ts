import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecisionDatasetSummary, DecisionModelSummary } from '../types';
import { cockpitDatasets, cockpitDecision, cockpitMetricLeader, cockpitMetricValue } from './compareCockpitLogic.ts';

import { observedDifferences, presentationName, presentationPair, presentationPage, scatterContext, contextStatus, contextDominator, contextNeighbor, scatterDomain, editorialTasks, taskPresentationLabel, taskPresentationHeadline } from './presentationLogic.ts';

function model(key: string, quality: number | null, speed: number | null, rss: number | null): DecisionModelSummary {
  return {
    model_key: key, quality_policy_id: 'shared', quality_coverage_complete: true,
    overall_quality_score: quality, latency_p50_ms: speed, failure_rate: 0.01,
    resource_summary: { process_rss_bytes_peak: rss },
  } as DecisionModelSummary;
}
function dataset(key: string, task: string, value: number | null): DecisionDatasetSummary {
  return { model_key: key, capability_id: 'test-capability', dataset_id: task,
    normalized_quality_score: value, sample_count: 12, primary_metric:'accuracy' } as DecisionDatasetSummary;
}
describe('responsive cockpit evidence — 2 and 3 models', () => {
  const a = model('a', 70, 200, 4e9), b = model('b', 75, 400, 7e9), c = model('c', 90, 1000, 9e9);
  it('selects observed metric leaders in either model count', () => {
    assert.equal(cockpitMetricLeader([a,b], 'quality'), 1);
    assert.equal(cockpitMetricLeader([a,b,c], 'quality'), 2);
    assert.equal(cockpitMetricLeader([a,b,c], 'speed'), 0);
    assert.equal(cockpitMetricLeader([a,b,c], 'memory'), 0);
  });
  it('rejects empty, NaN and unobserved memory without creating false winners', () => {
    const missing = model('api', 95, null, null);
    assert.equal(cockpitMetricLeader([a,missing], 'speed'), null);
    assert.equal(cockpitMetricLeader([a,b,missing], 'memory'), null);
    assert.equal(cockpitMetricValue(missing, 'memory'), null);
    assert.equal(cockpitMetricValue(model('bad', 0, 0, 0), 'memory'), null);
    assert.equal(cockpitMetricValue(model('nan', Number.NaN, 10, null), 'quality'), null);
  });
  it('does not imply a ranking for ties or near-equal quality results', () => {
    const tie = model('tie', 70.03, 100, 3e9);
    assert.equal(cockpitMetricLeader([a,tie], 'quality'), null);
    assert.equal(cockpitMetricLeader([a,a], 'speed'), null);
  });
  it('shows union datasets with unavailable cells but scores wins only on shared evidence', () => {
    const rows = [
      dataset('a','math',80),dataset('b','math',75),dataset('c','math',90),
      dataset('a','schema',99),dataset('b','schema',99.03),dataset('c','schema',90),
      dataset('a','partial',75),dataset('b','partial',67),
      dataset('a','unscored',null),dataset('b','unscored',50),dataset('c','unscored',40),
    ];
    const three = cockpitDatasets([a,b,c],rows);
    assert.equal(three.union,4);
    assert.equal(three.shared,2);
    assert.deepEqual(three.wins,[0,0,1]);
    assert.equal(three.ties,1);
    assert.equal(three.datasets.find(row=>row.dataset==='partial')?.winner,null);
    assert.equal(three.datasets.find(row=>row.dataset==='unscored')?.values[0],null);
    assert.match(cockpitDecision([a,b,c],three.shared,three.union).title,/coverage/i);
    const two = cockpitDatasets([a,b],rows);
    assert.equal(two.union,4);
    assert.equal(two.shared,3);
    assert.deepEqual(two.wins,[2,0]);
    assert.equal(two.ties,1);
  });
  it('creates a conservative executive recommendation with shared coverage', () => {
    const decision = cockpitDecision([a,b,c],5,5);
    assert.match(decision.title,/C for quality.*A for observed speed/);
    assert.match(decision.description,/No universal winner/);
    const policies = [a,{...b,quality_policy_id:'different'}] as [DecisionModelSummary,DecisionModelSummary];
    assert.match(cockpitDecision(policies,5,5).title,/coverage needs review/i);
  });
  it('does not depend on hard-coded dataset names or ordering', () => {
    const rows = [dataset('b','zebra-task',52),dataset('a','zebra-task',56),
      dataset('a','aaa-new-task',45),dataset('b','aaa-new-task',49)];
    const summary = cockpitDatasets([a,b],rows);
    assert.deepEqual(summary.datasets.map(row=>row.dataset),['aaa-new-task','zebra-task']);
    assert.deepEqual(summary.wins,[1,1]);
  });
});

describe('clean presentation differences',()=>{
  it('uses the reference as denominator and retains signed observed deltas',()=>{
    const a=model('qwen3.8-27b-ud-q4km-thinking',88.7,17390,17*1024**3);
    const b=model('inkling-2-mini-ud-q4km',87.8,10490,17.2*1024**3);
    const d=observedDifferences(b,a);
    assert.ok(Math.abs(d.qualityPoints!+0.9)<1e-8);
    assert.equal(d.latencyMs,-6900);
    assert.ok(Math.abs(d.latencyPercent!+39.678)<0.001);
    assert.ok(Math.abs(d.memoryGiB!-.2)<1e-8);
    assert.equal(presentationName(a),'Qwen 27B Thinking');
    assert.equal(presentationName(b),'Inkling 2 Mini');
  });
  it('preserves unknown identities and missing or invalid observations',()=>{
    const missing=model('custom-model',null,0,null);
    assert.equal(presentationName(missing),'custom-model');
    assert.deepEqual(observedDifferences(model('observed',80,100,1e9),missing),{qualityPoints:null,latencyPercent:null,latencyMs:null,memoryGiB:null});
  });
});

describe('clean presentation shared contract',()=>{
  it('keeps B relative to A even while hovering A',()=>{
    const a={...model('a',90,2000,1e9),model_signature:'a'};
    const b={...model('b',85,1000,2e9),model_signature:'b'};
    const other={...model('c',80,500,1e9),model_signature:'c'};
    for(const shown of [[a],[b],[a,b],[b,a]])assert.deepEqual(presentationPair([a,b],shown),{reference:a,compared:b});
    assert.equal(presentationPair([a,b],[other]),null);
    assert.equal(presentationPair([a,b,other],[a,b]),null);
  });
  it('clamps presentation pagination without hiding later datasets',()=>{
    assert.equal(presentationPage('0',6),0);assert.equal(presentationPage('1',6),1);
    assert.equal(presentationPage('99',6),1);assert.equal(presentationPage('-1',6),0);
    assert.equal(presentationPage('NaN',0),0);
  });
});

describe('same-snapshot context frontier',()=>{
  const make=(key:string,q:number,ms:number,extra:Partial<DecisionModelSummary>={})=>({...model(key,q,ms,1e9),model_signature:key,deployment:'local',...extra});
  const a=make('a',90,2000),b=make('b',85,1000),c=make('c',88,900);
  it('uses the same measured local policy cohort, and identifies real dominators',()=>{
    const field=[a,b,c,make('tie',90,2000),make('cloud',99,10,{deployment:'api'}),make('policy',99,10,{quality_policy_id:'other'}),make('result',99,10,{result_policy:'consolidated-latest-attempt'}),make('missing',90,0)];
    const ctx=scatterContext(field,[a,b],'speed');
    assert.equal(ctx.eligible,true);assert.equal(ctx.points.length,4);assert.equal(ctx.excluded,3);
    assert.deepEqual(ctx.efficient.map(p=>p.model.model_signature),['c','a','tie']);
    assert.equal(contextStatus(ctx,'a'),'efficient');assert.equal(contextStatus(ctx,'b'),'dominated');assert.equal(contextDominator(ctx,'b')?.model.model_signature,'c');
    assert.equal(contextStatus(ctx,'cloud'),'unavailable');assert.equal(contextDominator(ctx,'a'),undefined);
  });
  it('suppresses frontier instead of dropping a selected configuration with incompatible evidence',()=>{
    const other=make('other',95,100,{quality_policy_id:'different'});
    const ctx=scatterContext([a,b,other],[a,other],'speed');
    assert.equal(ctx.eligible,false);assert.equal(ctx.points.length,3);assert.equal(ctx.efficient.length,0);
    assert.equal(contextStatus(ctx,'a'),'unavailable');
  });
});


describe('coverage and editorial evidence contract',()=>{
  const a={...model('a',90,2000,1e9),model_signature:'a'};
  const b={...model('b',85,1000,1e9),model_signature:'b'};
  const row=(m:DecisionModelSummary,capability:string,ds:string,v:number|null,count:number,metric='accuracy')=>({...dataset(m.model_key,ds,v),model_signature:m.model_signature,capability_id:capability,primary_metric:metric,sample_count:count});
  it('counts shared scored pairs with a consistent union and keeps unique observed dataset IDs separate',()=>{
    const report=cockpitDatasets([a,b],[
      row(a,'intent','banking77',90,154),row(b,'intent','banking77',88,154),
      row(a,'oos','banking77',35,17,'oos_correct'),row(b,'oos','banking77',87,77,'oos_correct'),
      row(b,'oos','clinc150',99,60),
      row({...a,model_signature:'stale'},'oos','clinc150',100,60),
      row(a,'qa','qa',null,12),row(b,'qa','qa',85,12),
      row(a,'math','math',92,40,'exact_match'),row(b,'math','math',72,40,'accuracy')
    ]);
    assert.equal(report.union,5);assert.equal(report.shared,4);
    assert.deepEqual(report.scoredByModel,[4,5]);
    assert.equal(report.sharedSameMetric,3);assert.equal(report.sharedSameMetricEqualCounts,2);
    assert.equal(report.signatureMismatchCount,1);assert.equal(report.sharedAligned,1);
    assert.ok(report.scoredByModel.every(count=>count>=report.shared));
    assert.equal(report.datasets.find(r=>r.capability==='math')?.winner,null);
    assert.equal(report.datasets.find(r=>r.dataset==='clinc150')?.values[0],100);
    assert.equal(report.datasets.find(r=>r.dataset==='clinc150')?.winner,null);
  });
  it('prioritizes equal-count same-metric contrasts in opposite directions, not large weak gaps',()=>{
    const report=cockpitDatasets([a,b],[
      row(a,'math','m',92.5,40),row(b,'math','m',72.5,40),
      row(a,'structured','s',90,60),row(b,'structured','s',98.3,60),
      row(a,'other','t',95,100),row(b,'other','t',84,100),
      row(a,'oos','o',10,17),row(b,'oos','o',99,77)
    ]);
    assert.deepEqual(editorialTasks(report.datasets).map(r=>r.capability),['math','structured','other','oos']);
  });
  it('selects the nearest strictly lower resource efficient observation and zoom does not alter membership',()=>{
    const a={...model('a',95,2000,1e9),model_signature:'a',deployment:'local'};
    const b={...model('b',90,1000,1e9),model_signature:'b',deployment:'local'};
    const c={...model('c',80,800,1e9),model_signature:'c',deployment:'local'};
    const d={...model('d',40,100,1e9),model_signature:'d',deployment:'local'};
    const dominated={...model('dominated',60,900,1e9),model_signature:'dominated',deployment:'local'};
    const ctx=scatterContext([a,b,c,d,dominated],[a,b],'speed');
    assert.equal(contextNeighbor(ctx,'b','lower')?.model.model_signature,'c');
    assert.equal(contextNeighbor(ctx,'b','higher')?.model.model_signature,'a');
    assert.equal(contextNeighbor(ctx,'d','lower'),undefined);
    assert.equal(contextNeighbor(ctx,'dominated','lower'),undefined);
    const focus=ctx.points.filter(p=>['a','b','c'].includes(p.model.model_signature));
    const full=scatterDomain(ctx.points,'speed'),zoom=scatterDomain(ctx.points,'speed',focus);
    assert.ok(zoom.minX>full.minX&&zoom.minY>full.minY);
    assert.ok(focus.every(p=>p.x>=zoom.minX&&p.x<=zoom.maxX&&p.quality>=zoom.minY&&p.quality<=zoom.maxY));
    assert.deepEqual(ctx.efficient.map(p=>p.model.model_signature),['d','c','b','a']);
  });
});


describe('editorial labels and spotlight headlines',()=>{
  it('uses the actual dataset version rather than an inconsistent capability suffix',()=>{
    const row={key:'mathematical-reasoning-v2::math-reasoning-controlled-v3',capability:'mathematical-reasoning-v2',dataset:'math-reasoning-controlled-v3',values:[65,92.5],samples:[40,40],metrics:['final_answer_accuracy','final_answer_accuracy'],winner:1,tied:false,shared:true,sameMetric:true,equalSampleCounts:true,signatureAligned:true};
    const a={model_key:'gemma-4-12b-it-q4km'},b={model_key:'lfm2.5-24b-a2b-ud-q4-k-xl'};
    assert.equal(presentationName(a),'Gemma 4 12B');assert.equal(presentationName(b),'LFM 2.5 24B');
    assert.equal(taskPresentationLabel(row),'Math benchmark v3');
    assert.equal(taskPresentationHeadline(row,[a,b]),'Math benchmark v3 · LFM 2.5 24B +27.5 pts');
    assert.equal(taskPresentationHeadline({...row,values:[80,75],dataset:'math-reasoning-controlled-v2'},[a,b]),'Math benchmark v2 · Gemma 4 12B +5.0 pts');
    assert.equal(taskPresentationHeadline({...row,equalSampleCounts:false},[a,b]),'Math benchmark v3');
    assert.notEqual(presentationName({model_key:'qwen3.8-27b-ud-q4km-thinking'}),presentationName({model_key:'qwen3.8-27b-ud-q4km'}));
  });
});
