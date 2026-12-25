import { useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ArrowDownToLine, ArrowLeftRight, ArrowUpRight, ArrowUpDown, CheckCircle2, ChevronDown, ChevronRight, Filter, Gauge, Info, MemoryStick, Search, Trophy, Zap } from 'lucide-react';
import { useInsightScope } from '../InsightScope';
import { filterScope, type InsightFilters } from '../insightFilters';
import { InsightFilterBar } from '../components/InsightFilters';
import { ArchiveComparison, EvidenceArchive } from '../components/EvidenceArchive';
import { capabilityScope } from '../evidenceArchive';
import { rawOverview } from '../data';
import { AppLink } from '../components/Shell';
import { familyPresentation, configurationPresentation, configurationShortLabel, evidenceHref, placeFrontierLabels } from '../modelPresentation';
import { paired, reasoningAudit } from '../comparisonScopes';
import type { ComparisonScope, DecisionModelSummary, DiagnosticCase } from '../types';
import { AXES, CATEGORIES, SLA_SECONDS, capSummary, diagnosticCells, diagnosticSummary, finite, format, frontier, hardware, health, measures, modelPair, percent, type Axis, type Point } from '../insights';
import { compareWithLeader, inTopGroup, overallPaired, scoreInterval, signed, type LeaderComparison, type ScoreInterval } from '../insightStats';
import { capabilityLabel } from '../utils';
import { budgetLines, familyClouds, type FamilyPoint } from '../landscapeFamilies';
import { ModelName } from '../components/ModelInfo';
import './deepdive.css';
import './insights.css';

