import { useCallback, useEffect, useMemo, useState } from "react";
import Playground from "./Playground.jsx";
import EfficiencyDashboard from "./EfficiencyDashboard.jsx";
import RefinementCompare from "./RefinementCompare.jsx";
import { groupPromptFamilies, resolveUpscaleFactor } from "./family-grouping.js";
import { initialTheme, setTheme } from "./theme.js";

const REFRESH_MS = 4000;
const CRITERIA = ["prompt_adherence", "visual_preference", "text_quality"];

function formatDate(value) {
  if (!value) return "Unknown";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(date);
}

function formatMs(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "—";
  return numeric >= 1000 ? `${(numeric / 1000).toFixed(2)} s` : `${numeric.toFixed(0)} ms`;
}

function provenance(row) {
  const metadata = row?.provider_metadata ?? {};
  const korgis = metadata.korgis ?? {};
  const generation = korgis.generation ?? {};
  const imagesr = metadata.kandinsky_imagesr ?? {};
  return [
    row?.provider_id ? `provider=${row.provider_id}` : null,
    korgis.runtime_key ? `runtime=${korgis.runtime_key}` : null,
    korgis.backend ? `backend=${korgis.backend}` : null,
    generation.quantization
      ? `quantization=${generation.quantization}`
      : generation.quantization_bits != null
        ? `quantization=Q${generation.quantization_bits}`
        : null,
    imagesr.quantization ? `quantization=${imagesr.quantization}` : null,
    imagesr.upscale_factor != null ? `scale=x${imagesr.upscale_factor}` : null,
    imagesr.creativity != null ? `creativity=${imagesr.creativity}` : null,
    imagesr.device ? `device=${imagesr.device}` : null,
  ].filter(Boolean);
}

function runtimeArtifacts(row) {
  const artifacts =
    row?.provider_metadata?.korgis?.generation?.artifacts ?? {};
  return Object.entries(artifacts)
    .filter(([, value]) => value && typeof value === "object")
    .map(([role, value]) => ({
      role,
      filename: value.filename ?? "unknown",
      repo: value.repo ?? null,
      revision: value.revision ?? null,
      sha256: value.sha256 ?? null,
    }));
}

function downloadJson(filename, payload) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function RunSidebar({ runs, selectedRun, onSelect }) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark">IG</span>
        <div>
          <strong>Image Bench</strong>
          <small>dynamic explorer</small>
        </div>
      </div>
      <div className="sidebar-heading">
        <span>Runs</span>
        <span className="count">{runs.length}</span>
      </div>
      <div className="run-list">
        {runs.map((run, index) => (
          <button
            type="button"
            key={run.runId}
            className={selectedRun === run.runId ? "run-card active" : "run-card"}
            onClick={() => onSelect(run.runId)}
          >
            <div className="run-card-top">
              <strong>{run.profile || run.suite || run.runId.slice(0, 8)}</strong>
              {index === 0 ? <span className="pill">latest</span> : null}
            </div>
            <span>{formatDate(run.createdAt)}</span>
            <div className="run-card-meta">
              <span>{run.models.length} models</span>
              <span>{run.prompts} prompts</span>
              <span>{run.valid}/{run.total} valid</span>
            </div>
          </button>
        ))}
        {!runs.length ? (
          <div className="empty compact">
            <strong>No runs yet</strong>
            <span>Run the benchmark and they appear here automatically.</span>
          </div>
        ) : null}
      </div>
    </aside>
  );
}

