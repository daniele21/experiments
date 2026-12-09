// Render the exact same canvas used by Presentation Studio, not a screen recording.
import {parseArgs} from "node:util";
import {createRequire} from "node:module";
import {mkdir,writeFile} from "node:fs/promises";
import {resolve,dirname,join} from "node:path";
import {createHash} from "node:crypto";
import {FORMAT,SCENES,totalFrames,sceneStart} from "./src/presentation/model.js";
import {evidence} from "./src/presentation/evidence.js";
import {checkEncoder,createFrameEncoder} from "../../../packages/demo-director/src/encoder.mjs";
import {archiveOutput} from "../../../packages/demo-director/src/archive.mjs";
const {values:a}=parseArgs({options:{url:{type:"string",default:"http://127.0.0.1:5173"},output:{type:"string"},"plan-only":{type:"boolean"}}});
if(!a.output)throw Error("Specify --output NEW_DIRECTORY");
const url=new URL(a.url);
if(!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||url.protocol!=="http:"||url.username||url.password||url.pathname!=="/"||url.search||url.hash)throw Error("Use a local HTTP UI origin");
const require=createRequire(new URL("../../../packages/demo-director/package.json",import.meta.url));
const {chromium}=require("playwright");
if(!a["plan-only"])await checkEncoder();
const output=resolve(a.output);
await mkdir(dirname(output),{recursive:true});await mkdir(output);
const save=(name,obj)=>writeFile(join(output,name),JSON.stringify(obj,null,2)+"\n",{flag:"wx"});
let browser,encoder;
try{
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:FORMAT.width,height:FORMAT.height},deviceScaleFactor:1});
  await page.route("**/*",route=>new URL(route.request().url()).origin===url.origin?route.continue():route.abort());
  await page.goto(new URL("/presentation.html?capture=1",url).href);
  await page.waitForFunction(()=>window.presentation?.totalFrames>0);
  const contract=await page.evaluate(()=>({format:window.presentation.format,totalFrames:window.presentation.totalFrames}));
  if(JSON.stringify(contract.format)!==JSON.stringify(FORMAT)||contract.totalFrames!==totalFrames)throw Error("Presentation contract mismatch");
  const frame=async n=>Buffer.from(await page.evaluate(n=>window.presentation.draw(n),n),"base64");
  const storyboard={version:1,profile:"redactguard-visual-prototype",...FORMAT,totalFrames,scenes:SCENES.map((s,i)=>({...s,startFrame:sceneStart(i),frames:s.seconds*FORMAT.fps,evidence:i===3?"published-aggregate":"fictional-illustration"})),source:evidence};
  await save("storyboard.json",storyboard);
  for(const [i,s] of SCENES.entries()){
    for(const [phase,fraction] of [["start",0],["mid",.5],["end",1]]){
      const png=await frame(sceneStart(i)+Math.round((s.seconds*FORMAT.fps-1)*fraction));
      await writeFile(join(output,s.id+"-"+phase+".png"),png,{flag:"wx"});
    }
    console.log("Reviewed",s.id);
  }
  await writeFile(join(output,"thumbnail.png"),await frame(sceneStart(0)+125),{flag:"wx"});
  if(!a["plan-only"]){
    encoder=createFrameEncoder({output,...FORMAT,frames:totalFrames,preset:"fast",crf:17});
    for(let n=0;n<totalFrames;n++){
      await encoder.write(await frame(n));
      if(n%125===0)console.log("Rendering",n,"/",totalFrames);
    }
  }
  const media=encoder?await encoder.finish():null;
  await save("metadata.json",{status:media?"complete":"plan-only",frames:totalFrames,durationSeconds:totalFrames/FORMAT.fps,media,sourceBlob:evidence.sourceBlob,storyboardSha256:createHash("sha256").update(JSON.stringify(storyboard)).digest("hex"),publicationStatus:"illustrative prototype; scenes 1–3 are not measured predictions"});
  console.log("Review bundle:",await archiveOutput(output));
}finally{try{if(encoder)await encoder.close();}finally{if(browser)await browser.close();}}
