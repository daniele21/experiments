// JSON is untrusted until validated. The contract is independent of any app.
export type Target = {role:string;name:string}|{testId:string}|{css:string};
export type Action =
  | {type:"navigate";path:string}
  | {type:"reject-visible";target:Target}
  | {type:"click"|"hover"|"wait-visible";target:Target}
  | {type:"check"|"uncheck"|"wait-images";target:Target}
  | {type:"select";target:Target;label:string}
  | {type:"fill";target:Target;text:string}
  | {type:"press";target:Target;key:string}
  | {type:"drag";target:Target;from:[number,number];to:[number,number];ms?:number}
  | {type:"scroll";dx:number;dy:number}
  | {type:"wait";ms:number};
export type Camera = {type:"viewport"}|{type:"element";target:Target}|{type:"region";x:number;y:number;width:number;height:number};
export type Scene = {id:string;title:string;frames:number;actions:Action[];camera:Camera};
export type Storyboard = {version:1;application:{origin:string;path:string};video:{width:number;height:number;fps:number};setup:Action[];scenes:Scene[]};
const obj=(x:unknown):x is Record<string,any>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const text=(x:unknown,max=200):x is string=>typeof x==="string"&&x.length>0&&x.length<=max;
const num=(x:unknown,min:number,max:number):x is number=>typeof x==="number"&&Number.isFinite(x)&&x>=min&&x<=max;
const int=(x:unknown,min:number,max:number)=>num(x,min,max)&&Number.isInteger(x);
function check(ok:unknown,message:string):asserts ok {if(!ok)throw Error(message);}
export function localOrigin(value:string):URL{
  const url=new URL(value);
  check(["http:","https:"].includes(url.protocol)&&["127.0.0.1","localhost","[::1]"].includes(url.hostname)&&!url.username&&!url.password&&url.pathname==="/"&&!url.search&&!url.hash,"Expected a loopback origin");
  return url;
}
export function localPage(origin:string,path:string):URL{
  const base=localOrigin(origin);
  check(text(path,2000)&&path.startsWith("/")&&!path.startsWith("//"),"Expected relative application path");
  const url=new URL(path,base);
  check(url.origin===base.origin,"Cross-origin path rejected");
  return url;
}
export function validateTarget(t:unknown):Target{
  check(obj(t),"Expected target");
  const keys=Object.keys(t);
  check((keys.length===2&&text(t.role,50)&&text(t.name))||(keys.length===1&&(text(t.testId)||text(t.css,500))),"Target must be role/name, testId or CSS");
  return t as Target;
}
function point(p:unknown){return Array.isArray(p)&&p.length===2&&p.every(v=>num(v,0,1));}
function validateAction(a:unknown):Action{
  check(obj(a),"Invalid action");
  switch(a.type){
    case "navigate":check(text(a.path,2000)&&a.path.startsWith("/")&&!a.path.startsWith("//")&&!a.path.includes("\\"),"Invalid local navigation path");break;
    case "wait":check(int(a.ms,0,10000),"Invalid wait");break;
    case "scroll":check(num(a.dx,-5000,5000)&&num(a.dy,-5000,5000),"Invalid scroll");break;
    case "click":case "hover":case "wait-visible":case "check":case "uncheck":case "wait-images":case "reject-visible":validateTarget(a.target);break;
    case "select":validateTarget(a.target);check(text(a.label,200),"Invalid option label");break;
    case "fill":validateTarget(a.target);check(typeof a.text==="string"&&a.text.length<=2000,"Invalid fill text");break;
    case "press":validateTarget(a.target);check(text(a.key,60),"Invalid key");break;
    case "drag":validateTarget(a.target);check(point(a.from)&&point(a.to)&&(a.ms===undefined||int(a.ms,0,10000)),"Invalid drag");break;
    default:throw Error("Unsupported action: "+a.type);
  }
  return a as Action;
}
function actions(value:unknown):Action[]{
  check(Array.isArray(value)&&value.length<=50,"Expected bounded actions");
  return value.map(validateAction);
}
export function validateStoryboard(value:unknown):Storyboard{
  check(obj(value)&&value.version===1&&obj(value.application)&&obj(value.video),"Unsupported storyboard");
  const p=value;
  localPage(p.application.origin,p.application.path);
  check(int(p.video.width,320,1920)&&int(p.video.height,320,1920)&&p.video.width%2===0&&p.video.height%2===0&&int(p.video.fps,1,60),"Invalid video format");
  actions(p.setup);
  check(Array.isArray(p.scenes)&&p.scenes.length>0&&p.scenes.length<=30,"Expected 1–30 scenes");
  const ids=new Set<string>();let frames=0;
  for(const s of p.scenes){
    check(obj(s)&&text(s.id,80)&&/^[a-zA-Z0-9_-]+$/.test(s.id)&&!ids.has(s.id)&&typeof s.title==="string"&&s.title.length<=100&&int(s.frames,1,7200),"Invalid scene");
    ids.add(s.id);frames+=s.frames;actions(s.actions);
    const c=s.camera;check(obj(c),"Missing camera");
    if(c.type==="element")validateTarget(c.target);
    else if(c.type==="region")check(num(c.x,0,1)&&num(c.y,0,1)&&num(c.width,.05,1)&&num(c.height,.05,1)&&c.x+c.width<=1.000001&&c.y+c.height<=1.000001,"Invalid normalized camera crop");
    else check(c.type==="viewport","Unsupported camera");
  }
  check(frames<=p.video.fps*120,"Maximum 120 seconds");
  return p as Storyboard;
}
export function allocateFrames(weights:number[],total:number):number[]{
  check(Number.isInteger(total)&&total>0&&weights.length>0&&weights.every(w=>num(w,Number.MIN_VALUE,1e9)),"Invalid frame allocation");
  const sum=weights.reduce((a,b)=>a+b,0);let cum=0,allocated=0;
  return weights.map(w=>{cum+=w;const end=Math.round(cum/sum*total);const n=end-allocated;allocated=end;check(n>0,"Too few frames for scene count");return n;});
}
export const CAPABILITIES={version:2,storyboardVersions:[1,2],actions:["navigate","reject-visible","click","hover","wait-visible","select","fill","press","drag","scroll","wait","check","uncheck","wait-images"],cameras:["viewport","element","region"],outputs:["evidence-catalog","editorial-compilation","exploration-bundle","inspection","scene-previews","raw-browser-recording","editorial-mp4","editorial-sample-preview"],discovery:{visualInventory:true,explicitStates:true,candidatePreviews:true,automaticClicks:false},compiler:{briefVersion:1,adapters:["mcb","imagegen"],formats:["4:5"],snapshotBound:true},editorial:{setup:"off-camera",recordedActions:["drag","click","hover"],timing:"integer frames",composition:["background","content rectangle","text overlays"],capture:"viewport/element/region at configurable device scale"},limits:{maxScenes:30,maxSeconds:120,loopbackOnly:true},notes:["V1 raw recording includes wall-clock setup; V2 export uses exact frame counts","No arbitrary page scripts in storyboard","Actions may change application state; run only reviewed plans"]} as const;
