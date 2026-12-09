import {FORMAT,SCENES as ILLUSTRATIVE_SCENES,totalFrames as illustrativeTotalFrames,sceneStart as illustrativeSceneStart,frameState as illustrativeFrameState} from "./model.js";
import {MEASURED_SCENES,measuredTotalFrames,measuredFrameState,measuredSceneStart,drawMeasuredFrame} from "./measured-renderer.js";
import {drawFrame} from "./renderer.js";
import {RESEARCH_SCENES,researchTotalFrames,researchFrameState,researchSceneStart,drawResearchFrame} from "./research-renderer.js";
import {CASE_SLOTS,matchesSlot,validSelection} from "./measured-evidence.js";
async function initialize(){
const $=id=>document.getElementById(id);
const query=new URLSearchParams(location.search);
const measured=query.get("mode")==="measured";
const research=query.get("mode")==="research";
let bundle=null,selected=null;
if(research){
  $("studio-title").textContent="Privacy is contextual.";
  $("studio-description").textContent="Five measured synthetic examples, seven matched workload cohorts and practical model selection.";
  $("scope-duration").textContent=(researchTotalFrames/FORMAT.fps)+" seconds · 25 fps";
  $("evidence-notice").textContent="Recorded detections from pinned public synthetic fixtures. Clinical corpora are aggregate-only. Cross-run cohort comparisons remain conditional on annotation and runtime comparability.";
  try{
    const response=await fetch("/api/research-presentation",{cache:"no-store"});
    bundle=await response.json();
    if(!response.ok||bundle.version!==1)throw Error(bundle.error??"Research evidence unavailable");
  }catch(error){
    $("studio-error").hidden=false;$("studio-error").textContent=error.message;
    $("stage").hidden=true;document.querySelectorAll(".transport,.timeline,#save-frame").forEach(el=>el.hidden=true);throw error;
  }
}
if(measured){
  $("studio-title").textContent="One document. Measured detection.";
  $("studio-description").textContent="Five measured synthetic use cases, model performance by domain and a risk-based decision guide.";
  $("scope-duration").textContent="30 seconds · 25 fps";
  $("evidence-notice").textContent="Verified synthetic test inputs and recorded model detections. Text remains visible for diagnostic review, not anonymized output. Character coverage is not span precision.";
  try {
    const response=await fetch("/api/presentation-evidence",{cache:"no-store"});
    const result=await response.json();
    if(!response.ok||result.version!==5||!Array.isArray(result.domains)||result.domains.length!==4||!validSelection(result.cases,result.selected))throw Error(result.error??"Invalid measured evidence");
    bundle=result;selected=query.has("cases")?query.get("cases").split(","):[...result.selected];
    if(!validSelection(bundle.cases,selected))throw Error("Choose one verified case per sector slot");
  } catch(error) {
    $("studio-error").hidden=false;
    $("studio-error").textContent=String(error.message)+" — restore the original reviewed run; no fictional fallback.";
    $("stage").hidden=true;
    document.querySelectorAll(".transport,.timeline,#save-frame").forEach(el=>el.hidden=true);
    throw error;
  }
}
const SCENES=research?RESEARCH_SCENES:measured?MEASURED_SCENES:ILLUSTRATIVE_SCENES;
const totalFrames=research?researchTotalFrames:measured?measuredTotalFrames:illustrativeTotalFrames;
const sceneStart=i=>research?researchSceneStart(i):measured?measuredSceneStart(i):illustrativeSceneStart(i);
const frameState=research?researchFrameState:measured?measuredFrameState:illustrativeFrameState;
const stage=$("stage"),seek=$("seek"),play=$("play");
seek.max=String(totalFrames-1);
const capture=new URLSearchParams(location.search).get("capture")==="1";
document.body.classList.toggle("capture",capture);
let frame=0,playing=false,raf=0,startTime=0,startFrame=0;
const clock=n=>"00:"+String(Math.floor(n/FORMAT.fps)).padStart(2,"0");
const setFrame=n=>{
  frame=Math.max(0,Math.min(totalFrames-1,Math.floor(n)));
  const state=research?drawResearchFrame(stage,frame,bundle):measured?drawMeasuredFrame(stage,frame,bundle,selected):drawFrame(stage,frame);
  seek.value=String(frame);$("clock").textContent=clock(frame)+" / "+clock(totalFrames);
  $("scene-title").textContent=measured&&state.index<CASE_SLOTS.length?bundle.cases.find(c=>c.id===selected[state.index]).profile+" · "+selected[state.index]:SCENES[state.index].title;
  document.querySelectorAll("[data-scene]").forEach(b=>b.setAttribute("aria-pressed",String(Number(b.dataset.scene)===state.index)));
  return state;
};
function pause(){playing=false;cancelAnimationFrame(raf);play.textContent="▶";play.setAttribute("aria-label","Play preview");}
function tick(t){if(!playing)return;const next=startFrame+Math.floor((t-startTime)*FORMAT.fps/1000);setFrame(next);if(next>=totalFrames-1)pause();else raf=requestAnimationFrame(tick);}
function jump(i){pause();setFrame(sceneStart(i));}
SCENES.forEach((s,i)=>{
  for(const [id,short] of [["scene-list",false],["timeline",true]]){
    const button=document.createElement("button");button.type="button";button.dataset.scene=String(i);
    button.className=short?"":"scene-button";button.textContent=short?s.id+" · "+s.seconds+"s":String(i+1).padStart(2,"0")+"  "+s.title;
    if(!short){const meta=document.createElement("small");meta.textContent=s.seconds+"s";button.append(meta);}
    if(short)button.style.flexGrow=String(s.seconds);button.addEventListener("click",()=>jump(i));$(id).append(button);
  }
});
play.addEventListener("click",()=>{if(playing){pause();return;}if(frame>=totalFrames-1)setFrame(0);playing=true;startFrame=frame;startTime=performance.now();play.textContent="Ⅱ";play.setAttribute("aria-label","Pause preview");raf=requestAnimationFrame(tick);});
seek.addEventListener("input",()=>{pause();setFrame(Number(seek.value));});
$("prev").addEventListener("click",()=>jump(Math.max(0,frameState(frame).index-1)));
$("next").addEventListener("click",()=>jump(Math.min(SCENES.length-1,frameState(frame).index+1)));
$("save-frame").addEventListener("click",()=>{const link=document.createElement("a");link.download="redactguard-frame-"+String(frame).padStart(4,"0")+".png";link.href=stage.toDataURL("image/png");link.click();});
if(measured){
  const picker=$("case-picker");
  picker.hidden=false;
  const heading=document.createElement("h2");heading.textContent="Select five sector use cases";picker.append(heading);
  for(let i=0;i<CASE_SLOTS.length;i++){
    const label=document.createElement("label");label.textContent=CASE_SLOTS[i].label+" ";
    const select=document.createElement("select");select.setAttribute("aria-label","Case "+(i+1));
    for(const c of bundle.cases.filter(c=>matchesSlot(c,CASE_SLOTS[i]))){
      const o=document.createElement("option");o.value=c.id;o.textContent=c.profile+" · "+c.id;select.append(o);
    }
    select.value=selected[i];select.addEventListener("change",()=>{
      if(selected.includes(select.value)&&select.value!==selected[i]){select.value=selected[i];return;}
      selected[i]=select.value;
      window.presentation.source.selected=[...selected];
      const address=new URL(location.href);address.searchParams.set("cases",selected.join(","));history.replaceState(null,"",address);
      jump(i);
    });label.append(select);picker.append(label);
  }
}
setFrame(0);
// Local, read-only capture contract. No access to private benchmark data.
window.presentation={format:FORMAT,totalFrames,mode:research?"research":measured?"measured":"illustrative",source:research?{groups:bundle.groups,models:bundle.models,inputs:bundle.inputs,annotations:bundle.annotations,selected:bundle.cases.map(d=>({family:d.family,caseId:d.id,fixtureBlob:d.fixtureBlob,models:d.variants.map(v=>({model:v.model,runId:v.runId}))}))}:measured?{runId:bundle.runId,sourceBlob:bundle.sourceBlob,selected:[...selected],domains:bundle.domains}:null,draw(n){pause();setFrame(n);return stage.toDataURL("image/png").split(",")[1];}};

}
initialize().catch(error=>{console.error("Presentation initialization failed",error);});
