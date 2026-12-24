import type { FrontierPoint } from '../types';
import { familyPresentation, modelPresentation, configurationPresentation, modelOrder, placeFrontierLabels, type LabelCandidate, type Rect } from '../modelPresentation.ts';

export type ProjectedPoint={point:FrontierPoint;x:number;y:number};
type XY={x:number;y:number};
export function frontierFamilies(points:FrontierPoint[]){
  const groups=new Map<string,{id:string;name:string;color:string;points:FrontierPoint[]}>();
  for(const p of points){
    const f=familyPresentation(p.family,p.model_key);
    const group=groups.get(f.id)??{...f,points:[]};
    group.points.push(p);groups.set(f.id,group);
  }
  return [...groups.values()].sort((a,b)=>a.name.localeCompare(b.name));
}
const distance=(a:XY,b:XY)=>Math.hypot(a.x-b.x,a.y-b.y);
export function convexHull(points:XY[]):XY[]{
  const sorted=[...new Map(points.map(p=>[p.x+','+p.y,p])).values()].sort((a,b)=>a.x-b.x||a.y-b.y);
  if(sorted.length<3)return sorted;
  const cross=(o:XY,a:XY,b:XY)=>(a.x-o.x)*(b.y-o.y)-(a.y-o.y)*(b.x-o.x);
  const half=(ps:XY[])=>{const out:XY[]=[];for(const p of ps){while(out.length>=2&&cross(out[out.length-2],out[out.length-1],p)<=0)out.pop();out.push(p);}return out.slice(0,-1);};
  return [...half(sorted),...half([...sorted].reverse())];
}
// Complete-linkage prevents chaining far apart modes into a huge cloud.
export function nearbyClusters<T extends XY>(points:T[],limit:number):T[][]{
  const clusters=[...points].sort((a,b)=>a.x-b.x||a.y-b.y).map(p=>[p]);
  for(;;){
    let best=Infinity,ai=-1,bi=-1;
    for(let i=0;i<clusters.length;i++)for(let j=i+1;j<clusters.length;j++){
      const d=Math.max(...clusters[i].flatMap(a=>clusters[j].map(b=>distance(a,b))));
      if(d<=limit&&d<best){best=d;ai=i;bi=j;}
    }
    if(ai<0)return clusters;
    clusters[ai]=[...clusters[ai],...clusters[bi]];clusters.splice(bi,1);
  }
}
export function familyClouds(projected:ProjectedPoint[],width:number){
  const families=frontierFamilies(projected.map(p=>p.point));
  return families.flatMap(f=>{
    // Singleton families do not need a group envelope; separated members of
    // a multi-config family retain small halos and matching group labels.
    if(f.points.length<2)return [];
    const members=projected.filter(p=>familyPresentation(p.point.family,p.point.model_key).id===f.id);
    return nearbyClusters(members,width*.26).map((cluster,i)=>{
      const hull=convexHull(cluster);
      return {id:'cloud:'+f.id+':'+i,family:f,members:cluster,hull,
        x:cluster.reduce((s,p)=>s+p.x,0)/cluster.length,y:Math.min(...cluster.map(p=>p.y))-13};
    });
  });
}
export function shortFamilyLabel(p:FrontierPoint,peers:FrontierPoint[]):string{
  const display=configurationPresentation(p);
  if (/^qwen3\.5-(0\.8|2|4|9)b-q4km-compare-(off|on)$/.test(p.model_key) && display.mode) return p.parameters_b+'B · Q4 · '+display.mode.toUpperCase();
  let name=display.mode ? display.mode+(display.historical?' (legacy)':'') :
    /^qwen3\.5-\d+(?:\.\d+)?b-/.test(p.model_key)&&p.parameters_b!=null ? p.parameters_b+'B' : display.label;
  const same=peers.filter(other=>{
    const d=configurationPresentation(other);
    const label=d.mode?d.mode+(d.historical?' (legacy)':''):
      /^qwen3\.5-\d+(?:\.\d+)?b-/.test(other.model_key)&&other.parameters_b!=null?other.parameters_b+'B':d.label;
    return label===name;
  });
  if(same.some(other=>other.quantization!==p.quantization))name+=' · '+(p.quantization??'quant. unknown');
  if(same.filter(other=>other.quantization===p.quantization).length>1)name=p.source_model_signature ? name+' · '+p.model_signature.slice(-6) : p.model_key;
  return name;
}
export function familyLayout(projected:ProjectedPoint[],bounds:Rect,showClouds:boolean,focus:string|null,active:string|null,efficient:(p:FrontierPoint)=>boolean){
  const clouds=showClouds?familyClouds(projected,bounds.right-bounds.left):[];
  const obstacles=projected.map(p=>({id:p.point.model_signature,x:p.x,y:p.y,label:'',priority:0}));
  const candidates:LabelCandidate[]=clouds.map(c=>({id:c.id,x:c.x,y:c.y,label:c.family.name,priority:c.family.id===focus?12:10}));
  const titles=placeFrontierLabels(candidates,bounds,[],obstacles);
  const reserved:Rect[]=clouds.flatMap(c=>{const pos=titles.get(c.id);if(!pos)return [];const width=c.family.name.length*6.8+6;const left=pos.anchor==='end'?pos.x-width:pos.anchor==='middle'?pos.x-width/2:pos.x;return [{left,right:left+width,top:pos.y-12,bottom:pos.y+4}];});
  const names=new Map<string,string>();
  const nodes=projected.map(p=>{
    const f=familyPresentation(p.point.family,p.point.model_key);
    const cloud=clouds.find(c=>c.members.some(m=>m.point.model_signature===p.point.model_signature)&&titles.has(c.id));
    const peers=projected.filter(other=>familyPresentation(other.point.family,other.point.model_key).id===f.id).map(other=>other.point);
    const display=configurationPresentation(p.point);
    const short=shortFamilyLabel(p.point,peers);
    const name=cloud?short:short===p.point.model_key?short:
      (display.mode||/^qwen3\.5-\d+(?:\.\d+)?b-/.test(p.point.model_key))?display.group+' · '+short:display.label;
    const label=name.length>34?name.slice(0,33)+'…':name;
    names.set(p.point.model_signature,label);
    return {id:p.point.model_signature,x:p.x,y:p.y,label,priority:p.point.model_signature===active?8:f.id===focus?6:efficient(p.point)?3:1};
  });
  return {clouds,titles,names,labels:placeFrontierLabels(nodes,bounds,reserved,obstacles)};
}
export function familyRows(points:FrontierPoint[]){return [...points].sort(modelOrder);}
// Only explicit current thinking arms, with matching artifact metadata, are
// eligible for an observed OFF delta. This is not a paired significance test.
export function matchingOff(p:FrontierPoint,points:FrontierPoint[]):FrontierPoint|undefined{
  const d=modelPresentation(p.model_key,p.family);
  if(!d.mode||d.historical||d.mode==='Off')return undefined;
  const key=p.model_key.replace(/-(on|low|medium|high)$/,'-off');
  if(key===p.model_key)return undefined;
  const matches=points.filter(other=>other.model_key===key&&other.family===p.family&&other.parameters_b===p.parameters_b&&other.quantization===p.quantization);
  return matches.length===1?matches[0]:undefined;
}
