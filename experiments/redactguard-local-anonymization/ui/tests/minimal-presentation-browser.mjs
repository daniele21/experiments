// Real browser typography/geometry regression checks. TEST masks only;
// no benchmark prediction is fabricated or written to the public showcase.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
const require=createRequire(new URL("../../../../packages/demo-director/package.json",import.meta.url));
const {chromium}=require("playwright");
const fixtures=(await readFile(new URL("../../data/challenge/cases.jsonl",import.meta.url),"utf8")).trim().split("\n").map(JSON.parse);
const browser=await chromium.launch({headless:true});
try{
  const page=await browser.newPage({viewport:{width:1080,height:1350}});
  await page.goto("http://127.0.0.1:5173/presentation.html");
  const result=await page.evaluate(async fixtures=>{
    const {COMPARE,CASE_SLOTS,projectCase,selectCases,matchesSlot,ALLOWED_CASES,summarizeDomains}=await import("/src/presentation/measured-evidence.js");
    const {drawMeasuredFrame,measuredSceneStart,measuredVisualFrame}=await import("/src/presentation/measured-renderer.js");
    const docs={};
    const cases=fixtures.map(f=>{
      const gold=f.entities.map(e=>({...e,start:f.text.indexOf(e.value),end:f.text.indexOf(e.value)+e.value.length}));
      const models=Object.fromEntries(COMPARE.map((model,i)=>{
        const redactions=i===0?[]:i===1?gold:i===2?gold.slice(0,1):gold.length?gold:[{start:0,end:Math.min(5,f.text.length),value:f.text.slice(0,5)}];
        return [model,{valid:true,redactions,redactionsCount:redactions.length}];
      }));
      docs[f.id]={text:f.text,textStatus:"verified",gold,models};
      if(!ALLOWED_CASES.includes(f.id))return null;
      const c=projectCase(f,docs[f.id]);
      if(!c)throw Error("Test fixture projection failed: "+f.id);
      return c;
    }).filter(Boolean);
    const domains=summarizeDomains(fixtures,docs);
    const defaults=selectCases(cases).map(c=>c.id);
    const canvas=document.createElement("canvas");
    canvas.width=1080;canvas.height=1350;
    const ctx=canvas.getContext("2d");
    const original=ctx.fillText.bind(ctx);
    const errors=[];
    let current="";
    ctx.fillText=function(s,x,y,...rest){
      const w=this.measureText(s).width;
      const left=this.textAlign==="right"?x-w:this.textAlign==="center"?x-w/2:x;
      const height=Number(this.font.match(/(\d+)px/)?.[1]??0);
      if(left<50||left+w>1030||y<0||y+height>1325)
        errors.push({case:current,text:s,left,right:left+w,y,height});
      return original(s,x,y,...rest);
    };
    let count=0;
    for(const c of cases){
      const i=CASE_SLOTS.findIndex(s=>matchesSlot(c,s));
      if(i<0)continue;
      current=c.id;
      const selected=[...defaults];selected[i]=c.id;
      const start=measuredSceneStart(i);
      for(const f of [start,start+15,start+99]){
        drawMeasuredFrame(canvas,f,{cases,selected,domains});
        count++;
        const image=canvas.toDataURL();
        drawMeasuredFrame(canvas,measuredVisualFrame(f),{cases,selected});
        if(image!==canvas.toDataURL())throw Error("Visual cache mismatch: "+current+" "+f);
      }
    }
    current="domains";
    drawMeasuredFrame(canvas,500,{cases,selected:defaults,domains});count++;
    current="verdict";
    drawMeasuredFrame(canvas,625,{cases,selected:defaults,domains});count++;
    return {count,fixtureCount:cases.length,errors};
  },fixtures);
  assert.ok(result.fixtureCount>=20);
  assert.deepEqual(result.errors,[]);
  console.log("Minimal Research real-browser layout:",result.count,"frames checked across",result.fixtureCount,"synthetic test fixtures");
}finally{await browser.close();}