const label=(m:DecisionModelSummary)=>configurationPresentation(m).label;
const shortLabel=configurationShortLabel;
const color=(m:DecisionModelSummary)=>familyPresentation(m.family,m.model_key).color;
const capLabel=(c:string)=>c.startsWith('advanced-')?({'advanced-qa-abstention':'Grounded QA & Abstention','advanced-structured-output':'Structured Output','advanced-mathematical-reasoning':'Math & Logic','advanced-intent-classification':'Fine-grained Intent','advanced-oos-calibration':'Near-domain OOS'}[c]??capabilityLabel(c)):capabilityLabel(c);
const valueWith=(n:unknown,unit:string,digits=1)=>finite(n)?format(n,digits)+' '+unit:'—';
const download=(filename:string,content:string,type:string)=>{const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
const csv=(rows:Array<Array<unknown>>)=>rows.map(row=>row.map(v=>'"'+String(v??'').replace(/"/g,'""')+'"').join(',')).join('\n');
const A_COLOR='#3776a0',B_COLOR='#2f8a72';
const CATEGORY=Object.fromEntries(CATEGORIES.map(([key,name,c])=>[key,{name,color:c}])) as Record<string,{name:string;color:string}>;
// Derived configurations share model_key (e.g. Qwen budgets): link them by their unique signature.
const linkId=(m:DecisionModelSummary)=>m.source_model_signature?m.model_signature:m.model_key;
const compareHref=(a:DecisionModelSummary,b:DecisionModelSummary)=>`/compare?modelA=${encodeURIComponent(linkId(a))}&modelB=${encodeURIComponent(linkId(b))}`;
const ratio=(slow:number,fast:number)=>fast>0?slow/fast:null;
const errorsHref=(m:DecisionModelSummary,cap?:string,key?:string)=>`/errors?model=${encodeURIComponent(m.model_signature)}${cap&&cap!=='all'?'&cap='+encodeURIComponent(cap):''}${key?'&case='+encodeURIComponent(key):''}`;
const plural=(n:number,word:string)=>`${n} ${word}${n===1?'':'s'}`;

function Head({title,description,actions}:{title:string;description:string;actions?:ReactNode}){
  return <header className="ins-head"><div><h1>{title}</h1><p>{description}</p></div>{actions&&<div className="ins-actions">{actions}</div>}</header>;
}
function Panel({title,description,actions,children,id}:{title:string;description?:string;actions?:ReactNode;children:ReactNode;id?:string}){
  return <section className="ins-panel" id={id}><div className="ins-panel-head"><div><h2>{title}</h2>{description&&<p>{description}</p>}</div>{actions}</div>{children}</section>;
}
function Empty({children}:{children:ReactNode}){return <div className="ins-empty"><Info size={20}/><div>{children}</div></div>;}
function Note({children,tone}:{children:ReactNode;tone?:'warn'}){return <div className={'ins-note'+(tone?' '+tone:'')}>{tone?<AlertTriangle size={15}/>:<Info size={15}/>}<span>{children}</span></div>;}
function Select({name,value,onChange,options}:{name:string;value:string;onChange:(v:string)=>void;options:Array<{value:string;label:string}>}){
  return <label className="ins-select"><span>{name}</span><select value={value} onChange={e=>onChange(e.target.value)}>{options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</select></label>;
}
function CapSelect({scope,cap,setCap,all=true}:{scope:ComparisonScope;cap:string;setCap:(v:string)=>void;all?:boolean}){
  return <Select name="Capability" value={cap} onChange={setCap} options={[...(all?[{value:'all',label:'Overall'}]:[]),...Object.keys(scope.expected_cases).map(value=>({value,label:capLabel(value)}))]}/>;
}
function ModelSelect({name,models,value,onChange,dot}:{name:string;models:DecisionModelSummary[];value:string;onChange:(v:string)=>void;dot:string}){
  return <label className="ins-select ins-model-select"><span><i style={{background:dot}}/>{name}</span><select value={value} onChange={e=>onChange(e.target.value)}>{models.map((m,i)=><option key={m.model_signature} value={m.model_signature}>{i+1}. {label(m)}</option>)}</select></label>;
}
function useModels(scope:ComparisonScope){
  return useMemo(()=>[...scope.decision.model_summaries].sort((a,b)=>(b.overall_quality_score??-1)-(a.overall_quality_score??-1)),[scope]);
}
function useLeader(scope:ComparisonScope,models:DecisionModelSummary[]){
  return useMemo(()=>compareWithLeader(scope,models),[scope,models]);
}
function EvidenceStatus({scope}:{scope:ComparisonScope}){
  return scope.legacy_snapshot?<Note>Aggregate snapshot · case-level diagnostics unlock after reprojecting the original runs. Historical scores are unchanged.</Note>:
    scope.decision.model_summaries.some(m=>m.source_model_signature)?<Note>Matched Advanced tasks and cases. Reviewed model-card configurations retain their own sampling and requested budgets; comparisons with legacy sampling are observational.</Note>:null;
}
function TieBadge({cmp,m}:{cmp:LeaderComparison|null;m:DecisionModelSummary}){
  if(!cmp)return null;
  if(cmp.leader===m.model_signature)return <span className="ins-tag lead">#1</span>;
  const p=cmp.vsLeader.get(m.model_signature);
  if(!p)return null;
  return p.significant?<span className="ins-tag" title={`95% CI ${signed(p.low)} to ${signed(p.high)} pp`}>{signed(p.delta)} pp</span>
    :<span className="ins-tag tie" title={`Not significantly different from #1 · 95% CI ${signed(p.low)} to ${signed(p.high)} pp`}>Tied with #1</span>;
}

type Intervals=Map<string,ScoreInterval|null>;
function useIntervals(scope:ComparisonScope,models:DecisionModelSummary[],cap='all'):Intervals{
  return useMemo(()=>new Map(models.map(m=>[m.model_signature,scoreInterval(scope,m.model_signature,cap)])),[scope,models,cap]);
}
const ciText=(ci:ScoreInterval|null|undefined)=>ci?`95% CI ${format(ci.low,1)}–${format(ci.high,1)} (±${format(ci.half,1)} pts, n=${ci.n})`:'';
function CiNote({ci}:{ci:ScoreInterval|null|undefined}){
  return ci?<small className="ins-ci" title={ciText(ci)+' · reflects which cases were sampled, not run-to-run variance'}>±{format(ci.half,1)}</small>:null;
}

/* ───────────────────────────── Key insights ───────────────────────────── */

interface Insight{id:string;icon:ReactNode;kicker:string;title:string;value:string;detail:string;model?:DecisionModelSummary;axis?:Axis}
function keyInsights(scope:ComparisonScope,models:DecisionModelSummary[],cmp:LeaderComparison|null):{cards:Insight[];watch:DecisionModelSummary[]}{
  const leader=models.find(m=>m.model_signature===cmp?.leader)??models[0];
  if(!leader)return {cards:[],watch:[]};
  if(models.length<2){const v=measures(scope,leader,'all');return {cards:[{id:'only',icon:<Info size={17}/>,kicker:'Single configuration',title:label(leader),value:format(v.quality,1),detail:'Only one configuration has complete aligned evidence in this suite, so there is nothing to rank yet. Benchmark more configurations to unlock comparisons.',model:leader,axis:'p50'}],watch:[]};}
  const lv=measures(scope,leader,'all');
  const top=models.filter(m=>inTopGroup(cmp,m.model_signature));
  const tied=top.filter(m=>m!==leader);
  const cards:Insight[]=[{id:'leader',icon:<Trophy size={17}/>,kicker:'Highest quality',title:label(leader),value:format(lv.quality,1),
    detail:tied.length?`${tied.length} other configuration${tied.length>1?'s are':' is'} statistically tied (95% paired CI includes 0): ${tied.map(shortLabel).join(', ')}.`:'Significantly ahead of every other configuration in this selection.',model:leader,axis:'p50'}];
  const withP50=top.filter(m=>finite(measures(scope,m,'all').p50));
  const fastest=[...withP50].sort((a,b)=>measures(scope,a,'all').p50!-measures(scope,b,'all').p50!)[0];
  if(fastest){
    const fv=measures(scope,fastest,'all');const r=finite(lv.p50)?ratio(lv.p50,fv.p50!):null;const p=cmp?.vsLeader.get(fastest.model_signature);
    cards.push({id:'fast',icon:<Zap size={17}/>,kicker:'Fastest at top quality',title:label(fastest),value:valueWith(fv.p50,'s'),
      detail:fastest===leader?'The leader is also the fastest configuration in the top-quality group.':`P50 ${r&&r>1.05?format(r,1)+'× faster than':'similar to'} the leader, ${p?signed(p.delta)+' pp quality (not significant)':'comparable quality'}.`,model:fastest,axis:'p50'});
  }
  const withMem=top.filter(m=>finite(measures(scope,m,'all').memory));
  const lightest=[...withMem].sort((a,b)=>measures(scope,a,'all').memory!-measures(scope,b,'all').memory!)[0];
  if(lightest){
    const v=measures(scope,lightest,'all');const diff=finite(lv.memory)?lv.memory-v.memory!:null;
    cards.push({id:'light',icon:<MemoryStick size={17}/>,kicker:'Lightest at top quality',title:label(lightest),value:valueWith(v.memory,'GiB'),
      detail:lightest===leader?'The leader also has the lowest peak memory in the top-quality group.':`Peak process memory ${diff&&diff>0.05?format(diff,1)+' GiB below':'close to'} the leader.`,model:lightest,axis:'memory'});
  }
  const goodput=models.map(m=>({m,d:diagnosticSummary(scope,m.model_signature,'all')})).filter(r=>finite(r.d?.correct_per_hour));
  const best=[...goodput].sort((a,b)=>b.d!.correct_per_hour!-a.d!.correct_per_hour!)[0];
  if(best){
    const q=measures(scope,best.m,'all').quality;const gap=finite(q)&&finite(lv.quality)?q-lv.quality:null;
    cards.push({id:'goodput',icon:<Gauge size={17}/>,kicker:'Most correct answers per hour',title:label(best.m),value:format(best.d!.correct_per_hour,0)+' /h',
      detail:best.m===leader?'The leader also delivers the most correct answers per hour of inference.':`Quality ${format(q,1)}${gap!=null&&gap<-0.5?` (${signed(gap,1)} pp vs #1)`:''} — the pick when volume matters more than accuracy.`,model:best.m,axis:'p50'});
  }
  const watch=models.filter(m=>{const v=measures(scope,m,'all');return finite(v.invalid)&&v.n>0&&v.invalid/v.n>0.02;});
  return {cards,watch};
}
function InsightCards({cards,watch,scope,onPick,active}:{cards:Insight[];watch:DecisionModelSummary[];scope:ComparisonScope;onPick:(i:Insight)=>void;active:string|null}){
  if(!cards.length)return null;
  return <section className="ins-insights" aria-label="Key insights">
    <h3 className="ins-insights-title">Key findings</h3>
    <div className="ins-insight-grid">{cards.map(c=><button key={c.id} className={'ins-insight'+(active&&c.model?.model_signature===active?' active':'')} onClick={()=>onPick(c)}>
      <span className="ins-insight-kicker">{c.icon}{c.kicker}</span>
      <strong className="ins-insight-value">{c.value}</strong>
      <span className="ins-insight-title">{c.title}</span>
      <span className="ins-insight-detail">{c.detail}</span>
      <span className="ins-insight-cta">Show on chart <ChevronRight size={13}/></span>
    </button>)}</div>
    {watch.length>0&&<Note tone="warn">Reliability watch: {watch.map(m=>{const v=measures(scope,m,'all');return `${shortLabel(m)} (${v.invalid}/${v.n} failed or invalid)`;}).join(' · ')}. Scores count these as incorrect; check timeouts and truncation in Reliability.</Note>}
  </section>;
}

/* ───────────────────────────── Pareto plot ───────────────────────────── */

function ParetoPlot({points,axis,selected,onSelect,log,svgRef,top,cmp,cis,clouds}:{points:Point[];axis:Axis;selected:string|null;onSelect:(s:string)=>void;log:boolean;svgRef:React.RefObject<SVGSVGElement|null>;top:Set<string>;cmp:LeaderComparison|null;cis:Intervals|null;clouds:boolean}){
  const [hover,setHover]=useState<string|null>(null);
  if(!points.length)return <Empty>No models with measured quality and {AXES[axis].label.toLowerCase()} match the filters.</Empty>;
  const w=900,h=388,left=58,right=865,top0=27,bottom=338;
  const minPositive=Math.min(...points.filter(p=>p.x>0).map(p=>p.x));
  const transform=(x:number)=>log?Math.log10(Math.max(x,minPositive/10)):x;
  const xs=points.map(p=>transform(p.x));
  const minX=log?Math.floor(Math.min(...xs)):0,maxX0=log?Math.ceil(Math.max(...xs)):Math.max(...xs)*1.07,maxX=maxX0>minX?maxX0:minX+1;
  const low=Math.max(0,Math.floor(Math.min(...points.map(p=>Math.min(p.quality,cis?.get(p.model.model_signature)?.low??p.quality)))/10)*10-5),high=100;
  const px=(v:number)=>left+(transform(v)-minX)/(maxX-minX)*(right-left);
  const py=(v:number)=>bottom-(v-low)/(high-low)*(bottom-top0);
  const front=points.filter(p=>p.isFrontier).sort((a,b)=>a.x-b.x||a.quality-b.quality);
  const coords=points.map(p=>({id:p.model.model_signature,x:px(p.x),y:py(p.quality),label:shortLabel(p.model),priority:p.model.model_signature===selected?10000:p.isFrontier?100:top.has(p.model.model_signature)?50:0}));
  const labels=placeFrontierLabels(coords.filter(p=>p.priority>0),{left,right,top:top0,bottom},[],coords);
  const ticks=log?Array.from({length:maxX-minX+1},(_,i)=>minX+i).flatMap(e=>[1,2,5].map(k=>Math.log10(k)+e)).filter(v=>v>=minX&&v<=maxX):Array.from({length:6},(_,i)=>minX+(maxX-minX)*i/5);
  const hovered=points.find(p=>p.model.model_signature===hover);
  const familyPoints:FamilyPoint[]=clouds?points.map(p=>({id:p.model.model_signature,x:px(p.x),y:py(p.quality),family:familyPresentation(p.model.family,p.model.model_key).id,seriesKey:p.model.model_key,budget:p.model.reasoning_budget??null})):[];
  const familyColor=new Map(points.map(p=>[familyPresentation(p.model.family,p.model.model_key).id,color(p.model)]));
  const envelopes=familyClouds(familyPoints,(right-left)*.26),series=budgetLines(familyPoints);
  const focusFamily=(()=>{const m=points.find(p=>p.model.model_signature===hover)?.model;return m?familyPresentation(m.family,m.model_key).id:null;})();
  // Nearest-point picking: robust when configurations nearly coincide on the chart.
  const nearest=(e:React.MouseEvent<SVGSVGElement>)=>{const r=e.currentTarget.getBoundingClientRect();const x=(e.clientX-r.left)/r.width*w,y=(e.clientY-r.top)/r.height*h;
    let best:string|null=null,dist=22;for(const p of points){const d=Math.hypot(px(p.x)-x,py(p.quality)-y);if(d<dist){dist=d;best=p.model.model_signature;}}return best;};
  const vs=hovered?cmp?.vsLeader.get(hovered.model.model_signature):null;
  return <div className="ins-plot-wrap">
    <svg ref={svgRef} className={'ins-plot'+(hover?' pointing':'')} viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Observed quality versus selected resource, non-dominated frontier"
      onMouseMove={e=>setHover(nearest(e))} onMouseLeave={()=>setHover(null)} onClick={e=>{const id=nearest(e);if(id)onSelect(id);}}>
      <rect width={w} height={h} fill="#ffffff"/>
      {Array.from({length:6},(_,i)=>low+(high-low)*i/5).map(v=><g key={v}><line x1={left} x2={right} y1={py(v)} y2={py(v)} stroke="#e9edf0" strokeDasharray="4 4"/><text x={left-11} y={py(v)+4} textAnchor="end" fill="#637687" fontSize="11">{format(v,0)}</text></g>)}
      {ticks.map(v=>{const x=left+(v-minX)/(maxX-minX)*(right-left);return <g key={v}><line x1={x} x2={x} y1={top0} y2={bottom} stroke="#eef0f2"/><text x={x} y={bottom+21} textAnchor="middle" fill="#637687" fontSize="11">{log?(10**v<1?format(10**v,1):format(10**v,0)):format(v,axis==='cost'?2:1)}</text></g>;})}
      <path d={`M${left} ${top0}V${bottom}H${right}`} fill="none" stroke="#afbcc5"/>
      <text transform="translate(15 178) rotate(-90)" textAnchor="middle" fill="#526578" fontSize="12">Quality / 100 ↑</text>
      <text x={(left+right)/2} y={h-7} textAnchor="middle" fill="#526578" fontSize="12">{AXES[axis].label} ({AXES[axis].unit}){log?' · log scale':''} · lower is better ←</text>
      {clouds&&<g className="ins-family-clouds" pointerEvents="none" aria-hidden="true">
        {envelopes.map(c=>{const fill=familyColor.get(c.family)??'#8696a2',o=focusFamily&&focusFamily!==c.family?.45:1,pts=c.hull.map(p=>p.x+','+p.y).join(' ');
          return <g key={c.id} opacity={o}>{c.hull.length===1?<circle cx={c.hull[0].x} cy={c.hull[0].y} r="16" fill={fill} fillOpacity=".10" stroke={fill} strokeOpacity=".22"/>
            :c.hull.length===2?<polyline points={pts} fill="none" stroke={fill} strokeWidth="30" strokeOpacity=".15" strokeLinecap="round"/>
            :<polygon points={pts} fill={fill} fillOpacity=".12" stroke={fill} strokeWidth="28" strokeOpacity=".14" strokeLinejoin="round"/>}</g>;})}
        {series.map(l=><polyline key={l.id} points={l.points.map(p=>p.x+','+p.y).join(' ')} fill="none" stroke={familyColor.get(l.family)??'#8696a2'} strokeWidth="1.3" strokeOpacity=".55"/>)}
      </g>}
      {front.length>1&&<polyline points={front.map(p=>`${px(p.x)},${py(p.quality)}`).join(' ')} fill="none" stroke="#46685c" strokeWidth="2" strokeDasharray="5 5"/>}
      {points.map(p=>{const id=p.model.model_signature,isTop=top.has(id),focus=id===selected||id===hover;return <g key={id} className="ins-point" role="button" tabIndex={0} aria-label={label(p.model)+' '+format(p.quality)+' quality, '+format(p.x)+' '+AXES[axis].unit}
        onFocus={()=>setHover(id)} onBlur={()=>setHover(null)}
        onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onSelect(id);}}}>
        {(()=>{const ci=cis?.get(id);if(!ci)return null;const x=px(p.x),o=p.isFrontier||isTop||focus?.75:.35;return <g className="ins-whisker" stroke={color(p.model)} strokeWidth={focus?2:1.4} opacity={o} pointerEvents="none"><line x1={x} x2={x} y1={py(ci.high)} y2={py(ci.low)}/><line x1={x-4} x2={x+4} y1={py(ci.high)} y2={py(ci.high)}/><line x1={x-4} x2={x+4} y1={py(ci.low)} y2={py(ci.low)}/></g>;})()}
        {isTop&&<circle cx={px(p.x)} cy={py(p.quality)} r={11} fill="none" stroke="#d7a24a" strokeWidth="1.6"/>}
        {focus&&<circle cx={px(p.x)} cy={py(p.quality)} r={14} fill="none" stroke={color(p.model)} strokeWidth="2" opacity=".65"/>}
        <circle cx={px(p.x)} cy={py(p.quality)} r={p.isFrontier?7:5.5} fill={color(p.model)} stroke="#fff" strokeWidth="1.5" opacity={p.isFrontier||isTop||focus?1:.5}/>
      </g>;})}
      {coords.map(p=>{const loc=labels.get(p.id);return loc?<text key={p.id} x={loc.x} y={loc.y} textAnchor={loc.anchor} fill="#354758" fontWeight={p.id===selected?700:500} fontSize="11" pointerEvents="none">{p.label}</text>:null;})}
    </svg>
    {hovered&&<div className={'ins-tooltip'+(py(hovered.quality)<h*0.4?' below':'')+(px(hovered.x)>w*0.78?' left':px(hovered.x)<w*0.22?' right':'')} style={{left:px(hovered.x)/w*100+'%',top:py(hovered.quality)/h*100+'%'}}>
      <strong><i style={{background:color(hovered.model)}}/>{label(hovered.model)}</strong>
      <span>Quality <b>{format(hovered.quality,2)}</b> · {AXES[axis].label} <b>{valueWith(hovered.x,AXES[axis].unit,axis==='cost'?2:1)}</b></span>
      {cis?.get(hovered.model.model_signature)&&<span>{ciText(cis.get(hovered.model.model_signature))}</span>}
      <span>{cmp?.leader===hovered.model.model_signature?'Highest quality':vs?`${signed(vs.delta)} pp vs #1 · ${vs.significant?'significant':'statistically tied'}`:'No paired evidence vs #1'}</span>
      <span>{hovered.isFrontier?'Non-dominated on this axis':'Dominated on this axis'} · click to select</span>
    </div>}
  </div>;
}

/* ───────────────────────────── Landscape ───────────────────────────── */

type SortKey='quality'|'p50'|'p95'|'weights'|'memory'|'goodput'|'invalid';
function Landscape({scope,archiveScope,filters,caseSlice}:{scope:ComparisonScope;archiveScope:ComparisonScope;filters:InsightFilters;caseSlice:boolean}){
  const cap='all';
  const [axis,setAxis]=useState<Axis>('p50'),[device,setDevice]=useState('all'),[deployment,setDeployment]=useState('all');
  const models=useModels(scope);
  const cmp=useLeader(scope,models);
  const [minQuality,setMinQuality]=useState(''),[maxMemory,setMaxMemory]=useState(''),[maxLatency,setMaxLatency]=useState(''),[log,setLog]=useState(true),[selected,setSelected]=useState<string|null>(null),[search,setSearch]=useState('');
  const [frontOnly,setFrontOnly]=useState(false),[showCi,setShowCi]=useState(true),[showClouds,setShowClouds]=useState(true),[view,setView]=useState<'tradeoffs'|'capabilities'>('tradeoffs');
  const cis=useIntervals(scope,models);
  const [sort,setSort]=useState<{key:SortKey;dir:1|-1}>({key:'quality',dir:-1});
  const svgRef=useRef<SVGSVGElement>(null),plotRef=useRef<HTMLDivElement>(null);
  const top=useMemo(()=>new Set(models.filter(m=>inTopGroup(cmp,m.model_signature)).map(m=>m.model_signature)),[models,cmp]);
  const insights=useMemo(()=>keyInsights(scope,models,cmp),[scope,models,cmp]);
  const constraints=[minQuality,maxLatency,maxMemory].filter(Boolean).length;
  const filtered=models.filter(m=> (device==='all'||!models.some(x=>hardware(x)===device)||hardware(m)===device)&&(deployment==='all'||m.deployment===deployment)&&(!search||label(m).toLowerCase().includes(search.toLowerCase()))).filter(m=>{
    const v=measures(scope,m,cap);
    return (minQuality===''||finite(v.quality)&&v.quality>=Number(minQuality))&&(maxMemory===''||finite(v.memory)&&v.memory<=Number(maxMemory))&&(maxLatency===''||finite(v.p95)&&v.p95<=Number(maxLatency));
  });
  const points=frontier(filtered.flatMap(m=>{const v=measures(scope,m,cap);return finite(v.quality)&&finite(v[axis])&&(!log||v[axis]!>0)?[{model:m,quality:v.quality,x:v[axis]!}]:[];}));
  const displayed=frontOnly?points.filter(p=>p.isFrontier):points;
  const active=displayed.find(p=>p.model.model_signature===selected)??[...displayed].sort((a,b)=>b.quality-a.quality||a.x-b.x)[0];
  const better=active?points.filter(p=>p.model.model_signature!==active.model.model_signature&&p.x<=active.x&&p.quality>=active.quality&&(p.x<active.x||p.quality>active.quality)).sort((a,b)=>a.x-b.x)[0]:undefined;
  const leader=models.find(m=>m.model_signature===cmp?.leader);
  const goodput=(m:DecisionModelSummary)=>diagnosticSummary(scope,m.model_signature,'all')?.correct_per_hour??null;
  const sortValue=(m:DecisionModelSummary):number|null=>{const v=measures(scope,m,cap);return sort.key==='goodput'?goodput(m):sort.key==='invalid'?(finite(v.invalid)&&v.n?v.invalid/v.n:null):v[sort.key];};
  const rows=[...filtered].filter(m=>!frontOnly||displayed.some(p=>p.model.model_signature===m.model_signature)).sort((a,b)=>{const x=sortValue(a),y=sortValue(b);if(x==null&&y==null)return 0;if(x==null)return 1;if(y==null)return -1;return (x-y)*sort.dir;});
  const caps=Object.keys(scope.expected_cases);
  const colRange=caps.map(c=>{const vals=filtered.map(m=>capSummary(scope,m.model_signature,c)?.normalized_quality_score).filter(finite);return {min:Math.min(...vals),max:Math.max(...vals)};});
  const exportRows=()=>download(`mcb-${scope.scope}-${axis}.csv`,csv([['suite','capabilities','difficulty','datasets','case types','quality policy','cases','model','analysis identity','source model signature','configuration id','sampling policy','requested reasoning budget','quality','quality ci95 low','quality ci95 high','axis',AXES[axis].unit,'pareto','tied with #1','recorded hardware','runtime'],...displayed.map(p=>[scope.scope,caps.join(';'),filters.difficulties.join(';'),filters.datasets.join(';'),filters.caseTypes.join(';'),caseSlice?'diagnostic case accuracy':p.model.quality_policy_id,p.model.observed_case_count,label(p.model),p.model.model_signature,p.model.source_model_signature??p.model.model_signature,p.model.configuration_id,p.model.sampling_policy??'legacy / recorded',p.model.reasoning_budget,p.quality,caseSlice?'':cis.get(p.model.model_signature)?.low??'',caseSlice?'':cis.get(p.model.model_signature)?.high??'',axis,p.x,p.isFrontier,top.has(p.model.model_signature),hardware(p.model),p.model.runtime_key])]),'text/csv');
  const pick=(sig:string,nextAxis?:Axis)=>{setSelected(sig);if(nextAxis)setAxis(nextAxis);setFrontOnly(false);plotRef.current?.scrollIntoView({behavior:'smooth',block:'center'});};
  const th=(key:SortKey,text:string)=><th aria-sort={sort.key===key?(sort.dir<0?'descending':'ascending'):'none'}><button className="ins-sort" onClick={()=>setSort(s=>s.key===key?{key,dir:s.dir===1?-1:1}:{key,dir:key==='quality'||key==='goodput'?-1:1})}>{text}<ArrowUpDown size={11}/></button></th>;
  const metric=(key:SortKey,m:DecisionModelSummary)=>{const v=measures(scope,m,cap);return key==='goodput'?goodput(m):key==='invalid'?(finite(v.invalid)&&v.n?v.invalid/v.n:null):v[key];};
  const bests=Object.fromEntries((['quality','p50','p95','weights','memory','goodput','invalid'] as SortKey[]).map(k=>{const vals=filtered.map(m=>metric(k,m)).filter(finite);return [k,vals.length?(k==='quality'||k==='goodput'?Math.max(...vals):Math.min(...vals)):null];}));
  const cell=(key:SortKey,m:DecisionModelSummary,content:ReactNode)=>{const v=metric(key,m);return <td className={finite(v)&&v===bests[key]&&filtered.length>1?'ins-best':''}>{content}</td>;};
  return <>
    <Head title="Model Landscape" description={`Which configuration should you run? ${plural(models.length,'configuration')} measured on the same ${Object.values(scope.expected_cases).reduce((a,b)=>a+b,0)} cases. Explore the trade-offs on the chart; key findings follow below it.`} actions={<button className="ins-btn" onClick={exportRows} disabled={!displayed.length}><ArrowDownToLine size={16}/> Export CSV</button>}/>
    <EvidenceStatus scope={scope}/>
    <Panel title="Quality vs. cost of running it" description={`${plural(points.length,'configuration')} · ${points.filter(p=>p.isFrontier).length} on the efficient frontier (dashed) · gold ring = statistically tied with #1${filtered.length-points.length?` · ${filtered.length-points.length} not plottable on this axis`:''}`} actions={<div className="ins-actions"><button className="ins-btn" disabled={!points.length} onClick={()=>{if(svgRef.current)download(`mcb-${scope.scope}-${axis}.svg`,new XMLSerializer().serializeToString(svgRef.current),'image/svg+xml')}}><ArrowDownToLine size={15}/> SVG</button><AppLink href={'/frontier?scope='+scope.scope} className="ins-btn">Full-suite presentation <ArrowUpRight size={14}/></AppLink></div>}>
      <div className="ins-plot-controls">
        <div className="ins-segment" role="group" aria-label="Horizontal axis">{(Object.keys(AXES) as Axis[]).map(a=><button key={a} aria-pressed={axis===a} onClick={()=>setAxis(a)}>{a==='p50'?'Typical latency':a==='p95'?'Tail latency':a==='weights'?'Model size':a==='memory'?'Peak memory':'API cost'}</button>)}</div>
        <label className="ins-check"><input type="checkbox" checked={log} onChange={e=>setLog(e.target.checked)}/> Log scale</label>
        <label className="ins-check"><input type="checkbox" checked={frontOnly} onChange={e=>setFrontOnly(e.target.checked)}/> Frontier only</label>
        <label className="ins-check" title="Vertical bars: 95% interval of each score from the sampled cases"><input type="checkbox" checked={showCi} onChange={e=>setShowCi(e.target.checked)}/> 95% intervals</label>
        <label className="ins-check" title="Shaded envelopes group configurations of the same family; thin lines join requested reasoning budgets in order"><input type="checkbox" checked={showClouds} onChange={e=>setShowClouds(e.target.checked)}/> Family clouds</label>
        <span className="ins-grow"/>
        <Select name="" value={deployment} onChange={setDeployment} options={['all','local','api'].map(value=>({value,label:value==='all'?'Local + API':value==='local'?'Local only':'API only'}))}/>
        {new Set(models.map(hardware)).size>1&&<Select name="" value={device} onChange={setDevice} options={[{value:'all',label:'All hardware'},...Array.from(new Set(models.map(hardware))).sort().map(value=>({value,label:value}))]}/>}
        <details className="ins-constraints"><summary><Filter size={14}/> Constraints{constraints?` (${constraints})`:''} <ChevronDown size={14}/></summary><div className="ins-constraint-body"><label>Minimum quality<input type="number" min="0" max="100" placeholder="Any" value={minQuality} onChange={e=>setMinQuality(e.target.value)}/></label><label>Max P95 (s)<input type="number" min="0" placeholder="Any" value={maxLatency} onChange={e=>setMaxLatency(e.target.value)}/></label><label>Max peak memory (GiB)<input type="number" min="0" placeholder="Any" value={maxMemory} onChange={e=>setMaxMemory(e.target.value)}/></label><button className="ins-btn" onClick={()=>{setMinQuality('');setMaxLatency('');setMaxMemory('')}}>Reset</button></div></details>
      </div>
      <div className="ins-plot-layout" ref={plotRef}>
        <div className="ins-plot-viewport"><ParetoPlot points={displayed} axis={axis} selected={active?.model.model_signature??null} onSelect={setSelected} log={log} svgRef={svgRef} top={top} cmp={cmp} cis={showCi&&!caseSlice?cis:null} clouds={showClouds}/></div>
        {active&&<aside className="ins-detail">
          <div className="ins-model-tag"><i style={{background:color(active.model)}}/>Selected</div>
          <h3><ModelName m={active.model}/></h3>
          <p>{hardware(active.model)} · {active.model.runtime_key}</p>
          <dl>
            <div><dt>Quality</dt><dd>{format(active.quality,2)} <TieBadge cmp={cmp} m={active.model}/>{!caseSlice&&cis.get(active.model.model_signature)&&<small className="ins-ci-range">{(()=>{const ci=cis.get(active.model.model_signature)!;return `95% CI ${format(ci.low,1)}–${format(ci.high,1)}`;})()}</small>}</dd></div>
            <div><dt>{AXES[axis].label}</dt><dd>{valueWith(active.x,AXES[axis].unit,axis==='cost'?2:1)}</dd></div>
            <div><dt>Frontier</dt><dd>{active.isFrontier?<span className="ins-positive"><CheckCircle2 size={14}/> Non-dominated</span>:better?<>Dominated by {shortLabel(better.model)}</>:'Dominated'}</dd></div>
            {(()=>{const v=measures(scope,active.model,cap);return <><div><dt>Peak memory</dt><dd>{valueWith(v.memory,'GiB')}</dd></div><div><dt>Failed / invalid</dt><dd>{finite(v.invalid)?`${v.invalid} / ${v.n}`:'—'}</dd></div></>;})()}
          </dl>
          <div className="ins-detail-links">
            {leader&&leader.model_signature!==active.model.model_signature&&<AppLink className="ins-btn primary" href={compareHref(leader,active.model)}>Compare with #1 <ArrowUpRight size={14}/></AppLink>}
            <AppLink className="ins-btn" href={errorsHref(active.model)}>Analyse errors <ArrowUpRight size={14}/></AppLink>
            <AppLink className="ins-btn" href={evidenceHref(active.model)}>Run evidence <ArrowUpRight size={14}/></AppLink>
          </div>
        </aside>}
      </div>
      <div className="ins-legend">{Array.from(new Set(displayed.map(p=>p.model.family??'unknown'))).map(f=><span key={f}><i style={{background:familyPresentation(f,f).color}}/>{familyPresentation(f,f).name}</span>)}<span><i className="ins-dash"/> Efficient frontier</span><span><i className="ins-ring"/> Tied with #1</span>{showClouds&&<span><i className="ins-cloud"/> Same family · line joins budgets</span>}</div>
      <details className="ins-method"><summary>How to read this chart</summary><p>Each dot is one configuration. A configuration is on the efficient frontier when no other is at least as good on both quality and the selected axis. "Tied with #1" means the paired 95% bootstrap interval of the quality difference against the leader includes zero, computed on the same cases (stratified by capability, equal capability weights). Vertical bars are 95% intervals of each score given the sampled cases (Agresti–Coull, stratified by capability with equal weights): they shrink with more cases, and they do not include run-to-run variance from sampling the model. Shaded clouds group configurations of the same family (separate clouds when members are far apart); a thin line joins the requested reasoning budgets of one model in increasing order. Overlapping bars do not by themselves mean a tie, because configurations answer the same cases; the gold ring uses the paired test. Hardware is the recorded execution environment, not a normalisation. Peak memory is process RSS, not total unified memory. API cost requires complete pricing.</p></details>
    </Panel>
    {!caseSlice&&<InsightCards cards={insights.cards} watch={insights.watch} scope={scope} active={selected} onPick={i=>i.model&&pick(i.model.model_signature,i.axis)}/>}
    <Panel title="All comparable configurations" description={`${plural(filtered.length,'configuration')}${search?' matching “'+search+'”':''} · click a row to highlight it on the chart · best value per column is highlighted`} actions={<div className="ins-actions"><div className="ins-segment" role="group" aria-label="Table view"><button aria-pressed={view==='tradeoffs'} onClick={()=>setView('tradeoffs')}>Trade-offs</button><button aria-pressed={view==='capabilities'} onClick={()=>setView('capabilities')}>By capability</button></div><label className="ins-search"><Search size={15}/><input aria-label="Filter models" placeholder="Search models" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>}>
      {view==='tradeoffs'?<div className="ins-table-scroll"><table className="ins-table ins-clickable"><thead><tr><th>Configuration</th>{th('quality','Quality')}{th('p50','P50')}{th('p95','P95')}{th('weights','Size')}{th('memory','Peak mem.')}{th('goodput','Correct / h')}{th('invalid','Failed')}<th>Frontier</th></tr></thead><tbody>{rows.map(m=>{const v=measures(scope,m,cap);const p=points.find(p=>p.model.model_signature===m.model_signature);return <tr key={m.model_signature} className={p&&p===active?'selected':''} onClick={()=>pick(m.model_signature)}>
        <td><ModelName m={m}/><small>{hardware(m)} · {m.runtime_key}</small></td>
        {cell('quality',m,<div className="ins-qcell"><div className="ins-qbar"><i style={{width:(v.quality??0)+'%',background:color(m)}}/>{!caseSlice&&(()=>{const ci=cis.get(m.model_signature);return ci?<em className="ins-qci" style={{left:ci.low+'%',width:(ci.high-ci.low)+'%'}}/>:null;})()}</div><b>{format(v.quality,1)}</b>{!caseSlice&&<CiNote ci={cis.get(m.model_signature)}/>}<TieBadge cmp={cmp} m={m}/></div>)}
        {cell('p50',m,valueWith(v.p50,'s'))}{cell('p95',m,valueWith(v.p95,'s'))}{cell('weights',m,valueWith(v.weights,'GiB'))}{cell('memory',m,valueWith(v.memory,'GiB'))}
        {cell('goodput',m,format(goodput(m),0))}{cell('invalid',m,finite(v.invalid)?<span className={v.n&&v.invalid/v.n>0.02?'ins-warn':''}>{v.invalid}</span>:'—')}
        <td>{p?.isFrontier?<span className="ins-positive"><CheckCircle2 size={14}/></span>:'—'}</td></tr>;})}</tbody></table></div>
      :<div className="ins-table-scroll"><table className="ins-table ins-heat ins-clickable"><thead><tr><th>Configuration</th><th>Overall</th>{caps.map(c=><th key={c}>{capLabel(c)}<small>{scope.expected_cases[c]} cases</small></th>)}</tr></thead><tbody>{[...filtered].map(m=><tr key={m.model_signature} className={m.model_signature===active?.model.model_signature?'selected':''} onClick={()=>pick(m.model_signature)}>
        <td><ModelName m={m}/></td>
        <td><b>{format(measures(scope,m,cap).quality,1)}</b></td>
        {caps.map((c,i)=>{const v=capSummary(scope,m.model_signature,c)?.normalized_quality_score;const {min,max}=colRange[i];const t=finite(v)&&max>min?(v-min)/(max-min):finite(v)?1:0;const ci=caseSlice?null:scoreInterval(scope,m.model_signature,c);return <td key={c} title={ci?ciText(ci):undefined} className={(finite(v)&&v===max?'ins-best':'')+(ci&&ci.half>=20?' ins-wide':'')} style={{background:finite(v)?`rgba(35,117,103,${(0.04+t*0.46).toFixed(3)})`:undefined,color:t>0.75?'#0c3a31':undefined}}>{format(v,1)}</td>;})}
      </tr>)}</tbody></table><p className="ins-footnote">Colour shows each cell relative to the other configurations in the same column (darker = better). Scores are normalised 0–100 primary metrics. Hover a cell for its 95% interval; italic cells have an interval wider than ±20 points, so differences there are rarely meaningful.</p></div>}
      {!rows.length&&<Empty>No configuration matches the current filters.</Empty>}
    </Panel>
    <EvidenceArchive scope={archiveScope}/><AppLink href="/benchmarks">View coverage audit →</AppLink>
  </>;
}

/* ───────────────────────────── Comparison ───────────────────────────── */

function ForestRow({delta,low,high,max,significant,favour}:{delta:number;low:number;high:number;max:number;significant:boolean;favour:'A'|'B'|null}){
  const x=(v:number)=>150+Math.max(-1,Math.min(1,v/max))*140;
  const c=!significant?'#8696a2':favour==='B'?B_COLOR:A_COLOR;
  return <svg className="ins-forest" viewBox="0 0 300 26" role="img" aria-label={`Difference ${signed(delta)} pp, 95% CI ${signed(low)} to ${signed(high)}`}>
    <line x1="150" x2="150" y1="2" y2="24" stroke="#c4cfd6"/>
    <line x1={x(low)} x2={x(high)} y1="13" y2="13" stroke={c} strokeWidth="2.5" strokeLinecap="round"/>
    <circle cx={x(delta)} cy="13" r="5.5" fill={significant?c:'#fff'} stroke={c} strokeWidth="2"/>
  </svg>;
}
type Disagreement={cap:string;id:string;l:DiagnosticCase;r:DiagnosticCase};
function Comparison({scope,caseSlice}:{scope:ComparisonScope;caseSlice:boolean}){
  const models=useModels(scope);
  const cmp=useLeader(scope,models);
  const params=new URLSearchParams(location.search||location.hash.split('?')[1]||'');
  const fromQuery=(key:string,index:number)=>{const v=params.get(key);return (models.find(m=>m.model_signature===v)??models.find(m=>m.model_key===v&&!m.source_model_signature)??models.find(m=>m.model_key===v))?.model_signature??models[index]?.model_signature??models[0]?.model_signature??'';};
  const [requestedA,setA]=useState(()=>fromQuery('modelA',0)),[requestedB,setB]=useState(()=>fromQuery('modelB',1)),[requestedCap,setCap]=useState('all');
  const a=models.find(m=>m.model_signature===requestedA)?.model_signature??models[0]?.model_signature??'';
  const b=models.find(m=>m.model_signature===requestedB)?.model_signature??models.find(m=>m.model_signature!==a)?.model_signature??a;
  const cap=Object.hasOwn(scope.expected_cases,requestedCap)?requestedCap:'all';
  const [scaleAxis,setScaleAxis]=useState<'tokens'|'latency'|'weights'>('tokens');
  const [disTab,setDisTab]=useState<'aOnly'|'bOnly'|'neither'>('aOnly'),[disShown,setDisShown]=useState(10);
  const overall=useMemo(()=>overallPaired(scope,a,b,cap),[scope,a,b,cap]);
  const disagreements=useMemo(()=>{const out:Record<'aOnly'|'bOnly'|'neither',Disagreement[]>={aOnly:[],bOnly:[],neither:[]};if(a===b)return out;
    const left=diagnosticCells(scope,a,cap),right=diagnosticCells(scope,b,cap);
    for(const l of left){const r=right.find(x=>x.capability_id===l.capability_id);if(!r)continue;for(const [id,lc] of Object.entries(l.cases)){const rc=r.cases[id];if(!rc)continue;
      if(lc.correct&&!rc.correct)out.aOnly.push({cap:l.capability_id,id,l:lc,r:rc});else if(!lc.correct&&rc.correct)out.bOnly.push({cap:l.capability_id,id,l:lc,r:rc});else if(!lc.correct&&!rc.correct)out.neither.push({cap:l.capability_id,id,l:lc,r:rc});}}
    return out;},[scope,a,b,cap]);
  const A=models.find(m=>m.model_signature===a),B=models.find(m=>m.model_signature===b);
  if(!A||!B)return <><Head title="Model Comparison" description="Compare aligned configurations on the same benchmark cases."/><Empty>No comparable configurations in this suite yet.</Empty></>;
  const pair=modelPair(scope,a,b,cap);
  const av=measures(scope,A,cap),bv=measures(scope,B,cap);
  const diagnosticsA=diagnosticSummary(scope,a,cap),diagnosticsB=diagnosticSummary(scope,b,cap);
  const variants=models.filter(m=>m.model_id===A.model_id&&m.runtime_key===A.runtime_key&&hardware(m)===hardware(A));
  const variantPoints=variants.flatMap(m=>{const v=measures(scope,m,cap),d=diagnosticSummary(scope,m.model_signature,cap);const x=scaleAxis==='tokens'?(d&&d.output_tokens_total!=null?d.output_tokens_total/d.n:v.recordedTokens!=null&&v.n?v.recordedTokens/v.n:null):scaleAxis==='latency'?v.p50:v.weights;return finite(x)&&finite(v.quality)?[{m,x,q:v.quality}]:[];}).sort((l,r)=>l.x-r.x);
  const maxX=Math.max(...variantPoints.map(p=>p.x),1)*1.1,minQ=Math.max(0,Math.floor(Math.min(...variantPoints.map(p=>p.q),100)/5)*5-5);
  const rows=Object.keys(scope.expected_cases).filter(c=>cap==='all'||c===cap);
  const scaleCoords=variantPoints.map(p=>({id:p.m.model_signature,x:52+773*p.x/maxX,y:190-(p.q-minQ)/(100-minQ)*161,label:shortLabel(p.m),priority:p.m.model_signature===b?10:1}));
  const scaleLabels=placeFrontierLabels(scaleCoords,{left:52,right:825,top:15,bottom:190});
  const difficultyRows=rows.flatMap(c=>{const l=scope.binary_evidence.find(e=>e.capability_id===c&&e.model_signature===a),r=scope.binary_evidence.find(e=>e.capability_id===c&&e.model_signature===b);if(!l||!r)return [];return l.difficulty.map(d=>({cap:c,l:d,r:r.difficulty.find(x=>x.difficulty===d.difficulty)}));});
  const audit=(caseSlice?[]:reasoningAudit(scope)).filter(w=>w.a===A.model_key||w.b===A.model_key||w.a===B.model_key||w.b===B.model_key);
  function avgTokens(v:ReturnType<typeof measures>,d:ReturnType<typeof diagnosticSummary>){
    return d&&d.output_tokens_total!=null?format(d.output_tokens_total/d.n):v.recordedTokens!=null&&v.n?format(v.recordedTokens/v.n)+'*':'—';
  }
  // Per-capability paired rows (fraction → pp) for the forest plot.
  const forest=rows.map(c=>{const lb=scope.binary_evidence.find(x=>x.model_signature===a&&x.capability_id===c),rb=scope.binary_evidence.find(x=>x.model_signature===b&&x.capability_id===c);const p=lb&&rb&&a!==b?paired(lb,rb):null;
    return {c,l:capSummary(scope,a,c)?.normalized_quality_score,r:capSummary(scope,b,c)?.normalized_quality_score,p:p?{delta:p.delta*100,low:p.low*100,high:p.high*100,significant:p.low>0||p.high<0,n:p.n}:null,diagnostic:!!lb&&!lb.metric_matches_primary};});
  const forestMax=Math.max(5,Math.ceil(Math.max(...forest.flatMap(f=>f.p?[Math.abs(f.p.low),Math.abs(f.p.high)]:[0]),overall?Math.max(Math.abs(overall.low),Math.abs(overall.high)):0)/5)*5);
  // Verdict: quality first, then the costs that usually decide the choice.
  const facts:string[]=[];
  if(finite(av.p50)&&finite(bv.p50)&&av.p50>0&&bv.p50>0){const f=av.p50>bv.p50?['B',av.p50/bv.p50]:['A',bv.p50/av.p50];if((f[1] as number)>=1.1)facts.push(`${f[0]} is ${format(f[1],1)}× faster at P50 (${valueWith(av.p50,'s')} vs ${valueWith(bv.p50,'s')})`);else facts.push(`Similar P50 latency (${valueWith(av.p50,'s')} vs ${valueWith(bv.p50,'s')})`);}
  if(finite(av.memory)&&finite(bv.memory)&&Math.abs(av.memory-bv.memory)>=0.5)facts.push(`${av.memory>bv.memory?'B':'A'} uses ${format(Math.abs(av.memory-bv.memory),1)} GiB less peak memory`);
  if(diagnosticsA?.output_tokens_total&&diagnosticsB?.output_tokens_total!=null){const r=diagnosticsB.output_tokens_total/diagnosticsB.n/(diagnosticsA.output_tokens_total/diagnosticsA.n);if(Math.abs(r-1)>=0.1)facts.push(`B generates ${format(Math.abs(r-1)*100,0)}% ${r<1?'fewer':'more'} output tokens per case`);}
  if(finite(av.invalid)&&finite(bv.invalid)&&av.invalid!==bv.invalid)facts.push(`Failed or invalid: A ${av.invalid}, B ${bv.invalid}`);
  const headline=a===b?'Pick two different configurations':!overall?'Not enough paired evidence for a significance test':overall.significant?`${overall.delta>0?'B':'A'} has higher quality`:'No significant quality difference';
  const disList=disagreements[disTab];
  const outcome=(c:DiagnosticCase)=><span className="ins-outcome" style={{['--c' as string]:CATEGORY[c.category]?.color??'#999'}}>{CATEGORY[c.category]?.name??c.category}{finite(c.latency_ms)?<small>{format(c.latency_ms/1000,1)} s</small>:null}</span>;
  return <>
    <Head title="Model Comparison" description="Pick two configurations: the verdict, then where they differ and why — all on exactly the same cases."/>
    <EvidenceStatus scope={scope}/>
    <div className="ins-picker">
      <ModelSelect name="Model A" models={models} value={a} onChange={setA} dot={A_COLOR}/>
      <button className="ins-swap" aria-label="Swap A and B" title="Swap A and B" onClick={()=>{setA(b);setB(a);}}><ArrowLeftRight size={16}/></button>
      <ModelSelect name="Model B" models={models} value={b} onChange={setB} dot={B_COLOR}/>
      <CapSelect scope={scope} cap={cap} setCap={setCap}/>
    </div>
    <section className={'ins-verdict'+(overall?.significant?' decisive':'')} aria-live="polite">
      <div className="ins-verdict-main">
        <span className="ins-verdict-kicker">Verdict · {cap==='all'?'all capabilities':capLabel(cap)}</span>
        <h2>{headline}</h2>
        {overall&&<p>B − A = <b>{signed(overall.delta,2)} pp</b> · 95% CI [{signed(overall.low,1)}, {signed(overall.high,1)}] · {overall.n} paired cases{overall.diagnostic?' · includes a diagnostic metric':''}</p>}
        {facts.length>0&&<ul>{facts.map(f=><li key={f}>{f}</li>)}</ul>}
      </div>
      {overall&&<div className="ins-verdict-plot"><ForestRow delta={overall.delta} low={overall.low} high={overall.high} max={forestMax} significant={overall.significant} favour={overall.delta>0?'B':'A'}/><div className="ins-forest-axis"><span>A better</span><span>0</span><span>B better</span></div></div>}
    </section>
    <div className="ins-comparison-tiles">{[A,B].map((m,i)=>{const v=measures(scope,m,cap);return <section className="ins-model-card" key={i} style={{borderTopColor:i===0?A_COLOR:B_COLOR}}><div className="ins-model-tag"><i style={{background:i===0?A_COLOR:B_COLOR}}/>{i===0?'MODEL A':'MODEL B'} <TieBadge cmp={cmp} m={m}/></div><h2><ModelName m={m}/></h2><p>{hardware(m)} · {m.runtime_key} · <AppLink href={errorsHref(m,cap)}>errors</AppLink></p><div className="ins-three"><div><small>Quality</small><strong>{format(v.quality,2)}</strong></div><div><small>P50</small><strong>{valueWith(v.p50,'s')}</strong></div><div><small>Peak memory</small><strong>{valueWith(v.memory,'GiB')}</strong></div></div></section>})}</div>
    <Panel title="Where they differ" description={caseSlice?"Diagnostic accuracy on selected matched cases.":"Score per capability and the paired difference B − A with its 95% interval. Filled dot = significant; hollow = within noise."}>
      <div className="ins-table-scroll"><table className="ins-table ins-fingerprint"><thead><tr><th>Capability</th><th>A</th><th>B</th><th>B − A</th><th className="ins-forest-head"><div className="ins-forest-axis"><span>−{forestMax}</span><span>A better · 0 · B better</span><span>+{forestMax}</span></div></th></tr></thead><tbody>{forest.map(f=><tr key={f.c}>
        <td><AppLink href={'/capabilities/'+f.c}>{capLabel(f.c)}</AppLink><small>{scope.expected_cases[f.c]} cases{f.diagnostic?' · diagnostic metric':''}</small></td>
        <td>{format(f.l,1)}</td><td>{format(f.r,1)}</td>
        <td>{f.p?<><b className={f.p.significant?(f.p.delta>0?'ins-b':'ins-a'):''}>{signed(f.p.delta,1)} pp</b><small>[{signed(f.p.low,1)}, {signed(f.p.high,1)}]</small></>:'—'}</td>
        <td className="ins-forest-cell">{f.p?<ForestRow delta={f.p.delta} low={f.p.low} high={f.p.high} max={forestMax} significant={f.p.significant} favour={f.p.delta>0?'B':'A'}/>:null}</td>
      </tr>)}</tbody></table></div>
    </Panel>
    <Panel title="Case by case" description="Which cases only one model solves — the complementarity and the concrete examples to inspect.">
      {pair?<><div className="ins-stacked tall">{([['Both correct',pair.both,'#29947a'],['Only A',pair.aOnly,A_COLOR],['Only B',pair.bOnly,B_COLOR],['Neither',pair.neither,'#d4dce4']] as const).map(([k,n,c])=><i key={k} style={{width:n/pair.n*100+'%',background:c}} title={`${k}: ${n}`}/>)}</div>
        <div className="ins-four">{([['Both correct',pair.both,null],['Only A correct',pair.aOnly,'aOnly'],['Only B correct',pair.bOnly,'bOnly'],['Both wrong',pair.neither,'neither']] as const).map(([k,v,tab])=><button key={k} className={'ins-stat-btn'+(tab&&disTab===tab?' active':'')} disabled={!tab} onClick={()=>{if(tab){setDisTab(tab);setDisShown(10);}}}><small>{k}</small><strong>{v}</strong>{tab&&<span>Show cases</span>}</button>)}</div>
        <Note>Oracle upper bound: {percent(pair.oracle)} of {pair.n} cases would be solved by a perfect selector between A and B — an upper bound, not an achievable ensemble.{pair.extraTokensOnBoth!=null&&Math.abs(pair.extraTokensOnBoth)>=1?` On the ${pair.extraTokenN} cases both solved, B used ${format(Math.abs(pair.extraTokensOnBoth),0)} ${pair.extraTokensOnBoth<0?'fewer':'more'} output tokens per case than A.`:''}</Note>
        {disList.length>0?<div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Case</th><th>Capability</th><th>Difficulty</th><th>A outcome</th><th>B outcome</th></tr></thead><tbody>{disList.slice(0,disShown).map(d=><tr key={d.cap+d.id}><td><AppLink href={errorsHref(disTab==='aOnly'?B:A,d.cap,d.id)} title={'Open in Error Analysis ('+(disTab==='aOnly'?'B':'A')+')'}><code>{d.id}</code></AppLink></td><td>{capLabel(d.cap)}</td><td>{d.l.difficulty}</td><td>{outcome(d.l)}</td><td>{outcome(d.r)}</td></tr>)}</tbody></table>
          {disList.length>disShown&&<button className="ins-more" onClick={()=>setDisShown(n=>n+20)}>Show more · {disList.length-disShown} remaining</button>}</div>:<Empty>No cases in this group.</Empty>}
      </>:<Empty>Reproject both configurations’ matching case evidence to calculate overlap and an oracle upper bound.</Empty>}
    </Panel>
    {difficultyRows.length>0&&<Panel title="By difficulty" description="Diagnostic accuracy per assigned difficulty label. Small groups (n < 10) are noisy.">
      <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Capability · difficulty</th><th>n</th><th>A</th><th>B</th><th>B − A</th></tr></thead><tbody>{difficultyRows.map(({cap:c,l,r})=>{const d=r?(r.score-l.score)*100:null;return <tr key={c+l.difficulty}><td>{capLabel(c)} · <b>{l.difficulty}</b></td><td className={l.n<10?'ins-muted':''}>{l.n}</td><td><div className="ins-minibar"><i style={{width:l.score*100+'%',background:A_COLOR}}/><span>{percent(l.score)}</span></div></td><td>{r?<div className="ins-minibar"><i style={{width:r.score*100+'%',background:B_COLOR}}/><span>{percent(r.score)}</span></div>:'—'}</td><td className={d==null||Math.abs(d)<0.05?'ins-muted':d>0?'ins-b':'ins-a'}>{d==null?'—':signed(d,1)+' pp'}</td></tr>;})}</tbody></table></div>
    </Panel>}
    <Panel title="Generation & efficiency" description="Observed outputs. Reasoning counters are shown only when explicitly reported by a provider.">
      <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Metric</th><th>A</th><th>B</th></tr></thead><tbody>
      {[['Output tokens / case',avgTokens(av,diagnosticsA),avgTokens(bv,diagnosticsB)],['Reasoning tokens / reported case',diagnosticsA?.reasoning_tokens_mean_observed==null?'—':format(diagnosticsA.reasoning_tokens_mean_observed)+' ('+diagnosticsA.reasoning_tokens_observed+'/'+diagnosticsA.n+')',diagnosticsB?.reasoning_tokens_mean_observed==null?'—':format(diagnosticsB.reasoning_tokens_mean_observed)+' ('+diagnosticsB.reasoning_tokens_observed+'/'+diagnosticsB.n+')'],['Output tokens / correct task',format(diagnosticsA?.output_tokens_per_correct),format(diagnosticsB?.output_tokens_per_correct)],['Correct tasks / inference hour',format(diagnosticsA?.correct_per_hour),format(diagnosticsB?.correct_per_hour)],['Seconds / correct task',format(diagnosticsA?.seconds_per_correct),format(diagnosticsB?.seconds_per_correct)],['P95 latency',valueWith(av.p95,'s'),valueWith(bv.p95,'s')],['Invalid or failed evaluations',String(av.invalid??'—'),String(bv.invalid??'—')]].map(([k,l,r])=><tr key={k}><td>{k}</td><td>{l}</td><td>{r}</td></tr>)}</tbody></table></div>
      <p className="ins-footnote">* Legacy recorded output token total divided by observed cases; counter coverage was not recorded. Tokenizers may differ across model families. Latest-attempt diagnostic efficiency excludes retry and idle time.</p>
    </Panel>
    <Panel title="Other settings of Model A" description="Related variants of Model A on the same hardware and runtime. Click one to set it as Model B. Observational, not necessarily a controlled one-parameter sweep." actions={<AppLink className="ins-btn" href="/sensitivity">Sweep archive <ArrowUpRight size={14}/></AppLink>}>
      {variantPoints.length>1&&<><div className="ins-segment" role="group" aria-label="Scaling measure">{(['tokens','latency','weights'] as const).map(x=><button key={x} aria-pressed={scaleAxis===x} onClick={()=>setScaleAxis(x)}>{x==='tokens'?'Output tokens / case':x==='latency'?'P50 latency':'Weights (GiB)'}</button>)}</div>
      <div className="ins-plot-viewport"><svg className="ins-plot" viewBox="0 0 850 236" role="img" aria-label="Observed configuration scaling">
        {[minQ,(minQ+100)/2,100].map(y=><g key={y}><line x1="52" x2="825" y1={190-(y-minQ)/(100-minQ)*161} y2={190-(y-minQ)/(100-minQ)*161} stroke="#e5ebee"/><text x="44" y={194-(y-minQ)/(100-minQ)*161} textAnchor="end" fill="#6a7c87" fontSize="11">{format(y,0)}</text></g>)}
        {[0,.25,.5,.75,1].map(f=><text key={f} x={52+773*f} y="211" textAnchor="middle" fill="#6a7c87" fontSize="11">{format(maxX*f,scaleAxis==='tokens'?0:1)}</text>)}
        {variantPoints.map(p=><g key={p.m.model_signature} className="ins-point" tabIndex={0} role="button" onClick={()=>setB(p.m.model_signature)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();setB(p.m.model_signature)}}} aria-label={label(p.m)+' '+format(p.q,2)}>
          <title>{label(p.m)} · {format(p.q,2)} quality · {format(p.x)}</title><circle cx={52+773*p.x/maxX} cy={190-(p.q-minQ)/(100-minQ)*161} r={8} fill={p.m.model_signature===a?A_COLOR:p.m.model_signature===b?B_COLOR:color(p.m)} stroke={p.m.model_signature===b||p.m.model_signature===a?'#162c35':'white'} strokeWidth={2}/></g>)}
        {scaleCoords.map(p=>{const loc=scaleLabels.get(p.id);return loc?<text key={p.id} x={loc.x} y={loc.y} textAnchor={loc.anchor} fill="#365561" fontSize="10" pointerEvents="none">{p.label}</text>:null;})}
        <text x="430" y="233" textAnchor="middle" fontSize="11" fill="#526578">{scaleAxis==='tokens'?'Recorded output tokens / case':scaleAxis==='latency'?'Response time P50 (s)':'Model weights (GiB)'}</text>
      </svg></div></>}
      <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Variant</th><th>Quantization</th><th>Quality</th><th>P50</th><th>P95</th><th>Output tokens / case</th></tr></thead><tbody>{variants.map(m=>{const v=measures(scope,m,cap);return <tr key={m.model_signature} className={m.model_signature===b?'selected':''}><td><button className="ins-model-link" onClick={()=>setB(m.model_signature)}>{label(m)}</button></td><td>{m.quantization??'—'}</td><td>{format(v.quality,2)}</td><td>{valueWith(v.p50,'s')}</td><td>{valueWith(v.p95,'s')}</td><td>{avgTokens(v,diagnosticSummary(scope,m.model_signature,cap))}</td></tr>})}</tbody></table></div>
      {audit.length>0&&<Note>{audit.map(w=>w.aLabel+' and '+w.bLabel+' have identical token totals and scores across the benchmark.').join(' ')} Check effective reasoning controls before drawing conclusions.</Note>}
    </Panel>
  </>;
}

/* ───────────────────────────── Reliability ───────────────────────────── */

const CURVE_COLORS=['#3776a0','#2f8a72','#a65f90','#d7a24a','#6876b1','#c0603a'];
function Reliability({scope}:{scope:ComparisonScope}){
  const models=useModels(scope);
  const [requestedCap,setCap]=useState('all'),[limit,setLimit]=useState('20'),[selected,setSelected]=useState<string[]|null>(null),[hoverS,setHoverS]=useState<number|null>(null);
  const cap=Object.hasOwn(scope.expected_cases,requestedCap)?requestedCap:'all';
  const modelSelection=selected?.filter(id=>models.some(m=>m.model_signature===id))??models.slice(0,4).map(m=>m.model_signature);
  const rows=models.map(m=>({m,v:measures(scope,m,cap),d:diagnosticSummary(scope,m.model_signature,cap)}));
  const curves=rows.filter(r=>modelSelection.includes(r.m.model_signature)&&r.d&&Object.keys(r.d.sla).length>0);
  const colorOf=(sig:string)=>CURVE_COLORS[modelSelection.indexOf(sig)%CURVE_COLORS.length];
  const px=(s:number)=>52+(Math.log10(s)/Math.log10(600))*780,py=(p:number)=>245-p*210;
  const shown=hoverS??Number(limit);
  const snap=(clientX:number,rect:DOMRect)=>{const x=(clientX-rect.left)/rect.width*865;const s=10**((x-52)/780*Math.log10(600));return SLA_SECONDS.reduce((best,v)=>Math.abs(Math.log10(v)-Math.log10(s))<Math.abs(Math.log10(best)-Math.log10(s))?v:best,SLA_SECONDS[0]);};
  const getters={hour:(r:typeof rows[number])=>r.d?.correct_per_hour,sla:(r:typeof rows[number])=>r.d?.sla[limit],spc:(r:typeof rows[number])=>r.d?.seconds_per_correct,tpc:(r:typeof rows[number])=>r.d?.output_tokens_per_correct,p50:(r:typeof rows[number])=>r.v.p50,p95:(r:typeof rows[number])=>r.v.p95,p99:(r:typeof rows[number])=>r.d?.latency_p99_ms_observed,inv:(r:typeof rows[number])=>finite(r.v.invalid)?r.v.invalid:null};
  const higher=new Set(['hour','sla']);
  const best=Object.fromEntries(Object.entries(getters).map(([k,get])=>{const vals=rows.map(get).filter(finite);return [k,vals.length?(higher.has(k)?Math.max(...vals):Math.min(...vals)):null];})) as Record<keyof typeof getters,number|null>;
  const td=(key:keyof typeof getters,m:DecisionModelSummary,content:ReactNode)=>{const r=rows.find(x=>x.m===m)!;const v=getters[key](r);return <td className={finite(v)&&v===best[key]&&rows.length>1?'ins-best':''}>{content}</td>;};
  return <>
    <Head title="Reliability & Efficiency" description="How much useful work each configuration delivers within a time budget, how long the tail is, and how it fails."/>
    <EvidenceStatus scope={scope}/>
    <div className="ins-filters"><CapSelect scope={scope} cap={cap} setCap={setCap}/><Select name="Latency budget (SLA)" value={limit} onChange={setLimit} options={SLA_SECONDS.map(s=>({value:String(s),label:s+' s'}))}/></div>
    <Panel title="Correct answers within a time budget" description="Share of all cases answered correctly within each latency budget (log time axis). Hover to read values, click to set the budget. Pick up to 6 configurations.">
      <div className="ins-model-choices">{rows.map(r=>{const on=modelSelection.includes(r.m.model_signature);return <label key={r.m.model_signature} className={'ins-chip'+(on?' on':'')} style={on?{['--c' as string]:colorOf(r.m.model_signature)}:undefined}><input type="checkbox" checked={on} disabled={!on&&modelSelection.length>=6} onChange={e=>setSelected(e.target.checked?[...modelSelection,r.m.model_signature]:modelSelection.filter(x=>x!==r.m.model_signature))}/>{shortLabel(r.m)}</label>;})}</div>
      {curves.length?<><div className="ins-plot-viewport"><svg className="ins-plot ins-sla" viewBox="0 0 865 282" role="img" aria-label="Correct responses under latency budgets"
          onMouseMove={e=>setHoverS(snap(e.clientX,e.currentTarget.getBoundingClientRect()))} onMouseLeave={()=>setHoverS(null)} onClick={e=>setLimit(String(snap(e.clientX,e.currentTarget.getBoundingClientRect())))}>
        <rect x="0" y="0" width="865" height="282" fill="transparent"/>
        {Array.from({length:5},(_,i)=>i/4).map(y=><g key={y}><line x1="52" x2="832" y1={py(y)} y2={py(y)} stroke="#e3e8ec"/><text x="43" y={py(y)+4} textAnchor="end" fontSize="11" fill="#657483">{Math.round(y*100)}%</text></g>)}
        {[1,5,20,60,120,600].map(x=><text x={px(x)} y="264" fontSize="11" textAnchor="middle" fill="#657483" key={x}>{x}s</text>)}
        <line x1={px(Number(limit))} x2={px(Number(limit))} y1="35" y2="245" stroke="#46685c" strokeDasharray="4 4"/>
        <text x={px(Number(limit))+5} y="44" fontSize="10.5" fill="#46685c">budget {limit}s</text>
        {hoverS!=null&&hoverS!==Number(limit)&&<line x1={px(hoverS)} x2={px(hoverS)} y1="35" y2="245" stroke="#a6b4bd"/>}
        {curves.map(r=><polyline key={r.m.model_signature} fill="none" stroke={colorOf(r.m.model_signature)} strokeWidth="2.5" points={SLA_SECONDS.map(s=>`${px(s)},${py(r.d!.sla[String(s)])}`).join(' ')} />)}
        {curves.map(r=><circle key={r.m.model_signature} cx={px(shown)} cy={py(r.d!.sla[String(shown)])} r="4" fill="#fff" stroke={colorOf(r.m.model_signature)} strokeWidth="2"/>)}
      </svg></div>
      <div className="ins-sla-readout"><strong>Within {shown} s</strong>{[...curves].sort((x,y)=>y.d!.sla[String(shown)]-x.d!.sla[String(shown)]).map(r=><span key={r.m.model_signature}><i style={{background:colorOf(r.m.model_signature)}}/>{shortLabel(r.m)} <b>{percent(r.d!.sla[String(shown)])}</b></span>)}</div></>
      :<Empty>Case-level latency and correctness are required. Select configurations with complete latency evidence after reprojection.</Empty>}
    </Panel>
    <Panel title="Useful work and tail latency" description="Goodput = correct tasks divided by summed inference time. Best value per column is highlighted; missing timing or token counters produce no rate.">
      <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Configuration</th><th>Correct / hour</th><th>Correct ≤ {limit}s</th><th>Seconds / correct</th><th>Tokens / correct</th><th>P50</th><th>P95</th><th>P99*</th><th>Failed</th></tr></thead><tbody>{[...rows].sort((a,b)=>(b.d?.correct_per_hour??-1)-(a.d?.correct_per_hour??-1)|| (b.v.quality??-1)-(a.v.quality??-1)).map(r=><tr key={r.m.model_signature}><td><ModelName m={r.m}/><small>{hardware(r.m)} · quality {format(r.v.quality,1)} · <AppLink href={errorsHref(r.m,cap)}>errors</AppLink></small></td>
        {td('hour',r.m,format(r.d?.correct_per_hour,0))}{td('sla',r.m,percent(r.d?.sla[limit]))}{td('spc',r.m,format(r.d?.seconds_per_correct))}{td('tpc',r.m,format(r.d?.output_tokens_per_correct,0))}{td('p50',r.m,valueWith(r.v.p50,'s'))}{td('p95',r.m,valueWith(r.v.p95,'s'))}{td('p99',r.m,valueWith(r.d?.latency_p99_ms_observed==null?null:r.d.latency_p99_ms_observed/1000,'s'))}
        {td('inv',r.m,<span className={finite(r.v.invalid)&&r.v.n&&r.v.invalid/r.v.n>0.02?'ins-warn':''}>{r.v.invalid??'—'} / {r.v.n}</span>)}</tr>)}</tbody></table></div>
      {!rows.length&&<Empty>No configurations match this suite and family.</Empty>}<p className="ins-footnote">* P99 over reported positive inference durations; missing timings are not imputed.</p>
    </Panel>
    <Panel title="How each configuration fails" description="Mutually exclusive outcome categories from recorded evaluation validity and typed inference errors. Hover a segment for its count.">
      {rows.some(r=>r.d)?<><div className="ins-legend">{CATEGORIES.map(([key,name,c])=><span key={key}><i style={{background:c}}/>{name}</span>)}</div><div className="ins-bar-list">{rows.filter(r=>r.d).map(r=>{const fails=CATEGORIES.filter(([k])=>k!=='correct'&&(r.d!.error_counts[k]??0)>0);return <AppLink key={r.m.model_signature} href={errorsHref(r.m,cap)} className="dr-fail-row"><div className="ins-bar-label"><span>{shortLabel(r.m)}</span><span className="ins-fail-text">{fails.map(([k,name])=>`${r.d!.error_counts[k]} ${name.toLowerCase()}`).join(' · ')||'no failures'}</span><strong>{r.d!.correct}/{r.d!.n} correct</strong></div><div className="ins-stacked">{CATEGORIES.map(([key,name,c])=><i key={key} style={{width:(r.d!.error_counts[key]??0)/r.d!.n*100+'%',background:c}} title={name+': '+(r.d!.error_counts[key]??0)}/>)}</div></AppLink>;})}</div></>:<Empty>Historical aggregate invalid counts are visible above. Exact timeout, truncation and semantic-error categories require the case evidence.</Empty>}
      <p className="ins-footnote">Diagnostic accuracy counts all invalid responses as incorrect, including the historical Core OOS metric. It is not a replacement for the official score.</p>
    </Panel>
    {cap!=='all'&&rows.some(r=>r.d&&Object.keys(r.d.secondary_metrics??{}).length>0)&&<Panel title="Capability diagnostics" description="Task-specific secondary metrics from saved evaluator records; denominators are shown for each measurement.">
      <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Configuration</th>{Array.from(new Set(rows.flatMap(r=>Object.keys(r.d?.secondary_metrics??{})))).map(k=><th key={k}>{k.replaceAll('_',' ')}</th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.m.model_signature}><td>{shortLabel(r.m)}</td>{Array.from(new Set(rows.flatMap(r=>Object.keys(r.d?.secondary_metrics??{})))).map(k=>{const v=r.d?.secondary_metrics?.[k];return <td key={k}>{v?format(v.mean,3)+' · n='+v.n:'—'}</td>})}</tr>)}</tbody></table></div>
    </Panel>}
    {cap!=='all'&&rows.some(r=>r.d?.risk_coverage?.length)&&<Panel title="Confidence and selective risk" description="Top-label error among accepted valid predictions, as the reported confidence threshold rises. Coverage uses all cases; unreported confidence never becomes an accepted prediction.">
      <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Configuration</th><th>Reported confidence</th>{[0,.5,.7,.8,.9,.95,1].map(v=><th key={v}>≥{percent(v)}</th>)}</tr></thead><tbody>{rows.filter(r=>r.d?.risk_coverage?.length).map(r=><tr key={r.m.model_signature}><td>{shortLabel(r.m)}</td><td>{r.d?.confidence_observed}/{r.d?.n}</td>{r.d?.risk_coverage?.map(p=><td key={p.threshold}>{percent(p.coverage)} coverage<small>{p.risk==null?'No accepted cases':percent(p.risk)+' risk'}</small></td>)}</tr>)}</tbody></table></div>
    </Panel>}
  </>;
}

/* ───────────────────────────── Benchmark intelligence ───────────────────────────── */

function BenchmarkIntelligence({scope}:{scope:ComparisonScope}){
  const [requested,setSelected]=useState(Object.keys(scope.expected_cases)[0]??''),[filter,setFilter]=useState('mixed'),[query,setQuery]=useState('');
  const [shown,setShown]=useState(25),[open,setOpen]=useState<string|null>(null);
  const selected=Object.hasOwn(scope.expected_cases,requested)?requested:Object.keys(scope.expected_cases)[0]??'';
  const results=Object.keys(scope.expected_cases).map(cap=>({cap,h:health(scope,cap)}));
  const current=results.find(r=>r.cap===selected)?.h;
  const excluded=scope.coverage.filter(c=>!c.eligible);
  const models=useModels(scope);
  const cells=(scope.diagnostics?.cells??[]).filter(c=>c.capability_id===selected);
  const items=current?current.items.filter(i=>i.sample.toLowerCase().includes(query.toLowerCase())&&(filter==='all'||filter==='mixed'&&i.success>0&&i.success<1||filter==='failed'&&i.success===0||filter==='solved'&&i.success===1)).sort((a,b)=>(b.gap??-2)-(a.gap??-2)||a.success-b.success):[];
  const choose=(cap:string)=>{setSelected(cap);setShown(25);setOpen(null);};
  const saturated=results.filter(r=>r.h&&r.h.allCorrect/r.h.n>0.5).map(r=>capLabel(r.cap));
  const failedAll=results.reduce((s,r)=>s+(r.h?.allWrong??0),0);
  return <>
    <Head title="Benchmark Intelligence" description="Is the benchmark still telling models apart? Find saturated capabilities, mislabelled difficulty and cases worth a ground-truth review." actions={<AppLink href="/benchmarks" className="ins-btn">Methodology & coverage <ArrowUpRight size={15}/></AppLink>}/>
    <EvidenceStatus scope={scope}/>
    <div className="ins-summary four"><div><small>Comparable configurations</small><strong>{scope.decision.model_summaries.length}</strong></div><div><small>Excluded from aligned ranking</small><strong>{excluded.length}</strong></div><div><small>Cases per configuration</small><strong>{Object.values(scope.expected_cases).reduce((a,b)=>a+b,0)}</strong></div><div><small>Failed by every family</small><strong>{failedAll}</strong></div></div>
    {saturated.length>0&&<Note tone="warn">More than half of the cases are solved by every family in: {saturated.join(', ')}. These capabilities have limited power to separate the top configurations; add harder cases.</Note>}
    <Panel title="Saturation by capability" description="Family-balanced outcome on identical case IDs (each family weighs the same regardless of how many configurations it has). Click a capability to inspect its cases.">
      {results.some(r=>r.h)?<><div className="ins-legend"><span><i style={{background:'#9cbdae'}}/> Solved by all</span><span><i style={{background:'#557fa8'}}/> Discriminating (mixed)</span><span><i style={{background:'#ca8181'}}/> Failed by all</span></div><div className="ins-bar-list">{results.map(({cap,h})=>h?<button key={cap} className={'ins-health-row '+(selected===cap?'active':'')} onClick={()=>choose(cap)}><div className="ins-bar-label"><strong>{capLabel(cap)}</strong><small>{h.families} families · {h.n} cases · {percent(h.mixed/h.n)} discriminating</small></div><div className="ins-stacked">{[h.allCorrect,h.mixed,h.allWrong].map((n,i)=><i key={i} style={{width:n/h.n*100+'%',background:['#9cbdae','#557fa8','#ca8181'][i]}} title={String(n)}/>)}</div><div className="ins-health-counts">{h.allCorrect} solved by all · {h.mixed} mixed · {h.allWrong} failed by all</div></button>:<Empty key={cap}>{capLabel(cap)}: no aligned case evidence.</Empty>)}</div></>:<Empty>No case-level outcomes in this snapshot. Reproject original runs to measure saturation; aggregate scores alone cannot reveal which cases all models solve.</Empty>}
    </Panel>
    <Panel title={'Difficulty calibration · '+capLabel(selected)} description="Do the assigned difficulty labels match what models actually find hard? Success should fall from easy to challenge." actions={<CapSelect scope={scope} cap={selected} setCap={choose} all={false}/>}>
      {current?<><div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Difficulty</th><th>Cases</th><th>Empirical success</th></tr></thead><tbody>{Array.from(new Set(current.items.map(i=>i.difficulty))).map(d=>{const rows=current.items.filter(i=>i.difficulty===d);const s=rows.reduce((a,i)=>a+i.success,0)/rows.length;return <tr key={d}><td>{d}</td><td>{rows.length}</td><td><div className="ins-minibar wide"><i style={{width:s*100+'%',background:'#557fa8'}}/><span>{percent(s)}</span></div></td></tr>})}</tbody></table></div><Note>{current.configs} configurations, {current.families} family buckets. {current.families<2?'Single-family pilot; cannot infer cross-family saturation. ':''}All-correct cases may still be useful as reliability checks; all-failed cases merit ground truth review.</Note></>:<Empty>No validated empirical difficulty for this capability yet.</Empty>}
    </Panel>
    <Panel title={'Case discovery · '+capLabel(selected)} description="Cases sorted by how well they separate stronger from weaker families (leave-one-out top − bottom contrast; needs ≥ 4 families). Click a case to see every configuration's outcome.">
      <div className="ins-filters"><div className="ins-segment" role="group" aria-label="Case outcome">{[['mixed','Discriminating'],['failed','Failed by all'],['solved','Solved by all'],['all','All']].map(([v,t])=><button key={v} aria-pressed={filter===v} onClick={()=>{setFilter(v);setShown(25);}}>{t}</button>)}</div><label className="ins-search"><Search size={15}/><input aria-label="Search case ID" placeholder="Search case ID" value={query} onChange={e=>{setQuery(e.target.value);setShown(25);}}/></label><span className="ins-muted">{items.length} cases</span></div>
      {current?<div className="ins-table-scroll"><table className="ins-table ins-clickable"><thead><tr><th>Case ID</th><th>Difficulty</th><th>Family success</th><th>Discrimination Δ</th><th/></tr></thead><tbody>{items.slice(0,shown).flatMap(i=>{const isOpen=open===i.sample;return [<tr key={i.sample} className={isOpen?'selected':''} onClick={()=>setOpen(isOpen?null:i.sample)}><td><code>{i.sample}</code></td><td>{i.difficulty}</td><td><div className="ins-minibar"><i style={{width:i.success*100+'%',background:'#557fa8'}}/><span>{percent(i.success)}</span></div></td><td>{i.gap==null?'—':format(i.gap*100,1)+' pp'}</td><td>{isOpen?<ChevronDown size={14}/>:<ChevronRight size={14}/>}</td></tr>,
        isOpen?<tr key={i.sample+':detail'} className="ins-case-detail"><td colSpan={5}><div className="ins-case-grid">{models.map(m=>{const c=cells.find(x=>x.model_signature===m.model_signature)?.cases[i.sample];return c?<AppLink key={m.model_signature} href={errorsHref(m,selected,i.sample)} className="ins-case-item" style={{['--c' as string]:CATEGORY[c.category]?.color??'#999'}}><span>{shortLabel(m)}</span><b>{CATEGORY[c.category]?.name??c.category}</b><small>{finite(c.latency_ms)?format(c.latency_ms/1000,1)+' s':''}{finite(c.output_tokens)?' · '+c.output_tokens+' tok':''}{c.correct?'':' · open →'}</small></AppLink>:null;})}</div></td></tr>:null];})}</tbody></table>
        {items.length>shown&&<button className="ins-more" onClick={()=>setShown(n=>n+50)}>Show more · {items.length-shown} remaining</button>}</div>:<Empty>No sample-level evidence.</Empty>}
      <AppLink href={'/capabilities/'+selected}>Capability and dataset evidence →</AppLink>
    </Panel>
    <details className="ins-evidence"><summary>Coverage audit: {excluded.length} excluded configurations</summary>{excluded.map(c=><p key={c.model_signature}><strong>{configurationPresentation(c).label}</strong> · {c.matched_capabilities}/{c.expected_capabilities} aligned capabilities · {c.issues.map(i=>i.reason.replaceAll('_',' ')).join(', ')}</p>)}</details>
  </>;
}

export function InsightsPage({view}:{view:'landscape'|'comparison'|'reliability'|'intelligence'}){
  const {scope:base,filters,setFilters}=useInsightScope();
  const candidate=useMemo(()=>filters.capabilities.length===1?capabilityScope(base,rawOverview,filters.capabilities[0]):base,[base,filters.capabilities]);
  const result=useMemo(()=>filterScope(candidate,filters),[candidate,filters]);
  const {scope}=result;
  // Preserve local plot controls while shared filters change; reset between distinct suites.
  return <div className="ins-page"><InsightFilterBar key={base.scope} base={base} candidate={candidate} filters={filters} setFilters={setFilters} result={result}/>
    <div className="ins-page" key={'view:'+base.scope}>{view==='landscape'?<Landscape scope={scope} archiveScope={base} filters={filters} caseSlice={result.caseSlice}/>:view==='comparison'?<><Comparison scope={scope} caseSlice={result.caseSlice}/><ArchiveComparison/></>:view==='reliability'?<Reliability scope={scope}/>:<BenchmarkIntelligence scope={scope}/>}</div></div>;
}

