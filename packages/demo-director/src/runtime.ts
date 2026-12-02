import {localOrigin} from "./contract.ts";
// Start only after a confirmed connection refusal; close only the server we own.
export async function acquireApplication<T>(value:string,{probe,start}:{probe:(url:URL)=>Promise<T|null>;start:(url:URL)=>Promise<{listen:()=>Promise<unknown>;close:()=>Promise<unknown>}>}){
  const url=localOrigin(value),existing=await probe(url);
  if(existing!==null)return {url,data:existing,owned:false,close:async()=>{}};
  if(url.protocol!=="http:")throw Error("Automatic server startup supports HTTP only");
  const server=await start(url);let closing:Promise<unknown>|undefined;
  const close=()=>closing??=Promise.resolve().then(()=>server.close());
  try{
    await server.listen();
    const data=await probe(url);if(data===null)throw Error("Temporary UI did not become reachable");
    return {url,data,owned:true,close};
  }catch(error){await close();throw error;}
}
