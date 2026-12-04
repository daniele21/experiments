// Bounded, explicitly directed exploration. No automatic clicking of arbitrary controls.
import {validateStoryboard,validateTarget,localPage} from "./contract.ts";
import {resolveTarget,inspectPage,captureCamera} from "./browser.ts";
import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const id=x=>typeof x==="string"&&/^[a-zA-Z0-9_-]{1,60}$/.test(x);
const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const only=(x,keys)=>obj(x)&&Object.keys(x).every(k=>keys.includes(k));
export function validateExploration(p){
  check(only(p,["version","application","viewport","states"])&&p.version===1&&obj(p.application),"Invalid exploration plan");
  localPage(p.application.origin,p.application.path);
  const v=p.viewport;
  check(only(v,["width","height","deviceScaleFactor"])&&Number.isInteger(v.width)&&v.width>=320&&v.width<=1920&&Number.isInteger(v.height)&&v.height>=320&&v.height<=1920&&[1,2].includes(v.deviceScaleFactor),"Invalid exploration viewport");
  check(Array.isArray(p.states)&&p.states.length>=1&&p.states.length<=20,"Expected 1–20 exploration states");
  const ids=new Set();
  for(const s of p.states){
    check(only(s,["id","path","actions","rejectVisible","candidates"])&&id(s.id)&&!ids.has(s.id),"Invalid or duplicate state ID");
    ids.add(s.id);localPage(p.application.origin,s.path??p.application.path);
    check(Array.isArray(s.candidates)&&s.candidates.length<=8,"Expected at most 8 candidates per state");
    check(Array.isArray(s.rejectVisible)&&s.rejectVisible.length<=8,"Expected bounded rejection targets");
    s.rejectVisible.forEach(validateTarget);
    const candidateIds=new Set();
    for(const c of s.candidates){
      check(only(c,["id","camera"])&&id(c.id)&&!candidateIds.has(c.id),"Invalid or duplicate candidate ID");
      candidateIds.add(c.id);
    }
    // Reuse the storyboard validators for ordinary actions and cameras.
    validateStoryboard({version:1,application:p.application,video:{width:1080,height:1350,fps:25},setup:s.actions,scenes:[{id:s.id,title:s.id,frames:25,actions:[],camera:{type:"viewport"}},...s.candidates.map(c=>({id:c.id,title:c.id,frames:25,actions:[],camera:c.camera}))].map((x,i)=>({...x,id:"candidate-"+i}))});
  }
  return p;
}
export async function inspectVisuals(page){
  return page.evaluate(()=>{
    const visible=el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return r.width>=48&&r.height>=32&&s.display!=="none"&&s.visibility!=="hidden"&&Number(s.opacity)>0&&r.right>0&&r.bottom>0&&r.x<innerWidth&&r.y<innerHeight;};
    const unique=(selector,el)=>{try{return document.querySelectorAll(selector).length===1&&document.querySelector(selector)===el;}catch{return false;}};
    function target(el){
      const testId=el.getAttribute("data-testid");
      if(testId&&unique("[data-testid="+CSS.escape(testId)+"]",el))return {testId};
      if(el.id&&unique("#"+CSS.escape(el.id),el))return {css:"#"+CSS.escape(el.id)};
      const tag=el.tagName.toLowerCase();
      for(const name of el.classList){const css=tag+"."+CSS.escape(name);if(css.length<500&&unique(css,el))return {css};}
      const path=[];let current=el;
      while(current&&current!==document.body&&path.length<9){
        const tag=current.tagName.toLowerCase();
        if(current.id&&unique("#"+CSS.escape(current.id),current)){path.unshift("#"+CSS.escape(current.id));break;}
        const same=[...current.parentElement.children].filter(x=>x.tagName===current.tagName);
        path.unshift(tag+":nth-of-type("+(same.indexOf(current)+1)+")");
        const css=path.join(" > ");if(css.length<500&&unique(css,el))return {css};
        current=current.parentElement;
      }
      const css=path.join(" > ");return css.length<500&&unique(css,el)?{css}:null;
    }
    const nodes=[...document.querySelectorAll("img,canvas,svg,video,[role=img],[role=slider],[draggable=true],section,article,figure,table,[data-testid],div")];
    const candidates=[];
    for(const el of nodes){
      if(!visible(el))continue;
      const tag=el.tagName.toLowerCase(),s=getComputedStyle(el),r=el.getBoundingClientRect();
      const visual=["img","svg","canvas","video","figure","table"].includes(tag)||el.getAttribute("role")==="img";
      const pointerHint=el.getAttribute("draggable")==="true"||el.getAttribute("role")==="slider"||s.touchAction==="none"||["grab","grabbing","ew-resize","ns-resize","col-resize","row-resize","move","crosshair"].includes(s.cursor);
      const region=["section","article"].includes(tag)||el.hasAttribute("data-testid");
      if(!visual&&!pointerHint&&!region)continue;
      const locator=target(el);if(!locator)continue;
      const item={target:locator,tag,kind:pointerHint?"interaction-candidate":visual?"visual":"region",name:(el.getAttribute("aria-label")||el.getAttribute("alt")||el.querySelector("h1,h2,h3,title")?.textContent||"").trim().slice(0,160),bounds:{x:r.x,y:r.y,width:r.width,height:r.height},interactionHints:{cursor:s.cursor,touchAction:s.touchAction,draggable:el.getAttribute("draggable")==="true"},visibleFraction:Math.max(0,Math.min(r.right,innerWidth)-Math.max(r.left,0))*Math.max(0,Math.min(r.bottom,innerHeight)-Math.max(r.top,0))/(r.width*r.height)};
      if(tag==="img")item.image={width:el.naturalWidth,height:el.naturalHeight,decoded:el.complete&&el.naturalWidth>0};
      if(tag==="canvas")item.canvas={width:el.width,height:el.height};
      candidates.push(item);
    }
    candidates.sort((a,b)=>(b.kind==="interaction-candidate")-(a.kind==="interaction-candidate")||b.bounds.width*b.bounds.height*b.visibleFraction-a.bounds.width*a.bounds.height*a.visibleFraction);
    return {viewport:{width:innerWidth,height:innerHeight,deviceScaleFactor:devicePixelRatio},visuals:candidates.slice(0,100),note:"Interaction hints and CSS locators are observations, not verified action contracts. Structural selectors may change across states."};
  });
}
async function ready(page){await page.evaluate(()=>new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error("Paint timeout")),5000);requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(t);resolve();}));}));}
export async function explore({page,controller,plan,output,readyCss,readyTimeout=15000}){
  validateExploration(plan);
  const save=(path,data)=>writeFile(path,JSON.stringify(data,null,2)+"\n",{flag:"wx"});
  await save(join(output,"exploration.json"),plan);
  const states=[];
  for(const s of plan.states){
    console.log("Exploring",s.id);
    const url=localPage(plan.application.origin,s.path??plan.application.path);
    await page.goto(url.href,{waitUntil:"domcontentloaded",timeout:15000});
    if(new URL(page.url()).origin!==url.origin)throw Error("Cross-origin navigation");
    if(readyCss)await page.locator("css="+readyCss).waitFor({state:"visible",timeout:readyTimeout});
    for(const a of s.actions){await controller.execute(a);if(new URL(page.url()).origin!==url.origin)throw Error("Cross-origin action");}
    await ready(page);
    for(const target of s.rejectVisible)for(const match of await resolveTarget(page,target).all())if(await match.isVisible())throw Error("State "+s.id+" contains rejected visible evidence");
    const dir=join(output,s.id);await mkdir(dir);
    await writeFile(join(dir,"page.png"),await captureCamera(page,{type:"viewport"}),{flag:"wx"});
    const inspection=await inspectPage(page),visuals=await inspectVisuals(page);
    await save(join(dir,"inspection.json"),{...inspection,...visuals});
    const candidates=[];
    for(const c of s.candidates){
      const image=await captureCamera(page,c.camera);
      const name=c.id+".png";await writeFile(join(dir,name),image,{flag:"wx"});
      candidates.push({id:c.id,file:s.id+"/"+name,camera:c.camera,width:image.readUInt32BE(16),height:image.readUInt32BE(20)});
    }
    states.push({id:s.id,url:page.url(),page:s.id+"/page.png",inspection:s.id+"/inspection.json",candidates});
  }
  await save(join(output,"manifest.json"),{status:"complete",states,notes:["States are explicit reviewed actions and fresh page navigations, not isolated server state.","Candidate pixels are browser captures, not original-asset evidence.","No automatic semantic ranking. Review before sharing."]});
}
