import { matchesThinking, type ThinkingFilter as ThinkingMode } from '../modelPresentation';
import { ThinkingFilter } from '../components/ThinkingFilter';
import { useMemo, useState } from 'react';
import {
  Boxes,
  Download,
  Info,
  Search,
  Sparkles,
  Star,
  TrendingUp,
} from 'lucide-react';
import { overview, comparisonScopes } from '../data';
import type {
  FrontierPoint,
  SensitivityPoint,
} from '../types';
import { bytes, capabilityLabel, milliseconds, points, score } from '../utils';
import { PageHeader } from '../components/Shell';
import { FrontierModelPicker } from '../components/FrontierModelPicker';
import { CleanFrontier, cleanFrontierMetric } from '../components/CleanFrontier';
import { currentQuery, updateQuery } from '../queryState';
import { configurationPresentation, hideOlderQwen, familyPresentation, modelDisplayLabel, sensitivityConfigurationLabel, sensitivityDimensionLabel, sensitivityCampaignLabel } from '../modelPresentation';
import { familyLayout } from '../components/frontierFamilyLayout';
import { FamilyCloudLayer, FamilyCloudTitles, FamilyControls, FamilyDetail, familyColor } from '../components/FrontierFamilyVisuals';
import { filterFrontierSelection, recalculateFrontier } from '../components/frontierSelection';

type FrontierMetric =
  | 'parameters_b'
  | 'artifact_size_bytes'
  | 'peak_rss_bytes'
  | 'latency_p50_ms';
type FrontierSort = 'parameters' | 'quality' | 'metric' | 'model';

const FRONTIER_METRICS: Record<
  FrontierMetric,
  {
    label: string;
    compactLabel: string;
    format: (value: number | null) => string;
  }
> = {
  parameters_b: {
    label: 'Parameters',
    compactLabel: 'Params',
    format: (value) => value == null ? '—' : `${value}B`,
  },
  artifact_size_bytes: {
    label: 'Artifact size',
    compactLabel: 'Artifact',
    format: bytes,
  },
  peak_rss_bytes: {
    label: 'Peak process RSS',
    compactLabel: 'RSS',
    format: bytes,
  },
  latency_p50_ms: {
    label: 'Response time (P50)',
    compactLabel: 'P50 latency',
    format: milliseconds,
  },
};

