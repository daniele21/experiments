import type { ConfigurationEvidence, FrontierPoint } from './types';

type ModelPresentation = { name: string; mode: string | null; label: string; group: string; color: string | null; runtime: string | null; historical: boolean };

const qwen = (name: string, mode: string, color: string, runtime: string, historical = false): ModelPresentation => ({
  name, mode, label: name + ' · ' + mode + (historical ? ' (legacy)' : ''),
  group: name, color, runtime, historical,
});

export function familyPresentation(family:string|null|undefined,key:string):{name:string;color:string;id:string} {
  const id=family?.trim().toLowerCase()||'unknown:'+key;
  const known:Record<string,[string,string]>={'qwen3.5':['Qwen 3.5','#64748b'],'qwen3.8':['Qwen 3.8','#4268ce'],'qwen4':['Qwen 4','#087f70']};
  if(known[id])return {id,name:known[id][0],color:known[id][1]};
  let hash=0;for(const c of id)hash=(Math.imul(hash,31)+c.charCodeAt(0))>>>0;
  const hue=hash%360;
  return {id,name:family?family.replace(/[-_]/g,' ').replace(/\b[a-z]/g,c=>c.toUpperCase()):key,color:'hsl('+hue+' 55% 40%)'};
}

// Explicit registry keys: do not infer thinking or quantization from arbitrary suffixes.
export function modelPresentation(key: string, family?: string | null): ModelPresentation {
  // The original LM Studio artifact pins the native XHigh template default.
  const muse = key.match(/^muse-glimmer-1\.5-30b-q4k-lmstudio(?:-thinking-(low-32|medium-64|low|medium|high))?$/);
  if (muse) {
    const preset: Record<string,[string,string]> = {
      "low-32": ["Low","Thinking Low (32)"], "medium-64": ["Medium","Thinking Medium (64)"],
      low: ["Low","Native Low (8)"], medium: ["Medium","Native Medium (32)"],
      high: ["High","Thinking High (256)"], xhigh: ["XHigh","Thinking XHigh (512, default)"],
    };
    const [mode, label] = preset[muse[1] ?? "xhigh"];
    return {name:"Muse Glimmer 1.5 30B", mode, label:"Muse Glimmer 1.5 30B · "+label, group:"Muse Glimmer 1.5 30B",color:"#7c3aed",runtime:"Korgis · Q4_K",historical:false};
  }
  const paired35 = key.match(/^qwen3\.5-(0\.8|2|4|9)b-q4km-compare-(off|on)$/);
  if (paired35) {
    const mode = paired35[2] === 'on' ? 'On' : 'Off';
    return {name:'Qwen 3.5', mode, label:'Qwen 3.5 · '+paired35[1]+'B · Q4 · '+mode.toUpperCase(),
      group:'Qwen 3.5', color:'#64748b', runtime:'Korgis', historical:false};
  }
  const match = key.match(/^qwen4-35b-a3b-native-static2-(off|low|medium|high)$/);
  if (match) return qwen('Qwen 4', match[1][0].toUpperCase()+match[1].slice(1), '#087f70', 'Korgis Native');
  if (key === 'qwen3.8-27b-ud-q4km-compare-off') return qwen('Qwen 3.8', 'Off', '#4268ce', 'Korgis');
  if (key === 'qwen3.8-27b-ud-q4km-compare-on') return qwen('Qwen 3.8', 'On', '#4268ce', 'Korgis');
  if (key === 'qwen3.8-27b-ud-q4km') return qwen('Qwen 3.8', 'Off', '#4268ce', 'Korgis', true);
  if (key === 'qwen3.8-27b-ud-q4km-thinking') return qwen('Qwen 3.8', 'On', '#4268ce', 'Korgis', true);
  const familyInfo=familyPresentation(family,key);
  const size=key.match(/^qwen3\.5-(\d+(?:\.\d+)?)b-(?:q4km|q8|bf16|ud-q2kxl)$/);
  if(size)return {name:'Qwen 3.5',mode:null,label:'Qwen 3.5 · '+size[1]+'B',group:'Qwen 3.5',color:'#64748b',runtime:null,historical:false};
  return {name:key,mode:null,label:key,group:familyInfo.name,color:familyInfo.color,runtime:null,historical:false};
}

/** Label a derived configuration without fabricating a registry model key. */
export function configurationPresentation(model: ConfigurationEvidence & {model_key:string;family?:string|null}): ModelPresentation {
  const base=modelPresentation(model.model_key,model.family);
  if(model.source_model_signature&&model.sampling_policy==='model-card'&&Number.isInteger(model.reasoning_budget)){
    return {...base, mode:'Budget '+model.reasoning_budget,
      label:base.name+' 27B · Thinking '+model.reasoning_budget+' · model card'};
  }
  return base;
}