function RunHeader({ run, summary, activeTab, setActiveTab, lastRefresh, theme, onToggleTheme }) {
  return (
    <header className="topbar">
      <div>
        <span className="eyebrow">Image generation benchmark</span>
        <h1>{activeTab === "playground" ? "Create & experiment" : run?.manifest?.parameters?.profile || run?.manifest?.suite || "Run explorer"}</h1>
        <p>
          {activeTab === "playground" ? "Generate an image using any configured model engine" : <>{run?.runId ? `${run.runId} · ` : ""}refreshed {lastRefresh ? lastRefresh.toLocaleTimeString() : "—"}</>}
        </p>
      </div>
      <div className="tab-switcher" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "playground"}
          className={activeTab === "playground" ? "active" : ""}
          onClick={() => setActiveTab("playground")}
        >
          Playground
        </button>
        <button
          type="button"
          className={activeTab === "comparison" ? "active" : ""}
          onClick={() => setActiveTab("comparison")}
        >
          Comparison
        </button>
        <button
          type="button"
          className={activeTab === "blind" ? "active" : ""}
          onClick={() => setActiveTab("blind")}
        >
          Blind review
        </button>
        <button type="button" className={activeTab === "executive" ? "active" : ""} onClick={() => setActiveTab("executive")}>Executive</button>
      </div>
      <div className="header-actions">
        <button className="theme-toggle" type="button"
          onClick={onToggleTheme}
          aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          aria-pressed={theme === "dark"}
          title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}>
          <span className="theme-toggle-icon" aria-hidden="true">
            {theme === "dark" ? "☀" : "☾"}
          </span>
          <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
        </button>
        <div className="header-stat">
          {activeTab === "playground" ? (
            <><strong>1 at a time</strong><span>prompt → image</span></>
          ) : (
            <><strong>{summary.valid}/{summary.total}</strong><span>valid outputs</span></>
          )}
        </div>
      </div>
    </header>
  );
}

