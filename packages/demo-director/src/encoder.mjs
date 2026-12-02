// Shared lossless PNG input / H.264 output boundary. Caller supplies exact-sized frames.
import {spawn,execFile} from "node:child_process";
import {promisify} from "node:util";
import {rename,rm} from "node:fs/promises";
import {join} from "node:path";
const exec=promisify(execFile);
export async function checkEncoder(){
  try{await exec("ffmpeg",["-version"]);await exec("ffprobe",["-version"]);}
  catch{throw Error("Install FFmpeg first (macOS: brew install ffmpeg), or use preview/plan-only");}
}
export function createFrameEncoder({output,width,height,fps,frames,preset="slow",crf=16}){
  if(![width,height,fps,frames].every(n=>Number.isInteger(n)&&n>0)||width%2||height%2||!["fast","medium","slow","slower"].includes(preset)||!Number.isInteger(crf)||crf<0||crf>51)throw Error("Invalid encoder configuration");
  const partial=join(output,"video.partial.mp4"),final=join(output,"video.mp4");
  const child=spawn("ffmpeg",["-hide_banner","-loglevel","error","-nostdin","-n","-f","image2pipe","-framerate",String(fps),"-vcodec","png","-i","pipe:0","-an","-c:v","libx264","-preset",preset,"-crf",String(crf),"-vf","scale=out_color_matrix=bt709","-pix_fmt","yuv420p","-color_primaries","bt709","-color_trc","bt709","-colorspace","bt709","-movflags","+faststart",partial],{stdio:["pipe","ignore","pipe"]});
  let stderr="",written=0,finished=false;
  child.stderr.on("data",chunk=>{stderr=(stderr+chunk.toString()).slice(-8000);});
  child.stdin.on("error",()=>{});
  const done=new Promise((res,rej)=>{child.once("error",rej);child.once("close",code=>code===0?res():rej(Error("FFmpeg failed ("+code+"): "+stderr)));});
  done.catch(()=>{});
  return {
    async write(png){
      if(finished||written>=frames)throw Error("Too many frames or encoder already closed");
      if(!Buffer.isBuffer(png)||png.length<24||png.readUInt32BE(16)!==width||png.readUInt32BE(20)!==height)throw Error("Incorrect frame dimensions");
      await new Promise((res,rej)=>child.stdin.write(png,e=>e?rej(e):res()));written++;
    },
    async finish(){
      if(written!==frames)throw Error("Incomplete frame sequence");
      child.stdin.end();await done;
      const probe=JSON.parse((await exec("ffprobe",["-v","error","-count_frames","-select_streams","v:0","-show_entries","stream=width,height,codec_name,pix_fmt,nb_read_frames,r_frame_rate","-of","json",partial])).stdout).streams[0];
      if(probe.width!==width||probe.height!==height||probe.codec_name!=="h264"||probe.pix_fmt!=="yuv420p"||Number(probe.nb_read_frames)!==frames||probe.r_frame_rate!==fps+"/1")throw Error("Encoded video failed output validation");
      await rename(partial,final);finished=true;return probe;
    },
    async close(){if(child.exitCode===null&&child.signalCode===null)child.kill("SIGTERM");await done.catch(()=>{});if(!finished)await rm(partial,{force:true});}
  };
}
