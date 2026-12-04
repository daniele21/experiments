// MCB adapter imports the same pure evidence logic as the dashboard.
import {cockpitDatasets,cockpitMetricValue} from "../../../../experiments/model-capability-benchmark/dashboard/src/components/compareCockpitLogic.ts";
import {editorialTasks,scatterContext,contextStatus,contextNeighbor,observedDifferences,chartLabel,taskPresentationLabel,taskPresentationHeadline} from "../../../../experiments/model-capability-benchmark/dashboard/src/components/presentationLogic.ts";
import {getHardwareComparability,peakAttribution} from "../../../../experiments/model-capability-benchmark/dashboard/src/components/hardwareEvidence.ts";
import {validateNarrative,resolveNarrative} from "../narrative.mjs";
import {check,keys,digest} from "../editorial-compiler.mjs";

const VIEWS={
  latency:{purpose:"Observed quality versus P50 latency",minSeconds:5,weight:3,interactions:["model hover"],requires:"quality and latency for selected models"},
  frontier:{purpose:"Observed local deployment context",minSeconds:9,weight:5,interactions:["model hover","efficient points","connect frontier","optional zoom and adjacent point"],requires:"same reported quality/result policy and measured local points"},
  memory:{purpose:"Quality versus peak process RSS",minSeconds:5,weight:3,interactions:["model hover"],requires:"quality and RSS for selected models"},
  capabilities:{purpose:"Task-specific observed contrasts",minSeconds:3,weight:2,interactions:["task spotlight","optional task list focus"],requires:"shared same-metric scores, aligned signatures and equal positive counts"},
  metrics:{purpose:"Aggregate metrics, including failures",minSeconds:4,weight:2,interactions:[],requires:"at least one measured metric across all selected models"},
  resources:{purpose:"Sampled peak process RSS and host provenance",minSeconds:4,weight:2,interactions:[],requires:"RSS for all selected models"},
  evidence:{purpose:"Coverage and comparison limitations",minSeconds:3,weight:1,interactions:[],requires:"task evidence; explicit opt-in"}
};
const ANGLES={
  deployment_tradeoff:["frontier","capabilities","resources"],
  capability_strengths:["capabilities","latency","resources"],
  reasoning_cost:["capabilities","latency","resources"],
  architecture_tradeoff:["latency","capabilities","resources"],
  reliability:["metrics","capabilities","latency"],
  memory_efficiency:["memory","resources","capabilities"],
};
// Quantitative headlines are generated, never trusted from arbitrary text.
const CLAIMS={
  task_delta:({view,row,selected},style)=>{
    if(view!=="capabilities"||selected.length!==2||!row?.sameMetric||!row.equalSampleCounts||!row.signatureAligned||row.values.some(v=>v==null))return null;
    const value=row.values[1]-row.values[0],name=chartLabel(selected[value>=0?1:0]);
    return {value,tolerance:.05,unit:"percentage points on normalized score scale",headline:Math.abs(value)<.05?"Observed scores tied":style==="descriptive"?taskPresentationHeadline(row,selected):name+" leads by "+Math.abs(value).toFixed(1)+" pts",reference:selected[0].model_key,compared:selected[1].model_key,task:row.key};
  },
  latency_ratio:({view,selected},style)=>{
    if(view!=="latency"||selected.length!==2)return null;
    const a=cockpitMetricValue(selected[0],"speed"),b=cockpitMetricValue(selected[1],"speed");
    if(a==null||b==null)return null;
    const value=b/a;
    const headline=value>=1.005?chartLabel(selected[1])+" takes "+value.toFixed(2)+"× as long (P50)":value<=.995?chartLabel(selected[1])+" takes "+value.toFixed(2)+"× the P50 time":"Similar observed P50 latency";
    return {value,tolerance:.005,unit:"B/A observed P50 ratio",headline,reference:selected[0].model_key,compared:selected[1].model_key};
  },
  memory_difference:({view,selected},style)=>{
    if(view!=="resources"||selected.length!==2)return null;
    const a=cockpitMetricValue(selected[0],"memory"),b=cockpitMetricValue(selected[1],"memory");
    if(a==null||b==null)return null;
    const value=(b/a-1)*100;
    const headline=style==="concise"&&Math.abs(value)<=5?"Similar observed peak process RSS":chartLabel(selected[1])+": "+Math.abs(value).toFixed(1)+"% "+(value<0?"lower":"higher")+" peak RSS";
    return {value,tolerance:.05,unit:"B relative to A (%)",headline,reference:selected[0].model_key,compared:selected[1].model_key,similarityThresholdPercent:5};
  }
};
const FOCUS={quality:"metrics",latency:"latency",memory:"resources",capabilities:"capabilities",reliability:"metrics",frontier:"frontier"};
const modelKey=k=>typeof k==="string"&&/^[A-Za-z0-9_.:/@+\-]{1,160}$/.test(k);
const panel={testId:"mcb-presentation"};
const wait=target=>({type:"wait-visible",target});
const guard={type:"reject-visible",target:{testId:"presentation-fixture"}};
const point=(model,i)=>({css:'[data-selected-slot="'+["A","B","C"][i]+'"][data-model-key='+JSON.stringify(model.model_key)+']'});
const taskTarget=r=>({testId:"clean-task-"+r.key});
function payload(source){
  check(source&&source.fixture!==true&&source.decision,"No real projected MCB decision snapshot. Rebuild/export results first.");
  const d=source.decision;
  check(Array.isArray(d.model_summaries)&&d.model_summaries.length>=2&&Array.isArray(d.dataset_summaries),"Missing decision summaries");
  const models=d.model_summaries;
  check(models.every(m=>modelKey(m.model_key)&&typeof m.model_signature==="string"&&m.model_signature.length>0&&m.model_signature.length<=180),"Invalid model identity in decision snapshot");
  check(new Set(models.map(m=>m.model_key)).size===models.length&&new Set(models.map(m=>m.model_signature)).size===models.length,"Ambiguous model keys or signatures in decision snapshot");
  return d;
}
function sourceDigest(source){return digest({decision:payload(source),result_view:source.result_view??"standard"});}
function modelInfo(m){
  const peak=peakAttribution(m);
  const generation=Object.fromEntries(["temperature","top_p","top_k","max_tokens","max_output_tokens","reasoning_effort","thinking","enable_thinking","seed"].flatMap(key=>{const value=m.generation_parameters?.[key];return ["number","boolean","string"].includes(typeof value)?[[key,value]]:[]}));
  return {key:m.model_key,editorialLabel:chartLabel(m),signature:m.model_signature,family:m.family??null,parametersB:m.parameters_b??null,quantization:m.quantization??null,runtime:m.runtime_key??null,deployment:m.deployment,qualityPolicy:m.quality_policy_id,resultPolicy:m.result_policy??"standard",quality:cockpitMetricValue(m,"quality"),latencyP50Ms:cockpitMetricValue(m,"speed"),peakRssBytes:cockpitMetricValue(m,"memory"),failureRate:cockpitMetricValue(m,"reliability"),observedCases:m.observed_case_count,capabilityCoverage:[m.quality_coverage_capabilities,m.quality_total_capabilities],observedDatasetIds:[m.quality_coverage_datasets,m.quality_total_datasets],currentRunIds:m.current_run_ids??[],latestCompletedAt:m.latest_completed_at_utc??null,tags:Array.isArray(m.tags)?m.tags.filter(t=>typeof t==="string"):[],generation,peakHardware:{cpu:peak.environment?.cpu_model??null,machine:peak.environment?.machine??null,totalMemoryBytes:peak.environment?.total_memory_bytes??null,scope:m.resource_summary?.scope??null,provenance:peak.provenance}};
}
function catalog(source){
  const d=payload(source);
  return {version:1,experiment:"mcb",sourceDigest:sourceDigest(source),resultView:source.result_view??"standard",models:d.model_summaries.map(modelInfo),tasks:d.dataset_summaries.map(r=>({model:r.model_key,signature:r.model_signature,key:r.capability_id+"::"+r.dataset_id,metric:r.primary_metric,score:r.normalized_quality_score,cases:r.sample_count})),visuals:VIEWS,editorialAngles:ANGLES,narrativeClaims:Object.keys(CLAIMS),limitations:["Observed aggregate scores may use different case sets, lineage or coverage.","Same metric and equal counts do not prove matched case IDs.","P50 and peak process RSS are not hardware-normalized.","RSS is not total unified memory."]};
}
function validateBrief(b){
  check(Array.isArray(b.models)&&[2,3].includes(b.models.length)&&b.models.every(modelKey)&&new Set(b.models).size===b.models.length,"Select 2 or 3 distinct exact model keys (A is reference)");
  check(Object.hasOwn(ANGLES,b.editorial_angle)||b.editorial_angle==="custom","Unknown editorial angle");
  check(b.focus===undefined||(Array.isArray(b.focus)&&b.focus.length>0&&b.focus.length<=6&&b.focus.every(f=>Object.hasOwn(FOCUS,f))),"Unknown focus");
  if(b.scenes!==undefined){
    check(Array.isArray(b.scenes)&&b.scenes.length>0&&b.scenes.length<=8,"Specify 1–8 semantic scenes");
    for(const s of b.scenes){
      keys(s,["view","weight","tasks","neighbor","zoom","detail","role","message","emphasis"],"semantic scene");
      check(Object.hasOwn(VIEWS,s.view),"Unknown visual: "+s.view);
      validateNarrative(s,CLAIMS);
      check(s.weight===undefined||(Number.isFinite(s.weight)&&s.weight>=.1&&s.weight<=20),"Invalid scene weight");
      check(s.tasks===undefined||(s.view==="capabilities"&&Array.isArray(s.tasks)&&s.tasks.length>0&&s.tasks.length<=4&&new Set(s.tasks).size===s.tasks.length&&s.tasks.every(t=>typeof t==="string"&&t.length<=180)),"Invalid task selection");
      check(s.detail===undefined||(s.view==="capabilities"&&["spotlight","list"].includes(s.detail)),"Invalid task detail mode");
      check(["neighbor","zoom"].every(k=>s[k]===undefined||(s.view==="frontier"&&typeof s[k]==="boolean")),"Invalid frontier option");
    }
  }else check(b.editorial_angle!=="custom","Custom angle requires scenes");
}
function plan(brief,source,catalog){
  const d=payload(source),field=[...d.model_summaries].sort((a,b)=>(b.overall_quality_score??-1)-(a.overall_quality_score??-1));
  const selected=brief.models.map(k=>{const m=field.find(m=>m.model_key===k);check(m,"Model not found in CURRENT snapshot: "+k);return m;});
  const report=cockpitDatasets(selected,d.dataset_summaries),ranked=editorialTasks(report.datasets);
  const supported=ranked.filter(r=>r.sameMetric&&r.equalSampleCounts&&r.signatureAligned);
  const context=scatterContext(field,selected,"speed");
  const adjacent=selected.length===2?contextNeighbor(context,selected[1].model_signature,"lower"):undefined;
  const neighbor=adjacent&&!selected.some(m=>m.model_signature===adjacent.model.model_signature)?adjacent:null;
  const measured=metric=>selected.every(m=>cockpitMetricValue(m,metric)!=null);
  const has=(view)=>view==="frontier"?context.eligible:view==="latency"?measured("quality")&&measured("speed"):view==="memory"?measured("quality")&&measured("memory"):view==="resources"?measured("memory"):view==="capabilities"?supported.length>0:view==="evidence"?report.union>0:["quality","speed","reliability"].some(measured);
  const explicit=brief.scenes!==undefined;
  const requested=explicit?brief.scenes:[...new Set(brief.focus?brief.focus.map(f=>FOCUS[f]):ANGLES[brief.editorial_angle])].map(view=>({view}));
  const skipped=[],scenes=[],decisions=[];
  const path=(view,extra={})=>"/compare?"+new URLSearchParams({modelA:selected[0].model_key,modelB:selected[1].model_key,...(selected[2]?{modelC:selected[2].model_key}:{}),presentation:view,clean:"1",...extra}).toString();
  const camera={type:"element",target:panel};
  const pairDiff=selected.length===2?observedDifferences(selected[1],selected[0]):null;
  const headlineFor=view=>{
    if(view==="latency"&&pairDiff?.latencyPercent!=null&&Math.abs(pairDiff.latencyPercent)>=.1)return chartLabel(selected[1])+": "+Math.abs(pairDiff.latencyPercent).toFixed(1)+"% "+(pairDiff.latencyPercent<0?"lower":"higher")+" observed P50";
    if(view==="memory")return "Quality vs sampled process RSS";
    if(view==="metrics"&&brief.editorial_angle==="reliability")return "Observed failures and quality";
    return null;
  };
  const baseGuards=(view)=>[wait({css:'[data-testid="mcb-presentation"][data-clean="true"][data-view="'+view+'"]'}),guard,...selected.map((m,i)=>wait({css:'[data-testid="mcb-presentation"][data-model-'+["a","b","c"][i]+'='+JSON.stringify(m.model_key)+']'}))];
  function add(view,url,title,minSeconds,weight,guards,actions,evidence,narrative){
    const id=view+"-"+(scenes.length+1);
    decisions.push({id,view,title,evidence,minSeconds,...(narrative?{narrative}:{})});
    const preferredSeconds=view==="capabilities"?(evidence.detail==="spotlight"?4.5:5):view==="resources"?4.5:view==="latency"||view==="memory"?minSeconds+2:view==="frontier"?minSeconds+2:minSeconds+1;
    scenes.push({minFrames:minSeconds*25,preferredFrames:Math.round(preferredSeconds*25),weight,build:frames=>({id,title,frames,setup_actions:[{type:"navigate",path:url},...baseGuards(view==="frontier"?"latency":view),...guards],recorded_actions:actions(frames),camera,overlays:[]})});
  }
  for(const spec of requested){
    let view=spec.view;
    if(!has(view)){
      if(explicit)throw Error("Insufficient evidence for requested view "+view+": "+VIEWS[view].requires);
      if(view==="frontier"&&has("latency")&&!decisions.some(s=>s.view==="latency")){
        skipped.push({view,reason:context.reason+" Using descriptive latency scatter instead."});view="latency";
      }else{skipped.push({view,reason:VIEWS[view].requires});continue;}
    }
    const weight=spec.weight??VIEWS[view].weight;
    if(view==="capabilities"){
      let tasks=spec.tasks?spec.tasks.map(key=>{const row=supported.find(r=>r.key===key);check(row,"Unsupported task evidence: "+key);return row;}):supported.slice(0,2);
      if(!spec.tasks&&brief.editorial_angle==="reasoning_cost"){
        const math=supported.find(r=>/math|reasoning/i.test(r.capability+" "+r.dataset));
        if(math)tasks=[math,...tasks.filter(r=>r.key!==math.key)].slice(0,2);
        else skipped.push({view:"reasoning-specific task",reason:"No aligned math/reasoning task. Showing observed task contrasts without attributing them to reasoning."});
      }
      for(const row of tasks){
        const index=ranked.findIndex(r=>r.key===row.key);
        const spotlight=(spec.detail??"spotlight")==="spotlight";
        const narrative=resolveNarrative(spec,CLAIMS,{view,row,selected});
        const headline=narrative.headline??taskPresentationHeadline(row,selected).slice(0,80);
        const url=path("capabilities",{page:String(Math.floor(index/4)),task:row.key,headline,...(spotlight?{spotlight:"1"}:{})});
        const guards=[wait(taskTarget(row)),...(spotlight?[wait({css:'[data-testid="clean-capabilities"][data-spotlight="true"]'})]:[{type:"hover",target:taskTarget(row)}])];
        add(view,url,taskPresentationLabel(row)+" · observed contrast",3,weight/tasks.length,guards,()=>[],{task:row,detail:spotlight?"spotlight":"list",claim:"Observed same-metric scores, equal counts; case IDs and lineage not verified."},narrative);
      }
    }else if(view==="latency"||view==="memory"||view==="frontier"){
      const frontier=view==="frontier",chart=frontier?"latency":view;
      const useNeighbor=frontier&&(spec.neighbor??true)&&Boolean(neighbor);
      const zoom=frontier&&(spec.zoom??useNeighbor);
      if(frontier&&spec.neighbor===true&&!neighbor)throw Error("Requested adjacent frontier configuration is unavailable");
      if(frontier&&(spec.neighbor??true)&&!neighbor)skipped.push({view:"frontier-neighbor",reason:"No distinct lower-latency non-dominated neighbor for B."});
      const min=frontier?(useNeighbor?13:zoom?11:9):selected.length===3?7:5;
      const narrative=resolveNarrative(spec,CLAIMS,{view,selected});
      const headline=narrative.headline??headlineFor(view);
      const url=path(chart,frontier?{context:"1"}:headline?{headline:headline.slice(0,80),...(narrative.emphasis?{emphasis:narrative.emphasis}:{})}:{});
      const guards=selected.map((m,i)=>wait(point(m,i)));
      if(frontier)guards.push(wait({css:'[data-testid="presentation-scatter-speed"][data-context-eligible="true"][data-frontier-visible="false"]'}));
      add(view,url,frontier?"Observed deployment trade-offs":VIEWS[view].purpose,min,weight,guards,frames=>{
        const at=t=>Math.round((frames-1)*t);
        const out=[{type:"hover",target:point(selected[0],0),startFrame:at(.09)}];
        const move=(from,to,start,end)=>out.push({type:"hover",from,target:to,startFrame:at(start),endFrame:at(end)});
        move(point(selected[0],0),point(selected[1],1),frontier ? .27:.45,frontier ? .32:.54);
        if(selected.length===3)move(point(selected[1],1),point(selected[2],2),frontier ? .38:.73,frontier ? .43:.82);
        if(frontier){
          out.push({type:"click",target:{testId:"context-frontier-points"},startFrame:at(.48)},{type:"click",target:{testId:"context-frontier-toggle"},startFrame:at(.58)});
          if(zoom)out.push({type:"click",target:{testId:"context-zoom-toggle"},startFrame:at(.68)});
          if(useNeighbor){
            out.push({type:"hover",target:point(selected[1],1),startFrame:at(.75)});
            move(point(selected[1],1),{css:'[data-context-neighbor="lower"]:not([data-selected-slot])[data-model-key='+JSON.stringify(neighbor.model.model_key)+']'},.85,.9);
          }
        }
        return out;
      },{models:selected.map(modelInfo),...(frontier?{cohortSize:context.points.length,efficientCount:context.efficient.length,status:selected.map(m=>contextStatus(context,m.model_signature)),neighbor:useNeighbor?modelInfo(neighbor.model):null}:{}),claim:"Observed trade-off only; not a controlled deployment ranking."},narrative);
    }else{
      const narrative=resolveNarrative(spec,CLAIMS,{view,selected});
      const headline=narrative.headline??headlineFor(view);
      add(view,path(view,headline?{headline:headline.slice(0,80),...(narrative.emphasis?{emphasis:narrative.emphasis}:{})}:{}),VIEWS[view].purpose,VIEWS[view].minSeconds,weight,[],()=>[],{models:selected.map(modelInfo),...(view==="resources"?{hardware:getHardwareComparability(selected)}:{}),...(view==="evidence"?{shared:report.shared,union:report.union,scoredByModel:report.scoredByModel}:{}),claim:view==="resources"?"Sampled process RSS; not total unified memory.":"Observed benchmark evidence."},narrative);
    }
  }
  check(scenes.length>0,"No supported visuals for this brief");
  check(scenes.length<=20,"Too many compiled scenes");
  return {scenes,path:path("latency"),decision:{angle:brief.editorial_angle,editorialNote:brief.editorial_note??null,models:selected.map(modelInfo),observedDifferences:selected.length===2?observedDifferences(selected[1],selected[0]):null,coverage:{union:report.union,shared:report.shared,aligned:report.sharedAligned,scoredByModel:report.scoredByModel},selectedScenes:decisions,skipped,limitations:[...catalog.limitations,...(["reasoning_cost","architecture_tradeoff"].includes(brief.editorial_angle)?["The editorial angle does not establish a causal reasoning or architecture effect; validate configuration metadata and controlled conditions separately."]:[])]}};
}
async function verifyLive(page,expected){
  const source=await page.evaluate(()=>window.__MCB_DASHBOARD_DATA__?.overview??window.__MCB_OVERVIEW__??null);
  check(sourceDigest(source)===expected,"MCB snapshot changed since compilation. Recompile from the current overview.json.");
}
export const mcbAdapter={id:"mcb",origin:"http://127.0.0.1:5175",catalog,validateBrief,plan,verifyLive};
