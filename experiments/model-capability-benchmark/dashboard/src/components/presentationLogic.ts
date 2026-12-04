import type { DecisionModelSummary } from '../types';
import { observedDominates } from './frontierSelection.ts';
import { cockpitMetricValue, type CockpitDataset } from './compareCockpitLogic.ts';
export type PlotMetric = 'speed' | 'memory';

export function plotPoints(field: DecisionModelSummary[], metric: PlotMetric) {
  return field.flatMap(model => {
    const value = cockpitMetricValue(model, metric);
    const quality = cockpitMetricValue(model, 'quality');
    return value == null || quality == null ? [] : [{ model, value, quality, x: metric === 'speed' ? Math.log10(value) : value / 1024 ** 3 }];
  });
}
export function togglePinned(keys: string[], key: string, multi: boolean): string[] {
  if (!multi) return keys.length === 1 && keys[0] === key ? [] : [key];
  if (keys.includes(key)) return keys.filter(item => item !== key);
  return [...keys, key].slice(-3);
}
export function activeKeys(hovered: string | null, pinned: string[], valid: string[]): string[] {
  return [...new Set([...pinned, ...(hovered ? [hovered] : [])])].filter(key => valid.includes(key)).slice(-3);
}


// Explicit aliases for the reviewed models, preserving the original model key
// in the UI title/accessible description. Other models retain their identity.
export function presentationName(model: DecisionModelSummary): string {
  const aliases: Record<string,string> = {
    'qwen3.8-27b-ud-q4km-thinking':'Qwen 27B Thinking',
    'inkling-2-mini-ud-q4km':'Inkling 2 Mini',
  };
  return aliases[model.model_key] ?? model.model_key;
}
export function observedDifferences(model: DecisionModelSummary, reference: DecisionModelSummary) {
  const q = cockpitMetricValue(model,'quality'), rq = cockpitMetricValue(reference,'quality');
  const speed = cockpitMetricValue(model,'speed'), rs = cockpitMetricValue(reference,'speed');
  const memory = cockpitMetricValue(model,'memory'), rm = cockpitMetricValue(reference,'memory');
  return {
    qualityPoints: q == null || rq == null ? null : q-rq,
    latencyPercent: speed == null || rs == null ? null : (speed/rs-1)*100,
    latencyMs: speed == null || rs == null ? null : speed-rs,
    memoryGiB: memory == null || rm == null ? null : (memory-rm)/1024**3,
  };
}


// Fixed reference direction across hover states: B relative to A, never the
// inverse merely because A is the currently focused point.
export function presentationPair(selected: DecisionModelSummary[], shown: DecisionModelSummary[]) {
  if(selected.length!==2||!shown.every(m=>selected.some(s=>s.model_signature===m.model_signature)))return null;
  return {reference:selected[0],compared:selected[1]};
}
export function chartLabel(model: Pick<DecisionModelSummary,'model_key'>): string {
  const aliases:Record<string,string>={'qwen3.8-27b-ud-q4km-thinking':'Qwen Thinking','inkling-2-mini-ud-q4km':'Inkling Mini'};
  return aliases[model.model_key]??(model.model_key.length>18?model.model_key.slice(0,17)+'…':model.model_key);
}
export function presentationPage(value:string|null,count:number,size=4):number {
  const n=Number(value??0);
  return Number.isInteger(n)&&n>=0?Math.min(n,Math.max(0,Math.ceil(count/size)-1)):0;
}


export type ScatterPoint = ReturnType<typeof plotPoints>[number];
export type ContextEvidence = {
  points: ScatterPoint[];
  efficient: ScatterPoint[];
  excluded: number;
  eligible: boolean;
  reason: string;
};
/** Context and frontier use the SAME CURRENT decision snapshot and points.
 * Restrict to local configurations with the selected quality/result policy.
 * Equal policy is not proof of matched cases or controlled hardware.
 */
