import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FrontierPoint } from '../types';
import { filterFrontierSelection, recalculateFrontier } from './frontierSelection.ts';

function point(
  id: string, cost: number | null, quality: number | null,
  other: Partial<FrontierPoint> = {},
): FrontierPoint {
  return {
    model_key: id, model_signature: id, family: 'qwen', parameters_b: cost,
    quantization: 'q4', artifact_size_bytes: cost, peak_rss_bytes: cost,
    latency_p50_ms: cost, quality, deployment: 'local', compression_group: null,
    pareto_parameters: false, pareto_artifact_size: false,
    pareto_peak_rss: false, pareto_latency: false, ...other,
  };
}

describe('Frontier manually selected model cohort', () => {
  it('includes every model by default and distinguishes variants by signature', () => {
    const models = [point('first', 2, 60), point('second', 4, 75, { model_key: 'first' })];
    assert.equal(filterFrontierSelection(models, null).length, 2);
    assert.deepEqual(filterFrontierSelection(models, ['second']).map((p) => p.model_signature), ['second']);
    assert.deepEqual(filterFrontierSelection(models, []), []);
  });

  it('recomputes domination after excluding a model', () => {
    const models = [
      point('small', 1, 60),
      point('dominated', 4, 55),
      point('large', 9, 80),
    ];
    assert.equal(recalculateFrontier(models)[1].pareto_parameters, false);
    const subset = filterFrontierSelection(models, ['dominated', 'large']);
    const recalculated = recalculateFrontier(subset);
    assert.equal(recalculated[0].pareto_parameters, true);
    assert.equal(recalculated[1].pareto_parameters, true);
    assert.equal(recalculated[0].pareto_latency, true);
  });

  it('ties stay efficient; missing metrics never become Pareto evidence', () => {
    const models = [point('a', 2, 75), point('b', 2, 75), point('missing', null, 100)];
    const results = recalculateFrontier(models);
    assert.equal(results[0].pareto_parameters, true);
    assert.equal(results[1].pareto_parameters, true);
    assert.equal(results[2].pareto_parameters, false);
  });

  it('checks each deployment dimension independently', () => {
    const models = [
      point('fast', 4, 80, { latency_p50_ms: 100 }),
      point('small', 2, 70, { latency_p50_ms: 600 }),
    ];
    const results = recalculateFrontier(models);
    assert.equal(results[0].pareto_parameters, true);
    assert.equal(results[1].pareto_parameters, true);
    assert.equal(results[0].pareto_latency, true);
    assert.equal(results[1].pareto_latency, false);
  });
});


import { modelPresentation, hideOlderQwen, placeFrontierLabels } from '../modelPresentation.ts';
describe('Frontier presentation',()=>{
  it('distinguishes known thinking and historical keys without modifying identity',()=>{
    assert.equal(modelPresentation('qwen4-35b-a3b-native-static2-medium').label,'Qwen 4 · Medium');
    assert.equal(modelPresentation('qwen3.8-27b-ud-q4km-compare-on').label,'Qwen 3.8 27B · Thinking on');
    assert.equal(modelPresentation('qwen3.8-27b-ud-q4km-thinking').historical,true);
    assert.equal(modelPresentation('unknown-q4').label,'unknown-q4');
  });
  it('hides an older arm only when a matching measured comparison is present',()=>{
    const old=point('qwen3.8-27b-ud-q4km',27,80);
    const newer=point('qwen3.8-27b-ud-q4km-compare-off',27,82);
    assert.deepEqual(hideOlderQwen([old,newer],'latency_p50_ms'),[newer]);
    assert.deepEqual(hideOlderQwen([old,{...newer,latency_p50_ms:null}],'latency_p50_ms'),[old,{...newer,latency_p50_ms:null}]);
    assert.equal(hideOlderQwen([old,{...newer,quantization:'q8'}],'latency_p50_ms').length,2);
  });
  it('keeps bounded, separated labels and prioritizes selected points at identical coordinates',()=>{
    const items=Array.from({length:30},(_,i)=>({id:String(i),x:820,y:45,label:'Qwen 4 · Medium',priority:i===29?3:1}));
    const labels=placeFrontierLabels(items,{left:78,right:884,top:15,bottom:281});
    assert.ok(labels.has('29'));assert.ok(labels.size<30);
    assert.ok([...labels.values()].every(p=>p.x>=78&&p.x<=884&&p.y>=15&&p.y<=281));
    assert.equal(new Set([...labels.values()].map(p=>p.x+','+p.y)).size,labels.size);
  });
});


