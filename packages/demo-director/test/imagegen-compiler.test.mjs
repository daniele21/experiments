import test from "node:test";
import assert from "node:assert/strict";
import {adapterFor,compileBrief,verifyCompilation} from "../src/editorial-compiler.mjs";
const source=()=>{
  const mapping={},rows=[];
  for(const model of ["flux","qwen"]){
    const base="hr-"+model+"-native-1024",sr=base+"-sr4";
    mapping[base]={highres:true,treatment:"native",native_size:1024,target_size:1024};
    mapping[sr]={highres:true,treatment:"kandinsky",base_model:base,upscale_factor:4,native_size:1024,target_size:4096};
    const row=(key,size)=>({model_key:key,artifact_id:key,prompt_id:"p",sample_index:0,category:"synthetic",valid:true,latency_ms:2000,artifact_sha256:"a".repeat(64),artifact_url:"/api/artifact?run=test-run&path="+key,provider_metadata:{image_dimensions:{width:size,height:size}}});
    rows.push(row(base,1024),{...row(sr,4096),provider_metadata:{kandinsky_imagesr:{source_artifact_id:base,output_width:4096,output_height:4096,upscale_factor:4}}});
  }
  return {runId:"test-run",manifest:{parameters:{profile:"highres_pilot",benchmark_mapping:mapping},requested_models:{model_keys:Object.keys(mapping)}},rows};
};
const brief=(extra={})=>({version:1,experiment:"imagegen",run_id:"test-run",case_id:'["p",0]',models:["flux","qwen"],editorial_angle:"custom",duration_seconds:"auto",scenes:[{view:"detail",model:"qwen",region:[.45,.46],role:"hook"},{view:"full",model:"flux",message:{claim:"pixel_gain",expected:16}},{view:"hold",model:"qwen",region:[.5,.68]}],...extra});
test("image adapter compiles distinct views through generic compiler and retains evidence",async()=>{
  const adapter=await adapterFor("imagegen"),s=source(),catalog=adapter.catalog(s),p=await compileBrief(brief(),s);
  assert.equal(catalog.cases.length,1);assert.equal(catalog.cases[0].pairs.length,2);
  assert.deepEqual(p,await compileBrief(brief(),s));
  assert.equal(p.sourceDigest,catalog.sourceDigest);
  assert.equal(p.storyboard.scenes.reduce((n,s)=>n+s.frames,0),300);
  assert.equal(p.storyboard.layout.content.width,960);
  assert.deepEqual(p.storyboard.scenes.map(s=>s.id),["detail-1","full-2","hold-3"]);
  assert.equal(p.storyboard.scenes[0].recorded_actions[0].type,"drag");
  assert.equal(p.storyboard.scenes[2].recorded_actions.length,0);
  assert.equal(p.decision.selectedScenes[1].narrative.claim.value,16);
  assert.equal((await verifyCompilation(p)).id,"imagegen");
});
test("image adapter fails closed on incorrect claims, identity, missing lineage and invalid crop",async()=>{
  for(const b of [brief({run_id:"wrong"}),brief({case_id:'["p",1]'}),brief({scenes:[{view:"detail",model:"qwen",region:[-1,0]}]}),brief({scenes:[{view:"full",model:"flux",message:{claim:"pixel_gain",expected:4}}]}),brief({scenes:[{view:"full",model:"flux",message:{claim:"quality_improvement"}}]})])await assert.rejects(compileBrief(b,source()));
  const s=source();s.rows.find(r=>r.model_key==="hr-qwen-native-1024-sr4").provider_metadata.kandinsky_imagesr.source_artifact_id="unrelated";
  await assert.rejects(compileBrief(brief(),s),/Missing verified pair/);
  const a=source();a.rows[0].artifact_url="https://example.com/image.png";
  await assert.rejects(compileBrief(brief(),a),/Missing verified pair/);
});
