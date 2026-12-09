// Public fixture only. Never project arbitrary local text, findings, or logs.
import {evidence} from "./evidence.js";
export const COMPARE = ["nemotron-nano-4b-q8","qwen3.5-9b-q4km"];
export const ALLOWED_CASES = Object.freeze([
  "hc01-pos","hc01-neg","hc02-pos","hc02-neg","hc03-pos","hc03-neg","hc04-pos","hc04-neg","hc05-pos","hc05-neg",
  "gc03-pos","gc03-neg","fc03-pos","fc03-neg","lc04-pos","lc04-neg",
]);
const allow=new Set(ALLOWED_CASES);
function check(ok,message){if(!ok)throw Error(message);}
const validSpan=(text,s)=>Number.isInteger(s?.start)&&Number.isInteger(s?.end)&&s.start>=0&&s.end>s.start&&s.end<=text.length&&text.slice(s.start,s.end)===s.value;
function coverage(text,spans){
  const flags=Array(text.length).fill(false);
  for(const s of spans){if(!validSpan(text,s))return null;for(let i=s.start;i<s.end;i++)flags[i]=true;}
  return flags;
}
function segments(gold,pred){
  const out=[];
  for(let i=0;i<gold.length;i++){
    const kind=gold[i]?(pred[i]?"protected":"missed"):(pred[i]?"extra":"plain");
    if(out.at(-1)?.kind===kind)out.at(-1).end=i+1;
    else out.push({start:i,end:i+1,kind});
  }
  return out;
}
function expectedGold(fixture){
  const spans=[];
  for(const e of fixture.entities){
    const start=fixture.text.indexOf(e.value);
    if(start<0||fixture.text.indexOf(e.value,start+1)>=0)return null;
    spans.push({...e,start,end:start+e.value.length});
  }
  return spans;
}
const signature=spans=>spans.map(s=>[s.start,s.end,s.pii_type,s.value].join(":")).sort().join("|");
export function projectCase(fixture,doc){
  if(!allow.has(fixture?.id)||!doc||doc.textStatus!=="verified"||doc.text!==fixture.text||
     typeof fixture.text!=="string"||fixture.text.length>160||!Array.isArray(fixture.entities)||
     fixture.human_reviewed!==false||fixture.gold_version!=="challenge_v0.1"||!Array.isArray(doc.gold))return null;
  const expected=expectedGold(fixture);
  if(!expected||signature(expected)!==signature(doc.gold))return null;
  const gold=coverage(fixture.text,expected);
  if(!gold)return null;
  const variants=[];
  for(const model of COMPARE){
    const raw=doc.models?.[model];
    if(raw?.valid!==true||!Array.isArray(raw.redactions)||raw.redactionsCount!==raw.redactions.length)return null;
    const pred=coverage(fixture.text,raw.redactions);
    if(!pred)return null;
    const parts=segments(gold,pred);
    const count=kind=>parts.filter(p=>p.kind===kind).reduce((n,p)=>n+p.end-p.start,0);
    variants.push({model,parts,missed:count("missed"),extra:count("extra"),protected:count("protected")});
  }
  const [a,b]=variants;
  // Character coverage, not span precision. The actual mask may be partial.
  const disagreement=variants[0].parts.map(p=>[p.start,p.end,p.kind]).toString()!==variants[1].parts.map(p=>[p.start,p.end,p.kind]).toString();
  return {id:fixture.id,profile:fixture.profile,text:fixture.text,variants,
    gold:segments(gold,Array(gold.length).fill(false)),
    score:Math.abs(a.missed-b.missed)*2+Math.abs(a.extra-b.extra)+Number(disagreement)*10,
    disagreement};
}
export function selectCases(candidates){
  const ordered=[...candidates].filter(c=>c.disagreement).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
  const result=[];
  // Prefer a concrete leak, then an unnecessary mask, then a different domain.
  const choose=predicate=>{const c=ordered.find(c=>!result.includes(c)&&predicate(c));if(c)result.push(c);};
  choose(c=>c.profile==="healthcare"&&c.variants.some(v=>v.missed>0));
  choose(c=>c.variants.some(v=>v.extra>0)&&c.gold.every(p=>p.kind==="plain"));
  choose(c=>!result.some(r=>r.profile===c.profile));
  while(result.length<3){const n=result.length;choose(()=>true);if(n===result.length)break;}
  return result.slice(0,3);
}
export function projectMeasuredRun(detail,fixtures){
  const m=detail?.manifest,s=detail?.summary;
  check(s?.source==="suite"&&s.status==="complete"&&m?.run_id===evidence.runId&&
    m.benchmark_commit===evidence.benchmarkCommit&&m.evaluation_schema==="redactguard-evaluation-v3"&&
    m.kind==="quality"&&m.cases===evidence.cases&&
    String(m.dataset).replaceAll("\\","/").endsWith("data/challenge/cases.jsonl"),"Exact reviewed Hard Cases run not found");
  check(Array.isArray(m.models)&&m.models.length===evidence.rows.length&&new Set(m.models).size===m.models.length&&evidence.rows.every(r=>m.models.includes(r.model)),"Run model matrix mismatch");
  for(const r of evidence.rows){
    const x=detail.metrics?.[r.model];
    check(x?.status==="ok"&&x.quality_available===true&&x.cases===evidence.cases&&x.evaluated_cases+x.inference_failures===evidence.cases&&
      [[x.system_leakage_rate,r.leakage],[x.precision,r.precision],[x.system_pii_recall,r.recall]].every(([a,b])=>Number.isFinite(a)&&Math.abs(a-b)<1e-10),"Reviewed aggregate mismatch");
  }
  const candidates=fixtures.map(f=>projectCase(f,detail.docSpans?.[f.id])).filter(Boolean);
  const cases=selectCases(candidates);
  check(cases.length>=3,"Fewer than three verified, different model outputs in approved synthetic cases. No illustrative substitution.");
  return {version:2,runId:evidence.runId,sourceBlob:evidence.sourceBlob,cases:candidates.map(({score,...c})=>c),selected:cases.map(c=>c.id)};
}