import { familyClouds, familyLayout, nearbyClusters, convexHull, shortFamilyLabel, matchingOff } from './frontierFamilyLayout.ts';
describe('Family clouds and focus',()=>{
  const models=['off','low','medium','high'].map((mode,i)=>point('qwen4-35b-a3b-native-static2-'+mode,35,80+i,{family:'qwen4',quantization:'Q4_K-Routed-BF16'}));
  const coords=models.map((point,i)=>({point,x:300+i*24,y:120+i%2*16}));
  it('groups compact configurations and keeps distant points separate',()=>{
    assert.equal(familyClouds(coords,766).length,1);
    const distant=[coords[0],{...coords[1],x:700}];
    assert.equal(familyClouds(distant,766).length,2);
    assert.equal(nearbyClusters([{x:0,y:0},{x:90,y:0},{x:180,y:0}],100).length,2);
    assert.equal(convexHull([{x:0,y:0},{x:0,y:0},{x:2,y:0}]).length,2);
  });
  it('keeps global dominance and coordinates unchanged under family focus',()=>{
    const before=JSON.stringify(coords);
    const a=familyLayout(coords,{left:78,right:884,top:14,bottom:282},true,null,null,p=>p.pareto_latency);
    const b=familyLayout(coords,{left:78,right:884,top:14,bottom:282},true,'qwen4',null,p=>p.pareto_latency);
    assert.equal(JSON.stringify(coords),before);
    assert.deepEqual(a.clouds,b.clouds);
    assert.equal(a.clouds[0].members.length,4);
    assert.equal(familyLayout(coords,{left:78,right:884,top:14,bottom:282},false,null,null,()=>false).clouds.length,0);
  });
  it('preserves quantization differences and matches only current Off arms',()=>{
    assert.equal(shortFamilyLabel(models[1],models),'Low');
    const small=point('qwen3.5-2b-q4km',2,80,{family:'qwen3.5',quantization:'Q4_K_M'});
    const other=point('qwen3.5-2b-bf16',2,81,{family:'qwen3.5',quantization:'BF16'});
    assert.equal(shortFamilyLabel(small,[small,other]),'2B · Q4_K_M');
    const noCloud=familyLayout([{point:small,x:100,y:100},{point:other,x:150,y:110}],{left:78,right:884,top:14,bottom:282},false,null,null,()=>false);
    assert.equal(noCloud.names.get(small.model_signature),'Qwen 3.5 · 2B · Q4_K_M');
    assert.equal(matchingOff(models[1],models),models[0]);
    assert.equal(matchingOff(models[1],[{...models[0],quantization:'other'}]),undefined);
  });
});


import { matchesThinking } from '../modelPresentation.ts';
import { modelShortLabel } from '../modelVisuals.ts';

describe('Qwen 3.5 paired thinking', () => {
  it('keeps ON/OFF distinct across labels and filtering, with legacy unknown', () => {
    const keys = ['0.8', '2', '4', '9'].flatMap(size =>
      ['on', 'off'].map(mode => 'qwen3.5-'+size+'b-q4km-compare-'+mode));
    assert.equal(new Set(keys.map(key => modelShortLabel(key))).size, 8);
    assert.equal(new Set(keys.map(key => modelPresentation(key).label)).size, 8);
    assert.equal(keys.filter(key => matchesThinking(key, 'on')).length, 4);
    assert.equal(keys.filter(key => matchesThinking(key, 'off')).length, 4);
    assert.equal(matchesThinking('qwen3.5-4b-q4km', 'unknown'), true);
    assert.equal(matchesThinking('unrelated-compare-on', 'on'), false);
    const off = point(keys[5], 4, 60, {family:'qwen3.5',quantization:'Q4_K_M'});
    const on = point(keys[4], 4, 80, {family:'qwen3.5',quantization:'Q4_K_M'});
    assert.equal(shortFamilyLabel(off,[off,on]), '4B · Q4 · OFF');
    assert.equal(shortFamilyLabel(on,[off,on]), '4B · Q4 · ON');
    assert.equal(matchingOff(on,[off,on]), off);
    assert.equal(recalculateFrontier([off,on]).length,2);
  });
});


describe('Muse Glimmer reasoning labels', () => {
  it('distinguishes existing native XHigh and explicit effort arms', () => {
    const key = 'muse-glimmer-1.5-30b-q4k-lmstudio';
    const keys = [key, ...['low','medium','high'].map(level => key+'-thinking-'+level)];
    assert.equal(modelPresentation(key).mode, 'XHigh');
    assert.equal(new Set(keys.map(key => modelShortLabel(key))).size, 4);
    assert.equal(new Set(keys.map(key => modelPresentation(key).label)).size, 4);
    assert.equal(keys.every(key => matchesThinking(key, 'on')), true);
  });
});

describe('Muse numeric strength labels', () => {
  it('distinguishes custom Low 32, Medium 64 and Medium 128 from native presets', () => {
    const key = 'muse-glimmer-1.5-30b-q4k-lmstudio';
    const keys = [key, ...['low','medium','high','low-32','medium-64','medium-128'].map(level => key+'-thinking-'+level)];
    assert.equal(new Set(keys.map(key => modelShortLabel(key))).size, 7);
    assert.equal(new Set(keys.map(key => modelPresentation(key).label)).size, 7);
    assert.match(modelPresentation(key+'-thinking-medium-64').label, /Medium \(64\)/);
    assert.match(modelPresentation(key+'-thinking-medium-128').label, /Medium \(128\)/);
  });
});
