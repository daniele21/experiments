import {FORMAT,SCENES,totalFrames,sceneStart,frameState} from "./model.js";
import {drawFrame} from "./renderer.js";
const $=id=>document.getElementById(id);
const stage=$("stage"),seek=$("seek"),play=$("play");
seek.max=String(totalFrames-1);
const capture=new URLSearchParams(location.search).get("capture")==="1";
document.body.classList.toggle("capture",capture);
let frame=0,playing=false,raf=0,startTime=0,startFrame=0;
const clock=n=>"00:"+String(Math.floor(n/FORMAT.fps)).padStart(2,"0");
const setFrame=n=>{
  frame=Math.max(0,Math.min(totalFrames-1,Math.floor(n)));
  const state=drawFrame(stage,frame);
  seek.value=String(frame);$("clock").textContent=clock(frame)+" / "+clock(totalFrames);
  $("scene-title").textContent=SCENES[state.index].title;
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
setFrame(0);
// Local, read-only capture contract. No access to private benchmark data.
window.presentation={format:FORMAT,totalFrames,draw(n){pause();setFrame(n);return stage.toDataURL("image/png").split(",")[1];}};
