import type { FrontierPoint } from '../types';
import { familyPresentation, modelPresentation } from '../modelPresentation';
import { familyLayout, frontierFamilies, familyRows, matchingOff } from './frontierFamilyLayout';
import { milliseconds, score } from '../utils';

type Layout=ReturnType<typeof familyLayout>;
export function FamilyCloudLayer({layout,focus}:{layout:Layout;focus:string|null}){
  return <g className="frontier-family-clouds" pointerEvents="none" aria-hidden="true">
    {layout.clouds.map(c=>{
      const dim=focus!==null&&focus!==c.family.id;
      const coords=c.hull.map(p=>p.x+','+p.y).join(' ');
      return <g key={c.id} data-family-cloud={c.family.id} opacity={dim ? .18 : 1}>
        {c.hull.length===1?<circle cx={c.hull[0].x} cy={c.hull[0].y} r="17" fill={c.family.color} fillOpacity=".10" stroke={c.family.color} strokeOpacity=".22"/>:
          c.hull.length===2?<polyline points={coords} fill="none" stroke={c.family.color} strokeWidth="30" strokeOpacity=".11" strokeLinecap="round"/>:
          <polygon points={coords} fill={c.family.color} fillOpacity=".08" stroke={c.family.color} strokeWidth="28" strokeOpacity=".10" strokeLinejoin="round"/>}
      </g>;
    })}
  </g>;
}
export function FamilyCloudTitles({layout,focus}:{layout:Layout;focus:string|null}){
  return <g pointerEvents="none" aria-hidden="true">{layout.clouds.map(c=>{const pos=layout.titles.get(c.id);return pos&&<text key={c.id} x={pos.x} y={pos.y} textAnchor={pos.anchor} className="frontier-family-title" style={{fill:c.family.color,opacity:focus!==null&&focus!==c.family.id ? .18 : 1}}>{c.family.name}</text>;})}</g>;
}
export function FamilyControls({points,focus,onFocus,clouds,onClouds}:{points:FrontierPoint[];focus:string|null;onFocus:(id:string|null)=>void;clouds:boolean;onClouds:(value:boolean)=>void}){
  const families=frontierFamilies(points);
  return <div className="frontier-family-controls">
    <div className="frontier-family-buttons" role="group" aria-label="Highlight model family">
      <button type="button" aria-pressed={focus===null} onClick={()=>onFocus(null)}>All families</button>
      {families.map(f=><button type="button" key={f.id} aria-pressed={focus===f.id} onClick={()=>onFocus(focus===f.id?null:f.id)}><i style={{background:f.color}}/>{f.name}<small>{f.points.length}</small></button>)}
    </div>
    <label><input type="checkbox" checked={clouds} onChange={event=>onClouds(event.target.checked)}/> Show family clusters</label>
    <small>Shading groups nearby configurations, not statistical uncertainty. Highlighting keeps the global frontier unchanged.</small>
  </div>;
}
export function FamilyDetail({points,focus,onSelect}:{points:FrontierPoint[];focus:string|null;onSelect:(signature:string)=>void}){
  const f=frontierFamilies(points).find(f=>f.id===focus);
  if(!f)return null;
  const quality=(p:FrontierPoint)=>p.quality==null?'—':p.quality<=1?p.quality.toFixed(2):score(p.quality);
  const signed=(v:number)=> (v>0?'+':'')+v.toFixed(1);
  return <section className="frontier-family-detail" aria-label={f.name+' configurations'}>
    <header><strong style={{color:f.color}}>{f.name}</strong><small>{f.points.length} configurations · observed results</small></header>
    <div className="frontier-family-detail-scroll"><table><thead><tr><th>Configuration</th><th>Quality</th><th>Response P50</th><th>Δ quality vs Off</th><th>Δ latency vs Off</th></tr></thead><tbody>
      {familyRows(f.points).map(p=>{
        const display=modelPresentation(p.model_key,p.family),off=matchingOff(p,f.points);
        const delta=off?.quality!=null&&p.quality!=null?p.quality-off.quality:null;
        const latency=off?.latency_p50_ms!=null&&off.latency_p50_ms>0&&p.latency_p50_ms!=null?(p.latency_p50_ms/off.latency_p50_ms-1)*100:null;
        return <tr key={p.model_signature}><td><button type="button" onClick={()=>onSelect(p.model_signature)} title={p.model_key}>{display.label}</button><small>{[p.parameters_b==null?null:p.parameters_b+'B',p.quantization,display.runtime].filter(Boolean).join(' · ')}</small></td><td>{quality(p)}</td><td>{milliseconds(p.latency_p50_ms)}</td><td>{delta==null?'—':signed(delta)}</td><td>{latency==null?'—':signed(latency)+'%'}</td></tr>;
      })}
    </tbody></table></div><small>Off deltas are descriptive for matching current configurations; not paired estimates. Missing values are not inferred.</small>
  </section>;
}
export function familyColor(p:FrontierPoint){return familyPresentation(p.family,p.model_key).color;}