export function scatterContext(field:DecisionModelSummary[],selected:DecisionModelSummary[],metric:PlotMetric):ContextEvidence {
  const policy=selected[0]?.quality_policy_id;
  const resultPolicy=selected[0]?.result_policy??'standard';
  const samePolicy=(m:DecisionModelSummary)=>m.deployment==='local'&&Boolean(policy)&&m.quality_policy_id===policy&&(m.result_policy??'standard')===resultPolicy;
  const measured=plotPoints(field,metric);
  const local=measured.filter(p=>samePolicy(p.model));
  const eligible=selected.length>=2&&selected.every(m=>samePolicy(m)&&local.some(p=>p.model.model_signature===m.model_signature));
  // Do not silently drop a selected model when a coherent cohort is impossible.
  const points=eligible?local:measured;
  const efficient=eligible?points.filter(p=>!points.some(other=>observedDominates(other.value,other.quality,p.value,p.quality))).sort((a,b)=>a.value-b.value||a.quality-b.quality||a.model.model_signature.localeCompare(b.model.model_signature)):[];
  return {points,efficient,eligible,excluded:measured.length-points.length,reason:eligible?'Current local configurations · same reported quality/result policy':'Frontier unavailable: selected models require measured local results and the same reported quality/result policy.'};
}
export function contextStatus(context:ContextEvidence,signature:string):'efficient'|'dominated'|'unavailable' {
  if(!context.eligible||!context.points.some(p=>p.model.model_signature===signature))return 'unavailable';
  return context.efficient.some(p=>p.model.model_signature===signature)?'efficient':'dominated';
}
export function contextDominator(context:ContextEvidence,signature:string):ScatterPoint|undefined {
  const target=context.points.find(p=>p.model.model_signature===signature);
  if(!target||!context.eligible)return undefined;
  // Choose only an actual non-dominated configuration that dominates the target.
  // Stable order is by observed resource, not a recommendation score.
  return context.efficient.find(p=>observedDominates(p.value,p.quality,target.value,target.quality));
}


/** Descriptive neighbors on the measured frontier, not inferred deployment recommendations.
 * Equal-resource ties are not faster or slower alternatives.
 */
export function contextNeighbor(context:ContextEvidence,signature:string,direction:'lower'|'higher'):ScatterPoint|undefined {
  const target=context.points.find(p=>p.model.model_signature===signature);
  if(!target||contextStatus(context,signature)!=='efficient')return undefined;
  const candidates=context.efficient.filter(p=>direction==='lower'?p.value<target.value:p.value>target.value);
  const ordered=[...candidates].sort((a,b)=>(direction==='lower'?b.value-a.value:a.value-b.value)||b.quality-a.quality||a.model.model_signature.localeCompare(b.model.model_signature));
  return ordered[0];
}

/** Editorial heuristic: prioritize same-metric, equal-positive-count contrasts,
 * then weaker evidence. This does not establish matched case identities.
 * For a pair, lead with the largest contrast in each direction if available.
 */
export function editorialTasks(rows: CockpitDataset[]):CockpitDataset[] {
  const tier=(r:CockpitDataset)=>r.signatureAligned&&r.sameMetric&&r.equalSampleCounts?0:r.signatureAligned&&r.sameMetric?1:r.shared?2:3;
  const spread=(r:CockpitDataset)=>r.shared?Math.max(...r.values.map(Number))-Math.min(...r.values.map(Number)):0;
  const sorted=[...rows].sort((a,b)=>tier(a)-tier(b)||spread(b)-spread(a)||Math.min(...b.samples)-Math.min(...a.samples)||a.key.localeCompare(b.key));
  const lead=sorted[0];
  if(!lead||lead.values.length!==2||tier(lead)!==0)return sorted;
  const delta=(r:CockpitDataset)=>Number(r.values[1])-Number(r.values[0]);
  const opposite=sorted.find(r=>r!==lead&&tier(r)===0&&Math.sign(delta(r))*Math.sign(delta(lead))<0);
  return opposite?[lead,opposite,...sorted.filter(r=>r!==lead&&r!==opposite)]:sorted;
}


/** Fixed axis region derived from the selected points (and their actual
 * lower-resource neighbor), not from hover. The full cohort remains the
 * source of Pareto membership even when the display is zoomed. */
export function scatterDomain(points:ScatterPoint[],metric:PlotMetric,focus:ScatterPoint[]=[]){
  const xs=points.map(p=>p.x);
  const lo=metric==='memory'?0:Math.min(...xs);
  const hi=Math.max(...xs);
  const span=Math.max(.15,hi-lo);
  const full={minX:metric==='memory'?0:lo-span*.1,maxX:hi+span*.15,minY:0,maxY:100};
  if(!points.length)return {minX:0,maxX:1,minY:0,maxY:100};
  if(!focus.length)return full;
  const fx=focus.map(p=>p.x),fy=focus.map(p=>p.quality);
  const xMin=Math.min(...fx),xMax=Math.max(...fx),yMin=Math.min(...fy),yMax=Math.max(...fy);
  const xp=Math.max(metric==='speed' ? .18 : 1,(xMax-xMin)*.25);
  const yp=Math.max(5,(yMax-yMin)*.25);
  return {minX:Math.max(full.minX,xMin-xp),maxX:Math.min(full.maxX,xMax+xp),minY:Math.max(0,yMin-yp),maxY:Math.min(100,yMax+yp)};
}
