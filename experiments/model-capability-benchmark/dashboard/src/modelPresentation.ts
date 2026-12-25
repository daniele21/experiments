import type { ConfigurationEvidence, FrontierPoint, SensitivityPoint } from './types';

type ModelPresentation = { name: string; mode: string | null; label: string; group: string; color: string | null; runtime: string | null; historical: boolean };

const QWEN38_THINKING = 'qwen3.8-27b-ud-q4km-compare-on';
const GEMMA_QAT = 'gemma-4-26b-a4b-qat-q4_0-thinking';
const GEMMA_BUDGET_MODES:Record<number,string> = {64:'Low',128:'Medium',256:'High'};
const gemmaBudgetMode = (budget:number) => GEMMA_BUDGET_MODES[budget] ? GEMMA_BUDGET_MODES[budget]+' ('+budget+')' : 'Budget '+budget;
const gemmaBudgetLabel = (budget:number) => 'Gemma 4 MoE QAT · '+(GEMMA_BUDGET_MODES[budget] ? GEMMA_BUDGET_MODES[budget]+' ('+budget+' tokens)' : 'Budget '+budget+' tokens');
const LOYAL_KEYS = new Set(['loyal-6gb','loyal-6gb-thinking']);
const QWEN38_KEYS = new Set([QWEN38_THINKING, 'qwen3.8-27b-ud-q4km-compare-off', 'qwen3.8-27b-ud-q4km', 'qwen3.8-27b-ud-q4km-thinking']);

const qwen = (name: string, mode: string, color: string, runtime: string, historical = false): ModelPresentation => ({
  name, mode, label: name + ' · ' + mode + (historical ? ' (legacy)' : ''),
  group: name, color, runtime, historical,
});

export function familyPresentation(family:string|null|undefined,key:string):{name:string;color:string;id:string} {
  const id=family?.trim().toLowerCase()||'unknown:'+key;
  const known:Record<string,[string,string]>={'qwen3.5':['Qwen 3.5','#64748b'],'qwen3.8':['Qwen 3.8','#4268ce'],'qwen4':['Qwen 4','#087f70'],'loyal':['Loyal 6GB','#9a6b22'],'gemma4':['Gemma 4','#b45309']};
  if(known[id])return {id,name:known[id][0],color:known[id][1]};
  let hash=0;for(const c of id)hash=(Math.imul(hash,31)+c.charCodeAt(0))>>>0;
  const hue=hash%360;
  return {id,name:family?family.replace(/[-_]/g,' ').replace(/\b[a-z]/g,c=>c.toUpperCase()):key,color:'hsl('+hue+' 55% 40%)'};
}

