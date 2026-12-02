import assert from "node:assert/strict";
import test from "node:test";
import {rankDetailRegions} from "./src/demo-roi.js";

function fixture(mode="detail"){
  const w=64,W=w*4;
  const source={width:w,height:w,data:new Uint8ClampedArray(w*w*4)};
  const output={width:W,height:W,data:new Uint8ClampedArray(W*W*4)};
  for(let y=0;y<w;y++)for(let x=0;x<w;x++){
    const v=70+x*2;
    source.data.set([v,v,v,255],(y*w+x)*4);
    for(let oy=0;oy<4;oy++)for(let ox=0;ox<4;ox++){
      let d=0;
      if(mode==="detail"&&x<24&&y<24)d=ox<2?-18:18;
      if(mode==="detail"&&x>=40&&y>=40)d=60+(ox<2?-22:22);
      if(mode==="two"&&((x<20&&y<20)||(x>=44&&y>=44)))d=ox<2?-18:18;
      output.data.set([v+d,v+d,v+d,255],((y*4+oy)*W+x*4+ox)*4);
    }
  }
  return [source,output];
}
test("ranks source-consistent subpixel contrast above a strongly changed crop",()=>{
  const results=rankDetailRegions(...fixture(),{count:1,cropFraction:.25});
  assert.equal(results[0].kind,"ranked");
  assert.ok(results[0].x<.4&&results[0].y<.4,JSON.stringify(results));
  assert.ok(results[0].drift<1);
});
test("no invented detail ranking for repeated native pixels",()=>{
  assert.deepEqual(rankDetailRegions(...fixture("none")),[{x:.5,y:.5,score:0,kind:"fallback"}]);
});
test("distinct region selection is deterministic and inside valid framing",()=>{
  const input=fixture("two");
  const opts={count:2,cropFraction:.25};
  const r=rankDetailRegions(...input,opts);
  assert.equal(r.length,2);
  assert.deepEqual(r,rankDetailRegions(...input,opts));
  assert.ok(Math.hypot(r[0].x-r[1].x,r[0].y-r[1].y)>=.225);
  assert.ok(r.every(p=>p.x>=.125&&p.x<=.875&&p.y>=.125&&p.y<=.875));
});
test("rejects mismatched decoded sizes and invalid region counts",()=>{
  const [a,b]=fixture();
  assert.throws(()=>rankDetailRegions(a,{...b,width:b.width-1}),/4×/);
  assert.throws(()=>rankDetailRegions(a,b,{count:0}),/Invalid/);
});
