import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {archiveOutput} from "../src/archive.mjs";
const exec=promisify(execFile);
test("archive contains original bytes and refuses overwrite",async()=>{
  const tmp=await mkdtemp(join(tmpdir(),"director-archive-"));
  try{
    const out=join(tmp,"discovery with spaces");await mkdir(out);
    await writeFile(join(out,"inspection.json"),'{"ok":true}');
    const zip=await archiveOutput(out);
    assert.equal(zip,out+".zip");
    const result=await exec("unzip",["-p",zip,"inspection.json"]);
    assert.equal(result.stdout,'{"ok":true}');
    const before=await readFile(zip);
    await assert.rejects(archiveOutput(out),{code:"EEXIST"});
    assert.deepEqual(await readFile(zip),before);
    assert.deepEqual((await readdir(tmp)).sort(),["discovery with spaces","discovery with spaces.zip"]);
  }finally{await rm(tmp,{recursive:true,force:true});}
});
