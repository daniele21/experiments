import {writeFile,mkdir} from "node:fs/promises";
import {join} from "node:path";
import {resolveTarget,captureCamera} from "./browser.ts";
import {validateEditorialPlan,dragProgress,sampleFrames,fitContent} from "./editorial-plan.mjs";
import {createFrameEncoder} from "./encoder.mjs";

async function settle(page){
  await page.evaluate(()=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("Application paint timeout")),5000);
    requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(timer);resolve();}));
  }));
}
function assertOrigin(page,origin){
  if(new URL(page.url()).origin!==origin)throw Error("Application navigation escaped origin");
}
async function startDrag(page,action){
  const locator=resolveTarget(page,action.target);
  await locator.waitFor({state:"visible"});
  await locator.scrollIntoViewIfNeeded();
  const box=await locator.boundingBox();
  if(!box||box.width<=0||box.height<=0)throw Error("Missing recorded drag bounds");
  const coord=p=>({x:box.x+p[0]*box.width,y:box.y+p[1]*box.height});
  const from=coord(action.from),to=coord(action.to);
  // Reject a masked or offscreen start rather than silently clicking elsewhere.
  const hit=await locator.evaluate((el,p)=>el.contains(document.elementFromPoint(p.x,p.y)),from);
  if(!hit)throw Error("Recorded drag target is occluded or outside viewport");
  await page.mouse.move(from.x,from.y);
  await page.mouse.down();
  let active=true;
  return {
    async step(t){
      const current=await locator.boundingBox({timeout:3000});
      if(!current||["x","y","width","height"].some(k=>Math.abs(current[k]-box[k])>2))throw Error("Recorded drag target moved or resized during action");
      await page.mouse.move(from.x+(to.x-from.x)*t,from.y+(to.y-from.y)*t);
    },
    async close(){if(active){active=false;await page.mouse.up();}}
  };
}
// The compositor lives in a separate blank browser context, never in the app.
// Only literal text and decoded PNGs are drawn, with no arbitrary HTML or JS.
async function compose(compositor,png,plan,scene){
  const sourceWidth=png.readUInt32BE(16),sourceHeight=png.readUInt32BE(20);
  const fitted=fitContent(sourceWidth,sourceHeight,plan.layout.content);
  const result=await compositor.evaluate(async ({base64,video,layout,overlays,fitted})=>{
    const canvas=document.createElement("canvas");
    canvas.width=video.width;canvas.height=video.height;
    const g=canvas.getContext("2d",{alpha:false});
    g.fillStyle=layout.background;g.fillRect(0,0,canvas.width,canvas.height);
    const img=new Image();img.src="data:image/png;base64,"+base64;await img.decode();
    g.save();g.beginPath();const r=layout.content;g.rect(r.x,r.y,r.width,r.height);g.clip();
    g.imageSmoothingEnabled=true;g.imageSmoothingQuality="high";
    g.drawImage(img,fitted.x,fitted.y,fitted.width,fitted.height);g.restore();
    for(const o of [...layout.overlays,...overlays]){
      g.font=o.weight+" "+o.fontSize+"px system-ui, sans-serif";
      g.textBaseline="alphabetic";g.textAlign=o.align;
      const m=g.measureText(o.text),h=m.actualBoundingBoxAscent+m.actualBoundingBoxDescent,pad=o.padding??0;
      if(m.width>o.width-2*pad||h>o.height-2*pad)throw Error("Text overflow: "+o.text);
      if(o.background){g.fillStyle=o.background;g.beginPath();g.roundRect(o.x,o.y,o.width,o.height,o.radius??0);g.fill();}
      g.fillStyle=o.color;
      const x=o.align==="left"?o.x+pad:o.align==="center"?o.x+o.width/2:o.x+o.width-pad;
      const y=o.y+(o.height-h)/2+m.actualBoundingBoxAscent;
      g.fillText(o.text,x,y);
    }
    return canvas.toDataURL("image/png").split(",")[1];
  },{base64:png.toString("base64"),video:plan.video,layout:plan.layout,overlays:scene.overlays,fitted});
  return {png:Buffer.from(result,"base64"),capture:{width:sourceWidth,height:sourceHeight,scale:fitted.scale}};
}