function paretoFor(point: FrontierPoint, metric: FrontierMetric): boolean {
  if (metric === 'parameters_b') return point.pareto_parameters;
  if (metric === 'artifact_size_bytes') return point.pareto_artifact_size;
  if (metric === 'peak_rss_bytes') return point.pareto_peak_rss;
  return point.pareto_latency;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function scale(
  value: number,
  min: number,
  max: number,
  targetMin: number,
  targetMax: number,
): number {
  if (max === min) return (targetMin + targetMax) / 2;
  return targetMin + ((value - min) / (max - min)) * (targetMax - targetMin);
}

function qualityText(value: number | null): string {
  if (value == null) return '—';
  return value <= 1 ? value.toFixed(2) : score(value);
}

function frontierMetricValue(point: FrontierPoint, metric: FrontierMetric): number | null {
  const value = point[metric];
  return finite(value) ? value : null;
}

function FrontierChart({
  points: data,
  metric,
  highlightedSignature,
  selectedSignature,
  onHover,
  onSelect,
  noModelsSelected,
  showClouds,
  focusedFamily,
}: {
  points: FrontierPoint[];
  metric: FrontierMetric;
  highlightedSignature: string | null;
  selectedSignature: string | null;
  onHover: (signature: string | null) => void;
  onSelect: (signature: string) => void;
  noModelsSelected: boolean;
  showClouds:boolean;
  focusedFamily:string|null;
}) {
  const pointsWithData = data.filter(
    (point) => finite(point[metric]) && finite(point.quality),
  );

  if (pointsWithData.length === 0) {
    return (
      <div className="frontier-empty-state">
        <div className="frontier-empty-icon"><TrendingUp size={18} /></div>
        <strong>{noModelsSelected ? 'No models selected' : 'No comparable frontier evidence yet'}</strong>
        <span>{noModelsSelected ? 'Select one or more models using the Models filter above.' : 'Run and project local standard benchmarks to populate this view.'}</span>
      </div>
    );
  }

  const rawXs = pointsWithData.map((point) => Number(point[metric]));
  const transformX = (value: number) =>
    metric === 'parameters_b' && value > 0 ? Math.log10(value) : value;
  const transformedXs = rawXs.map(transformX);
  const minX = Math.min(...transformedXs);
  const maxX = Math.max(...transformedXs);
  const xPad = maxX === minX ? Math.max(Math.abs(minX)*0.1, 0.01) : (maxX - minX) * 0.1;
  const domainMinX = metric === 'parameters_b' ? minX - xPad : Math.max(0, minX - xPad);
  const domainMaxX = maxX + xPad;

  const qualities = pointsWithData.map((point) => Number(point.quality));
  const observedMinY = Math.min(...qualities);
  const observedMaxY = Math.max(...qualities);
  const normalizedQuality = observedMinY >= 0 && observedMaxY <= 1;
  const yPad = normalizedQuality
    ? 0
    : Math.max(2, (observedMaxY - observedMinY) * 0.15);
  const minY = normalizedQuality ? 0 : Math.max(0, observedMinY - yPad);
  const maxY = normalizedQuality ? 1 : Math.min(100, observedMaxY + yPad);

  const x = (point: FrontierPoint) =>
    scale(transformX(Number(point[metric])), domainMinX, domainMaxX, 78, 844);
  const y = (point: FrontierPoint) =>
    scale(Number(point.quality), minY, maxY, 286, 36);

  const efficient = pointsWithData.filter(point=>paretoFor(point,metric))
    .sort((a,b)=>Number(a[metric])-Number(b[metric]) || Number(a.quality)-Number(b.quality));

  const yTicks = normalizedQuality
    ? [0, 0.25, 0.5, 0.75, 1]
    : Array.from({ length: 5 }, (_, index) => minY + ((maxY - minY) * index) / 4);

  const uniqueMetricValues = [...new Set(rawXs)].sort((a, b) => a - b);
  const xTicks =
    uniqueMetricValues.length <= 5
      ? uniqueMetricValues
      : Array.from({ length: 5 }, (_, index) => {
          const transformed = domainMinX + ((domainMaxX - domainMinX) * index) / 4;
          return metric === 'parameters_b' ? Math.pow(10, transformed) : transformed;
        });

  const layout=familyLayout(pointsWithData.map(point=>({point,x:x(point),y:y(point)})),
    {left:78,right:884,top:14,bottom:282},showClouds,focusedFamily,highlightedSignature,p=>paretoFor(p,metric));
  const sortedForLabels=[...pointsWithData].sort((a,b)=>
    Number(paretoFor(a,metric))-Number(paretoFor(b,metric)));
  const detail=pointsWithData.find(point=>point.model_signature===highlightedSignature);
  const detailName=detail ? configurationPresentation(detail) : null;

  return (
    <div className="frontier-chart-shell">
      <svg
        className="frontier-scatter"
        viewBox="0 0 900 340"
        role="group"
        aria-label="Quality versus deployment resource Pareto frontier"
        onMouseLeave={()=>onHover(null)}
      >
        <g className="frontier-grid">
          {yTicks.map((tick) => {
            const yy = scale(tick, minY, maxY, 286, 36);
            return (
              <g key={`y-${tick}`}>
                <line x1="78" y1={yy} x2="844" y2={yy} />
                <text x="66" y={yy + 3} textAnchor="end">
                  {normalizedQuality ? tick.toFixed(2).replace(/0+$/, '').replace(/\.$/, '') : score(tick)}
                </text>
              </g>
            );
          })}
          {xTicks.map((tick) => {
            const xx = scale(transformX(tick), domainMinX, domainMaxX, 78, 844);
            return (
              <g key={`x-${tick}`}>
                <line x1={xx} y1="36" x2={xx} y2="286" />
                <text x={xx} y="306" textAnchor="middle">
                  {FRONTIER_METRICS[metric].format(tick)}
                </text>
              </g>
            );
          })}
        </g>

        <line x1="78" y1="286" x2="844" y2="286" className="frontier-axis" />
        <line x1="78" y1="36" x2="78" y2="286" className="frontier-axis" />

        <FamilyCloudLayer layout={layout} focus={focusedFamily}/>
        {efficient.length>1&&<polyline points={efficient.map(point=>x(point)+','+y(point)).join(' ')} className="frontier-spine frontier-global-spine" pointerEvents="none"/>}

        {sortedForLabels.map((point) => {
          const pareto = paretoFor(point, metric);
          const isHighlighted = highlightedSignature === point.model_signature;
          const isSelected = selectedSignature === point.model_signature;
          const hasFocus = Boolean(highlightedSignature || selectedSignature);
          const cx = x(point);
          const cy = y(point);
          const label=layout.labels.get(point.model_signature);
          const inFamily=focusedFamily===null||familyPresentation(point.family,point.model_key).id===focusedFamily;
          const presentation=configurationPresentation(point);
          const coincident=pointsWithData.filter(other=>x(other)===cx&&y(other)===cy).length;

          return (
            <g
              key={point.model_signature}
              className={[
                'frontier-node',
                pareto ? 'pareto' : 'dominated',
                isHighlighted ? 'highlighted' : '',
                isSelected ? 'selected' : '',
                !inFamily&&!isHighlighted&&!isSelected ? 'family-deemphasized' : '',
                !focusedFamily&&hasFocus && !isHighlighted && !isSelected ? 'deemphasized' : '',
              ].filter(Boolean).join(' ')}
              role="button"
              tabIndex={0}
              aria-label={presentation.label+' · '+qualityText(point.quality)+' · '+FRONTIER_METRICS[metric].format(point[metric])}
              aria-pressed={isSelected}
              onFocus={()=>onHover(point.model_signature)}
              onBlur={()=>onHover(null)}
              onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();onSelect(point.model_signature)}}}
              onMouseEnter={()=>onHover(point.model_signature)}
              onMouseLeave={()=>onHover(null)}
              onClick={() => onSelect(point.model_signature)}
            >
              <circle
                className="frontier-node-halo"
                cx={cx}
                cy={cy}
                r={isHighlighted || isSelected ? 12 : 0}
              />
              <circle className="frontier-node-dot" cx={cx} cy={cy}
                r={pareto ? 7 : 5.5} style={{fill:familyColor(point),opacity:pareto||focusedFamily!==null&&inFamily||isHighlighted?1:.58}}/>
              {coincident>1&&<circle cx={cx} cy={cy} r="10" className="frontier-overlap-ring" pointerEvents="none"/>}
              {label&&<g pointerEvents="none"><line x1={cx} y1={cy} x2={label.x} y2={label.y-4} className="frontier-label-leader" stroke={familyColor(point)}/><text x={label.x} y={label.y} textAnchor={label.anchor} className="frontier-node-label">{layout.names.get(point.model_signature)}</text></g>}
              <title>{presentation.label} · {point.quantization??'Quantization unknown'}{coincident>1?' · '+coincident+' coincident configurations':''}</title>
            </g>
          );
        })}

        <FamilyCloudTitles layout={layout} focus={focusedFamily}/>
        <text x="462" y="332" textAnchor="middle" className="frontier-axis-title">
          {FRONTIER_METRICS[metric].label} · lower is better
        </text>
        <text
          x="19"
          y="165"
          textAnchor="middle"
          transform="rotate(-90 19 165)"
          className="frontier-axis-title"
        >
          Quality · higher is better
        </text>
      </svg>

      <div className="frontier-point-detail" aria-live="polite">
        {detail&&detailName?<><div><strong title={detail.model_key}>{detailName.label}</strong><small>{[detail.parameters_b==null?null:detail.parameters_b+'B',detail.quantization,detailName.runtime].filter(Boolean).join(' · ')}</small></div>
          <div><small>Quality</small><strong>{qualityText(detail.quality)}</strong></div>
          <div><small>{FRONTIER_METRICS[metric].label}</small><strong>{FRONTIER_METRICS[metric].format(detail[metric])}</strong></div>
          <div><small>Trade-off</small><strong>{paretoFor(detail,metric)?'Non-dominated':'Dominated'}</strong></div>
          {pointsWithData.filter(other=>x(other)===x(detail)&&y(other)===y(detail)).length>1&&<small>Overlapping points: use the table to inspect each configuration.</small>}
        </>:<small>Hover or select a point (or a table row) to inspect quantization, runtime and measured results.</small>}
      </div>
    </div>
  );
}

