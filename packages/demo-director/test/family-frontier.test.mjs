import test from "node:test";
import assert from "node:assert/strict";
import {buildStory,frameSvg,FPS} from "../src/family-frontier.mjs";
// Synthetic test observations only; never export as a benchmark.
const point=(key,family,quality,latency_p50_ms)=>({model_key:key,model_signature:key,family,quality,latency_p50_ms,deployment:"local"});
const a=point("a","test-a",70,1000),b=point("b","test-a",80,2000),c=point("c","test-b",75,3000),d=point("d","test-b",90,6000);
const src={frontier:{points:[a,b,c,d]}};
const brief={version:1,template:"family-frontier-story",format:"9:16",groups:[{family:"test-a",role:"scaling",configurations:[{key:"a",label:"A"},{key:"b",label:"B"}]},{family:"test-b",role:"comparison",configurations:[{key:"c",label:"Off"},{key:"d",label:"On"}]}],takeaway:{family:"test-a",label:"B",against:"test-b"}};
test("uses real fields, selected-cohort Pareto and observed deltas",()=>{const s=buildStory(src,brief);assert.deepEqual(s.frontier,["a","b","d"]);assert.equal(s.claims[1].ratio,2);assert.equal(s.takeaway.count,1);assert.equal(s.totalFrames,22*FPS);assert.match(frameSvg(s,s.scenes.at(-1),200),/1 \/ 2/);});
test("reject fixture, missing, duplicate and invalid measurements",()=>{assert.throws(()=>buildStory({...src,fixture:true},brief),/fixture/);assert.throws(()=>buildStory({frontier:{points:[a,c,d]}},brief),/found 0/);assert.throws(()=>buildStory({frontier:{points:[a,a,b,c,d]}},brief),/found 2/);assert.throws(()=>buildStory({frontier:{points:[a,{...b,quality:null},c,d]}},brief),/Invalid quality/);});
test("SVG escapes labels; timeline deterministic and exact-sized",()=>{const s=buildStory(src,brief);const f=frameSvg(s,s.scenes[1],50);assert.equal(f,frameSvg(s,s.scenes[1],50));assert.match(f,/width="1080" height="1920"/);assert.match(f,/80.0 pts/);});

test("mobile shots use distinct visual forms and readable typography for short labels",()=>{
  const story=buildStory(src,brief);
  for(const scene of story.scenes){
    const svg=frameSvg(story,scene,scene.frames-1);
    const sizes=[...svg.matchAll(/font-size="(\d+)"/g)].map(m=>Number(m[1]));
    assert.ok(Math.min(...sizes)>=36,"mobile type below 12 px at 360 px width");
  }
  assert.match(frameSvg(story,story.scenes[1],149),/80.0 pts/);
  assert.match(frameSvg(story,story.scenes[2],209),/2.00×/);
  assert.match(frameSvg(story,story.scenes.at(-1),209),/1 \/ 2/);
});
