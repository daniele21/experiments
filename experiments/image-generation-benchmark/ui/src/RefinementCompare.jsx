import { useEffect, useRef, useState } from "react";
import { resolveUpscaleFactor } from "./family-grouping.js";

function formatLatency(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "—";
  return numeric >= 1000 ? `${(numeric / 1000).toFixed(2)} s` : `${numeric.toFixed(0)} ms`;
}

function loadHtmlImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${src}`));
    img.src = src;
  });
}

function inferRowDims(row, fallbackScale = 1, baseDims = null) {
  const imagesr = row?.provider_metadata?.kandinsky_imagesr ?? {};
  if (imagesr.output_width && imagesr.output_height) {
    return { w: Number(imagesr.output_width), h: Number(imagesr.output_height) };
  }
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
    const m = /^(\d+)x(\d+)$/.exec(sizeStr.trim());
    if (m) return { w: Number(m[1]), h: Number(m[2]) };
  }
  if (baseDims?.w && baseDims?.h && fallbackScale > 1) {
    return { w: baseDims.w * fallbackScale, h: baseDims.h * fallbackScale };
  }
  return null;
}

function DiffCanvas({ baseUrl, refinerUrl, onInspectPayload }) {
  const canvasRef = useRef(null);
  const [stats, setStats] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    if (!baseUrl || !refinerUrl) return undefined;
    setError(null);
    setStats(null);

    Promise.all([loadHtmlImage(baseUrl), loadHtmlImage(refinerUrl)])
      .then(([baseImg, srImg]) => {
        if (cancelled) return;
        const width = srImg.naturalWidth || baseImg.naturalWidth || 512;
        const height = srImg.naturalHeight || baseImg.naturalHeight || 512;

        const baseCanvas = document.createElement("canvas");
        baseCanvas.width = width;
        baseCanvas.height = height;
        const baseCtx = baseCanvas.getContext("2d");
        baseCtx.drawImage(baseImg, 0, 0, width, height);
        const baseData = baseCtx.getImageData(0, 0, width, height).data;

        const srCanvas = document.createElement("canvas");
        srCanvas.width = width;
        srCanvas.height = height;
        const srCtx = srCanvas.getContext("2d");
        srCtx.drawImage(srImg, 0, 0, width, height);
        const srData = srCtx.getImageData(0, 0, width, height).data;

        const outCanvas = canvasRef.current;
        if (!outCanvas) return;
        outCanvas.width = width;
        outCanvas.height = height;
        const outCtx = outCanvas.getContext("2d");
        const outImg = outCtx.createImageData(width, height);
        const out = outImg.data;

        let sumDelta = 0;
        let changedCount = 0;
        const totalPixels = width * height;

        for (let i = 0; i < baseData.length; i += 4) {
          const dr = Math.abs(srData[i] - baseData[i]);
          const dg = Math.abs(srData[i + 1] - baseData[i + 1]);
          const db = Math.abs(srData[i + 2] - baseData[i + 2]);
          const delta = (dr + dg + db) / 3;
          sumDelta += delta;
          if (delta > 4) changedCount += 1;

          const amp = Math.min(255, delta * 8);
          const t = amp / 255;
          if (t < 0.5) {
            const k = t * 2;
            out[i] = Math.round(12 + (56 - 12) * k);
            out[i + 1] = Math.round(19 + (189 - 19) * k);
            out[i + 2] = Math.round(30 + (248 - 30) * k);
          } else {
            const k = (t - 0.5) * 2;
            out[i] = Math.round(56 + (251 - 56) * k);
            out[i + 1] = Math.round(189 + (191 - 189) * k);
            out[i + 2] = Math.round(248 + (36 - 248) * k);
          }
          out[i + 3] = 255;
        }
        outCtx.putImageData(outImg, 0, 0);
        setStats({
          meanDelta: sumDelta / totalPixels,
          changedPct: (changedCount / totalPixels) * 100,
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [baseUrl, refinerUrl]);

  return (
    <div className="diff-stage">
      {error ? (
        <div className="missing">{error}</div>
      ) : (
        <button
          type="button"
          className="image-zoom-trigger diff-canvas-btn"
          onClick={onInspectPayload}
          title="Open Blink 1:1 Lightbox"
        >
          <canvas ref={canvasRef} className="diff-canvas" />
        </button>
      )}
      <div className="diff-stats">
        <span className="badge">
          {stats ? `Mean Δ: ${stats.meanDelta.toFixed(2)} / 255` : "Computing pixel diff…"}
        </span>
        {stats ? (
          <span className="badge">{`Modified pixels: ${stats.changedPct.toFixed(1)}%`}</span>
        ) : null}
        <span className="badge">Amplification: ×8</span>
      </div>
    </div>
  );
}

function LoupeInspector({ baseUrl, refinerUrl, focalPoint, onFocalPointChange, basePixelated }) {
  const draggingRef = useRef(false);

  const updatePointFromEvent = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100));
    const y = Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100));
    onFocalPointChange({ x: Math.round(x), y: Math.round(y) });
  };

  const handlePointerDown = (event) => {
    draggingRef.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    updatePointFromEvent(event);
  };

  const handlePointerMove = (event) => {
    if (!draggingRef.current) return;
    updatePointFromEvent(event);
  };

  const handlePointerUp = () => {
    draggingRef.current = false;
  };

  const bgPos = `${focalPoint.x}% ${focalPoint.y}%`;

  return (
    <div className="loupe-wrap">
      <div className="loupe-controls">
        <span className="loupe-hint">
          Drag/click to pan synced 2.5× crops ({focalPoint.x}%, {focalPoint.y}%)
        </span>
        <div className="loupe-presets">
          {[
            ["Center", 50, 50],
            ["Upper", 50, 28],
            ["Lower texture", 50, 75],
          ].map(([label, x, y]) => (
            <button
              key={label}
              type="button"
              className={
                focalPoint.x === x && focalPoint.y === y ? "model-chip active" : "model-chip"
              }
              onClick={() => onFocalPointChange({ x, y })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="loupe-grid">
        <div className="loupe-pane">
          <div
            className="loupe-viewport"
            style={{
              backgroundImage: `url("${baseUrl}")`,
              imageRendering: basePixelated ? "pixelated" : "auto",
              backgroundSize: "250%",
              backgroundPosition: bgPos,
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            role="img"
            aria-label="Base 2.5x crop"
          />
          <span className="loupe-caption">Base (2.5×)</span>
        </div>
        <div className="loupe-pane">
          <div
            className="loupe-viewport"
            style={{
              backgroundImage: `url("${refinerUrl}")`,
              backgroundSize: "250%",
              backgroundPosition: bgPos,
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            role="img"
            aria-label="Kandinsky SR 2.5x crop"
          />
          <span className="loupe-caption">+Kandinsky SR (2.5×)</span>
        </div>
      </div>
    </div>
  );
}

function RealScaleStage({ baseUrl, refinerUrl, baseDims, srDims, scale, onInspect }) {
  return (
    <div className="real-scale-stage">
      <div className="real-scale-item">
        <span className="real-scale-label">
          {baseDims ? `Base · ${baseDims.w}×${baseDims.h} px` : "Base (1:1 px)"}
        </span>
        <div className="real-scale-frame">
          <img src={baseUrl} alt="Base 1:1 native pixels" loading="lazy" />
        </div>
      </div>
      <div className="real-scale-item">
        <span className="real-scale-label">
          {srDims
            ? `+Kandinsky x${scale} · ${srDims.w}×${srDims.h} px`
            : `+Kandinsky x${scale} (1:1 px)`}
        </span>
        <button
          type="button"
          className="real-scale-frame real-scale-btn"
          onClick={onInspect}
          title="Open Blink 1:1 Lightbox"
        >
          <img src={refinerUrl} alt={`Kandinsky x${scale} native pixels`} loading="lazy" />
        </button>
      </div>
    </div>
  );
}

export default function RefinementCompare({
  baseRow,
  refiners,
  manifest,
  mode,
  selectedScale,
  onSelectScale,
  focalPoint,
  onFocalPointChange,
  onInspect,
}) {
  const [split, setSplit] = useState(50);
  const [basePixelated, setBasePixelated] = useState(true);
  const [loadedDims, setLoadedDims] = useState({ base: null, sr: null });

  const matchedRefiner =
    refiners.find((item) => resolveUpscaleFactor(item, manifest) === selectedScale) ??
    refiners[refiners.length - 1];
  if (!matchedRefiner) return null;

  const activeScale = resolveUpscaleFactor(matchedRefiner, manifest);
  const imagesr = matchedRefiner?.provider_metadata?.kandinsky_imagesr ?? {};
  const canCompare = Boolean(
    baseRow?.artifact_url && matchedRefiner?.valid && matchedRefiner?.artifact_url,
  );

  const baseDims = loadedDims.base ?? inferRowDims(baseRow, 1);
  const srDims = loadedDims.sr ?? inferRowDims(matchedRefiner, activeScale, baseDims);

  useEffect(() => {
    setLoadedDims({ base: null, sr: null });
  }, [baseRow?.artifact_url, matchedRefiner?.artifact_url]);

  const openBlinkLightbox = () => {
    if (!matchedRefiner?.artifact_url) return;
    onInspect?.({
      src: matchedRefiner.artifact_url,
      title: `${matchedRefiner.model_key} · ${matchedRefiner.prompt_id}`,
      subtitle: srDims
        ? `Kandinsky ImageSR 2.0 · x${activeScale} (${srDims.w}×${srDims.h} px)`
        : `Kandinsky ImageSR 2.0 · x${activeScale}`,
      baseSrc: baseRow?.artifact_url || null,
      baseTitle: baseRow
        ? `${baseRow.model_key} · ${baseRow.prompt_id} (Base${baseDims ? ` ${baseDims.w}×${baseDims.h}` : ""})`
        : null,
      srDims,
      baseDims,
    });
  };

  return (
    <section className="refiner-panel">
      <div className="refiner-head">
        <div className="refiner-title">
          <strong>{`+ Kandinsky ImageSR 2.0 · x${activeScale}`}</strong>
          <div className="badge-row">
            <span className="badge">{formatLatency(matchedRefiner.latency_ms)}</span>
            {srDims ? (
              <span className="badge">{`${srDims.w}×${srDims.h} px`}</span>
            ) : (
              <span className="badge">{`scale=x${activeScale}`}</span>
            )}
            <span className="badge">{`creativity=${imagesr.creativity ?? 4}`}</span>
            <span className="badge">{imagesr.quantization ?? "Q8_0"}</span>
          </div>
        </div>
        <div className="refiner-actions">
          {refiners.length > 1 ? (
            <div className="segmented-pills">
              {refiners.map((item) => {
                const scale = resolveUpscaleFactor(item, manifest);
                const outDims = inferRowDims(item, scale, baseDims);
                const label = outDims
                  ? `Upscale x${scale} (→ ${outDims.w}×${outDims.h})`
                  : `Upscale x${scale}`;
                return (
                  <button
                    key={item.model_key}
                    type="button"
                    className={scale === activeScale ? "model-chip active" : "model-chip"}
                    onClick={() => onSelectScale?.(scale)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          ) : null}
          {canCompare ? (
            <button type="button" className="model-chip active" onClick={openBlinkLightbox}>
              Blink 1:1
            </button>
          ) : null}
        </div>
      </div>

      {!canCompare ? (
        <div className="refiner-error">
          {!matchedRefiner.valid ? (
            <p className="error-text">
              {matchedRefiner.error_kind}: {matchedRefiner.error_message}
            </p>
          ) : (
            <div className="missing">Missing base or refined artifact</div>
          )}
        </div>
      ) : mode === "real_scale" ? (
        <RealScaleStage
          baseUrl={baseRow.artifact_url}
          refinerUrl={matchedRefiner.artifact_url}
          baseDims={baseDims}
          srDims={srDims}
          scale={activeScale}
          onInspect={openBlinkLightbox}
        />
      ) : mode === "loupe" ? (
        <LoupeInspector
          baseUrl={baseRow.artifact_url}
          refinerUrl={matchedRefiner.artifact_url}
          focalPoint={focalPoint}
          onFocalPointChange={onFocalPointChange}
          basePixelated={basePixelated}
        />
      ) : mode === "diff" ? (
        <DiffCanvas
          baseUrl={baseRow.artifact_url}
          refinerUrl={matchedRefiner.artifact_url}
          onInspectPayload={openBlinkLightbox}
        />
      ) : (
        <div className="split-stage">
          <img
            src={baseRow.artifact_url}
            alt={`${baseRow.model_key} base`}
            className="split-img split-base"
            style={{ imageRendering: basePixelated ? "pixelated" : "auto" }}
            onLoad={(event) => {
              const img = event.currentTarget;
              if (img.naturalWidth && img.naturalHeight) {
                setLoadedDims((prev) => ({
                  ...prev,
                  base: { w: img.naturalWidth, h: img.naturalHeight },
                }));
              }
            }}
            loading="lazy"
          />
          <img
            src={matchedRefiner.artifact_url}
            alt={`${matchedRefiner.model_key} refined`}
            className="split-img split-overlay"
            style={{ clipPath: `inset(0 0 0 ${split}%)` }}
            onLoad={(event) => {
              const img = event.currentTarget;
              if (img.naturalWidth && img.naturalHeight) {
                setLoadedDims((prev) => ({
                  ...prev,
                  sr: { w: img.naturalWidth, h: img.naturalHeight },
                }));
              }
            }}
            loading="lazy"
          />
          <div className="split-divider" style={{ left: `${split}%` }}>
            <span className="split-handle" aria-hidden="true">↔</span>
          </div>
          <span className="split-label split-label-left">
            {baseDims ? `Base (${baseDims.w}×${baseDims.h})` : "Base"}
          </span>
          <span className="split-label split-label-right">
            {srDims ? `+Kandinsky x${activeScale} (${srDims.w}×${srDims.h})` : `+Kandinsky x${activeScale}`}
          </span>
          <button
            type="button"
            className={basePixelated ? "split-pixel-toggle active" : "split-pixel-toggle"}
            onClick={() => setBasePixelated((value) => !value)}
            title="Toggle between smooth browser interpolation and raw pixelated low-res blocks"
          >
            {basePixelated ? "Base: Raw Pixels" : "Base: Smooth"}
          </button>
          <input
            type="range"
            min="0"
            max="100"
            value={split}
            onChange={(event) => setSplit(Number(event.target.value))}
            className="split-range"
            aria-label="Before after split"
          />
        </div>
      )}
    </section>
  );
}