function downloadFrontierCsv(points: FrontierPoint[], metric: FrontierMetric) {
  const escape = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  const rows = [
    ['model', 'configuration', 'comparison_signature', 'source_model_signature', 'source_run_id', 'configuration_id', 'sampling_policy', 'reasoning_budget', 'family', 'parameters_b', 'quantization', 'quality', metric, 'state'],
    ...points.map((point) => [
      point.model_key,
      configurationPresentation(point).label,
      point.model_signature,
      point.source_model_signature ?? point.model_signature,
      point.source_run_id,
      point.configuration_id,
      point.sampling_policy,
      point.reasoning_budget,
      point.family,
      point.parameters_b,
      point.quantization,
      point.quality,
      point[metric],
      paretoFor(point, metric) ? 'pareto' : 'dominated',
    ]),
  ];
  const csv = rows.map((row) => row.map(escape).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `mcb-frontier-${metric}.csv`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function FrontierPage() {
  const [scope,setScope]=useState<'core'|'advanced'|'advanced-v2'>(()=>{const s=currentQuery().get('scope');return s==='advanced'||s==='advanced-v2'?s:'core'});
  return <><div className="frontier-filter-bar"><label>Benchmark suite <select
    value={scope} onChange={e=>{const next=e.target.value as 'core'|'advanced'|'advanced-v2';setScope(next);updateQuery({scope:next,family:null});}}>
    <option value="core">Core · 468 cases</option><option value="advanced">Advanced v1 · 300 cases</option><option value="advanced-v2">Advanced v2 · 96 cases</option></select></label></div>
    <FrontierContent key={scope} scope={scope}/></>;
}
function FrontierContent({scope}:{scope:'core'|'advanced'|'advanced-v2'}) {
  const payload = scope==='core' ? overview.frontier : comparisonScopes[scope].frontier;
  const [thinking, setThinking] = useState<ThinkingMode>('all');
  const [clean,setClean]=useState(()=>currentQuery().get('clean')==='1');
  const [headline,setHeadline]=useState(()=>currentQuery().get('headline')??'');
  const [metric, setMetric] = useState<FrontierMetric>(()=>cleanFrontierMetric(currentQuery().get('metric'))??'latency_p50_ms');
  const [onlyEfficient,setOnlyEfficient]=useState(false);
  const [showOlder,setShowOlder]=useState(false);
  const [showClouds,setShowClouds]=useState(true);
  const [focusedFamily,setFocusedFamily]=useState<string|null>(null);
  const [family, setFamily] = useState(()=>{const requested=currentQuery().get('family');return requested&&payload?.families.includes(requested)?requested:'all'});
  const [selectedModelSignatures, setSelectedModelSignatures] = useState<string[] | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<FrontierSort>('metric');
  const [hoveredSignature, setHoveredSignature] = useState<string | null>(null);
  const [selectedSignature, setSelectedSignature] = useState<string | null>(null);

  const familyPoints = useMemo(
    () =>
      (payload?.points ?? []).filter(
        (point) =>
          point.deployment === 'local' && matchesThinking(point.model_key, thinking) &&
          (family === 'all' || point.family === family),
      ),
    [payload, family, thinking],
  );

  const availablePoints=useMemo(()=>showOlder?familyPoints:hideOlderQwen(familyPoints,metric),[familyPoints,showOlder,metric]);
  const hiddenOlder=familyPoints.length-hideOlderQwen(familyPoints,metric).length;
  const localPoints = useMemo(
    () => recalculateFrontier(filterFrontierSelection(availablePoints, selectedModelSignatures)),
    [availablePoints, selectedModelSignatures],
  );

  const comparablePoints = localPoints.filter(
    (point) => finite(point.quality) && finite(point[metric]),
  );
  const paretoPoints = comparablePoints.filter((point) => paretoFor(point, metric));
  const paretoCount = paretoPoints.length;
  const displayed=onlyEfficient?paretoPoints:comparablePoints;
  const focus=displayed.some(p=>familyPresentation(p.family,p.model_key).id===focusedFamily)?focusedFamily:null;
  const focusFamily=(id:string|null)=>{setFocusedFamily(id);setHoveredSignature(null);setSelectedSignature(null);};
  const familyControls=<FamilyControls points={displayed} focus={focus} onFocus={focusFamily} clouds={showClouds} onClouds={setShowClouds}/>;
  const highlightedSignature = hoveredSignature ?? selectedSignature;

  const bestOverall = [...comparablePoints]
    .sort((a, b) => Number(b.quality) - Number(a.quality))[0];

  const efficientSmall = [...paretoPoints]
    .sort((a, b) => Number(a[metric]) - Number(b[metric]))[0];

  const orderedPareto = [...paretoPoints].sort(
    (a, b) => Number(a[metric]) - Number(b[metric]),
  );
  let largestGain:
    | { from: FrontierPoint; to: FrontierPoint; delta: number }
    | undefined;
  for (let index = 1; index < orderedPareto.length; index += 1) {
    const from = orderedPareto[index - 1];
    const to = orderedPareto[index];
    const delta = Number(to.quality) - Number(from.quality);
    if (delta > 0 && (!largestGain || delta > largestGain.delta)) {
      largestGain = { from, to, delta };
    }
  }

  const tablePoints = [...comparablePoints]
    .filter((point) => {
      const normalized = query.trim().toLowerCase();
      if (!normalized) return true;
      return [
        point.model_key,
        configurationPresentation(point).label,
        point.family,
        point.quantization,
        paretoFor(point, metric) ? 'pareto' : 'dominated',
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(normalized));
    })
    .sort((a, b) => {
      if (sort === 'quality') return Number(b.quality) - Number(a.quality);
      if (sort === 'metric') return Number(a[metric]) - Number(b[metric]);
      if (sort === 'model') return configurationPresentation(a).label.localeCompare(configurationPresentation(b).label,undefined,{numeric:true});
      return Number(a.parameters_b ?? Infinity) - Number(b.parameters_b ?? Infinity);
    });

  const selectedFamilyLabel = selectedModelSignatures === null
    ? (family === 'all' ? 'all local families' : family)
    : 'the selected models';

  const olderControl=hiddenOlder>0?<div className="frontier-cohort-note"><label><input type="checkbox" checked={showOlder} onChange={event=>{setShowOlder(event.target.checked);setSelectedSignature(null);setHoveredSignature(null)}}/> Include older Qwen 3.8 configurations ({hiddenOlder})</label><small>New comparison entries preferred by default; historical evidence is preserved.</small></div>:null;

  if(clean)return <div className="frontier-page">
    <PageHeader eyebrow="Local deployment frontier" title="Pareto Frontier" description="Presentation Clean · observed deployment evidence" actions={<button type="button" className="frontier-download" onClick={()=>{setClean(false);updateQuery({clean:null})}}>Explore</button>}/>
    <div className="frontier-filter-bar">
      <ThinkingFilter value={thinking} onChange={mode=>{setThinking(mode);setSelectedModelSignatures(null);setHoveredSignature(null);setSelectedSignature(null)}}/>
      <label><span>X axis</span><select aria-label="Frontier metric" value={metric} onChange={e=>{const next=e.target.value as FrontierMetric;setMetric(next);updateQuery({metric:next})}}>{Object.entries(FRONTIER_METRICS).map(([key,config])=><option key={key} value={key}>{config.label}</option>)}</select></label>
      <label><span>Family</span><select aria-label="Frontier family" value={family} onChange={e=>{setFamily(e.target.value);setSelectedModelSignatures(null);updateQuery({family:e.target.value==='all'?null:e.target.value})}}><option value="all">All families</option>{(payload?.families??[]).map(value=><option key={value} value={value}>{value}</option>)}</select></label>
      <FrontierModelPicker models={availablePoints} selectedSignatures={selectedModelSignatures} onChange={setSelectedModelSignatures}/>
      <label><span>Headline</span><input aria-label="Frontier headline" maxLength={56} value={headline} onChange={e=>{setHeadline(e.target.value);updateQuery({headline:e.target.value||null})}}/></label>
    </div>
    {olderControl}
    {familyControls}
    <CleanFrontier key={metric+'|'+family+'|'+localPoints.map(p=>p.model_signature).join('|')} points={onlyEfficient?paretoPoints:localPoints} metric={metric} fixture={Boolean(overview.fixture)} cohort={selectedFamilyLabel} headline={headline} showClouds={showClouds} focusedFamily={focus}/>
  </div>;

  return (
    <div className="frontier-page">
      <PageHeader
        eyebrow="Local deployment frontier"
        title="Pareto Frontier"
        description={scope.toUpperCase()+" · Complete aligned benchmark configurations only. Change the horizontal axis to explore model size or memory."}
        actions={
          <div className="frontier-header-kpis">
            <button type="button" className="frontier-download" onClick={()=>{setClean(true);updateQuery({clean:"1",metric,family:family==="all"?null:family})}}>Clean 4:5</button>
            <div className="frontier-header-kpi">
              <span className="frontier-header-kpi-icon"><Boxes size={16} /></span>
              <div><strong>{localPoints.length}</strong><small>Local configs</small></div>
              <Info size={13} />
            </div>
            <div className="frontier-header-kpi">
              <span className="frontier-header-kpi-icon"><Star size={16} /></span>
              <div><strong>{paretoCount}</strong><small>Pareto-efficient</small></div>
              <Info size={13} />
            </div>
          </div>
        }
      />

      {scope!=='core'&&familyPoints.some(p=>p.source_model_signature)&&<p className="cohort-note">Reviewed model-card configurations use identical Advanced tasks and samples. Comparisons across sampling policies are observational; latency is measured, not inferred from requested budgets.</p>}
      <section className="frontier-filter-bar">
      <ThinkingFilter value={thinking} onChange={mode=>{setThinking(mode);setSelectedModelSignatures(null);setHoveredSignature(null);setSelectedSignature(null)}}/>
        <label>
          <span>X axis</span>
          <select
            value={metric}
            onChange={(event) => {
              const next=event.target.value as FrontierMetric;
              setMetric(next);updateQuery({metric:next});
              setSelectedSignature(null);setHoveredSignature(null);
            }}
          >
            {Object.entries(FRONTIER_METRICS).map(([key, config]) => (
              <option key={key} value={key}>{config.label}</option>
            ))}
          </select>
        </label>
        <label><span>Show</span><select value={onlyEfficient?'efficient':'all'} onChange={event=>{setOnlyEfficient(event.target.value==='efficient');setSelectedSignature(null);setHoveredSignature(null)}}><option value="all">All configurations</option><option value="efficient">Best trade-offs only</option></select></label>
        <label>
          <span>Family</span>
          <select
            value={family}
            onChange={(event) => {
              setFamily(event.target.value);
              updateQuery({family:event.target.value==='all'?null:event.target.value});
              setSelectedModelSignatures(null);
              setHoveredSignature(null);
              setSelectedSignature(null);
            }}
          >
            <option value="all">All families</option>
            {(payload?.families ?? []).map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
        </label>
        <FrontierModelPicker
          models={availablePoints}
          selectedSignatures={selectedModelSignatures}
          onChange={(selection) => {
            setSelectedModelSignatures(selection);
            setHoveredSignature(null);
            setSelectedSignature(null);
          }}
        />
      </section>

      {olderControl}
      <div className="frontier-primary-grid">
        <section className="frontier-chart-card">
          <div className="frontier-card-heading">
            <div>
              <h2>{metric==='latency_p50_ms'?'Quality vs Response Time':'Quality vs '+FRONTIER_METRICS[metric].label}</h2>
              <p>
                Higher = better quality. Left = {metric==='latency_p50_ms'?'faster responses':'lower resource use'}. The line connects the best measured trade-offs in this selection.
              </p>
            </div>
            <div className="frontier-legend">
              <span><i className="frontier-legend-dot frontier-solid" /> Best trade-off</span>
              <span><i className="frontier-legend-dot frontier-faded" /> Dominated</span>

            </div>
          </div>
          {familyControls}
          <FrontierChart
            points={displayed}
            showClouds={showClouds}
            focusedFamily={focus}
            noModelsSelected={selectedModelSignatures?.length === 0}
            metric={metric}
            highlightedSignature={highlightedSignature}
            selectedSignature={selectedSignature}
            onHover={setHoveredSignature}
            onSelect={(signature) =>
              setSelectedSignature((current) => current === signature ? null : signature)
            }
          />
          <FamilyDetail points={comparablePoints} focus={focus} onSelect={signature=>{setOnlyEfficient(false);setHoveredSignature(null);setSelectedSignature(signature)}}/>
        </section>

        <aside className="frontier-insights-card">
          <div className="frontier-insights-title">
            <span><Sparkles size={16} /></span>
            <div>
              <strong>Key takeaways</strong>
              <small>Derived from the current filters</small>
            </div>
          </div>

          <div className="frontier-insight">
            <span className="frontier-insight-icon"><Star size={16} /></span>
            <div>
              <small>Highest measured quality</small>
              <strong>{bestOverall?configurationPresentation(bestOverall).label:'No measured model'}</strong>
              <p>
                {bestOverall
                  ? `Highest measured quality (${qualityText(bestOverall.quality)}) in ${selectedFamilyLabel}.`
                  : 'Project standard benchmark evidence to unlock this insight.'}
              </p>
            </div>
          </div>

          <div className="frontier-insight">
            <span className="frontier-insight-icon"><TrendingUp size={16} /></span>
            <div>
              <small>Largest frontier quality gap</small>
              <strong>{largestGain ? `+${largestGain.delta.toFixed(2)}` : '—'}</strong>
              <p>
                {largestGain
                  ? `${configurationPresentation(largestGain.from).label} → ${configurationPresentation(largestGain.to).label}`
                  : 'At least two measured frontier points are needed.'}
              </p>
            </div>
          </div>

          <div className="frontier-insight">
            <span className="frontier-insight-icon"><Boxes size={16} /></span>
            <div>
              <small>
                {metric === 'parameters_b' ? 'Most efficient small model' : `Lowest ${FRONTIER_METRICS[metric].compactLabel.toLowerCase()}`}
              </small>
              <strong>{efficientSmall?configurationPresentation(efficientSmall).label:'—'}</strong>
              <p>
                {efficientSmall
                  ? `Pareto-efficient at ${FRONTIER_METRICS[metric].format(frontierMetricValue(efficientSmall, metric))}.`
                  : 'No Pareto point is available for this metric.'}
              </p>
            </div>
          </div>

          <div className="frontier-insight summary">
            <span className="frontier-insight-icon"><Info size={16} /></span>
            <div>
              <small>Frontier summary</small>
              <strong>
                {comparablePoints.length
                  ? `${paretoCount} of ${comparablePoints.length} measured configs`
                  : 'No comparable evidence'}
              </strong>
              <p>
                {comparablePoints.length
                  ? `${Math.round((paretoCount / comparablePoints.length) * 100)}% of this cohort is Pareto-efficient on ${FRONTIER_METRICS[metric].label.toLowerCase()}.`
                  : 'Run and project local benchmarks to populate the frontier.'}
              </p>
            </div>
          </div>
        </aside>
      </div>

      <section className="frontier-results-card">
        <div className="frontier-results-heading">
          <div>
            <h2>Model results</h2>
            <p>All measured configurations in the selected cohort (including dominated points). Quantization and runtime remain visible here.</p>
          </div>
          <div className="frontier-results-actions">
            <label className="frontier-search">
              <Search size={15} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search models..."
                aria-label="Search frontier models"
              />
            </label>
            <button
              type="button"
              className="frontier-download"
              onClick={() => downloadFrontierCsv(tablePoints, metric)}
              disabled={tablePoints.length === 0}
            >
              <Download size={15} />
              Download CSV
            </button>
          </div>
        </div>

        <div className="frontier-table-wrap">
          <table className="frontier-table">
            <thead>
              <tr>
                <th>
                  <button type="button" onClick={() => setSort('model')}>Model</button>
                </th>
                <th>Family</th>
                <th>
                  <button type="button" onClick={() => setSort('parameters')}>Params</button>
                </th>
                <th>Quant.</th>
                <th>
                  <button type="button" onClick={() => setSort('quality')}>Quality ↑</button>
                </th>
                {metric !== 'parameters_b' ? (
                  <th>
                    <button type="button" onClick={() => setSort('metric')}>
                      {FRONTIER_METRICS[metric].compactLabel}
                    </button>
                  </th>
                ) : null}
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {tablePoints.map((point) => {
                const active = highlightedSignature === point.model_signature;
                return (
                  <tr
                    key={point.model_signature}
                    className={active ? 'active' : ''}
                    onMouseEnter={() => setHoveredSignature(point.model_signature)}
                    onMouseLeave={() => setHoveredSignature(null)}
                    onClick={() => {
                      if(onlyEfficient&&!paretoFor(point,metric))setOnlyEfficient(false);
                      setSelectedSignature(current=>current===point.model_signature?null:point.model_signature);
                    }}
                  >
                    <td><strong title={point.model_key}>{configurationPresentation(point).label}</strong>{configurationPresentation(point).runtime&&<small className="frontier-table-runtime">{configurationPresentation(point).runtime}</small>}</td>
                    <td>{point.family ?? '—'}</td>
                    <td>{point.parameters_b == null ? '—' : `${point.parameters_b}B`}</td>
                    <td><span className="frontier-quant-pill">{point.quantization ?? '—'}</span></td>
                    <td><strong>{qualityText(point.quality)}</strong></td>
                    {metric !== 'parameters_b' ? (
                      <td>{FRONTIER_METRICS[metric].format(frontierMetricValue(point, metric))}</td>
                    ) : null}
                    <td>
                      <span className={`frontier-state ${paretoFor(point, metric) ? 'pareto' : 'dominated'}`}>
                        <i />
                        {paretoFor(point, metric) ? 'Pareto' : 'Dominated'}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {tablePoints.length === 0 ? (
            <div className="frontier-table-empty">No model matches the current filters.</div>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function dimensionValue(point: SensitivityPoint, dimension: string): unknown {
  const [namespace, key] = dimension.split('.', 2);
  const source =
    namespace === 'runtime' ? point.runtime_config : point.inference_config;
  return source[key];
}

function deltaPercent(value: number | null): string {
  if (value == null) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(1)}%`;
}

function SensitivityChart({
  data,
  dimension,
}: {
  data: SensitivityPoint[];
  dimension: string;
}) {
  const numeric = data
    .map((point) => ({
      point,
      x: dimensionValue(point, dimension),
      y: point.primary_value,
    }))
    .filter(
      (item): item is { point: SensitivityPoint; x: number; y: number } =>
        finite(item.x) && finite(item.y),
    )
    .sort((a, b) => a.x - b.x);

  if (numeric.length < 2) {
    return (
      <div className="experiment-empty">
        At least two completed numeric configurations are needed for this curve.
      </div>
    );
  }

  const minX = Math.min(...numeric.map((item) => item.x));
  const maxX = Math.max(...numeric.map((item) => item.x));
  const minY = Math.min(...numeric.map((item) => item.y));
  const maxY = Math.max(...numeric.map((item) => item.y));
  const cx = (value: number) => scale(value, minX, maxX, 75, 835);
  const cy = (value: number) => scale(value, minY, maxY, 295, 42);
  const path = numeric.map((item) => `${cx(item.x)},${cy(item.y)}`).join(' ');

  const [tooltip, setTooltip] = useState<{
    x: number;
    y: number;
    point: SensitivityPoint;
    valX: number;
    valY: number;
  } | null>(null);

  return (
    <div className="experiment-chart-shell" style={{ position: 'relative' }}>
      <svg
        className="experiment-scatter"
        viewBox="0 0 900 350"
        onMouseLeave={() => setTooltip(null)}
      >
        <line x1="72" y1="305" x2="850" y2="305" className="chart-axis" />
        <line x1="72" y1="34" x2="72" y2="305" className="chart-axis" />
        <polyline points={path} className="sensitivity-line" />
        {numeric.map(({ point, x, y }) => {
          const isHovered = tooltip?.point.configuration_id === point.configuration_id;
          return (
            <g
              key={point.configuration_id}
              style={{ cursor: 'pointer' }}
              onMouseEnter={(event) => {
                const rect = event.currentTarget.closest('.experiment-chart-shell')?.getBoundingClientRect();
                if (rect) {
                  setTooltip({
                    x: event.clientX - rect.left,
                    y: event.clientY - rect.top,
                    point,
                    valX: x,
                    valY: y,
                  });
                }
              }}
              onMouseMove={(event) => {
                const rect = event.currentTarget.closest('.experiment-chart-shell')?.getBoundingClientRect();
                if (rect) {
                  setTooltip((prev) => prev ? {
                    ...prev,
                    x: event.clientX - rect.left,
                    y: event.clientY - rect.top,
                  } : null);
                }
              }}
              onMouseLeave={() => setTooltip(null)}
            >
              <circle
                cx={cx(x)}
                cy={cy(y)}
                r={point.is_baseline ? (isHovered ? 10 : 8) : (isHovered ? 8 : 6)}
                className={point.is_baseline ? 'sensitivity-point baseline' : 'sensitivity-point'}
              />
              <text x={cx(x)} y={327} textAnchor="middle" className="chart-caption">
                {String(x)}
              </text>
            </g>
          );
        })}
        <text x="450" y="346" textAnchor="middle" className="chart-caption">
          {sensitivityDimensionLabel(dimension)}
        </text>
      </svg>

      {tooltip ? (
        <div
          className="chart-dot-tooltip"
          style={{
            left: tooltip.x,
            top: tooltip.y,
          }}
        >
          <div className="dot-tooltip-header">
            <span
              className={`dot-tooltip-badge ${tooltip.point.is_baseline ? 'baseline' : 'sensitivity'}`}
            />
            <strong className="dot-tooltip-title">{sensitivityConfigurationLabel(tooltip.point)}</strong>
          </div>
          <div className="dot-tooltip-body">
            <div className="dot-tooltip-row">
              <span className="dot-tooltip-label">Performance</span>
              <span className="dot-tooltip-val highlight">{(tooltip.valY * 100).toFixed(1)}%</span>
            </div>
            <div className="dot-tooltip-row">
              <span className="dot-tooltip-label">{sensitivityDimensionLabel(dimension)}</span>
              <span className="dot-tooltip-val">{String(tooltip.valX)}</span>
            </div>
            {tooltip.point.is_baseline ? (
              <div className="dot-tooltip-row">
                <span className="dot-tooltip-label">Config Type</span>
                <span className="dot-tooltip-val is-baseline">Baseline configuration</span>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function SensitivityPage() {
  const payload = overview.sensitivity;
  const initialModel = payload?.models[0] ?? '';
  const initialSweep = payload?.sweeps[0] ?? '';
  const initialCapability = payload?.capabilities[0] ?? '';
  const initialDimension =
    payload?.dimensions.find((value) => value !== 'factorial') ?? '';

  const [model, setModel] = useState(initialModel);
  const [sweep, setSweep] = useState(initialSweep);
  const [capability, setCapability] = useState(initialCapability);
  const [dimension, setDimension] = useState(initialDimension);

  const scoped = useMemo(
    () => (payload?.points ?? []).filter(
      (point) => point.model_key === model && point.sweep_id === sweep &&
        point.capability_id === capability,
    ), [payload, model, sweep, capability],
  );
  const campaigns = [...new Set(scoped.map(point => point.campaign ?? 'Legacy'))].sort();
  const [campaign, setCampaign] = useState('');
  const activeCampaign = campaigns.includes(campaign) ? campaign : campaigns[0] ?? '';
  const selected = scoped.filter(point => (point.campaign ?? 'Legacy') === activeCampaign &&
    (point.is_baseline || point.changed_dimension === dimension));

  const ordered = [...selected].sort((a, b) => {
    if (a.is_baseline) return -1;
    if (b.is_baseline) return 1;
    const av = dimensionValue(a, dimension);
    const bv = dimensionValue(b, dimension);
    if (finite(av) && finite(bv)) return av - bv;
    return String(av).localeCompare(String(bv));
  });
  const baseline = ordered.find((point) => point.is_baseline);
  const best = [...ordered]
    .filter((point) => point.primary_value != null)
    .sort((a, b) => Number(b.primary_value) - Number(a.primary_value))[0];

  return (
    <>
      <PageHeader
        eyebrow="Controlled configuration experiments"
        title="Parameter Sensitivity"
        description="Hold the model and benchmark fixed, change one inference or runtime parameter, and measure the quality, latency and memory trade-off against a reproducible baseline."
        actions={
          <>
            <span className="header-chip current">{ordered.length} measured configs</span>
            <span className="header-chip">OVAT + factorial</span>
          </>
        }
      />

      <section className="experiment-controls">
        <label>
          Model
          <select value={model} onChange={(event) => setModel(event.target.value)}>
            {(payload?.models ?? []).map((value) => (
              <option key={value} value={value}>{modelDisplayLabel(value)}</option>
            ))}
          </select>
        </label>
        <label>
          Sweep
          <select value={sweep} onChange={(event) => setSweep(event.target.value)}>
            {(payload?.sweeps ?? []).map((value) => (
              <option key={value} value={value}>{sensitivityDimensionLabel(value)}</option>
            ))}
          </select>
        </label>
        <label>
          Campaign
          <select value={activeCampaign} onChange={(event) => setCampaign(event.target.value)}>
            {campaigns.map(value => <option key={value} value={value} title={value}>{sensitivityCampaignLabel(value)}</option>)}
          </select>
        </label>
        <label>
          Capability
          <select value={capability} onChange={(event) => setCapability(event.target.value)}>
            {(payload?.capabilities ?? []).map((value) => (
              <option key={value} value={value}>{capabilityLabel(value)}</option>
            ))}
          </select>
        </label>
        <label>
          Parameter
          <select value={dimension} onChange={(event) => setDimension(event.target.value)}>
            {(payload?.dimensions ?? [])
              .filter((value) => value !== 'factorial')
              .map((value) => (
                <option key={value} value={value}>{sensitivityDimensionLabel(value)}</option>
              ))}
          </select>
        </label>
      </section>

      <section className="experiment-kpis">
        <div className="experiment-kpi">
          <span>Baseline quality</span>
          <strong>
            {baseline?.primary_value == null
              ? '—'
              : `${(baseline.primary_value * 100).toFixed(1)}%`}
          </strong>
          <small>{baseline?sensitivityConfigurationLabel(baseline):'No baseline projected'}</small>
        </div>
        <div className="experiment-kpi">
          <span>Best measured quality</span>
          <strong>
            {best?.primary_value == null
              ? '—'
              : `${(best.primary_value * 100).toFixed(1)}%`}
          </strong>
          <small>{best?sensitivityConfigurationLabel(best):'No completed point'}</small>
        </div>
        <div className="experiment-kpi">
          <span>Best quality delta</span>
          <strong>{points(best?.quality_delta_vs_baseline)}</strong>
          <small>versus the sweep baseline</small>
        </div>
      </section>

      <section className="experiment-panel">
        <div className="experiment-panel-heading">
          <div>
            <h2>{dimension?sensitivityDimensionLabel(dimension):'Sensitivity curve'}</h2>
            <p>
              Quality is the capability primary metric. Runtime deltas are derived
              from the same configuration run evidence.
            </p>
          </div>
        </div>
        <SensitivityChart data={ordered} dimension={dimension} />
      </section>

      <section className="experiment-panel">
        <div className="experiment-panel-heading">
          <div>
            <h2>Configuration evidence</h2>
            <p>Baseline-relative deltas make the cost of each parameter change explicit.</p>
          </div>
        </div>
        <div className="experiment-table-wrap">
          <table className="experiment-table">
            <thead>
              <tr>
                <th>Configuration</th>
                <th>{dimension?sensitivityDimensionLabel(dimension):'Value'}</th>
                <th>Quality</th>
                <th>Δ quality</th>
                <th>P50 latency</th>
                <th>Δ latency</th>
                <th>Mean output tokens</th>
                <th>Peak RAM</th>
                <th>Δ RAM</th>
              </tr>
            </thead>
            <tbody>
              {ordered.map((point) => (
                <tr key={point.run_id + point.configuration_id}>
                  <td>
                    <strong title={point.label}>{sensitivityConfigurationLabel(point)}</strong>
                  </td>
                  <td>{String(dimensionValue(point, dimension) ?? '—')}</td>
                  <td>
                    {point.primary_value == null
                      ? '—'
                      : `${(point.primary_value * 100).toFixed(1)}%`}
                  </td>
                  <td>{points(point.quality_delta_vs_baseline)}</td>
                  <td>{milliseconds(point.latency_p50_ms)}</td>
                  <td>{deltaPercent(point.latency_delta_pct_vs_baseline)}</td>
                  <td>{point.output_tokens_avg == null ? "—" : point.output_tokens_avg.toFixed(1)}</td>
                  <td>{bytes(point.process_rss_bytes_peak)}</td>
                  <td>{deltaPercent(point.rss_delta_pct_vs_baseline)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {ordered.length === 0 ? (
          <div className="experiment-empty">
            No projected sensitivity run matches this selection yet.
          </div>
        ) : null}
      </section>
    </>
  );
}
