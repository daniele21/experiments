import assert from "node:assert/strict";
import test from "node:test";
import { buildCases, selectVariant, selectBaseline, pipelineMetrics, inputLabel } from "./studio-model.js";

const base=(sample=0,id="b"+sample)=>({prompt_id:"p",sample_index:sample,model_key:"base",artifact_id:id,valid:true,latency_ms:1000});
const sr=(sample=0,source="b"+sample,scale=2,key="sr"+scale)=>({prompt_id:"p",sample_index:sample,model_key:key,valid:true,latency_ms:500,provider_metadata:{kandinsky_imagesr:{base_model_key:"base",source_artifact_id:source,upscale_factor:scale}}});
test("pairs only matching sample and source artifact",()=>{
  const cases=buildCases([base(0),base(1),sr(0),sr(1,"b0")],{});
  assert.equal(cases.length,2);
  assert.equal(cases[0].families[0].refiners.length,1);
  assert.equal(cases[1].families[0].refiners.length,0);
  assert.equal(cases[1].standalone.length,1);
});
test("ambiguous legacy matches are not silently paired",()=>{
  const old=sr();delete old.provider_metadata.kandinsky_imagesr.source_artifact_id;
  assert.equal(buildCases([base(),old],{})[0].families[0].refiners.length,1);
  assert.equal(buildCases([base(),base(0,"other"),old],{})[0].standalone.length,1);
});
test("missing scale never falls back and same-scale variants are selectable",()=>{
  const f=buildCases([base(),sr(),sr(0,"b0",2,"alt")],{})[0].families[0];
  assert.equal(selectVariant(f,4,{}),null);
  assert.equal(selectVariant(f,2,{},"alt").model_key,"alt");
  assert.equal(selectVariant(f,2,{},"absent"),null);
});
test("pipeline metrics use actual pixel counts and measured stage latency",()=>{
  assert.deepEqual(pipelineMetrics(base(),sr(),{w:256,h:256},{w:1024,h:1024},{}),{generation:1000,refinement:500,total:1500,pixelGain:16});
  const derived={...base(),generation_config:{source_model_key:"original"}};
  assert.equal(inputLabel(derived,{}),"Downsampled input");
  assert.equal(pipelineMetrics(derived,sr(),null,null,{}).total,null);
  assert.equal(pipelineMetrics(base(),{...sr(),valid:false},null,null,{}).total,null);
});
test("legacy unpaired outputs remain accessible",()=>{
  const c=buildCases([sr(),{...base(),model_key:"01-baseline"}],{})[0];
  assert.equal(c.families.length,1);
  assert.equal(c.standalone.length,1);
  assert.equal(inputLabel(c.families[0].base,{}),"Conventional baseline");
});

test("Lanczos is a separate verified control, never a Kandinsky variant",()=>{
  const baseRow=base(0,"b0");
  const lanczos={...sr(0,"b0",2,"lanczos"),provider_metadata:{interpolation:{method:"lanczos",source_artifact_id:"b0"}}};
  const manifest={parameters:{benchmark_mapping:{lanczos:{base_model:"base",upscale_factor:2,treatment:"lanczos",efficiency:true}}}};
  const f=buildCases([baseRow,sr(),lanczos],manifest)[0].families[0];
  assert.equal(selectVariant(f,2,manifest).model_key,"sr2");
  assert.equal(selectBaseline(f,2,manifest).model_key,"lanczos");
  assert.equal(selectBaseline(f,4,manifest),null);
});
