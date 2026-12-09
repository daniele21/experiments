import assert from "node:assert/strict";
import test from "node:test";
import { impactReference, nativePixelShare, efficiencyMatrix } from "./impact-model.js";
import { buildCases, selectBaseline, selectVariant } from "./studio-model.js";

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
const current=buildCases(rows,manifest)[0];

test("same-source reference never silently substitutes missing Lanczos",()=>{
  const f=current.families[0];
  const family={...f,baseline:selectBaseline(f,4,manifest)};
  assert.equal(impactReference(family,"original",4).row,f.base);
  assert.equal(impactReference(family,"lanczos",4).row,family.baseline);
  assert.equal(impactReference({...family,baseline:null},"lanczos",4).row,null);
  assert.equal(impactReference(family,"lanczos",1).row,f.base);
});
test("pixel share uses decoded dimensions, not a quality score",()=>{
  assert.equal(nativePixelShare({w:256,h:256},{w:1024,h:1024}),6.25);
  assert.equal(nativePixelShare({w:512,h:512},{w:1024,h:1024}),25);
  assert.equal(nativePixelShare(null,{w:1024,h:1024}),null);
});
test("matrix is two generator rows with native anchor and matched SR at fixed resolutions",()=>{
  const result=efficiencyMatrix(current,manifest);
  assert.equal(result.length,2);
  for(const group of result){
    assert.deepEqual(group.cells.map(c=>c.size),[1024,512,256]);
    assert.deepEqual(group.cells.map(c=>c.total),[10000,5000,5000]);
    assert.deepEqual(group.cells.map(c=>c.delta),[0,50,50]);
    assert.ok(group.cells[2].row.model_key.endsWith("-sr4"));
  }
  assert.ok(efficiencyMatrix(current,manifest,[],"lanczos")[0].cells[2].row.model_key.endsWith("-lanczos"));
});
test("hidden and missing outputs remain missing, never replaced with other pipelines",()=>{
  const result=efficiencyMatrix(current,manifest,["eff-flux-native-512"]);
  assert.equal(result[0].cells[1].row,null);
  const f=current.families.find(x=>x.base.model_key==="eff-flux-native-256");
  assert.ok(selectVariant(f,4,manifest));
  const missing={...current,families:current.families.map(x=>x===f?{...x,refiners:[]}:x)};
  assert.equal(efficiencyMatrix(missing,manifest)[0].cells[2].row,null);
  assert.equal(efficiencyMatrix(missing,manifest)[0].cells[2].total,null);
});

test("optional x1 enhancement keeps the native 1024 timing anchor",()=>{
  const result=efficiencyMatrix(current,manifest,[],"kandinsky",{},true);
  assert.ok(result[0].cells[0].row.model_key.endsWith("-sr1"));
  assert.equal(result[0].cells[0].total,13000);
  assert.ok(Math.abs(result[0].cells[0].delta+30)<1e-8);
  assert.equal(efficiencyMatrix(current,manifest,[],"lanczos",{},true)[0].cells[0].row.model_key,"eff-flux-native-1024");
});