export async function renderEditorial({browser,page,controller,plan,output,samplesOnly=false,crf=16,preset="slow"}){
  validateEditorialPlan(plan);
  const origin=new URL(plan.application.origin).origin;
  const total=plan.scenes.reduce((n,s)=>n+s.frames,0);
  const save=(name,data)=>writeFile(join(output,name),JSON.stringify(data,null,2)+"\n",{flag:"wx"});
  await save("storyboard.json",plan);
  const previewDir=join(output,"scene-previews");await mkdir(previewDir);
  const ctx=await browser.newContext({viewport:{width:plan.video.width,height:plan.video.height},deviceScaleFactor:1});
  let encoder,active;
  try{
    const compositor=await ctx.newPage();
    await page.bringToFront();
    for(const action of plan.setup){await controller.execute(action);assertOrigin(page,origin);}
    if(!samplesOnly)encoder=createFrameEncoder({output,...plan.video,frames:total,crf,preset});
    let rendered=0,sceneOffset=0,thumbnail=false;
    const metadata=[];
    for(const scene of plan.scenes){
      console.log("Staging",scene.id);
      for(const action of scene.setup_actions){await controller.execute(action);assertOrigin(page,origin);}
      await settle(page);
      const samples=sampleFrames(scene),previews=[];
      let previous=null,capture=null,captured=0,actionIndex=0;
      for(let f=0;f<scene.frames;f++){
        let changed=f===0;
        const action=scene.recorded_actions[actionIndex];
        if(action&&f>=action.startFrame){
          if(action.type==="click"||action.type==="hover"){
            const target=resolveTarget(page,action.target);
            if(action.type==="hover")await target.hover({timeout:10000});
            else await target.click({timeout:10000});
            changed=true;actionIndex++;
          }else{
            if(f===action.startFrame)active=await startDrag(page,action);
            await active.step(dragProgress(action,f));changed=true;
            if(f===action.endFrame){await active.close();active=null;actionIndex++;}
          }
        }
        // Holds intentionally freeze the last composed frame. Only recorded
        // changes are sampled; asynchronous app activity is not a timeline.
        if(changed){
          assertOrigin(page,origin);
          await settle(page);
          if(!samplesOnly||samples.has(f)){
            const source=await captureCamera(page,scene.camera,{animations:"allow"});
            const composed=await compose(compositor,source,plan,scene);
            previous=composed.png;capture=composed.capture;captured++;
          }else previous=null;
        }
        if(samplesOnly&&samples.has(f)&&!previous){
          const source=await captureCamera(page,scene.camera,{animations:"allow"});
          const composed=await compose(compositor,source,plan,scene);
          previous=composed.png;capture=composed.capture;captured++;
        }
        if(samples.has(f)){
          const name=scene.id+"-"+String(f).padStart(4,"0")+".png";
          await writeFile(join(previewDir,name),previous,{flag:"wx"});
          previews.push({frame:f,file:"scene-previews/"+name,capture});
          if(!thumbnail&&f===Math.floor((scene.frames-1)/2)){
            await writeFile(join(output,"thumbnail.png"),previous,{flag:"wx"});thumbnail=true;
          }
        }
        if(encoder){await encoder.write(previous);rendered++;if(rendered%plan.video.fps===0)console.log("Frames",rendered+"/"+total,scene.id);}
      }
      metadata.push({id:scene.id,startFrame:sceneOffset,frames:scene.frames,capturedFrames:captured,previews});
      sceneOffset+=scene.frames;
      console.log(samplesOnly?"Sampled":"Rendered",sceneOffset+"/"+total,scene.id);
    }
    const media=encoder?await encoder.finish():null;
    await save("metadata.json",{status:samplesOnly?"sample-preview":"complete",mode:"editorial-frame-clock",frames:total,encodedFrames:rendered,durationSeconds:total/plan.video.fps,video:plan.video,viewport:plan.viewport,encoder:{crf,preset},media,scenes:metadata,notes:["Setup actions are excluded from output","Holds freeze the last composed frame; sample preview is not a video","Real UI pixels are captured at browser device scale; no original-asset fidelity guarantee","No source audio, arbitrary scripts, or grading"]});
  }finally{
    try{if(active)await active.close();}
    finally{try{if(encoder)await encoder.close();}finally{await ctx.close();}}
  }
}