export function evidenceHref(model: ConfigurationEvidence & {model_signature:string}):string {
  return model.source_run_id?'/runs/'+encodeURIComponent(model.source_run_id):
    '/models/'+encodeURIComponent(model.source_model_signature??model.model_signature);
}

/** Display-only alias for the pinned Muse artifact; keep persistent keys intact. */
export function modelDisplayLabel(key: string): string {
  return key.startsWith('muse-glimmer-1.5-30b-q4k-lmstudio') ? modelPresentation(key).label : key;
}

export type ThinkingFilter = 'all' | 'on' | 'off' | 'unknown';
export function matchesThinking(key: string, filter: ThinkingFilter): boolean {
  if (filter === 'all') return true;
  const mode = modelPresentation(key).mode;
  if (filter === 'unknown') return mode === null;
  return filter === 'off' ? mode === 'Off' : mode !== null && mode !== 'Off';
}

const replacements: Record<string,string> = {
  'qwen3.8-27b-ud-q4km':'qwen3.8-27b-ud-q4km-compare-off',
  'qwen3.8-27b-ud-q4km-thinking':'qwen3.8-27b-ud-q4km-compare-on',
};

export function hideOlderQwen(points: FrontierPoint[], metric: 'parameters_b'|'artifact_size_bytes'|'peak_rss_bytes'|'latency_p50_ms'): FrontierPoint[] {
  return points.filter(p => !replacements[p.model_key] || !points.some(other =>
    !other.source_model_signature && other.model_key === replacements[p.model_key] && other.quantization === p.quantization &&
    other.parameters_b === p.parameters_b && other.deployment === p.deployment &&
    typeof other.quality === 'number' && Number.isFinite(other.quality) &&
    typeof other[metric] === 'number' && Number.isFinite(other[metric]) && other[metric]! > 0));
}

export function modelOrder(a: FrontierPoint,b: FrontierPoint): number {
  const pa=configurationPresentation(a), pb=configurationPresentation(b);
  const modes=['Off','On','Low','Medium','High','XHigh'];
  return pa.group.localeCompare(pb.group) || Number(pa.historical)-Number(pb.historical) ||
    (a.reasoning_budget??-1)-(b.reasoning_budget??-1) ||
    modes.indexOf(pa.mode??'')-modes.indexOf(pb.mode??'') || pa.label.localeCompare(pb.label) ||
    a.model_signature.localeCompare(b.model_signature);
}

export type LabelCandidate = { id:string; x:number; y:number; label:string; priority:number };
type LabelPosition = { x:number; y:number; anchor:'start'|'end'|'middle' };
export type Rect = {left:number;right:number;top:number;bottom:number};
const intersects=(a:Rect,b:Rect)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;

// SVG-space bounds. Never jitter data points; omit lower priority labels if
// no free position exists. Every point remains accessible via the results table.
export function placeFrontierLabels(items:LabelCandidate[],bounds:Rect,reserved:Rect[]=[],obstacles:LabelCandidate[]=items):Map<string,LabelPosition> {
  const placed=new Map<string,LabelPosition>();
  const occupied:Rect[]=[...reserved,...obstacles.map(p=>({left:p.x-8,right:p.x+8,top:p.y-8,bottom:p.y+8}))];
  for(const p of [...items].sort((a,b)=>b.priority-a.priority||a.x-b.x||a.y-b.y||a.id.localeCompare(b.id))){
    const width=p.label.length*6.8+6;
    const options:LabelPosition[]=[
      {x:p.x+12,y:p.y-11,anchor:'start'},{x:p.x-12,y:p.y-11,anchor:'end'},
      {x:p.x+12,y:p.y+17,anchor:'start'},{x:p.x-12,y:p.y+17,anchor:'end'},
      {x:p.x,y:p.y-15,anchor:'middle'},{x:p.x,y:p.y+24,anchor:'middle'},
      {x:p.x+14,y:p.y-29,anchor:'start'},{x:p.x-14,y:p.y-29,anchor:'end'},
      {x:p.x+14,y:p.y+35,anchor:'start'},{x:p.x-14,y:p.y+35,anchor:'end'},
      {x:p.x+18,y:p.y-48,anchor:'start'},{x:p.x-18,y:p.y-48,anchor:'end'},
      {x:p.x+18,y:p.y+50,anchor:'start'},{x:p.x-18,y:p.y+50,anchor:'end'},
    ];
    for(const option of options){
      const left=option.anchor==='end'?option.x-width:option.anchor==='middle'?option.x-width/2:option.x;
      const rect={left,right:left+width,top:option.y-12,bottom:option.y+4};
      if(rect.left<bounds.left||rect.right>bounds.right||rect.top<bounds.top||rect.bottom>bounds.bottom||occupied.some(o=>intersects(o,rect)))continue;
      occupied.push(rect);placed.set(p.id,option);break;
    }
  }
  return placed;
}
