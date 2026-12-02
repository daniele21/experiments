import test from "node:test";
import assert from "node:assert/strict";
import { buildCases } from "./studio-model.js";
import { workspacePair, workspaceGenerators, clampPan } from "./workspace-model.js";

const rows=[];
const mapping={};
for(const gen of ["flux","qwen"]){
  for(const size of [256,512,1024]){
    const key=`eff-${gen}-native-${size}`;
    const base={model_key:key,artifact_id:key,prompt_id:"p",sample_index:0,valid:true,latency_ms:size===1024?10000:2000};
    rows.push(base);
    mapping[key]={efficiency:true,treatment:"native",native_size:size};
    const scale=1024/size;
    for(const treatment of ["kandinsky","lanczos"]){
      if(treatment==="lanczos"&&scale===1)continue;
      const child=key+(treatment==="lanczos"?"-lanczos":"-sr"+scale);
      mapping[child]={efficiency:true,treatment,native_size:size,base_model:key,upscale_factor:scale};
      rows.push({...base,model_key:child,artifact_id:child,latency_ms:treatment==="lanczos"?10:3000,
        provider_metadata:treatment==="lanczos"?{interpolation:{source_artifact_id:key}}:{kandinsky_imagesr:{source_artifact_id:key}}});
    }
  }
}
const manifest={parameters:{benchmark_mapping:mapping}};
const cases=buildCases(rows,manifest);
test("workspace resolves generator, source size and exact treatment",()=>{
  assert.deepEqual(workspaceGenerators(cases),["flux","qwen"]);
  const p=workspacePair(cases[0],manifest,"qwen",256,"standard");
  assert.equal(p.before.model_key,"eff-qwen-native-256-lanczos");
  assert.equal(p.refined.model_key,"eff-qwen-native-256-sr4");
  assert.equal(p.delta,50);
  assert.equal(workspacePair(cases[0],manifest,"flux",1024,"standard").before.model_key,"eff-flux-native-1024");
  assert.equal(workspacePair(cases[0],manifest,"flux",512,"original").before.model_key,"eff-flux-native-512");
});
test("missing and mismatched source lineage never substitute another image",()=>{
  const changed=rows.filter(r=>r.model_key!=="eff-qwen-native-256-lanczos").map(r=>r.model_key==="eff-qwen-native-256-sr4"?{...r,provider_metadata:{kandinsky_imagesr:{source_artifact_id:"wrong"}}}:r);
  const p=workspacePair(buildCases(changed,manifest)[0],manifest,"qwen",256,"standard");
  assert.equal(p.before,null);
  assert.equal(p.refined,null);
  assert.equal(p.timings.total,null);
});
test("normalized pan clamps to image bounds at every magnification",()=>{
  assert.deepEqual(clampPan({x:3,y:-5},2),{x:.5,y:-.5});
  assert.deepEqual(clampPan({x:.3,y:-.2},1),{x:0,y:0});
  assert.deepEqual(clampPan({x:.3,y:-.2},4),{x:.3,y:-.2});
});

test("highres workspace compares native 1024 with its own 4096 refinement, never Lanczos",()=>{
  const native={model_key:"hr-flux-native-1024",artifact_id:"native",prompt_id:"h",sample_index:0,valid:true,latency_ms:1000};
  const refined={...native,model_key:"hr-flux-native-1024-sr4",artifact_id:"sr",latency_ms:6000,provider_metadata:{kandinsky_imagesr:{source_artifact_id:"native"}}};
  const mapping={
    [native.model_key]:{highres:true,treatment:"native",native_size:1024,target_size:1024},
    [refined.model_key]:{highres:true,treatment:"kandinsky",native_size:1024,target_size:4096,base_model:native.model_key,upscale_factor:4},
  };
  const manifest={parameters:{benchmark_mapping:mapping}};
  const cases=buildCases([native,refined],manifest);
  assert.deepEqual(workspaceGenerators(cases),["flux"]);
  const p=workspacePair(cases[0],manifest,"flux",1024,"standard");
  assert.equal(p.before,native);
  assert.equal(p.refined,refined);
  assert.equal(p.highres,true);
  assert.equal(p.scale,4);
  assert.equal(p.standard,false);
  assert.equal(p.control,null);
  assert.equal(p.delta,null);
  assert.equal(p.timings.total,7000);
  const missing=buildCases([native,{...refined,provider_metadata:{}}],manifest)[0];
  assert.equal(workspacePair(missing,manifest,"flux",1024,"original").refined,null);
});
