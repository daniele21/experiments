import { useEffect, useMemo, useState } from "react";
import { humanModelLabel } from "./family-grouping.js";
import { buildCases, variantsFor, selectVariant, selectBaseline, dimensions, inputLabel, pipelineMetrics } from "./studio-model.js";
import RefinementCompare from "./RefinementCompare.jsx";
import "./visual-studio.css";

const formatTime = n => n == null ? "—" : (n/1000).toFixed(2)+" s";
const dimText = d => d ? d.w+" × "+d.h : "Unknown size";
const usable = r => Boolean(r?.valid && r.artifact_url);
const creativity = r => r?.provider_metadata?.kandinsky_imagesr?.creativity ?? r?.generation_config?.creativity;
const safeUrl = url => "url("+JSON.stringify(url)+")";

function Tile({ row, label, raw, native, dims, record, inspect }) {
  return <article className="vs-tile">
    <div className={"vs-image"+(native?" vs-native":"")}>
      {usable(row) ? <button className="vs-image-button" onClick={()=>inspect(row)} title="Inspect image at full resolution">
        <img src={row.artifact_url} alt={label} loading="lazy" style={{imageRendering:raw?"pixelated":"auto"}} onLoad={e=>record(row,e.currentTarget)} />
      </button> : <div className="vs-missing">{row ? (row.error_message || "Output unavailable") : "Not run at this scale"}</div>}
    </div>
    <div className="vs-tile-meta"><strong>{label}</strong><span>{row ? dimText(dims) : "—"}</span></div>
  </article>;
}
function Split({ base, refined, raw, split, setSplit, record, inspect, baseDims, srDims }) {
  if (!usable(base)||!usable(refined)) return <div className="vs-missing vs-square">No matched pair at this scale</div>;
  if (baseDims && srDims && baseDims.w*srDims.h!==baseDims.h*srDims.w) return <div className="vs-missing vs-square">Different aspect ratios · use Matrix</div>;
  return <div className="vs-split" style={{aspectRatio:srDims?srDims.w+"/"+srDims.h:"1"}}>
    <img src={base.artifact_url} alt="Base" style={{imageRendering:raw?"pixelated":"auto"}} onLoad={e=>record(base,e.currentTarget)}/>
    <img src={refined.artifact_url} alt="Kandinsky" style={{clipPath:"inset(0 0 0 "+split+"%)"}} onLoad={e=>record(refined,e.currentTarget)}/>
    <span className="vs-overlay vs-left">Base</span><span className="vs-overlay vs-right">Kandinsky</span>
    {split>0&&split<100&&<div className="vs-divider" style={{left:split+"%"}}><span>↔</span></div>}
    <input type="range" min="0" max="100" value={split} onChange={e=>setSplit(Number(e.target.value))} aria-label="Synchronized before and after slider"/>
    <button className="vs-open" onClick={inspect} title="Open matched pair">↗</button>
  </div>;
}
function Crop({ row, raw, point, zoom, setPoint, dims, record }) {
  if(!usable(row)) return <div className="vs-missing vs-square">Unavailable</div>;
  const update=e=>{const box=e.currentTarget.getBoundingClientRect();setPoint({x:Math.max(0,Math.min(100,(e.clientX-box.left)/box.width*100)),y:Math.max(0,Math.min(100,(e.clientY-box.top)/box.height*100))});};
  return <div className="vs-crop" style={{aspectRatio:dims?dims.w+"/"+dims.h:"1",backgroundImage:safeUrl(row.artifact_url),backgroundSize:zoom*100+"% "+zoom*100+"%",backgroundPosition:point.x+"% "+point.y+"%",imageRendering:raw?"pixelated":"auto"}}
    role="img" aria-label="Magnified image region" onPointerDown={e=>{e.currentTarget.setPointerCapture?.(e.pointerId);update(e);}} onPointerMove={e=>{if(e.buttons===1)update(e);}}>
    <img hidden src={row.artifact_url} onLoad={e=>record(row,e.currentTarget)} alt=""/>
  </div>;
}
function Performance({ pairs, manifest, dimsFor }) {
  const values=pairs.map(p=>({...p,m:pipelineMetrics(p.base,p.refined,dimsFor(p.base),dimsFor(p.refined),manifest)}));
  const max=Math.max(1,...values.map(p=>p.m.total??p.m.refinement??p.m.generation??0));
  return <section className="vs-performance"><header><strong>Pipeline performance</strong><small>Recorded latency · pixel count is not a quality score</small></header>
    {values.map(({id,label,m})=><div key={id} className="vs-perf-row"><strong>{label}</strong><div className="vs-bar"><span className="vs-gen" style={{width:(m.generation??0)/max*100+"%"}}/><span className="vs-sr" style={{width:(m.refinement??0)/max*100+"%"}}/></div>
      <span>{formatTime(m.generation)} gen · {formatTime(m.refinement)} SR</span><strong>{m.total!=null?formatTime(m.total)+" total":"— total"}</strong><span>{m.pixelGain!=null?Number(m.pixelGain.toFixed(2))+"× pixels":"—"}</span></div>)}
    <small>Generation and refinement stage times are summed for paired native inputs; this is not independently measured pipeline wall time. See Executive for independent measurements.</small>
  </section>;
}
export default function VisualStudio({ run, onInspect, renderOutput }) {
  const manifest=run?.manifest;
  const mapping=manifest?.parameters?.benchmark_mapping??{};
  const efficiency=Object.values(mapping).some(m=>m.efficiency);
  const cases=useMemo(()=>buildCases(run?.rows,manifest),[run?.rows,manifest]);
  const categories=useMemo(()=>[...new Set(cases.map(c=>c.category))],[cases]);
  const models=useMemo(()=>[...new Set(cases.flatMap(c=>c.families.map(f=>f.base.model_key)))],[cases]);
  const scales=useMemo(()=>[...new Set(cases.flatMap(c=>c.scales))].sort((a,b)=>a-b),[cases]);
  const [category,setCategory]=useState("all");
  const [hidden,setHidden]=useState([]);
  const [caseId,setCaseId]=useState(null);
  const [view,setView]=useState("matrix");
  const [scale,setScale]=useState(null);
  const [variants,setVariants]=useState({});
  const [raw,setRaw]=useState(true);
  const [native,setNative]=useState(false);
  const [split,setSplit]=useState(50);
  const [zoom,setZoom]=useState(4);
  const [point,setPoint]=useState({x:50,y:50});
  const [loaded,setLoaded]=useState({});
  const [advanced,setAdvanced]=useState(false);
  useEffect(()=>{setCategory("all");setHidden([]);setCaseId(null);setScale(null);setVariants({});setLoaded({});setSplit(50);setPoint({x:50,y:50});},[run?.runId]);
  const visible=cases.filter(c=>category==="all"||c.category===category);
  const index=Math.max(0,visible.findIndex(c=>c.id===caseId));
  const current=visible[index];
  const activeScale=scale??scales.at(-1)??1;
  const pairs=(current?.families??[]).filter(f=>!hidden.includes(f.base.model_key)&&(!efficiency||mapping[f.base.model_key]?.native_size===1024/activeScale)).map(f=>({...f,refined:selectVariant(f,activeScale,manifest,variants[current.id+":"+f.id+":"+activeScale]),baseline:selectBaseline(f,activeScale,manifest)}));
  const hasPairs=pairs.some(f=>f.refiners.length);
  const hasBaselines=pairs.some(f=>f.baselines?.length);
  const flatShowcase=!hasPairs && !hasBaselines && (current?.standalone.length??0)>0;
  const visibleView=(!hasPairs&&(view==="impact"||view==="detail"))||(!efficiency&&view==="finals")?"matrix":view;
  const navigate=i=>{if(visible[i]){setCaseId(visible[i].id);setPoint({x:50,y:50});}};
  useEffect(()=>{
    const key=e=>{
      if(e.defaultPrevented||e.metaKey||e.ctrlKey||e.altKey||document.querySelector('[aria-modal="true"]')||["INPUT","SELECT","TEXTAREA","BUTTON"].includes(e.target?.tagName)||e.target?.isContentEditable)return;
      if(e.code==="Space"&&visibleView==="impact"){e.preventDefault();setSplit(s=>s===100?0:100);}
      if(e.key==="ArrowLeft")navigate(index-1);
      if(e.key==="ArrowRight")navigate(index+1);
    };
    window.addEventListener("keydown",key);return()=>window.removeEventListener("keydown",key);
  },[visibleView,index,visible]);
  const dimsFor=r=>loaded[r?.artifact_url]??dimensions(r);
  const record=(r,img)=>{if(!img.naturalWidth||!img.naturalHeight)return;const d={w:img.naturalWidth,h:img.naturalHeight};setLoaded(old=>old[r.artifact_url]?.w===d.w&&old[r.artifact_url]?.h===d.h?old:{...old,[r.artifact_url]:d});};
  const inspect=(row,base)=>{if(!usable(row))return;onInspect?.({src:row.artifact_url,title:humanModelLabel(row.model_key,manifest)+" · "+row.prompt_id,subtitle:dimText(dimsFor(row)),rawPixels:raw&&!row.provider_metadata?.kandinsky_imagesr&&!row.provider_metadata?.interpolation,...(usable(base)?{baseSrc:base.artifact_url,baseTitle:humanModelLabel(base.model_key,manifest)+" · Base",baseDims:dimsFor(base),srDims:dimsFor(row)}:{})});};
  const gridStyle={"--vs-columns":Math.max(1,pairs.length)};
  if(!current)return <div className="empty">No benchmark outputs.</div>;
  return <div className="visual-studio">
    <header className="vs-header"><div><span className="eyebrow">Visual benchmark studio</span><h2>Compare image quality</h2><small>{cases.length} prompt / sample cases · {models.length} base model configurations</small></div>
      <nav className="vs-tabs" aria-label="Comparison view">{[["matrix","Matrix"],["impact","Kandinsky Impact"],["detail","Detail Inspector"],["gallery","Gallery"],...(efficiency?[["finals","Final pipelines"]]:[])].map(([id,label])=><button key={id} disabled={(id==="impact"||id==="detail")&&!hasPairs} aria-pressed={visibleView===id} className={"model-chip"+(visibleView===id?" active":"")} onClick={()=>setView(id)}>{label}</button>)}</nav></header>
    <div className="vs-toolbar"><label>Category <select value={category} onChange={e=>{setCategory(e.target.value);setCaseId(null);}}><option value="all">All categories</option>{categories.map(c=><option key={c}>{c}</option>)}</select></label>
      <details className="vs-model-filter"><summary>Models · {models.length-hidden.length}/{models.length}</summary>{models.map(m=><label key={m}><input type="checkbox" checked={!hidden.includes(m)} onChange={()=>setHidden(h=>h.includes(m)?h.filter(x=>x!==m):[...h,m])}/>{humanModelLabel(m,manifest)}</label>)}</details>
      {scales.length>0&&<div className="vs-scale"><span>Upscale</span>{scales.map(s=><button key={s} className={"model-chip"+(activeScale===s?" active":"")} onClick={()=>setScale(s)}>{s}×</button>)}</div>}
      <button className={"model-chip"+(raw?" active":"")} aria-pressed={raw} onClick={()=>setRaw(v=>!v)}>{raw?"Base: Raw Pixels":"Base: Smooth"}</button>
      {visibleView==="matrix"&&<button className="model-chip" aria-pressed={native} onClick={()=>setNative(v=>!v)}>{native?"Native 1:1":"Matched view"}</button>}
    </div>
    {visibleView==="gallery"?<div className="vs-gallery">{visible.map((c,i)=><button key={c.id} className="vs-gallery-card" onClick={()=>{navigate(i);setView("matrix");}}><div className="vs-thumbnails">{c.families.filter(f=>!hidden.includes(f.base.model_key)).slice(0,4).flatMap(f=>[f.base,selectVariant(f,activeScale,manifest)].filter(usable)).concat(c.standalone.filter(usable)).slice(0,8).map((r,j)=><img key={j} loading="lazy" src={r.artifact_url} alt={r.model_key} style={{imageRendering:raw&&!r.provider_metadata?.kandinsky_imagesr?"pixelated":"auto"}}/>)}</div><strong>{c.promptId} · S{c.sample+1}</strong><small>{c.category} · {c.rows.length} outputs</small></button>)}</div>:<>
    <section className="vs-case"><div className="vs-case-nav"><button className="model-chip" disabled={index===0} onClick={()=>navigate(index-1)}>←</button><select aria-label="Prompt and sample" value={current.id} onChange={e=>navigate(visible.findIndex(c=>c.id===e.target.value))}>{visible.map((c,i)=><option key={c.id} value={c.id}>{i+1}/{visible.length} · {c.promptId} · Sample {c.sample+1}</option>)}</select><button className="model-chip" disabled={index===visible.length-1} onClick={()=>navigate(index+1)}>→</button><span className="eyebrow">{current.category}</span></div><details className="vs-prompt"><summary>Prompt · {current.promptId}</summary><p>{current.prompt}</p></details></section>
    {visibleView!=="finals"&&!pairs.length&&!flatShowcase&&<div className="empty">No base models selected for this case.</div>}
    {visibleView==="matrix"&&!flatShowcase&&pairs.length>0&&<section className="vs-board"><div className="vs-grid" style={gridStyle}>{pairs.map(f=><div key={f.id} className="vs-column">
      <header className="vs-model-title"><strong>{f.label}</strong><small>{formatTime(pipelineMetrics(f.base,null,null,null,manifest).generation)} generation</small></header>
      <Tile row={f.base} label={inputLabel(f.base,manifest)} raw={raw} native={native} dims={dimsFor(f.base)} record={record} inspect={inspect}/>
      {hasPairs&&<><div className="vs-stage-label">↓ Kandinsky ImageSR · ×{activeScale}</div><Tile row={f.refined} label={f.refined?"Refined ×"+activeScale:"No result ×"+activeScale} raw={false} native={native} dims={dimsFor(f.refined)} record={record} inspect={r=>inspect(r,f.base)}/></>}
      {hasBaselines&&<><div className="vs-stage-label">Conventional control · Lanczos ×{activeScale}</div><Tile row={f.baseline} label="Lanczos baseline" raw={false} native={native} dims={dimsFor(f.baseline)} record={record} inspect={inspect}/></>}
    </div>)}</div><small>Compare horizontally across models, vertically within each pipeline. {raw?"Base uses pixelated display.":"Base uses browser interpolation."}</small></section>}
    {visibleView==="finals"&&<section className="vs-board"><h3>All final pipelines · 1024 × 1024</h3><small>Equal final resolution; low-resolution inputs are excluded.</small><div className="vs-grid" style={{"--vs-columns":3}}>{current.rows.filter(r=>mapping[r.model_key]?.final_candidate).map(r=><Tile key={r.model_key} row={r} label={humanModelLabel(r.model_key,manifest)} raw={false} dims={dimsFor(r)} record={record} inspect={inspect}/>)}</div></section>}
    {(visibleView==="impact"||visibleView==="detail")&&<section className="vs-board"><div className="vs-inspect-tools">
      {visibleView==="impact"?<><button className="model-chip" onClick={()=>setSplit(100)}>Original</button><button className="model-chip" onClick={()=>setSplit(50)}>Split</button><button className="model-chip" onClick={()=>setSplit(0)}>Refined</button><input aria-label="All split positions" type="range" min="0" max="100" value={split} onChange={e=>setSplit(Number(e.target.value))}/><small>Space to blink</small></>:<><label>Zoom {zoom}× <input aria-label="Crop magnification" type="range" min="1" max="8" step=".5" value={zoom} onChange={e=>setZoom(Number(e.target.value))}/></label><label>X <input aria-label="Horizontal crop position" type="range" min="0" max="100" value={point.x} onChange={e=>setPoint(p=>({...p,x:Number(e.target.value)}))}/></label><label>Y <input aria-label="Vertical crop position" type="range" min="0" max="100" value={point.y} onChange={e=>setPoint(p=>({...p,y:Number(e.target.value)}))}/></label><button className="model-chip" onClick={()=>setPoint({x:50,y:50})}>Center</button><small>Synced normalized region, not semantic alignment across models</small></>}
      </div><div className="vs-grid" style={gridStyle}>{pairs.map(f=><div key={f.id} className="vs-column"><header className="vs-model-title"><strong>{f.label}</strong><small>{dimText(dimsFor(f.base))} → {dimText(dimsFor(f.refined))}</small></header>{visibleView==="impact"?<Split base={f.base} refined={f.refined} raw={raw} split={split} setSplit={setSplit} record={record} inspect={()=>inspect(f.refined,f.base)} baseDims={dimsFor(f.base)} srDims={dimsFor(f.refined)}/>:<><span className="vs-stage-label">Base</span><Crop row={f.base} raw={raw} point={point} zoom={zoom} setPoint={setPoint} dims={dimsFor(f.base)} record={record}/><span className="vs-stage-label">Kandinsky ×{activeScale}</span><Crop row={f.refined} raw={false} point={point} zoom={zoom} setPoint={setPoint} dims={dimsFor(f.refined)} record={record}/></>}</div>)}</div></section>}
    {hasPairs&&<section className="vs-variants">{pairs.map(f=>{const options=variantsFor(f,activeScale,manifest);return options.length>1?<label key={f.id}>{f.label} · variant <select value={f.refined?.model_key??""} onChange={e=>setVariants(v=>({...v,[current.id+":"+f.id+":"+activeScale]:e.target.value}))}>{options.map(r=><option key={r.model_key} value={r.model_key}>Creativity {creativity(r)??"?"} · {r.model_key}</option>)}</select></label>:null;})}</section>}
    {visibleView!=="finals"&&pairs.length>0&&!flatShowcase&&<Performance pairs={pairs} manifest={manifest} dimsFor={dimsFor}/>}
    {current.standalone.length>0&&<section className="vs-board"><h3>{flatShowcase?"Showcase / unpaired comparison":"Unpaired outputs"}</h3><small>No verified matching base artifact for these refiners. Compare visually only.</small><div className="vs-grid" style={{"--vs-columns":Math.min(4,flatShowcase?pairs.length+current.standalone.length:current.standalone.length)}}>{(flatShowcase?[...pairs.map(f=>f.base),...current.standalone].sort((a,b)=>a.model_key.localeCompare(b.model_key)):current.standalone).map((r,i)=><Tile key={i} row={r} label={humanModelLabel(r.model_key,manifest)} raw={raw&&!r.provider_metadata?.kandinsky_imagesr&&inputLabel(r,manifest)!=="Conventional baseline"} dims={dimsFor(r)} record={record} inspect={inspect}/>)}</div></section>}
    <details className="vs-advanced" onToggle={e=>setAdvanced(e.currentTarget.open)}><summary>Advanced · provenance, difference maps and all outputs</summary>{advanced&&<><div className="vs-grid" style={{"--vs-columns":Math.min(3,Math.max(1,current.rows.length))}}>{current.rows.map((r,i)=><div key={i}>{renderOutput?.(r)}</div>)}</div>{pairs.filter(f=>usable(f.base)&&usable(f.refined)).map(f=><div key={f.id}><h4>{f.label} · Difference map (interpolated base; changes ≠ improvements)</h4><RefinementCompare baseRow={f.base} refiners={[f.refined]} manifest={manifest} mode="diff" selectedScale={activeScale} onInspect={onInspect}/></div>)}</>}</details>
    </>}
  </div>;
}
