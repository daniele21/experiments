import type {Action,Camera,Target} from "./contract.ts";
import {validateTarget,localPage} from "./contract.ts";

// Duck-typed Playwright boundary; callers own the browser and context.
export function resolveTarget(page:any,target:Target){
  validateTarget(target);
  if("role" in target)return page.getByRole(target.role,{name:target.name,exact:true});
  if("testId" in target)return page.getByTestId(target.testId);
  return page.locator("css="+target.css);
}
export function createBrowserController(page:any,{speed=1,initial={x:720,y:450}}={}){
  if(!Number.isFinite(speed)||speed<=0)throw Error("Invalid interaction speed");
  let position={...initial};
  const pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms/speed));
  async function move(x:number,y:number,ms=650){
    const from={...position},steps=Math.max(2,Math.round(ms/16/speed));
    for(let i=1;i<=steps;i++){
      const t=i/steps,u=t*t*(3-2*t);
      await page.mouse.move(from.x+(x-from.x)*u,from.y+(y-from.y)*u);
      await pause(ms/steps);
    }
    position={x,y};
  }
  async function park(){
    await page.mouse.move(-1,-1);
    position={x:-1,y:-1};
  }
  async function box(locator:any){
    await locator.waitFor({state:"visible"});
    await locator.scrollIntoViewIfNeeded();
    const b=await locator.boundingBox();if(!b)throw Error("Missing control bounds");return b;
  }
  async function click(locator:any){
    const b=await box(locator);
    await move(b.x+b.width/2,b.y+b.height/2);
    // Layout can shift during the animated approach (e.g. delayed hydration).
    // Let Playwright resolve the current actionable hit point at click time.
    await locator.click({timeout:5000});
    // The target may be removed by its own click. Never wait for it again.
    await pause(250);
  }
  async function drag(locator:any,from:[number,number],to:[number,number],ms=650){
    const b=await box(locator);
    await move(b.x+b.width*from[0],b.y+b.height*from[1]);
    await page.mouse.down();
    try{await move(b.x+b.width*to[0],b.y+b.height*to[1],ms);}finally{await page.mouse.up();}
  }
  async function execute(action:Action){
    if(action.type==="navigate"){
      const origin=new URL(page.url()).origin;
      await park();
      await page.goto(localPage(origin,action.path).href,{waitUntil:"domcontentloaded",timeout:15000});
      await park();
      if(new URL(page.url()).origin!==origin)throw Error("Cross-origin navigation");return;
    }
    if(action.type==="wait")return pause(action.ms);
    if(action.type==="scroll"){await page.mouse.wheel(action.dx,action.dy);return pause(250);}
    const l=resolveTarget(page,action.target);
    switch(action.type){
      case "reject-visible":{
        for(const target of await l.all())if(await target.isVisible())throw Error("Rejected visible evidence");return;
      }
      case "click":return click(l);
      case "hover":{const b=await box(l);return move(b.x+b.width/2,b.y+b.height/2);}
      case "wait-visible":return l.waitFor({state:"visible"});
      case "check":return l.setChecked(true);
      case "uncheck":return l.setChecked(false);
      case "wait-images":return l.evaluate(async (el:Element)=>{
        const images=el instanceof HTMLImageElement?[el]:Array.from(el.querySelectorAll("img"));
        if(!images.length)throw Error("No images in readiness target");
        let timer:ReturnType<typeof setTimeout>|undefined;
        try{await Promise.race([Promise.all(images.map(i=>i.decode())),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Image decode timeout")),10000);})]);}
        finally{clearTimeout(timer);}
      });
      case "select":return l.selectOption({label:action.label});
      case "fill":return l.fill(action.text);
      case "press":return l.press(action.key);
      case "drag":return drag(l,action.from,action.to,action.ms);
    }
  }
  return {pause,move,park,click,drag,execute,position:()=>({...position})};
}
export async function inspectPage(page:any){
  // No input values or cookies; only visible labels/DOM metadata. This is
  // a discovery aid, not a complete accessibility tree.
  return page.evaluate(()=>{
    const elements=[...document.querySelectorAll("button,a,input,select,textarea,[role],[data-testid],h1,h2,h3")];
    return {title:document.title,url:location.href,elements:elements.filter(el=>{
      const r=el.getBoundingClientRect(),s=getComputedStyle(el);
      return r.width>0&&r.height>0&&s.visibility!=="hidden"&&s.display!=="none"&&r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth;
    }).slice(0,200).map(el=>{
      const r=el.getBoundingClientRect();
      return {tag:el.tagName.toLowerCase(),role:el.getAttribute("role"),name:(el.getAttribute("aria-label")||el.textContent||el.getAttribute("placeholder")||"").trim().slice(0,160),testId:el.getAttribute("data-testid"),state:{disabled:el.matches(":disabled")||el.getAttribute("aria-disabled")==="true",pressed:el.getAttribute("aria-pressed"),expanded:el.getAttribute("aria-expanded"),checked:el.matches("input[type=checkbox],input[type=radio]")?(el as HTMLInputElement).checked:null},...(el instanceof HTMLSelectElement?{options:Array.from(el.options).slice(0,100).map(o=>({label:o.label,disabled:o.disabled,selected:o.selected}))}:{}),bounds:{x:r.x,y:r.y,width:r.width,height:r.height}};
    })};
  });
}
export async function captureCamera(page:any,camera:Camera,{animations="disabled"}:{animations?:"disabled"|"allow"}={}){
  if(camera.type==="element")return resolveTarget(page,camera.target).screenshot({animations,timeout:10000});
  if(camera.type==="region"){
    const v=page.viewportSize();if(!v)throw Error("Camera requires a fixed viewport");
    const x=Math.floor(camera.x*v.width),y=Math.floor(camera.y*v.height);
    return page.screenshot({clip:{x,y,width:Math.floor(camera.width*v.width),height:Math.floor(camera.height*v.height)},animations});
  }
  return page.screenshot({animations});
}


/** Opt-in layout contract for capture surfaces. DOM text bounds are checked
 * against the camera and clipping ancestors, not against the browser viewport
 * (element screenshots can scroll). Deliberately excludes decorative SVG
 * and ordinary unmarked text; this is not general visual quality grading. */
export async function assertCaptureLayout(page:any,camera:Camera){
  if(camera.type!=="element")return 0;
  const root=resolveTarget(page,camera.target);
  const audit=await root.evaluate((el:Element)=>{
    const marked=[...(el.matches("[data-director-fit]")?[el]:[]),...Array.from(el.querySelectorAll("[data-director-fit]"))];
    const problems:string[]=[];
    let checked=0;
    const tolerance=2;
    const rootRect=el.getBoundingClientRect();
    for(const node of marked){
      const rect=node.getBoundingClientRect(),style=getComputedStyle(node);
      if(!rect.width||!rect.height||style.visibility==="hidden"||style.display==="none")continue;
      checked++;
      const range=document.createRange();range.selectNodeContents(node);
      let left=rootRect.left,right=rootRect.right,top=rootRect.top,bottom=rootRect.bottom;
      for(let ancestor:Element|null=node;ancestor;ancestor=ancestor.parentElement){
        const s=getComputedStyle(ancestor),r=ancestor.getBoundingClientRect();
        if(/hidden|clip|scroll|auto/.test(s.overflowX)){left=Math.max(left,r.left);right=Math.min(right,r.right);}
        if(/hidden|clip|scroll|auto/.test(s.overflowY)){top=Math.max(top,r.top);bottom=Math.min(bottom,r.bottom);}
        if(ancestor===el)break;
      }
      const clipped=Array.from(range.getClientRects()).some(r=>r.width>0&&r.height>0&&(r.left<left-tolerance||r.right>right+tolerance||r.top<top-tolerance||r.bottom>bottom+tolerance));
      if(clipped||node.scrollWidth>node.clientWidth+tolerance&&/hidden|clip/.test(style.overflowX)||node.scrollHeight>node.clientHeight+tolerance&&/hidden|clip/.test(style.overflowY))problems.push((node.getAttribute("data-director-fit")||"text")+": "+(node.textContent||"").trim().slice(0,120));
    }
    return {checked,problems};
  });
  if(audit.problems.length)throw Error("Capture layout overflow: "+audit.problems.join("; "));
  return audit.checked;
}
