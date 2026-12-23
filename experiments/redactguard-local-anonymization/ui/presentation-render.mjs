// Render the exact same canvas used by Presentation Studio, not a screen recording.
import {parseArgs} from "node:util";
import {createRequire} from "node:module";
import {mkdir,writeFile} from "node:fs/promises";
import {resolve,dirname,join} from "node:path";
import {createHash} from "node:crypto";
import {FORMAT,SCENES as ILLUSTRATIVE_SCENES,totalFrames as illustrativeTotalFrames,sceneStart as illustrativeSceneStart} from "./src/presentation/model.js";
import {MEASURED_SCENES,measuredTotalFrames,measuredVisualFrame,measuredSceneStart} from "./src/presentation/measured-renderer.js";
import {RESEARCH_SCENES,researchTotalFrames,researchSceneStart,researchVisualFrame} from "./src/presentation/research-renderer.js";
import {evidence} from "./src/presentation/evidence.js";
import {checkEncoder,createFrameEncoder} from "../../../packages/demo-director/src/encoder.mjs";
import {archiveOutput} from "../../../packages/demo-director/src/archive.mjs";
const {values:a}=parseArgs({options:{url:{type:"string",default:"http://127.0.0.1:5173"},output:{type:"string"},"plan-only":{type:"boolean"},measured:{type:"boolean"},research:{type:"boolean"},cases:{type:"string"}}});
if(!a.output)throw Error("Specify --output NEW_DIRECTORY");
if(a.research&&a.measured)throw Error("Choose --research or --measured");
if(a.cases&&!a.measured)throw Error("--cases requires --measured");
const mode=a.research?"research":a.measured?"measured":"illustrative";
const SCENES=a.research?RESEARCH_SCENES:a.measured?MEASURED_SCENES:ILLUSTRATIVE_SCENES;
const totalFrames=a.research?researchTotalFrames:a.measured?measuredTotalFrames:illustrativeTotalFrames;
const sceneStart=i=>a.research?researchSceneStart(i):a.measured?measuredSceneStart(i):illustrativeSceneStart(i);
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
  if(a.measured||a.research){const response=await fetch(new URL(a.research?"/api/research-presentation":"/api/presentation-evidence",url),{redirect:"error",signal:AbortSignal.timeout(120000)});if(!response.ok)throw Error((await response.json()).error??"Measured evidence unavailable");}
  const pageUrl=new URL("/presentation.html?capture=1&mode="+mode,url);
  if(a.cases)pageUrl.searchParams.set("cases",a.cases);
  await page.goto(pageUrl.href);
  await page.waitForFunction(()=>window.presentation?.totalFrames>0,undefined,{timeout:120000});
  const contract=await page.evaluate(()=>({format:window.presentation.format,totalFrames:window.presentation.totalFrames,mode:window.presentation.mode,source:window.presentation.source}));
  if(JSON.stringify(contract.format)!==JSON.stringify(FORMAT)||contract.totalFrames!==totalFrames||contract.mode!==mode)throw Error("Presentation contract mismatch");
  const frame=async n=>Buffer.from(await page.evaluate(n=>window.presentation.draw(n),n),"base64");
  const storyboard={version:1,profile:a.research?"redactguard-multi-benchmark-v8":a.measured?"redactguard-readable-detection-v7":"redactguard-visual-prototype",...FORMAT,totalFrames,scenes:SCENES.map((s,i)=>({...s,startFrame:sceneStart(i),frames:s.seconds*FORMAT.fps,evidence:a.research?(s.id.startsWith("case-")?"actual-synthetic-model-detections":"verified-inventory-aggregates"):s.id==="verdict"?"published-aggregate":s.id==="domains"?"verified-domain-mask-aggregates":a.measured?"actual-synthetic-model-mask":i===SCENES.length-1?"published-aggregate":"fictional-illustration",...(a.measured&&s.id.startsWith("case-")?{caseId:contract.source.selected[i]}:{})})),source:a.research?null:evidence,caseSelection:contract.source};
  await save("storyboard.json",storyboard);
  for(const [i,s] of SCENES.entries()){
    for(const [phase,fraction] of [["start",0],["mid",.5],["end",1]]){
      const png=await frame(sceneStart(i)+Math.round((s.seconds*FORMAT.fps-1)*fraction));
      await writeFile(join(output,s.id+"-"+phase+".png"),png,{flag:"wx"});
    }
    console.log("Reviewed",s.id);
  }
  await writeFile(join(output,"thumbnail.png"),await frame(sceneStart(0)+Math.min(100,SCENES[0].seconds*FORMAT.fps-1)),{flag:"wx"});
  if(!a["plan-only"]){
    encoder=createFrameEncoder({output,...FORMAT,frames:totalFrames,preset:"fast",crf:17});
    let cachedKey=-1,cachedPng;
    for(let n=0;n<totalFrames;n++){
      const key=a.research?researchVisualFrame(n):a.measured?measuredVisualFrame(n):n;
      if(key!==cachedKey){cachedPng=await frame(key);cachedKey=key;}
      await encoder.write(cachedPng);
      if(n%125===0)console.log("Rendering",n,"/",totalFrames);
    }
  }
  const media=encoder?await encoder.finish():null;
  await save("metadata.json",{status:media?"complete":"plan-only",frames:totalFrames,durationSeconds:totalFrames/FORMAT.fps,media,sourceBlob:a.research?null:evidence.sourceBlob,storyboardSha256:createHash("sha256").update(JSON.stringify(storyboard)).digest("hex"),publicationStatus:a.research?"review required; multi-run aggregate evidence and verified synthetic detections":a.measured?"review required; selected synthetic case masks and aggregate snapshot":"illustrative prototype; scenes 1–3 are not measured predictions"});
  console.log("Review bundle:",await archiveOutput(output));
}finally{try{if(encoder)await encoder.close();}finally{if(browser)await browser.close();}}
