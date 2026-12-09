// Frame clock is shared by the browser preview and offline export.
export const FORMAT = Object.freeze({width:1080,height:1350,fps:25});
export const SCENES = Object.freeze([
  {id:"context",title:"Same information. Different meaning.",seconds:7},
  {id:"reveal",title:"Protect the person. Preserve the knowledge.",seconds:7},
  {id:"compare",title:"What did the model miss?",seconds:9},
  {id:"evidence",title:"Privacy has trade-offs.",seconds:8},
]);
export const totalFrames = SCENES.reduce((n,s)=>n+s.seconds*FORMAT.fps,0);
export const clamp = (n,min=0,max=1)=>Math.min(max,Math.max(min,n));
export const ease = n=>{const t=clamp(n);return t*t*(3-2*t);};
export function frameState(frame){
  if(!Number.isInteger(frame)||frame<0||frame>=totalFrames)throw Error("Frame outside timeline");
  let offset=0;
  for(const [index,s] of SCENES.entries()){
    const frames=s.seconds*FORMAT.fps;
    if(frame<offset+frames){
      const localFrame=frame-offset,t=localFrame/(frames-1);
      return {id:s.id,index,localFrame,frames,t,
        focus:ease((t-.10)/.30),
        reveal:[.18,.37,.56].map(start=>ease((t-start)/.15)),
        compare:ease((t-.27)/.24),
        bars:ease((t-.10)/.45),
        conclusion:ease((t-.64)/.16)};
    }
    offset+=frames;
  }
}
export function sceneStart(index){
  if(!Number.isInteger(index)||index<0||index>=SCENES.length)throw Error("Unknown scene");
  return SCENES.slice(0,index).reduce((n,s)=>n+s.seconds*FORMAT.fps,0);
}
export function formatPercent(value){
  if(!Number.isFinite(value)||value<0||value>1)throw Error("Invalid fraction");
  return (value*100).toFixed(2).replace(/\.?0+$/,"")+"%";
}
