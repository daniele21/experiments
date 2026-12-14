import {parseArgs} from "node:util";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {resolve,join} from "node:path";
import {chromium} from "playwright";
import {createFrameEncoder,checkEncoder} from "./src/encoder.mjs";
import {archiveOutput} from "./src/archive.mjs";
import {buildStory,frameSvg,WIDTH,HEIGHT,FPS} from "./src/family-frontier.mjs";
const {values:a}=parseArgs({options:{brief:{type:"string"},evidence:{type:"string"},output:{type:"string"},"samples-only":{type:"boolean"},preset:{type:"string",default:"fast"}}});
if(!a.brief||!a.evidence||!a.output)throw Error("Use --brief FILE --evidence overview.json --output NEW_DIR [--samples-only]");
const source=await readFile(a.evidence,"utf8");
const story=buildStory(JSON.parse(source),JSON.parse(await readFile(a.brief,"utf8")),source);
if(!a["samples-only"])await checkEncoder();
const output=resolve(a.output);
await mkdir(resolve(output,".."),{recursive:true});await mkdir(output);
await writeFile(join(output,"evidence.json"),JSON.stringify(story,null,2)+"\n",{flag:"wx"});
const browser=await chromium.launch();
let encoder;
try{
  const page=await browser.newPage({viewport:{width:WIDTH,height:HEIGHT},deviceScaleFactor:1});
  await page.route("**/*",route=>route.abort());
  await page.setContent('<html><body style="margin:0;background:#081424"><div id="frame"></div></body></html>');
  if(!a["samples-only"])encoder=createFrameEncoder({output,width:WIDTH,height:HEIGHT,fps:FPS,frames:story.totalFrames,preset:a.preset});
  let previous="",png;
  const mobileQA=[];
  for(const [i,scene] of story.scenes.entries()){
    const samples=new Set([0,Math.floor(scene.frames/2),scene.frames-1]);
    for(let n=0;n<scene.frames;n++){
      if(a["samples-only"]&&!samples.has(n))continue;
      const svg=frameSvg(story,scene,n);
      if(svg!==previous){await page.locator("#frame").evaluate((el,svg)=>{el.innerHTML=svg;},svg);png=await page.screenshot({type:"png",animations:"disabled"});previous=svg;}
      if(samples.has(n))await writeFile(join(output,"scene-"+(i+1)+"-"+n+".png"),png,{flag:"wx"});
      if(i===0&&n===0)await writeFile(join(output,"thumbnail.png"),png,{flag:"wx"});
      if(a["samples-only"]&&n===scene.frames-1){
        // Render the actual SVG at phone CSS size, not a cropped desktop screenshot.
        for(const width of [320,360]){
          const height=Math.round(width*HEIGHT/WIDTH);
          const phone=await browser.newPage({viewport:{width,height},deviceScaleFactor:1});
          try{
            await phone.setContent('<html><head><style>body{margin:0;background:#081424}svg{display:block;width:100%;height:auto}</style></head><body>'+svg+'</body></html>');
            const audit=await phone.evaluate(()=>{
              const nodes=[...document.querySelectorAll('svg text')].filter(el=>{let a=el;while(a&&a.tagName.toLowerCase()!=='svg'){if(Number(a.getAttribute('opacity')??1)<.01)return false;a=a.parentElement;}return true;});
              const labels=nodes.map(el=>{const b=el.getBoundingClientRect(),m=el.getScreenCTM();return {text:el.textContent,px:Math.round(parseFloat(getComputedStyle(el).fontSize)*Math.hypot(m.a,m.b)*10)/10,left:Math.round(b.left*10)/10,right:Math.round(b.right*10)/10,top:Math.round(b.top*10)/10,bottom:Math.round(b.bottom*10)/10};});
              return {minFontPx:Math.min(...labels.map(x=>x.px)),below12Px:labels.filter(x=>x.px<12),outsideFrame:labels.filter(x=>x.left<0||x.top<0||x.right>innerWidth||x.bottom>innerHeight),labels};
            });
            await phone.screenshot({path:join(output,"mobile-"+width+"-scene-"+(i+1)+".png"),animations:"disabled"});
            mobileQA.push({scene:i+1,width,height,...audit});
          }finally{await phone.close();}
        }
      }
      if(encoder)await encoder.write(png);
    }
    console.log("Scene",i+1,"/",story.scenes.length,"complete");
  }
  if(a["samples-only"])await writeFile(join(output,"mobile-audit.json"),JSON.stringify(mobileQA,null,2)+"\n",{flag:"wx"});
  const probe=encoder?await encoder.finish():null;
  await writeFile(join(output,"metadata.json"),JSON.stringify({status:"complete",samplesOnly:!!a["samples-only"],width:WIDTH,height:HEIGHT,fps:FPS,frames:story.totalFrames,durationSeconds:story.totalFrames/FPS,sourceSha256:story.sourceSha256,probe},null,2)+"\n",{flag:"wx"});
}finally{try{await encoder?.close();}finally{await browser.close();}}
console.log("ZIP:",await archiveOutput(output));
