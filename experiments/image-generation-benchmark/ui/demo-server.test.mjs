import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { acquireDemoUi, localDemoUrl, probeUi } from "./demo-server.mjs";

const silent=()=>{};
const refused=()=>Promise.reject(new TypeError("fetch failed",{cause:{code:"ECONNREFUSED"}}));
const ok=()=>Promise.resolve(Response.json({runs:[]}));

test("loopback origins only",()=>{
  assert.equal(localDemoUrl("http://127.0.0.1:5173").port,"5173");
  assert.equal(localDemoUrl("http://[::1]:5173").hostname,"[::1]");
  for(const url of ["https://example.com","http://localhost:5173/path","http://user@localhost","ftp://localhost","http://localhost/?x=1"]){
    assert.throws(()=>localDemoUrl(url));
  }
});
test("existing benchmark UI is reused, not closed or replaced",async()=>{
  const ui=await acquireDemoUi("http://127.0.0.1:5173",{fetcher:ok,createVite:()=>assert.fail("must not start"),log:silent});
  assert.equal(ui.owned,false);
  assert.deepEqual(ui.runs,{runs:[]});
  await ui.close();
});
test("refused port starts one strict loopback Vite, and cleanup is idempotent",async()=>{
  let calls=0,started=0,closed=0;
  const ui=await acquireDemoUi("http://127.0.0.1:5173",{
    fetcher:(...args)=>++calls===1?refused():ok(),
    createVite:async options=>{
      assert.equal(options.server.host,"127.0.0.1");
      assert.equal(options.server.port,5173);
      assert.equal(options.server.strictPort,true);
      assert.equal(options.server.open,false);
      return {listen:async()=>{started++;},close:async()=>{closed++;}};
    },log:silent,
  });
  assert.equal(ui.owned,true);
  assert.equal(started,1);
  await Promise.all([ui.close(),ui.close()]);
  assert.equal(closed,1);
});
test("temporary server is closed when listen or readiness fails",async()=>{
  for(const failListen of [true,false]){
    let closed=0;
    await assert.rejects(acquireDemoUi("http://localhost:5173",{
      fetcher:refused,
      createVite:async()=>({listen:async()=>{if(failListen)throw Error("busy");},close:async()=>{closed++;}}),
      log:silent,
    }),/busy|did not become reachable/);
    assert.equal(closed,1);
  }
});
test("occupied non-benchmark port and ambiguous network errors fail safely",async()=>{
  for(const fetcher of [async()=>new Response("<html/>"),async()=>Response.json({other:true}),async()=>new Response("",{status:404}),async()=>{throw new Error("timeout");}]){
    await assert.rejects(acquireDemoUi("http://localhost:5173",{fetcher,createVite:()=>assert.fail("must not replace listener"),log:silent}));
  }
});
test("real Vite startup serves API and closes its listening port",async()=>{
  const reservation=createServer();
  await new Promise(resolve=>reservation.listen(0,"127.0.0.1",resolve));
  const port=reservation.address().port;
  await new Promise(resolve=>reservation.close(resolve));
  const url=new URL("http://127.0.0.1:"+port);
  const ui=await acquireDemoUi(url.href,{log:silent});
  try {
    assert.equal(ui.owned,true);
    assert.ok(Array.isArray(ui.runs.runs));
    const reused=await acquireDemoUi(url.href,{log:silent});
    assert.equal(reused.owned,false);
    await reused.close();
    assert.ok(await probeUi(url));
  } finally { await ui.close(); }
  assert.equal(await probeUi(url),null);
});