function Filters({
  categories,
  category,
  setCategory,
  models,
  enabledModels,
  toggleModel,
  anyPairedFamilies,
  layoutMode,
  setLayoutMode,
  refineMode,
  setRefineMode,
  baseSizeMode,
  setBaseSizeMode,
}) {
  return (
    <div className="filters">
      <label>
        Category
        <select value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="all">All categories</option>
          {categories.map((value) => (
            <option key={value} value={value}>{value}</option>
          ))}
        </select>
      </label>
      <div className="model-filter">
        <span>Models</span>
        <div>
          {models.map((model) => (
            <button
              key={model}
              type="button"
              className={enabledModels.has(model) ? "model-chip active" : "model-chip"}
              onClick={() => toggleModel(model)}
            >
              {model}
            </button>
          ))}
        </div>
      </div>
      {anyPairedFamilies ? (
        <div className="inspector-toolbar">
          <div className="inspector-group">
            <span>Layout</span>
            <div className="segmented-pills">
              <button
                type="button"
                className={layoutMode === "paired" ? "model-chip active" : "model-chip"}
                onClick={() => setLayoutMode("paired")}
              >
                Base vs Base + Kandinsky
              </button>
              <button
                type="button"
                className={layoutMode === "grid" ? "model-chip active" : "model-chip"}
                onClick={() => setLayoutMode("grid")}
              >
                Flat Grid
              </button>
            </div>
          </div>
          {layoutMode === "paired" ? (
            <>
              <div className="inspector-group">
                <span>Base Image</span>
                <div className="segmented-pills">
                  <button
                    type="button"
                    className={baseSizeMode === "native" ? "model-chip active" : "model-chip"}
                    onClick={() => setBaseSizeMode("native")}
                  >
                    Real Size (1:1 px)
                  </button>
                  <button
                    type="button"
                    className={baseSizeMode === "fit" ? "model-chip active" : "model-chip"}
                    onClick={() => setBaseSizeMode("fit")}
                  >
                    Adapted (Fit Card)
                  </button>
                </div>
              </div>
              <div className="inspector-group">
                <span>Kandinsky Inspector</span>
                <div className="segmented-pills">
                  {[
                    ["slider", "Split Slider"],
                    ["real_scale", "Real Scale 1:1"],
                    ["loupe", "2.5× Loupe"],
                    ["diff", "Diff ×8"],
                  ].map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className={refineMode === value ? "model-chip active" : "model-chip"}
                      onClick={() => setRefineMode(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function resolveRowDimensions(row, naturalDims) {
  if (naturalDims?.w && naturalDims?.h) return naturalDims;
  const imgDims = row?.provider_metadata?.image_dimensions;
  if (imgDims?.width && imgDims?.height) {
    return { w: Number(imgDims.width), h: Number(imgDims.height) };
  }
  const korgis = row?.provider_metadata?.korgis;
  if (korgis?.width && korgis?.height) {
    return { w: Number(korgis.width), h: Number(korgis.height) };
  }
  const sizeStr = row?.generation_config?.size;
  if (typeof sizeStr === "string") {
    const match = /^(\d+)x(\d+)$/.exec(sizeStr.trim());
    if (match) return { w: Number(match[1]), h: Number(match[2]) };
  }
  return null;
}

function OutputCard({ row, onInspect, sizeMode = "fit" }) {
  const badges = provenance(row);
  const artifacts = runtimeArtifacts(row);
  const [naturalDims, setNaturalDims] = useState(null);
  const dims = resolveRowDimensions(row, naturalDims);

  useEffect(() => {
    setNaturalDims(null);
  }, [row?.artifact_url]);

  return (
    <article className={row.valid ? "output-card" : "output-card invalid"}>
      <div className={sizeMode === "native" ? "image-stage native-size" : "image-stage"}>
        {row.artifact_url ? (
          <button
            type="button"
            className={sizeMode === "native" ? "image-zoom-trigger native-size" : "image-zoom-trigger"}
            onClick={() => onInspect?.({
              src: row.artifact_url,
              title: `${row.model_key} · ${row.prompt_id}`,
              subtitle: dims ? `${row.model_id} · ${dims.w}×${dims.h} px` : row.model_id,
            })}
            title="Click to inspect full resolution"
          >
            <img
              src={row.artifact_url}
              alt={`${row.model_key} output`}
              loading="lazy"
              onLoad={(event) => {
                const img = event.currentTarget;
                if (img.naturalWidth && img.naturalHeight) {
                  setNaturalDims({ w: img.naturalWidth, h: img.naturalHeight });
                }
              }}
            />
          </button>
        ) : (
          <div className="missing">No artifact</div>
        )}
        {sizeMode === "native" && dims ? (
          <span className="stage-dim-pill">{`Real size · ${dims.w}×${dims.h} px`}</span>
        ) : null}
      </div>
      <div className="output-meta">
        <div className="output-title">
          <div>
            <strong>{row.model_key}</strong>
            <span>{row.model_id}</span>
          </div>
          <span className={row.valid ? "status ok" : "status bad"}>
            {row.valid ? "valid" : "failed"}
          </span>
        </div>
        <div className="badge-row">
          <span className="badge">{formatMs(row.latency_ms)}</span>
          {dims ? <span className="badge">{`${dims.w}×${dims.h} px`}</span> : null}
          {row.sample_index != null ? <span className="badge">Sample {Number(row.sample_index) + 1}</span> : null}
          {badges.map((badge) => <span className="badge" key={badge}>{badge}</span>)}
        </div>
        {artifacts.length ? (
          <details className="artifact-provenance">
            <summary>Runtime artifacts</summary>
            <div className="artifact-provenance-list">
              {artifacts.map((artifact) => (
                <div className="artifact-provenance-row" key={artifact.role}>
                  <span>{artifact.role.replaceAll("_", " ")}</span>
                  <strong>{artifact.filename}</strong>
                  {artifact.repo ? <small>{artifact.repo}</small> : null}
                </div>
              ))}
            </div>
          </details>
        ) : null}
        {!row.valid ? (
          <p className="error-text">{row.error_kind}: {row.error_message}</p>
        ) : null}
      </div>
    </article>
  );
}

function ComparisonView({ run, onInspect }) {
  const rows = run?.rows ?? [];
  const categories = useMemo(
    () => [...new Set(rows.map((row) => row.category))].sort(),
    [rows],
  );
  const models = useMemo(
    () => [...new Set(rows.map((row) => row.model_key))],
    [rows],
  );
  const [category, setCategory] = useState("all");
  const [enabledModels, setEnabledModels] = useState(new Set());
  const [layoutMode, setLayoutMode] = useState("paired");
  const [refineMode, setRefineMode] = useState("slider");
  const [baseSizeMode, setBaseSizeMode] = useState("fit");
  const [selectedScale, setSelectedScale] = useState(1);
  const [focalPoint, setFocalPoint] = useState({ x: 50, y: 50 });

  const allPromptFamilyViews = useMemo(() => {
    const byPrompt = new Map();
    for (const row of rows) {
      if (!byPrompt.has(row.prompt_id)) byPrompt.set(row.prompt_id, []);
      byPrompt.get(row.prompt_id).push(row);
    }
    return [...byPrompt.values()].map((list) => groupPromptFamilies(list, run?.manifest));
  }, [rows, run?.manifest]);

  const runHasUpscaling = useMemo(
    () => allPromptFamilyViews.some((view) => view.hasUpscaling),
    [allPromptFamilyViews],
  );

  const maxRunScale = useMemo(() => {
    let maxScale = 1;
    for (const view of allPromptFamilyViews) {
      for (const family of view.families) {
        for (const refiner of family.refiners) {
          maxScale = Math.max(maxScale, resolveUpscaleFactor(refiner, run?.manifest));
        }
      }
    }
    return maxScale;
  }, [allPromptFamilyViews, run?.manifest]);

  useEffect(() => {
    setEnabledModels(new Set(models));
    setCategory("all");
    setBaseSizeMode(runHasUpscaling ? "native" : "fit");
    setSelectedScale(maxRunScale);
  }, [run?.runId, models.join("|"), runHasUpscaling, maxRunScale]);

  const toggleModel = (model) => {
    setEnabledModels((current) => {
      const next = new Set(current);
      if (next.has(model)) {
        if (next.size > 1) next.delete(model);
      } else next.add(model);
      return next;
    });
  };

  const groups = useMemo(() => {
    const byPrompt = new Map();
    for (const row of rows) {
      if (category !== "all" && row.category !== category) continue;
      if (!enabledModels.has(row.model_key)) continue;
      if (!byPrompt.has(row.prompt_id)) byPrompt.set(row.prompt_id, []);
      byPrompt.get(row.prompt_id).push(row);
    }
    return [...byPrompt.entries()].map(([promptId, promptRows]) => {
      const sortedRows = promptRows.slice().sort((a, b) => a.model_key.localeCompare(b.model_key));
      return {
        promptId,
        prompt: sortedRows[0]?.prompt ?? "",
        category: sortedRows[0]?.category ?? "",
        rows: sortedRows,
        familyView: groupPromptFamilies(sortedRows, run?.manifest),
      };
    });
  }, [rows, category, enabledModels, run?.manifest]);

  const anyPairedFamilies = useMemo(
    () => groups.some((group) => group.familyView.hasPairedFamilies),
    [groups],
  );

  return (
    <>
      <Filters
        categories={categories}
        category={category}
        setCategory={setCategory}
        models={models}
        enabledModels={enabledModels}
        toggleModel={toggleModel}
        anyPairedFamilies={anyPairedFamilies}
        layoutMode={layoutMode}
        setLayoutMode={setLayoutMode}
        refineMode={refineMode}
        setRefineMode={setRefineMode}
        baseSizeMode={baseSizeMode}
        setBaseSizeMode={setBaseSizeMode}
      />
      <div className="prompt-list">
        {groups.map((group) => (
          <section className="prompt-panel" key={group.promptId}>
            <div className="prompt-head">
              <div>
                <span className="eyebrow">{group.category}</span>
                <h2>{group.promptId}</h2>
              </div>
              <span className="model-count">{group.rows.length} outputs</span>
            </div>
            <p className="prompt-copy">{group.prompt}</p>
            {layoutMode === "paired" && group.familyView.hasPairedFamilies ? (
              <div
                className="family-comparison-grid"
                style={{
                  "--family-cols": Math.min(Math.max(group.familyView.families.length, 1), 3),
                }}
              >
                {group.familyView.families.map((family) => (
                  <div className="family-column" key={family.baseKey}>
                    <div className="family-column-header">
                      <strong>{family.label}</strong>
                      <div className="segmented-pills">
                        <button
                          type="button"
                          className={baseSizeMode === "native" ? "model-chip active" : "model-chip"}
                          onClick={() =>
                            setBaseSizeMode((mode) => (mode === "native" ? "fit" : "native"))
                          }
                          title="Toggle between real unstretched pixel size and adapted card fit"
                        >
                          {baseSizeMode === "native" ? "1:1 Real Size" : "Fit Card"}
                        </button>
                      </div>
                    </div>
                    <OutputCard
                      row={family.baseRow}
                      onInspect={onInspect}
                      sizeMode={baseSizeMode}
                    />
                    {family.refiners.length ? (
                      <>
                        <div className="family-connector">
                          <span>↓ Post-processing · Kandinsky ImageSR 2.0</span>
                        </div>
                        <RefinementCompare
                          baseRow={family.baseRow}
                          refiners={family.refiners}
                          manifest={run?.manifest}
                          mode={refineMode}
                          selectedScale={selectedScale}
                          onSelectScale={setSelectedScale}
                          focalPoint={focalPoint}
                          onFocalPointChange={setFocalPoint}
                          onInspect={onInspect}
                        />
                      </>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <div
                className="output-grid"
                style={{ "--columns": Math.min(Math.max(group.rows.length, 1), 4) }}
              >
                {group.rows.map((row) => (
                  <OutputCard
                    key={`${row.model_key}-${row.prompt_id}-${row.sample_index ?? 0}`}
                    row={row}
                    onInspect={onInspect}
                  />
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

function BlindReview({ runId, onInspect }) {
  const [pairs, setPairs] = useState([]);
  const [votes, setVotes] = useState({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!runId) return;
    setLoading(true);
    fetch(`/api/blind?run=${encodeURIComponent(runId)}`, { cache: "no-store" })
      .then((response) => response.json())
      .then((payload) => {
        setPairs(payload.pairs ?? []);
        const stored = localStorage.getItem(`imagegen-votes:${runId}`);
        setVotes(stored ? JSON.parse(stored) : {});
      })
      .finally(() => setLoading(false));
  }, [runId]);

  const vote = (pairId, criterion, choice) => {
    setVotes((current) => {
      const next = { ...current, [`${pairId}:${criterion}`]: choice };
      localStorage.setItem(`imagegen-votes:${runId}`, JSON.stringify(next));
      return next;
    });
  };

  const voteCount = Object.keys(votes).length;
  const expectedVotes = pairs.length * CRITERIA.length;

  if (loading) return <div className="empty">Loading blind pairs…</div>;

  return (
    <>
      <div className="blind-toolbar">
        <div>
          <strong>{pairs.length} pairwise comparisons</strong>
          <span>{voteCount}/{expectedVotes} criterion votes completed</span>
        </div>
        <button
          type="button"
          className="primary"
          onClick={() =>
            downloadJson(`blind_votes-${runId}.json`, {
              run_id: runId,
              votes: Object.entries(votes).map(([key, choice]) => {
                const separator = key.lastIndexOf(":");
                const pairId = key.slice(0, separator);
                return {
                  pair_id: pairId,
                  prompt_id: pairs.find((pair) => pair.pair_id === pairId)?.prompt_id ?? null,
                  criterion: key.slice(separator + 1),
                  choice,
                };
              }),
            })
          }
        >
          Export votes
        </button>
      </div>
      <div className="prompt-list">
        {pairs.map((pair) => (
          <section className="prompt-panel blind-panel" key={pair.pair_id}>
            <div className="prompt-head">
              <div>
                <span className="eyebrow">{pair.category}</span>
                <h2>{pair.prompt_id} · Sample {Number(pair.sample_index ?? 0) + 1}</h2>
              </div>
              <span className="pill">blind</span>
            </div>
            <p className="prompt-copy">{pair.prompt}</p>
            <div className="blind-grid">
              <article className="output-card">
                <div className="image-stage">
                  <button
                    type="button"
                    className="image-zoom-trigger"
                    onClick={() => onInspect?.({
                      src: pair.image_a,
                      title: `${pair.prompt_id} · Image A`,
                      subtitle: "Blind review",
                    })}
                    title="Click to inspect full resolution"
                  >
                    <img src={pair.image_a} alt="Blind output A" loading="lazy" />
                  </button>
                </div>
                <div className="blind-label">Image A</div>
              </article>
              <article className="output-card">
                <div className="image-stage">
                  <button
                    type="button"
                    className="image-zoom-trigger"
                    onClick={() => onInspect?.({
                      src: pair.image_b,
                      title: `${pair.prompt_id} · Image B`,
                      subtitle: "Blind review",
                    })}
                    title="Click to inspect full resolution"
                  >
                    <img src={pair.image_b} alt="Blind output B" loading="lazy" />
                  </button>
                </div>
                <div className="blind-label">Image B</div>
              </article>
            </div>
            <div className="criteria">
              {CRITERIA.map((criterion) => (
                <div className="criterion" key={criterion}>
                  <strong>{criterion.replaceAll("_", " ")}</strong>
                  <div>
                    {["A", "B", "tie"].map((choice) => (
                      <button
                        key={choice}
                        type="button"
                        className={
                          votes[`${pair.pair_id}:${criterion}`] === choice
                            ? "vote active"
                            : "vote"
                        }
                        onClick={() => vote(pair.pair_id, criterion, choice)}
                      >
                        {choice}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

function formatMemoryBytes(value) {
  const numeric = Number(value);
  if (value == null || !Number.isFinite(numeric)) return "—";
  return `${(numeric / 1024 ** 3).toFixed(2)} GiB`;
}

function MacMemoryTelemetry({ telemetry }) {
  const rss = telemetry.sd_server_rss_peak_bytes;
  const available = telemetry.host_reclaimable_min_bytes;
  const swapIn = telemetry.swapin_delta_bytes;
  const swapOut = telemetry.swapout_delta_bytes;
  const startSwap = telemetry.swap_used_bytes_start;
  const endSwap = telemetry.swap_used_bytes_end;
  const swapDelta = startSwap != null && endSwap != null ? endSwap - startSwap : null;
  const stats = [
    ["Native peak RSS", formatMemoryBytes(rss), "sd-server process"],
    ["Min. reclaimable RAM", formatMemoryBytes(available), "macOS physical memory"],
    ["Swap used change", swapDelta == null ? "—" : `${swapDelta > 0 ? "+" : ""}${formatMemoryBytes(swapDelta)}`, "SSD swap footprint"],
    ["Paging in / out", `${formatMemoryBytes(swapIn)} / ${formatMemoryBytes(swapOut)}`, "During sampled window"],
  ];

  return (
    <section className="memory-telemetry" aria-label="Mac resource metrics">
      <div className="memory-telemetry-top">
        <div>
          <span className="eyebrow">Device evidence</span>
          <h2>Memory & swap</h2>
        </div>
        <span className="memory-sample-note">{telemetry.samples ?? 0} samples</span>
      </div>
      <div className="memory-telemetry-grid">
        {stats.map(([label, value, context]) => (
          <div className="memory-stat" key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
            <small>{context}</small>
          </div>
        ))}
      </div>
      <p>Native process RSS is not total unified GPU/CPU memory. Used swap is not additional free RAM; missing measurements remain unknown.</p>
    </section>
  );
}

function ImageLightbox({ item, onClose }) {
  const [actualSize, setActualSize] = useState(false);
  const [showBase, setShowBase] = useState(false);
  const [basePixelated, setBasePixelated] = useState(false);

  useEffect(() => {
    setActualSize(false);
    setShowBase(false);
    setBasePixelated(false);
  }, [item?.src, item?.baseSrc]);

  useEffect(() => {
    if (!item) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") onClose();
      if (event.code === "Space" && item.baseSrc) {
        event.preventDefault();
        setShowBase((value) => !value);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [item, onClose]);

  if (!item) return null;

  const hasBase = Boolean(item.baseSrc);
  const activeSrc = hasBase && showBase ? item.baseSrc : item.src;
  const activeTitle = hasBase && showBase ? (item.baseTitle || item.title) : item.title;
  const matchedStyle =
    actualSize && hasBase && item.srDims?.w && item.srDims?.h
      ? {
          width: `${item.srDims.w}px`,
          height: `${item.srDims.h}px`,
          imageRendering: showBase && basePixelated ? "pixelated" : "auto",
        }
      : showBase && basePixelated
        ? { imageRendering: "pixelated" }
        : undefined;

  return (
    <div
      className="lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={activeTitle}
      onClick={onClose}
    >
      <div className="lightbox-panel" onClick={(event) => event.stopPropagation()}>
        <div className="lightbox-bar">
          <div>
            <strong>{activeTitle}</strong>
            {item.subtitle ? <span>{item.subtitle}</span> : null}
          </div>
          <div className="lightbox-actions">
            {hasBase ? (
              <>
                <button
                  type="button"
                  className={showBase ? "model-chip" : "model-chip active"}
                  onClick={() => setShowBase((value) => !value)}
                >
                  {showBase ? "Showing: Base (Space → +Kandinsky)" : "Showing: +Kandinsky (Space → Base)"}
                </button>
                <button
                  type="button"
                  className={basePixelated ? "model-chip active" : "model-chip"}
                  onClick={() => setBasePixelated((value) => !value)}
                >
                  {basePixelated ? "Base: Raw Pixels" : "Base: Smooth"}
                </button>
              </>
            ) : null}
            <button
              type="button"
              className={actualSize ? "model-chip active" : "model-chip"}
              onClick={() => setActualSize((value) => !value)}
            >
              {actualSize ? (hasBase && item.srDims ? "Matched 1:1" : "1:1 Pixels") : "Fit screen"}
            </button>
            <button type="button" className="model-chip" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
        <div className={actualSize ? "lightbox-stage actual" : "lightbox-stage"}>
          <img src={activeSrc} alt={activeTitle} style={matchedStyle} />
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [runs, setRuns] = useState([]);
  const [selectedRun, setSelectedRun] = useState(null);
  const [run, setRun] = useState(null);
  const [activeTab, setActiveTab] = useState("comparison");
  const [inspectedImage, setInspectedImage] = useState(null);
  const [theme, setActiveTheme] = useState(() => {
    if (typeof document !== "undefined") {
      const boot = document.documentElement.dataset.theme;
      if (boot === "dark" || boot === "light") return boot;
    }
    return typeof localStorage !== "undefined" ? initialTheme(localStorage) : "dark";
  });

  useEffect(() => {
    setTheme(theme, document.documentElement, localStorage);
    document.querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", theme === "dark" ? "#0b111b" : "#f4f6f8");
  }, [theme]);
  const [error, setError] = useState(null);
  const [lastRefresh, setLastRefresh] = useState(null);

  const loadRuns = useCallback(async () => {
    try {
      const response = await fetch("/api/runs", { cache: "no-store" });
      if (!response.ok) throw new Error(`runs request failed: ${response.status}`);
      const payload = await response.json();
      setRuns(payload.runs ?? []);
      setSelectedRun((current) =>
        current && payload.runs?.some((item) => item.runId === current)
          ? current
          : payload.runs?.[0]?.runId ?? null,
      );
      setLastRefresh(new Date());
      setError(null);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : String(requestError));
    }
  }, []);

  useEffect(() => {
    loadRuns();
    const timer = window.setInterval(loadRuns, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [loadRuns]);

  useEffect(() => {
    if (!selectedRun) {
      setRun(null);
      return;
    }
    const controller = new AbortController();
    fetch(`/api/run?run=${encodeURIComponent(selectedRun)}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error(`run request failed: ${response.status}`);
        return response.json();
      })
      .then((payload) => {
        setRun(payload);
        setError(null);
      })
      .catch((requestError) => {
        if (requestError.name !== "AbortError") {
          setError(requestError instanceof Error ? requestError.message : String(requestError));
        }
      });
    return () => controller.abort();
  }, [selectedRun, lastRefresh]);

  const summary = useMemo(() => {
    const rows = run?.rows ?? [];
    return {
      total: rows.length,
      valid: rows.filter((row) => row.valid).length,
    };
  }, [run]);

  return (
    <div className="app-shell">
      <RunSidebar runs={runs} selectedRun={selectedRun} onSelect={setSelectedRun} />
      <main className="workspace">
        <RunHeader
          run={run}
          summary={summary}
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          lastRefresh={lastRefresh}
          theme={theme}
          onToggleTheme={() => setActiveTheme((value) => value === "dark" ? "light" : "dark")}
        />
        {error && activeTab !== "playground" ? <div className="error-banner">{error}</div> : null}
        {activeTab !== "playground" && run?.runtimeMetrics?.mac_resource_telemetry ? (
          <MacMemoryTelemetry telemetry={run.runtimeMetrics.mac_resource_telemetry} />
        ) : null}
        {/* Keep Playground mounted while switching sections so its temporary
            image history and in-progress generations are not lost. */}
        <div hidden={activeTab !== "playground"}>
          <Playground />
        </div>
        {activeTab === "playground" ? null : !run ? (
          <div className="empty">
            <strong>No benchmark run selected</strong>
            <span>Run the benchmark; this React UI refreshes automatically.</span>
          </div>
        ) : activeTab === "comparison" ? (
          <ComparisonView run={run} onInspect={setInspectedImage} />
        ) : activeTab === "executive" ? (
          <EfficiencyDashboard run={run} onInspect={setInspectedImage} />
        ) : (
          <BlindReview runId={run.runId} onInspect={setInspectedImage} />
        )}
      </main>
      <ImageLightbox item={inspectedImage} onClose={() => setInspectedImage(null)} />
    </div>
  );
}
