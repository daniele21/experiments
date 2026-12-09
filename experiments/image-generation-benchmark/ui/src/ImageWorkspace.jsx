import { useEffect, useMemo, useRef, useState } from "react";
import VisualStudio from "./VisualStudio.jsx";
import { buildCases, dimensions } from "./studio-model.js";
import { efficiencyMatrix } from "./impact-model.js";
import { workspacePair, workspaceGenerators, clampPan } from "./workspace-model.js";
import "./image-workspace.css";

const NAMES = {flux:"FLUX.3 Klein", qwen:"Qwen Image 2.1 Turbo"};
const valid = r => Boolean(r?.valid && r.artifact_url);
const seconds = ms => ms == null ? "—" : (ms/1000).toFixed(2)+" s";
const pct = n => Number(n.toFixed(2))+"%";
const sizeText = row => { const d=dimensions(row); return d ? d.w+" × "+d.h : "Unknown dimensions"; };

function Glyph({ name, size=17 }) {
  const paths = {
    left:"M15 5l-7 7 7 7",right:"M9 5l7 7-7 7",
    minus:"M5 12h14",plus:"M5 12h14M12 5v14",
    fit:"M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5",
    expand:"M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7",
    close:"M6 6l12 12M18 6L6 18",hand:"M8 13V6a2 2 0 014 0v5-7a2 2 0 014 0v7-4a2 2 0 014 0v7c0 4-2 7-6 7h-2c-3 0-5-2-7-5l-2-3a2 2 0 013-2l2 2",
    split:"M12 3v18M8 9l-3 3 3 3M16 9l3 3-3 3",
    grid:"M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
    sliders:"M4 7h16M4 17h16M9 4v6M15 14v6",
    info:"M12 11v6M12 7h.01M22 12a10 10 0 11-20 0 10 10 0 0120 0"
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}

function Segments({ options, value, onChange, label }) {
  return <div className="iw-segments" role="group" aria-label={label}>{options.map(o=><button type="button" key={o.value} className={value===o.value?"selected":""} aria-pressed={value===o.value} onClick={()=>onChange(o.value)}>{o.label}</button>)}</div>;
}

function Canvas({ pair, split, setSplit, zoom, setZoom, pan, setPan, raw, panMode, setPanMode, onInspect }) {
  const drag = useRef(null);
  const surface = useRef(null);
  const before = pair.highres ? "Original · 1024²" : pair.standard ? "Standard resize" : "Original";
  const after = pair.highres ? "Kandinsky · 4096²" : "Kandinsky";
  const move = e => {
    if (!drag.current) return;
    const d = drag.current;
    if (d.mode === "pan") {
      const rect=surface.current.getBoundingClientRect();
      setPan(clampPan({x:d.pan.x+(e.clientX-d.x)/rect.width,y:d.pan.y+(e.clientY-d.y)/rect.height},zoom));
    } else {
      const rect=surface.current.getBoundingClientRect();
      setSplit(Math.max(0,Math.min(100,(e.clientX-rect.left)/rect.width*100)));
    }
  };
  const down=e=>{
    if(e.button!==0)return;
    e.preventDefault();
    const mode=zoom>1&&(panMode||e.shiftKey)?"pan":"split";
    drag.current={mode,x:e.clientX,y:e.clientY,pan};
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if(mode==="split")move(e);
  };
  const end=()=>{drag.current=null;};
  const imageStyle={transform:`translate(${pan.x*100}%,${pan.y*100}%) scale(${zoom})`};
  const zoomTo=value=>{const z=Math.max(1,Math.min(pair.highres?32:8,value));setZoom(z);setPan(clampPan(pan,z));};
  const zoomBy=delta=>zoomTo(zoom+delta);
  const pixelView=()=>{const width=surface.current?.getBoundingClientRect().width;if(width>0){zoomTo(4096/width);setPanMode(true);}};
  return <section className="iw-canvas-pane">
    <div className="iw-canvas-frame">
      {valid(pair.before)&&valid(pair.refined)?<div className="iw-canvas" ref={surface}
        onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
        data-pan={zoom>1&&panMode} data-original-id={pair.before.artifact_id} data-refined-id={pair.refined.artifact_id} data-zoom={zoom} data-pan-x={pan.x} data-pan-y={pan.y} data-split={split} >
        <img draggable="false" alt={before} src={pair.before.artifact_url} style={{...imageStyle,imageRendering:raw&&!pair.standard?"pixelated":"auto"}}/>
        <div className="iw-reveal" style={{clipPath:`inset(0 0 0 ${split}%)`}}><img draggable="false" alt={after} src={pair.refined.artifact_url} style={imageStyle}/></div>
        {split>4&&<span className="iw-image-label iw-before">{before}</span>}
        {split<96&&<span className="iw-image-label iw-after">{after}</span>}
        {split>0&&split<100&&<div className="iw-wipe" style={{left:split+"%"}}><span><Glyph name="split" size={20}/></span></div>}
        <input className="iw-keyboard-range" type="range" min="0" max="100" step="1" value={split} aria-label={before+" and "+after+" image reveal"} onChange={e=>setSplit(Number(e.target.value))}/>
      </div>:<div className="iw-no-image">This comparison was not available for the selected case.<small>Choose another source size or case.</small></div>}
    </div>
    <div className="iw-canvas-controls">
      <div className="iw-control-group"><button className="iw-icon" title="Zoom out" aria-label="Zoom out" disabled={zoom<=1} onClick={()=>zoomBy(-.5)}><Glyph name="minus"/></button><span className="iw-zoom-value">{zoom===1?"Fit":zoom.toFixed(1)+"×"}</span><button className="iw-icon" title="Zoom in" aria-label="Zoom in" disabled={zoom>=(pair.highres?32:8)} onClick={()=>zoomBy(.5)}><Glyph name="plus"/></button><button className="iw-icon" title="Reset zoom and pan" aria-label="Fit image" onClick={()=>{setZoom(1);setPan({x:0,y:0});setPanMode(false);}}><Glyph name="fit"/></button><button className={"iw-icon"+(panMode?" active":"")} title="Drag to pan (or hold Shift)" aria-label="Pan image" aria-pressed={panMode} disabled={zoom===1} onClick={()=>setPanMode(v=>!v)}><Glyph name="hand"/></button></div>
      {pair.highres&&<div className="iw-control-group"><button className="iw-text-button" onClick={()=>{zoomTo(4);setPanMode(true);}} title="Magnify the same region four times">Detail 4×</button><button className="iw-text-button" onClick={pixelView} title="One output pixel per CSS pixel at current viewport">Output 1:1</button></div>}<span className="iw-canvas-hint">{zoom>1&&panMode?"Drag to move image":"Drag the divider · Space to toggle"}</span>
      <button className="iw-icon" title="Open image at full resolution" aria-label="Inspect full resolution" disabled={!valid(pair.refined)} onClick={onInspect}><Glyph name="expand"/></button>
    </div>
  </section>;
}

function PipelineGrid({ current, manifest, generator, onInspect }) {
  const [method,setMethod]=useState("kandinsky");
  const [enhance,setEnhance]=useState(false);
  const groups=efficiencyMatrix(current,manifest,[],method,{},enhance);
  return <section className="iw-pipeline">
    <div className="iw-grid-heading"><div><h2>Same output size. Different paths.</h2><p>1024 × 1024 · independent generations, not aligned pixels</p></div><Segments label="Upscaling method" value={method} onChange={setMethod} options={[{value:"kandinsky",label:"Kandinsky"},{value:"lanczos",label:"Standard resize"}]}/></div>
    <div className="iw-pipeline-table">
      <div className="iw-pipeline-head"><span>Model</span><strong>{method==="kandinsky"&&enhance?"1024 + SR":"Native 1024"}</strong><strong>512 → 1024</strong><strong>256 → 1024</strong></div>
      {groups.map(g=><div className={"iw-pipeline-row"+(g.id===generator?" current":"")} key={g.id}><strong className="iw-pipeline-name">{g.label}</strong>{g.cells.map(c=><div className="iw-pipeline-cell" key={c.size}>{valid(c.row)?<button title="Inspect full resolution" onClick={()=>onInspect(c.row)}><img src={c.row.artifact_url} alt={g.label+" "+c.size} /></button>:<div className="iw-pipeline-missing">Unavailable</div>}<div><strong>{seconds(c.total)}</strong>{c.pixelShare!=null&&<small>{pct(c.pixelShare)} native pixels</small>}</div></div>)}</div>)}
    </div>
    {method==="kandinsky"&&<label className="iw-check"><input type="checkbox" checked={enhance} onChange={e=>setEnhance(e.target.checked)}/> Enhance the 1024 native image too</label>}
    <small className="iw-muted">Times are recorded stage sums, not independent end-to-end measurements.</small>
  </section>;
}

export default function ImageWorkspace({ run, onInspect, renderOutput }) {
  const query=new URLSearchParams(window.location.search);
  const director=query.get("directorRun")===run?.runId;
  const requestedCase=director?query.get("case"):null;
  const requestedModel=director?query.get("model"):null;
  const region=director&&query.get("detail")==="1";
  const cx=Number(query.get("cx")),cy=Number(query.get("cy"));
  const validRegion=region&&query.has("cx")&&query.has("cy")&&Number.isFinite(cx)&&Number.isFinite(cy)&&cx>=0&&cx<=1&&cy>=0&&cy<=1;
  const manifest=run?.manifest;
  const highres=Object.values(manifest?.parameters?.benchmark_mapping??{}).some(m=>m.highres);
  const cases=useMemo(()=>buildCases(run?.rows,manifest),[run?.rows,manifest]);
  const generators=useMemo(()=>workspaceGenerators(cases),[cases]);
  const categories=useMemo(()=>[...new Set(cases.map(c=>c.category))],[cases]);
  const [generator,setGenerator]=useState(requestedModel??"flux");
  const [sourceSize,setSize]=useState(256);
  const size=highres?1024:sourceSize;
  const [reference,setReference]=useState("original");
  const [category,setCategory]=useState("all");
  const [caseId,setCaseId]=useState(requestedCase);
  const [view,setView]=useState("enhance");
  const [split,setSplit]=useState(director?(query.get("hold")==="1"?50:92):50);
  const [zoom,setZoom]=useState(validRegion?4:1);
  const [pan,setPan]=useState(()=>validRegion?clampPan({x:(.5-cx)*4,y:(.5-cy)*4},4):{x:0,y:0});
  const [panMode,setPanMode]=useState(false);
  const [raw,setRaw]=useState(!director);
  const [focus,setFocus]=useState(false);
  const film=useRef(null);
  const visible=cases.filter(c=>category==="all"||c.category===category);
  const index=Math.max(0,visible.findIndex(c=>c.id===caseId));
  const current=visible[index];
  const activeGenerator=generators.includes(generator)?generator:generators[0];
  const pair=workspacePair(current,manifest,activeGenerator,size,reference);
  const navigate=i=>{if(visible[i]){setCaseId(visible[i].id);setPan({x:0,y:0});}};
  useEffect(()=>{if(director)return;setCaseId(null);setCategory("all");setView("enhance");setZoom(1);setPan({x:0,y:0});setSplit(50);setFocus(false);},[run?.runId]);
  useEffect(()=>{film.current?.querySelector('[aria-current="true"]')?.scrollIntoView({block:"nearest",inline:"nearest"});},[current?.id,view]);
  useEffect(()=>{
    const key=e=>{
      if(e.defaultPrevented||e.metaKey||e.ctrlKey||e.altKey||document.querySelector('[aria-modal="true"]'))return;
      if(e.key==="Escape"&&focus){setFocus(false);return;}
      if(["INPUT","SELECT","TEXTAREA","BUTTON"].includes(e.target?.tagName)||e.target?.isContentEditable)return;
      if(e.code==="Space"&&view==="enhance"){e.preventDefault();setSplit(s=>s===100?0:100);}
      if(e.key==="ArrowLeft")navigate(index-1);
      if(e.key==="ArrowRight")navigate(index+1);
    };
    window.addEventListener("keydown",key);return()=>window.removeEventListener("keydown",key);
  },[index,visible,view,focus]);
  const inspect=row=>{if(valid(row))onInspect?.({src:row.artifact_url,title:NAMES[row.model_key.split("-")[1]]??row.model_key,subtitle:row.model_key+" · "+sizeText(row),rawPixels:false});};
  const inspectPair=()=>{if(valid(pair.refined))onInspect?.({src:pair.refined.artifact_url,title:NAMES[activeGenerator]+" · Kandinsky",subtitle:sizeText(pair.refined),...(valid(pair.before)?{baseSrc:pair.before.artifact_url,baseTitle:pair.standard?"Standard resize":"Original",beforeLabel:pair.standard?"Standard resize":"Original",afterLabel:"Kandinsky",baseRawPixels:raw&&!pair.standard,baseDims:dimensions(pair.before),srDims:dimensions(pair.refined)}:{})});};
  if(director&&(!highres||!requestedCase||current?.id!==requestedCase||activeGenerator!==requestedModel||(region&&!validRegion)))return <div className="empty" data-testid="director-image-unavailable">Requested high-resolution scene unavailable.</div>;
  if(!current)return <div className="empty">No benchmark images available.</div>;
  if(view==="advanced")return <div className="iw-advanced"><button className="iw-back" onClick={()=>setView("enhance")}><Glyph name="left"/> Back to image workspace</button><VisualStudio run={run} onInspect={onInspect} renderOutput={renderOutput}/></div>;
  return <div className={"iw-shell"+(focus?" iw-focus":"")} data-view={view} data-director-run={director?run.runId:undefined} data-case-id={current.id} data-generator={activeGenerator}>
    <header className="iw-header">
      <div className="iw-view-switch"><button className={view==="enhance"?"selected":""} onClick={()=>setView("enhance")}><Glyph name="split"/> Before / after</button>{!highres&&<button className={view==="pipelines"?"selected":""} onClick={()=>setView("pipelines")}><Glyph name="grid"/> Compare pipelines</button>}</div>
      <div className="iw-case-nav"><button className="iw-icon" disabled={index===0} onClick={()=>navigate(index-1)} aria-label="Previous image"><Glyph name="left"/></button><strong>{index+1} <span>/ {visible.length}</span></strong><button className="iw-icon" disabled={index===visible.length-1} onClick={()=>navigate(index+1)} aria-label="Next image"><Glyph name="right"/></button></div>
      <div className="iw-header-actions"><button className="iw-text-button" onClick={()=>{setFocus(false);setView("advanced");}} title="All stages, original gallery and advanced analysis"><Glyph name="sliders"/> Advanced</button><button className="iw-icon" aria-label={focus?"Exit focus":"Focus mode"} title={focus?"Exit focus":"Focus mode"} onClick={()=>setFocus(v=>!v)}><Glyph name={focus?"close":"expand"}/></button></div>
    </header>
    <div className="iw-main">
      {view==="enhance"?<Canvas pair={pair} split={split} setSplit={setSplit} zoom={zoom} setZoom={setZoom} pan={pan} setPan={setPan} raw={raw} panMode={panMode} setPanMode={setPanMode} onInspect={inspectPair}/>:<PipelineGrid current={current} manifest={manifest} generator={activeGenerator} onInspect={inspect}/>}
      {view==="enhance"&&<aside className="iw-inspector">
        <div className="iw-inspector-title"><h2>{highres?"High-resolution detail":"Enhancement"}</h2><p>{highres?"Inspect fine detail at the same image region.":"Explore what AI adds to an image."}</p></div>
        <section><label className="iw-label">Generated with</label><Segments label="Generator" value={activeGenerator} onChange={setGenerator} options={generators.map(g=>({value:g,label:g==="flux"?"FLUX":"Qwen"}))}/><small>{NAMES[activeGenerator]}</small></section>
        {highres?<section><label className="iw-label">Resolution</label><div className="iw-size-flow"><span>1024 × 1024</span><Glyph name="right" size={13}/><strong>4096 × 4096</strong></div><small>4× per side · 16× pixel count</small><label className="iw-check"><input type="checkbox" checked={raw} onChange={e=>setRaw(e.target.checked)}/> Show original pixels</label></section>:<><section><label className="iw-label">Starting resolution</label><Segments label="Starting resolution" value={size} onChange={setSize} options={[256,512,1024].map(n=>({value:n,label:n+"²"}))}/><div className="iw-size-flow"><span>{size} × {size}</span><Glyph name="right" size={13}/><strong>1024 × 1024</strong></div></section>
        <section><label className="iw-label">Compare Kandinsky with</label><div className="iw-reference-options" role="group" aria-label="Comparison reference"><button className={reference==="original"||size===1024?"chosen":""} aria-pressed={reference==="original"||size===1024} onClick={()=>setReference("original")}><strong>Original</strong><small>Before enhancement</small></button>{size!==1024&&<button className={reference==="standard"?"chosen":""} aria-pressed={reference==="standard"} onClick={()=>setReference("standard")}><strong>Standard resize</strong><small>Same size · no AI (Lanczos)</small></button>}</div>{(!pair.standard&&size!==1024)&&<label className="iw-check"><input type="checkbox" checked={raw} onChange={e=>setRaw(e.target.checked)}/> Show original pixels</label>}</section></>}
        <section className="iw-stage-summary"><label className="iw-label">Recorded processing time</label><div className="iw-total">{seconds(pair.timings.total)}</div><div className="iw-stage-line"><span>Generation</span><strong>{seconds(pair.timings.generation)}</strong></div><div className="iw-stage-line"><span>Kandinsky</span><strong>{seconds(pair.timings.refinement)}</strong></div>{pair.delta!=null&&<small>{Math.abs(pair.delta).toFixed(0)}% {pair.delta>=0?"less":"more"} stage time than native 1024</small>}<details><summary>Measurement details</summary><p>Stage sum, not independently measured pipeline wall time. {highres?"16× output pixel count does not imply 16× recovered detail.":"Generating at "+size+"² uses "+pct(size*size/1024**2*100)+" of the native 1024 pixel count; this is not a quality or resource-saving score."}</p>{pair.standard&&<p>Standard resize: {seconds(pair.control?.valid?Number(pair.control.latency_ms):null)}.</p>}</details></section>
        <details className="iw-prompt"><summary>View prompt</summary><p>{current.prompt}</p><small>{current.promptId} · Sample {current.sample+1}</small></details>
      </aside>}
    </div>
    <section className="iw-filmstrip"><div className="iw-film-head"><strong>Images</strong><select aria-label="Filter images by category" value={category} onChange={e=>{setCategory(e.target.value);setCaseId(null);}}><option value="all">All categories</option>{categories.map(c=><option key={c} value={c}>{c}</option>)}</select><small>{current.category} · Sample {current.sample+1}</small></div><div className="iw-film-scroll" ref={film}>{visible.map((c,i)=>{const candidate=workspacePair(c,manifest,activeGenerator,size,reference);const thumb=highres?candidate.original:candidate.refined;return <button key={c.id} aria-current={c.id===current.id?"true":undefined} aria-label={c.promptId+" sample "+(c.sample+1)} title={c.promptId+" · Sample "+(c.sample+1)} onClick={()=>navigate(i)}>{valid(thumb)?<img src={thumb.artifact_url} alt="" loading="lazy"/>:<span className="iw-thumb-missing">—</span>}<span>{i+1}</span></button>;})}</div></section>
  </div>;
}