// Explicit registry keys: do not infer thinking or quantization from arbitrary suffixes.
export function modelPresentation(key: string, family?: string | null): ModelPresentation {
  // The original LM Studio artifact pins the native XHigh template default.
  const muse = key.match(/^muse-glimmer-1\.5-30b-q4k-lmstudio(?:-thinking-(low-32|medium-64|medium-128|low|medium|high))?$/);
  if (muse) {
    const preset: Record<string,[string,string]> = {
      "low-32": ["Low","Thinking Low (32)"], "medium-64": ["Medium","Thinking Medium (64)"],
      "medium-128": ["Medium 128","Thinking Medium (128)"],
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
  const match = key.match(/^qwen4-35b-a3b-native-static2-(off|low|medium|high|xhigh)$/);
  if (match) return qwen('Qwen 4', match[1]==='xhigh'?'XHigh':match[1][0].toUpperCase()+match[1].slice(1), '#087f70', 'Korgis Native');
  if (QWEN38_KEYS.has(key)) {
    const mode = key===QWEN38_THINKING||key.endsWith('-thinking') ? 'On' : 'Off';
    const historical = !key.includes('-compare-');
    const base = qwen('Qwen 3.8', mode, '#4268ce', 'Korgis', historical);
    return {...base,label:'Qwen 3.8 27B · Thinking '+mode.toLowerCase()+(historical?' (legacy)':'')};
  }
  if(key===GEMMA_QAT)return {name:'Gemma 4 MoE QAT',mode:'On',label:'Gemma 4 MoE QAT · Thinking on',group:'Gemma 4',color:'#b45309',runtime:'Korgis · QAT Q4_0',historical:false};
  if(LOYAL_KEYS.has(key)){
    const mode=key==='loyal-6gb-thinking'?'On':'Off';
    return {name:'Loyal 6GB',mode,label:'Loyal 6GB · Thinking '+mode.toLowerCase(),group:'Loyal 6GB',
      color:'#9a6b22',runtime:'Korgis · TQ1_0',historical:false};
  }
  const familyInfo=familyPresentation(family,key);
  const size=key.match(/^qwen3\.5-(\d+(?:\.\d+)?)b-(?:q4km|q8|bf16|ud-q2kxl)$/);
  if(size)return {name:'Qwen 3.5',mode:null,label:'Qwen 3.5 · '+size[1]+'B',group:'Qwen 3.5',color:'#64748b',runtime:null,historical:false};
  return {name:key,mode:null,label:key,group:familyInfo.name,color:familyInfo.color,runtime:null,historical:false};
}

type ConfigurationLabelInput = ConfigurationEvidence & {model_key:string;family?:string|null};
type OptionModel = ConfigurationLabelInput & {model_signature:string;runtime_key?:string;quantization?:string|null};

function qwen38Budget(key:string,value:unknown):number|null {
  return key===QWEN38_THINKING && typeof value==='number' && Number.isSafeInteger(value) && value>0 ? value : null;
}

export function budgetLabel(budget:number):string {
  return 'Qwen 3.8 27B · Budget '+budget+' tokens';
}

/** Display only: never replace persistent model, configuration or run IDs. */
export function configurationPresentation(model: ConfigurationLabelInput): ModelPresentation {
  const base=modelPresentation(model.model_key,model.family);
  if(model.source_model_signature&&model.sampling_policy==='model-card'){
    const budget=model.reasoning_budget;
    if(typeof budget==='number'&&Number.isSafeInteger(budget)&&budget>0){
      if(model.model_key===GEMMA_QAT)return {...base,mode:gemmaBudgetMode(budget),label:gemmaBudgetLabel(budget)};
      const label=model.model_key===QWEN38_THINKING?budgetLabel(budget):base.label+' · Budget '+budget+' tokens';
      return {...base,mode:'Budget '+budget,label};
    }
    const mode=base.mode?base.mode+' · Card':null;
    return {...base,mode,label:base.label+' · Model card'};
  }
  return base;
}

/** Short labels for space-constrained charts; the family and token cap stay explicit. */
export function configurationShortLabel(model:ConfigurationLabelInput):string {
  const p=configurationPresentation(model);
  if(model.model_key===GEMMA_QAT)return p.name+' · '+(p.mode??'');
  if(LOYAL_KEYS.has(model.model_key))return p.name+' · '+(p.mode??'');
  if(QWEN38_KEYS.has(model.model_key))return p.name+' · '+(p.mode==='On'||p.mode==='Off'?'Thinking '+p.mode.toLowerCase():p.mode)+(p.historical?' (legacy)':'');
  return p.name==='Qwen 3.5'?p.label:p.mode?p.name.replace('Muse Glimmer 1.5 30B','Muse')+' '+p.mode+(p.historical?' (legacy)':''):p.label;
}

/** Only show a technical disambiguator for reviewed configurations sharing a display name. */
export function configurationOptionLabel(model:OptionModel,peers:OptionModel[]):string {
  const p=configurationPresentation(model);
  if(QWEN38_KEYS.has(model.model_key)||LOYAL_KEYS.has(model.model_key)||model.source_model_signature){
    const peersWithSameLabel=peers.filter(other=>other.model_signature!==model.model_signature&&configurationPresentation(other).label===p.label);
    if(!peersWithSameLabel.length)return p.label;
    const context=[model.quantization,model.runtime_key].filter(Boolean).join(' · ');
    const duplicate=peersWithSameLabel.some(other=>other.quantization===model.quantization&&other.runtime_key===model.runtime_key);
    return p.label+(context?' · '+context:'')+(duplicate?' · '+model.model_signature.slice(-8):'');
  }
  return p.label+' · '+model.runtime_key+' · '+model.model_signature.slice(-8);
}

type BudgetPoint = Pick<SensitivityPoint,'run_id'|'model_key'|'sweep_id'|'inference_config'|'label'|'is_baseline'>;

function sensitivityBudget(point:BudgetPoint):number|null {
  return point.sweep_id==='reasoning-budget'?qwen38Budget(point.model_key,point.inference_config?.reasoning_budget):null;
}
export function sensitivityConfigurationLabel(point:BudgetPoint):string {
  const gemmaBudget=point.inference_config?.reasoning_budget;
  if(point.model_key===GEMMA_QAT&&point.sweep_id==='reasoning-budget'&&typeof gemmaBudget==='number'&&Number.isSafeInteger(gemmaBudget)&&gemmaBudget>0)
    return gemmaBudgetLabel(gemmaBudget)+(point.is_baseline?' · Baseline':'');
  const budget=sensitivityBudget(point);
  return budget===null?point.label:budgetLabel(budget)+(point.is_baseline?' · Baseline':'');
}
export function sensitivityDimensionLabel(value:string):string {
  return value==='inference.reasoning_budget'?'Thinking budget (tokens)':value==='reasoning-budget'?'Thinking budget':value;
}
export function sensitivityCampaignLabel(value:string):string {
  const [group,...context]=value.split(' · ');
  const known:Record<string,string>={
    'gemma4-qat-budget-advanced-v1':'Gemma 4 MoE QAT · Model card budget sweep (v1)',
    'qwen38-model-card-budget-advanced-v1':'Qwen 3.8 · Model card budget sweep (v1)',
    'qwen38-reasoning-budget-v1':'Qwen 3.8 · Initial budget sweep (v1)',
    'qwen38-reasoning-budget-v2':'Qwen 3.8 · Budget sweep (v2)',
    'qwen38-model-card-recheck-v1':'Qwen 3.8 · Model card recheck (v1)',
    'qwen38-recheck-64-v1':'Qwen 3.8 · Budget 64 recheck (v1)',
    'qwen38-http-debug-v1':'Qwen 3.8 · HTTP diagnostic (v1)',
  };
  return known[group]?[known[group],...context].join(' · '):value;
}

/** Index recorded budget evidence by immutable run ID, never by experiment name. */
export function qwenBudgetRunIndex(points:readonly BudgetPoint[],configs:readonly ConfigurationLabelInput[]=[]):Map<string,number> {
  const candidates=new Map<string,Set<number>>();
  const add=(id:string|undefined,budget:number|null)=>{
    if(!id||budget===null)return;
    const values=candidates.get(id)??new Set<number>();values.add(budget);candidates.set(id,values);
  };
  for(const point of points)add(point.run_id,sensitivityBudget(point));
  for(const config of configs)if(config.source_model_signature&&config.sampling_policy==='model-card')add(config.source_run_id,qwen38Budget(config.model_key,config.reasoning_budget));
  const index=new Map<string,number>();
  for(const [id,values] of candidates)if(values.size===1)index.set(id,[...values][0]);
  return index;
}
export function recordedBudgetLabel(index:ReadonlyMap<string,number>,runId:string,modelKey:string):string|null {
  const budget=qwen38Budget(modelKey,index.get(runId));
  return budget===null?null:budgetLabel(budget);
}

export function evidenceHref(model: ConfigurationEvidence & {model_signature:string}):string {
  return model.source_run_id?'/runs/'+encodeURIComponent(model.source_run_id):
    '/models/'+encodeURIComponent(model.source_model_signature??model.model_signature);
}

/** Display-only aliases for reviewed registry keys; keep persistent keys intact. */
export function modelDisplayLabel(key: string): string {
  return key.startsWith('muse-glimmer-1.5-30b-q4k-lmstudio') || QWEN38_KEYS.has(key) || LOYAL_KEYS.has(key) ? modelPresentation(key).label : key;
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
  const modes=['Off','On','Low','Medium','Medium 128','High','XHigh'];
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
