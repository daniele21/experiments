// V2: exact editorial frame clock, independent from Playwright wall time.
// Reuse V1 target, camera and setup validation; keep the two contracts separate.
import {validateStoryboard,validateTarget} from "./contract.ts";
const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const int=(x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max;
const check=(ok,message)=>{if(!ok)throw Error(message);};
const keys=(o,allowed,label)=>{check(obj(o)&&Object.keys(o).every(k=>allowed.includes(k)),"Unknown or invalid "+label+" fields");};
const color=c=>typeof c==="string"&&/^#[a-f0-9]{6}$/i.test(c);
const point=p=>Array.isArray(p)&&p.length===2&&p.every(n=>typeof n==="number"&&Number.isFinite(n)&&n>=.01&&n<=.99);
function rect(r,v,label){
  check(obj(r)&&int(r.x,0,v.width-1)&&int(r.y,0,v.height-1)&&int(r.width,1,v.width-r.x)&&int(r.height,1,v.height-r.y),"Out-of-bounds "+label);
}
function overlay(o,v){
  keys(o,["text","x","y","width","height","fontSize","weight","color","align","background","padding","radius"],"overlay");
  rect(o,v,"overlay");
  check(typeof o.text==="string"&&o.text.length>0&&o.text.length<=200&&!/[\r\n]/.test(o.text)&&int(o.fontSize,12,120)&&o.fontSize<=o.height&&[400,500,600,700,800].includes(o.weight)&&color(o.color)&&["left","center","right"].includes(o.align),"Invalid text overlay");
  check((o.background===undefined||color(o.background))&&(o.padding===undefined||int(o.padding,0,Math.floor(Math.min(o.width,o.height)/2)-1))&&(o.radius===undefined||int(o.radius,0,Math.floor(Math.min(o.width,o.height)/2))),"Invalid overlay decoration");
}
export function validateEditorialPlan(p){
  keys(p,["version","application","video","viewport","setup","layout","scenes"],"V2 storyboard");
  check(p.version===2&&Array.isArray(p.scenes),"Expected version 2 editorial storyboard");
  // Existing generic limits on frames, camera, application and setup actions.
  validateStoryboard({...p,version:1,scenes:p.scenes.map(s=>({...s,actions:s.setup_actions}))});
  keys(p.viewport,["width","height","deviceScaleFactor"],"viewport");
  check(int(p.viewport.width,320,1920)&&int(p.viewport.height,320,1920)&&[1,2].includes(p.viewport.deviceScaleFactor),"Invalid browser viewport");
  keys(p.layout,["background","content","overlays","showCursor"],"layout");
  check(color(p.layout.background),"Invalid background color");
  check(p.layout.showCursor===undefined||typeof p.layout.showCursor==="boolean","Invalid cursor option");
  keys(p.layout.content,["x","y","width","height","fit"],"content");
  rect(p.layout.content,p.video,"content");
  check(["contain","cover"].includes(p.layout.content.fit),"Invalid content fit");
  check(Array.isArray(p.layout.overlays)&&p.layout.overlays.length<=12,"Invalid global overlays");
  p.layout.overlays.forEach(o=>overlay(o,p.video));
  for(const s of p.scenes){
    keys(s,["id","title","frames","setup_actions","recorded_actions","camera","overlays"],"scene");
    check(Array.isArray(s.overlays)&&s.overlays.length<=12,"Invalid scene overlays");
    s.overlays.forEach(o=>overlay(o,p.video));
    check(Array.isArray(s.recorded_actions)&&s.recorded_actions.length<=20,"Invalid recorded actions");
    let previousEnd=-1;
    for(const a of s.recorded_actions){
      check(obj(a)&&["drag","click","hover"].includes(a.type),"Unsupported recorded action");
      validateTarget(a.target);
      check(int(a.startFrame,0,s.frames-1)&&a.startFrame>previousEnd,"Recorded actions must be ordered and non-overlapping");
      if(a.type==="drag"){
        keys(a,["type","target","from","to","startFrame","endFrame","easing"],"recorded drag");
        check(point(a.from)&&point(a.to)&&int(a.endFrame,a.startFrame+1,s.frames-1)&&["linear","smoothstep"].includes(a.easing),"Invalid timed drag");
        previousEnd=a.endFrame;
      }else if(a.type==="hover"){
        keys(a,["type","target","startFrame","endFrame","from"],"recorded hover");
        if(a.endFrame!==undefined||a.from!==undefined){
          validateTarget(a.from);
          check(int(a.endFrame,a.startFrame+1,s.frames-1),"Invalid timed hover");
          previousEnd=a.endFrame;
        }else previousEnd=a.startFrame;
      }else{
        keys(a,["type","target","startFrame"],"recorded click");
        previousEnd=a.startFrame;
      }
    }
  }
  return p;
}
export function dragProgress(action,frame){
  check(int(frame,action.startFrame,action.endFrame),"Frame outside drag");
  const t=(frame-action.startFrame)/(action.endFrame-action.startFrame);
  return action.easing==="smoothstep"?t*t*(3-2*t):t;
}
export function sampleFrames(scene){
  return new Set([0,Math.floor((scene.frames-1)/2),scene.frames-1]);
}
export function fitContent(sourceWidth,sourceHeight,rect){
  check(sourceWidth>0&&sourceHeight>0,"Invalid source dimensions");
  const scale=(rect.fit==="cover"?Math.max:Math.min)(rect.width/sourceWidth,rect.height/sourceHeight);
  const width=sourceWidth*scale,height=sourceHeight*scale;
  return {x:rect.x+(rect.width-width)/2,y:rect.y+(rect.height-height)/2,width,height,scale};
}
