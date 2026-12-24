import assert from 'node:assert/strict';
import test from 'node:test';
import { frontier, health, pairedDiagnostics, throughputFromActualCases, diagnosticSummary } from './insights.ts';
import type { ComparisonScope, DecisionModelSummary, DiagnosticCase, DiagnosticCell, DiagnosticSummary } from './types';

const model=(id:string,family=id)=>({model_signature:id,model_key:id,family}) as DecisionModelSummary;
const c=(correct:0|1,latency_ms:number|null=1000,output_tokens:number|null=10):DiagnosticCase=>({correct,latency_ms,output_tokens,reasoning_tokens:null,difficulty:'hard',category:correct?'correct':'wrong_answer'});
const cell=(id:string,cases:Record<string,DiagnosticCase>):DiagnosticCell=>({model_signature:id,capability_id:'c',benchmark_signature:'v',metric:'accuracy',cases,summary:{n:Object.keys(cases).length} as DiagnosticSummary});
function scope(cells:DiagnosticCell[],models:DecisionModelSummary[]):ComparisonScope{
  return {scope:'advanced',expected_cases:{c:2},decision:{model_summaries:models},diagnostics:{schema_version:'1',cells,models:[]}} as unknown as ComparisonScope;
}
test('frontier uses joint dominance including ties and recalculates for selection',()=>{
  const points=[{model:model('a'),quality:80,x:1},{model:model('b'),quality:90,x:2},{model:model('c'),quality:85,x:3},{model:model('d'),quality:90,x:2}];
  assert.deepEqual(frontier(points).map(p=>p.isFrontier),[true,true,false,true]);
  assert.equal(frontier([points[2]])[0].isFrontier,true);
});
test('paired diagnostics require the exact benchmark and sample IDs',()=>{
  const a=cell('a',{x:c(1),y:c(0)}),b=cell('b',{x:c(1,1000,30),y:c(1)});
  const p=pairedDiagnostics(a,b)!;assert.equal(p.oracle,1);assert.equal(p.bOnly,1);assert.equal(p.extraTokensOnBoth,20);
  assert.equal(pairedDiagnostics(a,cell('b',{x:c(1),z:c(1)})),null);
  assert.equal(pairedDiagnostics(a,{...b,benchmark_signature:'other'}),null);
});
test('health weights families equally rather than configurations',()=>{
  const cells=[cell('a',{x:c(1),y:c(1)}),cell('b',{x:c(1),y:c(1)}),cell('c',{x:c(0),y:c(1)})];
  const s=scope(cells,[model('a','qwen'),model('b','qwen'),model('c','muse')]);const h=health(s,'c')!;
  assert.equal(h.families,2);assert.equal(h.items.find(i=>i.sample==='x')!.success,.5);
  assert.equal(h.allCorrect,1);assert.equal(h.mixed,1);assert.equal(h.items[0].gap,null);
  assert.equal(health({...s,diagnostics:undefined},'c'),null);
});
test('SLA never imputes missing elapsed times or counts late successes',()=>{
  assert.equal(throughputFromActualCases([c(1,null)]),null);
  const fn=throughputFromActualCases([c(1,1000),c(0,200),c(1,3000)])!;
  assert.equal(fn(1),1/3);assert.equal(fn(5),2/3);
});
test('aggregate-only or partial diagnosis is unavailable',()=>{
  const s=scope([cell('a',{x:c(1)})],[model('a')]);
  assert.equal(diagnosticSummary(s,'a','c'),null);
});
