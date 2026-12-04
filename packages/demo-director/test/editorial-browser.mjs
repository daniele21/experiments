import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp,readFile,writeFile,rm,access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
const exec=promisify(execFile);
// Independent, intentionally delayed UI. The setup button is outside the camera;
// a pointer-driven chart changes color proportionally to the actual drag.
const html=`<!doctype html><meta charset="utf-8"><title>Generic chart fixture</title><style>body{margin:0;background:#fff}#chart{position:absolute;left:40px;top:100px;width:280px;height:280px;background:#224466;touch-action:none}#chart::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(to right,#dc4024 var(--split,80%),#224466 var(--split,80%))}</style><button id="ready">Load chart</button><div id="chart" hidden data-testid="chart"></div><script>
const chart=document.querySelector("#chart");let active=false;
document.querySelector("#ready").onclick=()=>setTimeout(()=>{chart.hidden=false;document.querySelector("#ready").remove()},250);
function update(e){const r=chart.getBoundingClientRect();chart.style.setProperty("--split",((e.clientX-r.left)/r.width*100)+"%")}
chart.onpointerdown=e=>{active=true;chart.setPointerCapture(e.pointerId);update(e)};chart.onpointermove=e=>{if(active)update(e)};chart.onpointerup=()=>active=false;
</script>`;
const server=createServer((req,res)=>{res.setHeader("Content-Type","text/html");res.end(html);});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin="http://127.0.0.1:"+server.address().port,temp=await mkdtemp(join(tmpdir(),"director-editorial-"));
try{
  const target={testId:"chart"},camera={type:"element",target};
  const plan={version:2,application:{origin,path:"/"},video:{width:640,height:800,fps:8},viewport:{width:640,height:480,deviceScaleFactor:2},setup:[{type:"click",target:{role:"button",name:"Load chart"}},{type:"wait-visible",target}],layout:{background:"#131619",content:{x:40,y:120,width:560,height:560,fit:"contain"},overlays:[{text:"MODEL BENCHMARK",x:40,y:20,width:560,height:60,fontSize:32,weight:600,color:"#ffffff",align:"left"}]},scenes:[{id:"reveal",title:"Actual pointer reveal",frames:8,setup_actions:[],recorded_actions:[{type:"drag",target,from:[.8,.5],to:[.2,.5],startFrame:1,endFrame:6,easing:"linear"}],camera,overlays:[]},{id:"hold",title:"Static closing",frames:8,setup_actions:[],recorded_actions:[],camera,overlays:[]}]};
  const file=join(temp,"plan.json");await writeFile(file,JSON.stringify(plan));
  const output=join(temp,"render");
  await exec(process.execPath,["cli.mjs","render","--storyboard",file,"--output",output,"--preset","fast"],{timeout:90000});
  const m=JSON.parse(await readFile(join(output,"metadata.json"),"utf8"));
  assert.equal(m.frames,16);assert.equal(m.encodedFrames,16);assert.equal(m.durationSeconds,2);assert.equal(m.media.codec_name,"h264");
  assert.equal(m.media.width,640);assert.equal(m.media.height,800);assert.equal(Number(m.media.nb_read_frames),16);
  assert.equal(m.scenes[0].previews[0].capture.width,560);assert.equal(m.scenes[1].capturedFrames,1);
  const a=await readFile(join(output,"scene-previews/reveal-0000.png")),b=await readFile(join(output,"scene-previews/reveal-0007.png"));
  assert.equal(a.readUInt32BE(16),640);assert.equal(a.readUInt32BE(20),800);assert.notDeepEqual(a,b);
  // Real encoded frame pixels: midpoint of the chart changes from red to blue,
  // while the first frame already contains the loaded chart (no white setup).
  const pixel=async (n,x,y)=>{
    const r=await exec("ffmpeg",["-v","error","-i",join(output,"video.mp4"),"-vf","select=eq(n\\,"+n+"),crop=2:2:"+x+":"+y,"-frames:v","1","-pix_fmt","rgb24","-f","rawvideo","pipe:1"],{encoding:"buffer"});
    assert.equal(r.stdout.length,12);return [...r.stdout.subarray(0,3)];
  };
  const first=await pixel(0,320,400),last=await pixel(7,320,400),background=await pixel(0,0,0);
  assert.ok(first[0]>first[2]+70,"first frame must contain the ready red chart");
  assert.ok(last[2]>last[0]+30,"last frame must contain the dragged blue chart");
  assert.ok(background.every(x=>x<40),"output uses the composition background, not the white app");
  await exec("unzip",["-tq",output+".zip"]);
  // A different editorial duration and overlay, no fixture or source code edit.
  plan.scenes[1].frames=12;plan.layout.overlays[0].text="REVISED BENCHMARK";
  await writeFile(file,JSON.stringify(plan));const review=join(temp,"review");
  await exec(process.execPath,["cli.mjs","render","--storyboard",file,"--output",review,"--samples-only"],{timeout:60000});
  const revised=JSON.parse(await readFile(join(review,"metadata.json"),"utf8"));
  assert.equal(revised.status,"sample-preview");assert.equal(revised.frames,20);assert.equal(revised.encodedFrames,0);
  await assert.rejects(access(join(review,"video.mp4")));
  console.log("Editorial acceptance passed: off-camera readiness, captured drag, DPR2 crop, exact MP4, overlay, ZIP and config-only revision.");
}finally{await new Promise(r=>server.close(r));await rm(temp,{recursive:true,force:true});}
