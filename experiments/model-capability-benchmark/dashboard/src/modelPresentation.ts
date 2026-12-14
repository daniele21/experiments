import type { FrontierPoint } from './types';

type ModelPresentation = { name: string; mode: string | null; label: string; group: string; color: string | null; runtime: string | null; historical: boolean };

const qwen = (name: string, mode: string, color: string, runtime: string, historical = false): ModelPresentation => ({
  name, mode, label: name + ' · ' + mode + (historical ? ' (legacy)' : ''),
  group: name, color, runtime, historical,
});

// Explicit registry keys: do not infer thinking or quantization from arbitrary suffixes.
export function modelPresentation(key: string, family?: string | null): ModelPresentation {
  const match = key.match(/^qwen4-35b-a3b-native-static2-(off|low|medium|high)$/);
  if (match) return qwen('Qwen 4', match[1][0].toUpperCase()+match[1].slice(1), '#087f70', 'Korgis Native');
  if (key === 'qwen3.8-27b-ud-q4km-compare-off') return qwen('Qwen 3.8', 'Off', '#4268ce', 'Korgis');
  if (key === 'qwen3.8-27b-ud-q4km-compare-on') return qwen('Qwen 3.8', 'On', '#4268ce', 'Korgis');
  if (key === 'qwen3.8-27b-ud-q4km') return qwen('Qwen 3.8', 'Off', '#4268ce', 'Korgis', true);
  if (key === 'qwen3.8-27b-ud-q4km-thinking') return qwen('Qwen 3.8', 'On', '#4268ce', 'Korgis', true);
  return {name:key,mode:null,label:key,group:family??'Other',color:null,runtime:null,historical:false};
}

const replacements: Record<string,string> = {
  'qwen3.8-27b-ud-q4km':'qwen3.8-27b-ud-q4km-compare-off',
  'qwen3.8-27b-ud-q4km-thinking':'qwen3.8-27b-ud-q4km-compare-on',
};

export function hideOlderQwen(points: FrontierPoint[], metric: 'parameters_b'|'artifact_size_bytes'|'peak_rss_bytes'|'latency_p50_ms'): FrontierPoint[] {
  return points.filter(p => !replacements[p.model_key] || !points.some(other =>
    other.model_key === replacements[p.model_key] && other.quantization === p.quantization &&
    other.parameters_b === p.parameters_b && other.deployment === p.deployment &&
    typeof other.quality === 'number' && Number.isFinite(other.quality) &&
    typeof other[metric] === 'number' && Number.isFinite(other[metric]) && other[metric]! > 0));
}

export function modelOrder(a: FrontierPoint,b: FrontierPoint): number {
  const pa=modelPresentation(a.model_key,a.family), pb=modelPresentation(b.model_key,b.family);
  const modes=['Off','On','Low','Medium','High'];
  return pa.group.localeCompare(pb.group) || Number(pa.historical)-Number(pb.historical) ||
    modes.indexOf(pa.mode??'')-modes.indexOf(pb.mode??'') || pa.label.localeCompare(pb.label) ||
    a.model_signature.localeCompare(b.model_signature);
}

export type LabelCandidate = { id:string; x:number; y:number; label:string; priority:number };
type LabelPosition = { x:number; y:number; anchor:'start'|'end'|'middle' };
type Rect = {left:number;right:number;top:number;bottom:number};
const intersects=(a:Rect,b:Rect)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;

// SVG-space bounds. Never jitter data points; omit lower priority labels if
// no free position exists. Every point remains accessible via the results table.
export function placeFrontierLabels(items:LabelCandidate[],bounds:Rect):Map<string,LabelPosition> {
  const placed=new Map<string,LabelPosition>();
  const occupied:Rect[]=items.map(p=>({left:p.x-8,right:p.x+8,top:p.y-8,bottom:p.y+8}));
  for(const p of [...items].sort((a,b)=>b.priority-a.priority||a.x-b.x||a.y-b.y||a.id.localeCompare(b.id))){
    const width=p.label.length*6.8+6;
    const options:LabelPosition[]=[
      {x:p.x+12,y:p.y-11,anchor:'start'},{x:p.x-12,y:p.y-11,anchor:'end'},
      {x:p.x+12,y:p.y+17,anchor:'start'},{x:p.x-12,y:p.y+17,anchor:'end'},
      {x:p.x,y:p.y-15,anchor:'middle'},{x:p.x,y:p.y+24,anchor:'middle'},
      {x:p.x+14,y:p.y-29,anchor:'start'},{x:p.x-14,y:p.y-29,anchor:'end'},
      {x:p.x+14,y:p.y+35,anchor:'start'},{x:p.x-14,y:p.y+35,anchor:'end'},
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
