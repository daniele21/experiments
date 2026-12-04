import {writeFile,mkdir} from "node:fs/promises";
import {join} from "node:path";
import {resolveTarget,captureCamera,assertCaptureLayout} from "./browser.ts";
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
async function hoverPoint(page,target){
  const locator=resolveTarget(page,target);
  await locator.waitFor({state:"visible"});
  const box=await locator.boundingBox({timeout:3000});
  if(!box)throw Error("Missing hover target bounds");
  return {x:box.x+box.width/2,y:box.y+box.height/2};
}
async function cursorInCapture(page,camera,pointer){
  if(!pointer)return null;
  let rect;
  if(camera.type==="element")rect=await resolveTarget(page,camera.target).boundingBox({timeout:3000});
  else {
    const v=page.viewportSize();
    rect=camera.type==="region"?{x:Math.floor(camera.x*v.width),y:Math.floor(camera.y*v.height),width:Math.floor(camera.width*v.width),height:Math.floor(camera.height*v.height)}:{x:0,y:0,width:v.width,height:v.height};
  }
  if(!rect||rect.width<=0||rect.height<=0)return null;
  const x=(pointer.x-rect.x)/rect.width,y=(pointer.y-rect.y)/rect.height;
  return x>=0&&x<=1&&y>=0&&y<=1?{x,y}:null;
}
// The compositor lives in a separate blank browser context, never in the app.
// Only literal text and decoded PNGs are drawn, with no arbitrary HTML or JS.
async function compose(compositor,png,plan,scene,cursor=null){
  const sourceWidth=png.readUInt32BE(16),sourceHeight=png.readUInt32BE(20);
  const fitted=fitContent(sourceWidth,sourceHeight,plan.layout.content);
  const result=await compositor.evaluate(async ({base64,video,layout,overlays,fitted,cursor})=>{
    const canvas=document.createElement("canvas");
    canvas.width=video.width;canvas.height=video.height;
    const g=canvas.getContext("2d",{alpha:false});
    g.fillStyle=layout.background;g.fillRect(0,0,canvas.width,canvas.height);
    const img=new Image();img.src="data:image/png;base64,"+base64;await img.decode();
    g.save();g.beginPath();const r=layout.content;g.rect(r.x,r.y,r.width,r.height);g.clip();
    g.imageSmoothingEnabled=true;g.imageSmoothingQuality="high";
    g.drawImage(img,fitted.x,fitted.y,fitted.width,fitted.height);
    if(cursor){
      const x=fitted.x+cursor.x*fitted.width,y=fitted.y+cursor.y*fitted.height;
      g.save();g.translate(x,y);g.scale(video.width/1080,video.width/1080);
      g.beginPath();g.moveTo(0,0);g.lineTo(0,26);g.lineTo(7,19);g.lineTo(13,31);g.lineTo(19,28);g.lineTo(13,17);g.lineTo(23,16);g.closePath();
      g.fillStyle="#ffffff";g.strokeStyle="#111820";g.lineWidth=2;g.fill();g.stroke();g.restore();
    }
    g.restore();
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
  },{base64:png.toString("base64"),video:plan.video,layout:plan.layout,overlays:scene.overlays,fitted,cursor});
  return {png:Buffer.from(result,"base64"),capture:{width:sourceWidth,height:sourceHeight,scale:fitted.scale}};
}

export async function renderEditorial({browser,page,controller,plan,output,samplesOnly=false,crf=16,preset="slow",verifyEvidence}){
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
    await controller.park();
    for(const action of plan.setup){await controller.execute(action);assertOrigin(page,origin);}
    if(!samplesOnly)encoder=createFrameEncoder({output,...plan.video,frames:total,crf,preset});
    let rendered=0,sceneOffset=0,thumbnail=false;
    const metadata=[];
    for(const scene of plan.scenes){
      console.log("Staging",scene.id);
      await controller.park();
      for(const action of scene.setup_actions){await controller.execute(action);assertOrigin(page,origin);}
      await settle(page);
      if(verifyEvidence)await verifyEvidence(scene);
      const samples=sampleFrames(scene),previews=[];
      let previous=null,capture=null,captured=0,actionIndex=0,pointer=null,hoverPath=null,layoutChecks=0;
      for(let f=0;f<scene.frames;f++){
        let changed=f===0;
        const action=scene.recorded_actions[actionIndex];
        if(action&&f>=action.startFrame){
          if(action.type==="hover"){
            if(action.endFrame===undefined){
              await resolveTarget(page,action.target).hover({timeout:10000});
              pointer=await hoverPoint(page,action.target);actionIndex++;
            }else{
              if(f===action.startFrame){
                await resolveTarget(page,action.from).hover({timeout:10000});
                hoverPath={from:await hoverPoint(page,action.from),to:await hoverPoint(page,action.target)};
              }
              const t=(f-action.startFrame)/(action.endFrame-action.startFrame),u=t*t*(3-2*t);
              pointer={x:hoverPath.from.x+(hoverPath.to.x-hoverPath.from.x)*u,y:hoverPath.from.y+(hoverPath.to.y-hoverPath.from.y)*u};
              await page.mouse.move(pointer.x,pointer.y);
              if(f===action.endFrame){
                await resolveTarget(page,action.target).hover({timeout:10000});
                pointer=await hoverPoint(page,action.target);hoverPath=null;actionIndex++;
              }
            }
            changed=true;
          }else if(action.type==="click"){
            await resolveTarget(page,action.target).click({timeout:10000});
            pointer=null;changed=true;actionIndex++;
          }else{
            if(f===action.startFrame){pointer=null;active=await startDrag(page,action);}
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
            layoutChecks+=await assertCaptureLayout(page,scene.camera);
            const source=await captureCamera(page,scene.camera,{animations:"allow"});
            const composed=await compose(compositor,source,plan,scene,plan.layout.showCursor?await cursorInCapture(page,scene.camera,pointer):null);
            previous=composed.png;capture=composed.capture;captured++;
          }else previous=null;
        }
        if(samplesOnly&&samples.has(f)&&!previous){
          layoutChecks+=await assertCaptureLayout(page,scene.camera);
            const source=await captureCamera(page,scene.camera,{animations:"allow"});
          const composed=await compose(compositor,source,plan,scene,plan.layout.showCursor?await cursorInCapture(page,scene.camera,pointer):null);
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
      metadata.push({id:scene.id,startFrame:sceneOffset,frames:scene.frames,capturedFrames:captured,layoutChecks,previews});
      sceneOffset+=scene.frames;
      console.log(samplesOnly?"Sampled":"Rendered",sceneOffset+"/"+total,scene.id);
    }
    if(verifyEvidence)await verifyEvidence();
    const media=encoder?await encoder.finish():null;
    await save("metadata.json",{status:samplesOnly?"sample-preview":"complete",mode:"editorial-frame-clock",frames:total,encodedFrames:rendered,durationSeconds:total/plan.video.fps,video:plan.video,viewport:plan.viewport,encoder:{crf,preset},media,scenes:metadata,notes:["Setup actions are excluded from output; pointer parked before each scene","Opt-in DOM text layout checks run before captured frames","Holds freeze the last composed frame; sample preview is not a video","Real UI pixels are captured at browser device scale; no original-asset fidelity guarantee","No source audio, arbitrary scripts, or grading"]});
  }finally{
    try{if(active)await active.close();}
    finally{try{if(encoder)await encoder.close();}finally{await ctx.close();}}
  }
}
