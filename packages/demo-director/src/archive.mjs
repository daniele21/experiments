import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtemp,link,rm} from "node:fs/promises";
import {dirname,join,resolve} from "node:path";
const exec=promisify(execFile);

// Archive only a completed output directory. Publish atomically without
// replacing an existing ZIP, and preserve the original files on failure.
export async function archiveOutput(directory){
  const output=resolve(directory),destination=output+".zip";
  const temp=await mkdtemp(join(dirname(output),".director-zip-"));
  const archive=join(temp,"bundle.zip");
  try{
    try{
      await exec("zip",["-q","-r",archive,"."],{cwd:output,timeout:120000});
    }catch(error){
      if(error.code==="ENOENT")throw Error("ZIP utility not installed. macOS includes /usr/bin/zip; on Linux install zip.",{cause:error});
      throw error;
    }
    await link(archive,destination);
    return destination;
  }finally{await rm(temp,{recursive:true,force:true});}
}
