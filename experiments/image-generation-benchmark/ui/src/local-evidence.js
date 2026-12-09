// The editorial card is opt-in. Metrics are derived from matched successful
// stages of the actual run, never from selected hero shots or hard-coded times.
const median=values=>{const a=[...values].sort((a,b)=>a-b),i=Math.floor(a.length/2);return a.length%2?a[i]:(a[i-1]+a[i])/2;};
export function buildLocalEvidence({runId,pairs,rows,manifest,hardware}){
  if(hardware?.runId!==runId||typeof hardware?.computer!=="string"||!hardware.computer.trim()||
     hardware.computer.length>32||!Number.isInteger(hardware.memoryGiB)||hardware.memoryGiB<1)
    throw Error("Provide run-bound hardware evidence (computer, memoryGiB, runId)");
  if(manifest?.parameters?.profile!=="highres_showcase")throw Error("Evidence card requires highres_showcase");
  const prompts=manifest.parameters.prompt_ids;
  if(!Array.isArray(prompts)||prompts.length!==10||new Set(prompts).size!==10||manifest.parameters.outputs_per_prompt!==1)
    throw Error("Expected complete ten-prompt showcase");
  if(!Array.isArray(rows)||rows.length!==60||pairs.length!==20)throw Error("Incomplete showcase evidence");
  const byId=new Map(rows.map(r=>[r.artifact_id,r]));
  if(byId.size!==rows.length)throw Error("Duplicate evidence artifact");
  const seen=new Set(),samples=[];
  for(const p of pairs){
    const key=p.model+":"+p.promptId;
    if(seen.has(key)||!["flux","qwen"].includes(p.model)||!prompts.includes(p.promptId))throw Error("Unexpected evidence cohort");
    seen.add(key);
    const base="hr-"+p.model+"-native-1024";
    const stage=(ref,modelKey)=>{
      const r=byId.get(ref.id);
      if(!r||r.run_id!==runId||r.artifact_sha256!==ref.sha256||r.valid!==true||
        r.model_key!==modelKey||r.prompt_id!==p.promptId||Number(r.sample_index)!==0||
        !Number.isFinite(r.latency_ms)||r.latency_ms<=0)throw Error("Missing or invalid matched stage: "+modelKey);
      return r.latency_ms/1000;
    };
    const generation=stage(p.original,base),sr=stage(p.refined,base+"-sr4");
    stage(p.control,base+"-lanczos4");
    samples.push({generation,sr,total:generation+sr});
  }
  return {version:1,runId,computer:hardware.computer,memoryGiB:hardware.memoryGiB,
    hardwareSource:"operator-provided run hardware report",samples:samples.length,
    generationSeconds:median(samples.map(s=>s.generation)),srSeconds:median(samples.map(s=>s.sr)),
    combinedSeconds:median(samples.map(s=>s.total)),scope:"Median matched stage sum; external model switching excluded",frames:125};
}
export function timeLabel(seconds){
  if(!Number.isFinite(seconds)||seconds<0)throw Error("Invalid duration");
  const n=Math.round(seconds);return Math.floor(n/60)+"m "+String(n%60).padStart(2,"0")+"s";
}

 // Count the optional thumbnail opener separately so the five scene timings
 // and the measured evidence hold are unchanged.
export function editorialTiming(scenes,evidence,coldOpen,fps){
  if(!Array.isArray(scenes)||!scenes.length||!Number.isInteger(fps)||fps<=0||
     scenes.some(s=>!Number.isInteger(s.frames)||s.frames<1)||
     (evidence&&(!Number.isInteger(evidence.frames)||evidence.frames<1)))
    throw Error("Invalid editorial timing");
  const openingFrames=coldOpen?fps:0;
  return {openingFrames,frames:scenes.reduce((n,s)=>n+s.frames,0)+(evidence?.frames??0)+openingFrames};
}
