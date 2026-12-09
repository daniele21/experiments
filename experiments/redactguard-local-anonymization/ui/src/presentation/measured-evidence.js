// Public fixture only. Never project arbitrary local text, findings, or logs.
import {evidence} from "./evidence.js";
export const COMPARE = Object.freeze(evidence.rows.map(r=>r.model));
export const CASE_SLOTS = Object.freeze([
  {profile:"healthcare",kind:"private",label:"Healthcare · clinical record"},
  {profile:"healthcare",kind:"public",label:"Healthcare · public knowledge"},
  {profile:"financial",kind:"any",label:"Finance"},
  {profile:"legal",kind:"any",label:"Legal"},
  {profile:"general",kind:"any",label:"Personal data"},
]);
export const ALLOWED_CASES = Object.freeze([
  "hc01-pos","hc01-neg","hc02-pos","hc02-neg","hc03-pos","hc03-neg","hc04-pos","hc04-neg","hc05-pos","hc05-neg",
  "gc01-pos","gc01-neg","gc02-pos","gc02-neg","gc03-pos","gc03-neg","gc06-pos",
  "fc01-pos","fc02-pos","fc02-neg","fc03-pos","fc03-neg","fc06-pos",
  "lc01-pos","lc01-neg","lc02-pos","lc02-neg","lc04-pos","lc04-neg",
]);
// Vocabulary from the benchmark's pinned config/profiles.yaml. Never present
// arbitrary model-generated labels or substitute gold categories for predictions.
export const PII_LABELS=Object.freeze({
  private_person:"Person name",private_email:"Email address",private_phone:"Phone number",
  private_address:"Personal address",private_date:"Private date",private_url:"Private link",
  account_number:"Record / account ID",personal_demographic:"Demographic data",secret:"Confidential credential",
  health_condition:"Health condition",health_treatment:"Medical treatment",health_lab_result:"Lab result",
  personal_measurement:"Body measurement",lifestyle_info:"Lifestyle information",
});
function safeType(value){return typeof value==="string"&&Object.hasOwn(PII_LABELS,value)?value:"unclassified";}
export function typeLabels(spans){return [...new Set(spans.map(s=>safeType(s.pii_type)))].map(t=>PII_LABELS[t]??"Unclassified");}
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
function projectVerifiedFixture(fixture,doc,models=COMPARE,version="challenge_v0.1"){
  if(!doc||doc.textStatus!=="verified"||doc.text!==fixture.text||
     typeof fixture.text!=="string"||fixture.text.length>160||!Array.isArray(fixture.entities)||
     fixture.human_reviewed!==false||fixture.gold_version!==version||!Array.isArray(doc.gold))return null;
  const expected=expectedGold(fixture);
  if(!expected||signature(expected)!==signature(doc.gold))return null;
  const gold=coverage(fixture.text,expected);
  if(!gold)return null;
  const variants=[];
  for(const model of models){
    const raw=doc.models?.[model];
    if(raw?.valid!==true||!Array.isArray(raw.redactions)||raw.redactionsCount!==raw.redactions.length)return null;
    const pred=coverage(fixture.text,raw.redactions);
    if(!pred)return null;
    const parts=segments(gold,pred);
    const count=kind=>parts.filter(p=>p.kind===kind).reduce((n,p)=>n+p.end-p.start,0);
    const findings=raw.redactions.map(s=>({start:s.start,end:s.end,pii_type:safeType(s.pii_type)}));
    // Match exact typed spans first, then typed overlaps (benchmark v3).
    const remainingGold=new Set(expected.map((_,i)=>i)),remainingPred=new Set(findings.map((_,i)=>i));
    for(const exact of [true,false]){
      for(const i of [...remainingPred]){
        const p=findings[i];
        const j=[...remainingGold].find(j=>{
          const g=expected[j];
          return p.pii_type===g.pii_type&&(exact?p.start===g.start&&p.end===g.end:p.start<g.end&&g.start<p.end);
        });
        if(j!==undefined){remainingGold.delete(j);remainingPred.delete(i);}
      }
    }
    variants.push({model,parts,findings,detectedTypes:typeLabels(findings),unmatchedTypes:remainingGold.size+remainingPred.size,
      missed:count("missed"),extra:count("extra"),protected:count("protected")});
  }
  // Privacy-first ranking is explicitly case-level; never call it global precision.
  const sorted=[...variants].sort((a,b)=>a.missed-b.missed||a.extra-b.extra||a.model.localeCompare(b.model));
  const best=sorted[0];
  const peers=sorted.filter(v=>v.missed===best.missed&&v.extra===best.extra);
  const contrast=[...sorted].reverse().find(v=>v.missed!==best.missed||v.extra!==best.extra)??sorted[1]??best;
  const disagreement=variants.some(v=>JSON.stringify(v.parts)!==JSON.stringify(best.parts));
  return {id:fixture.id,profile:fixture.profile,text:fixture.text,variants,
    displayed:[contrast.model,best.model],bestModels:peers.map(v=>v.model),
    kind:gold.some(Boolean)?"private":"public",
    gold:segments(gold,Array(gold.length).fill(false)),expectedTypes:typeLabels(expected),
    score:Math.abs(contrast.missed-best.missed)*2+Math.abs(contrast.extra-best.extra)+Number(disagreement)*10,
    disagreement};
}
// Only allowlisted text may reach the showcase. Domain aggregation uses all
// pinned fixtures internally and returns counts only, never their text.
export function projectCase(fixture,doc){
  return allow.has(fixture?.id)?projectVerifiedFixture(fixture,doc):null;
}
export const DOMAINS=Object.freeze(["healthcare","financial","legal","general"]);
export function summarizeDomains(fixtures,docs){
  return DOMAINS.map(profile=>{
    const expected=fixtures.filter(f=>f.profile===profile);
    const verified=expected.map(f=>projectVerifiedFixture(f,docs?.[f.id])).filter(Boolean);
    const rows=COMPARE.map(model=>{
      const variants=verified.map(c=>c.variants.find(v=>v.model===model));
      return {model,clean:variants.filter(v=>v.missed===0&&v.extra===0).length,
        exposureCases:variants.filter(v=>v.missed>0).length,
        extraCases:variants.filter(v=>v.extra>0).length};
    });
    return {profile,expected:expected.length,verified:verified.length,rows};
  });
}
export function matchesSlot(c,slot){
  return c?.profile===slot.profile&&(slot.kind==="any"||c.kind===slot.kind);
}
export function validSelection(candidates,ids){
  return Array.isArray(ids)&&ids.length===CASE_SLOTS.length&&new Set(ids).size===ids.length&&
    ids.every((id,i)=>matchesSlot(candidates.find(c=>c.id===id),CASE_SLOTS[i]));
}
export function selectCases(candidates){
  const ranked=[...candidates].sort((a,b)=>b.score-a.score||a.text.length-b.text.length||a.id.localeCompare(b.id));
  const picked=[];
  for(const slot of CASE_SLOTS){
    const choices=ranked.filter(c=>matchesSlot(c,slot)&&!picked.includes(c));
    // For non-medical sectors prefer a private record when differences are equally informative.
    choices.sort((a,b)=>Number(b.disagreement)-Number(a.disagreement)||b.score-a.score||Number(b.kind==="private")-Number(a.kind==="private")||a.text.length-b.text.length||a.id.localeCompare(b.id));
    if(choices[0])picked.push(choices[0]);
  }
  return picked;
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
  check(validSelection(candidates,cases.map(c=>c.id)),"Missing verified case evidence for one or more sector slots. No illustrative substitution.");
  const domains=summarizeDomains(fixtures,detail.docSpans);
  return {version:5,runId:evidence.runId,sourceBlob:evidence.sourceBlob,domains,cases:candidates.map(({score,...c})=>c),selected:cases.map(c=>c.id)};
}

// Server-only caller must verify the public fixture blob before invoking this.
export function projectResearchCase(fixture,records,version){
  const variants=[];
  for(const {model,doc,runId} of records){
    const projected=projectVerifiedFixture(fixture,doc,[model],version);
    if(!projected)return null;
    variants.push({...projected.variants[0],runId});
  }
  if(variants.length<2)return null;
  const ranked=[...variants].sort((a,b)=>a.missed-b.missed||a.extra-b.extra||a.unmatchedTypes-b.unmatchedTypes||a.model.localeCompare(b.model));
  const best=ranked[0],worst=ranked.at(-1);
  return {id:fixture.id,profile:fixture.profile,text:fixture.text,kind:fixture.entities.length?"private":"public",expectedTypes:typeLabels(fixture.entities),variants:ranked,score:(worst.missed-best.missed)*2+Math.abs(worst.extra-best.extra)+Math.abs(worst.unmatchedTypes-best.unmatchedTypes)};
}
