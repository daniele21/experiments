// Exploratory ROI ranking, not a perceptual quality or ground-truth metric.
// All pixels are read from the two existing artifacts, without new inference.
const lum=(r,g,b)=>.2126*r+.7152*g+.0722*b;
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));

export function rankDetailRegions(source, output, {count=2, cropFraction=.16}={}) {
  const {width:w,height:h,data:a}=source;
  const {width:W,height:H,data:b}=output;
  if(w<16||h<16||W!==4*w||H!==4*h||a.length!==w*h*4||b.length!==W*H*4)
    throw Error("Automatic detail ranking requires an exact decoded 4× image pair");
  if(!Number.isInteger(count)||count<1||count>5||!Number.isFinite(cropFraction)||cropFraction<=0||cropFraction>1)
    throw Error("Invalid ROI count or crop fraction");
  // Work on a grid of native pixels, sampling actual output quadrants rather
  // than an enlarged rendering of the source. Compare both at native scale
  // to discourage large color or structural changes.
  const stride=Math.max(1,Math.floor(Math.min(w,h)/512));
  const gw=Math.floor((w-2)/stride),gh=Math.floor((h-2)/stride);
  const fields=Array.from({length:4},()=>new Float64Array((gw+1)*(gh+1)));
  const pitch=gw+1;
  const at=(x,y)=>{const i=(y*w+x)*4;return lum(a[i],a[i+1],a[i+2]);};
  for(let gy=0;gy<gh;gy++){
    const y=1+gy*stride;
    for(let gx=0;gx<gw;gx++){
      const x=1+gx*stride,i=(y*w+x)*4;
      const q=[0,0,0,0];let r=0,g=0,bl=0;
      for(let oy=0;oy<4;oy++)for(let ox=0;ox<4;ox++){
        const j=((y*4+oy)*W+x*4+ox)*4;
        r+=b[j];g+=b[j+1];bl+=b[j+2];
        q[(oy>=2?2:0)+(ox>=2?1:0)]+=lum(b[j],b[j+1],b[j+2])/4;
      }
      const dx=(at(x+1,y)-at(x-1,y))/2,dy=(at(x,y+1)-at(x,y-1))/2;
      const texture=Math.hypot(dx,dy);
      const fx=(q[1]+q[3]-q[0]-q[2])/2,fy=(q[2]+q[3]-q[0]-q[1])/2;
      // Subpixel contrast beyond the native local gradient. Cap extreme
      // values so that one anomalous edge cannot dominate a whole crop.
      const qMean=(q[0]+q[1]+q[2]+q[3])/4;
      const fine=2*Math.sqrt(q.reduce((sum,v)=>sum+(v-qMean)**2,0)/4);
      const extra=clamp(fine-texture/2,0,30);
      const chroma=(Math.abs(r/16-a[i])+Math.abs(g/16-a[i+1])+Math.abs(bl/16-a[i+2]))/3;
      const weight=.15+.85*texture/(texture+6);
      const orientation=texture>3&&Math.hypot(fx,fy)>2?clamp((dx*fx+dy*fy)/(texture*Math.hypot(fx,fy)),0,1):1;
      const signal=extra*weight*(.5+.5*orientation)*Math.exp(-chroma/16);
      const values=[signal,texture,chroma,extra];
      const k=(gy+1)*pitch+gx+1;
      for(let f=0;f<fields.length;f++){
        const arr=fields[f];arr[k]=values[f]+arr[k-1]+arr[k-pitch]-arr[k-pitch-1];
      }
    }
  }
  const cw=clamp(Math.round(gw*cropFraction),2,gw),ch=clamp(Math.round(gh*cropFraction),2,gh);
  const positions=(length,window)=>{
    const step=Math.max(1,Math.floor(window/3)),result=[];
    for(let p=0;p<=length-window;p+=step)result.push(p);
    if(result.at(-1)!==length-window)result.push(length-window);
    return result;
  };
  const average=(arr,x,y)=>(arr[(y+ch)*pitch+x+cw]-arr[y*pitch+x+cw]-arr[(y+ch)*pitch+x]+arr[y*pitch+x])/(cw*ch);
  const candidates=[];
  for(const y of positions(gh,ch))for(const x of positions(gw,cw)){
    const [signal,texture,drift,extra]=fields.map(f=>average(f,x,y));
    // Broad source consistency, not a guarantee of preserved identity.
    const score=signal*Math.exp(-drift/12);
    if(score<.12||texture<1||drift>24)continue;
    candidates.push({x:clamp((x+cw/2)/gw,cropFraction/2,1-cropFraction/2),y:clamp((y+ch/2)/gh,cropFraction/2,1-cropFraction/2),score,texture,drift,extra,kind:"ranked"});
  }
  candidates.sort((a,b)=>b.score-a.score||a.y-b.y||a.x-b.x);
  const selected=[];
  for(const c of candidates){
    if(selected.every(s=>Math.hypot(s.x-c.x,s.y-c.y)>=cropFraction*.9)){
      selected.push(c);
      if(selected.length===count)break;
    }
  }
  return selected.length?selected:[{x:.5,y:.5,score:0,kind:"fallback"}];
}

export async function inspectImagePair(images, options) {
  if(images.length!==2)throw Error("Expected original and enhanced image");
  await Promise.all(images.map(i=>i.decode()));
  const read=image=>{
    const canvas=document.createElement("canvas");
    canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(image,0,0);
    return ctx.getImageData(0,0,canvas.width,canvas.height);
  };
  return rankDetailRegions(read(images[0]),read(images[1]),options);
}
