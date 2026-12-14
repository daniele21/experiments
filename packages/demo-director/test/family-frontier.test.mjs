import test from "node:test";
import assert from "node:assert/strict";
import {buildStory,frameSvg,FPS,familyCloudLayer,layoutChartLabels} from "../src/family-frontier.mjs";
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

test("family cloud geometry groups nearby points but never bridges remote modes",()=>{
  const mk=(id,x,y)=>({model_signature:id,x,y});
  const compact={family:"compact",color:"#64d5bf",points:[mk("a",10,90),mk("b",20,70),mk("c",55,80)]};
  const distant={family:"distant",color:"#82aaff",points:[mk("d",100,80),mk("e",480,65)]};
  const story={groups:[compact,distant]};
  const svg=familyCloudLayer(story,p=>p.x,p=>p.y,718,89,false,null);
  assert.match(svg,/data-family-cloud="compact" data-cloud-members="3"/);
  assert.equal((svg.match(/data-family-cloud="distant" data-cloud-members="1"/g)||[]).length,2);
  assert.match(svg,/<polygon[^>]*stroke-linejoin="round"/);
  const focused=familyCloudLayer(story,p=>p.x,p=>p.y,718,89,true,distant.points[0]);
  assert.match(focused,/data-family-cloud="distant" data-cloud-members="1" opacity="0.22"/);
});
test("cloud layer appears only in charts and does not change benchmark claims",()=>{
  const story=buildStory(src,brief),before=JSON.stringify(story);
  for(const scene of story.scenes){
    const svg=frameSvg(story,scene,scene.frames-1);
    if(scene.kind==="family")assert.doesNotMatch(svg,/data-family-clouds/);
    else assert.match(svg,/data-family-clouds="true"/);
    if(scene.kind==="frontier")assert.ok(svg.indexOf('data-family-clouds')<svg.indexOf('stroke-dashoffset'));
  }
  assert.equal(JSON.stringify(story),before);
});

test("direct mobile labels have priority, no bounding-box collisions and no point jitter",()=>{
  // Synthetic positions model a compact size family, compact effort family and two distant modes.
  const st=buildStory(src,brief);
  const x=p=>156+p.latency_p50_ms/6000*718,y=p=>1205-(p.quality-25)/75*615;
  const before=JSON.stringify(st);
  const opening=layoutChartLabels(st,x,y,null,false);
  assert.ok(opening.every(p=>p.kind==="family"));
  assert.equal(new Set(opening.map(p=>p.family)).size,2);
  const labels=layoutChartLabels(st,x,y,st.points[1],true);
  assert.ok(labels.every(p=>p.sizes.every(size=>size>=42)));
  for(const [i,p] of labels.entries()){
    assert.ok(p.box.left>=160&&p.box.right<=915&&p.box.top>=552&&p.box.bottom<=1200);
    assert.equal(p.nearest.n.x,x(p.nearest.n.point));assert.equal(p.nearest.n.y,y(p.nearest.n.point));
    for(const q of labels.slice(i+1))assert.ok(p.box.right<=q.box.left||p.box.left>=q.box.right||p.box.bottom<=q.box.top||p.box.top>=q.box.bottom);
  }
  assert.equal(JSON.stringify(st),before);
  assert.match(frameSvg(st,st.scenes[0],89),/data-chart-label="family"/);
  assert.match(frameSvg(st,st.scenes.at(-1),209),/data-chart-label="point"/);
});
