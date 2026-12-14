# Family Frontier Story — vertical MCB video

New standalone Demo Director renderer using the shared verified PNG/H.264 encoder, dashboard model identity/legacy filtering and selected-cohort Pareto logic. It reads the **analytical frontier** from the real projected overview, not the Compare decision aggregate or screenshot estimates. No inference and no dashboard server needed.

From the repo root, project existing results if necessary:
```bash
cd experiments/model-capability-benchmark
uv run --frozen model-bench project --rebuild --export-dashboard
cd ../../packages/demo-director
npm install
npx playwright install chromium
EVIDENCE=../../experiments/model-capability-benchmark/results/analytics/dashboard/overview.json
node family-frontier.mjs --brief examples/mcb-qwen-family-frontier.json --evidence "$EVIDENCE" --output results/qwen-vertical-review-01 --samples-only
```

Review the ZIP (first/middle/last frames for each scene, thumbnail, evidence.json and metadata). The Qwen example selects 10 configurations, 3.5 by explicit Q4_K_M registry keys, 4 and 3.8 by explicit registry modes; legacy replacements follow the dashboard rule. Ambiguous selections fail; replace the selector with an exact `key` from overview.frontier.points if multiple measurements match. No silent fallback or invented values. To render:
```bash
node family-frontier.mjs --brief examples/mcb-qwen-family-frontier.json --evidence "$EVIDENCE" --output results/qwen-vertical-video-01
```

Requires Node >=22.18, Chromium and ffmpeg/ffprobe. Output 1080×1920, 30 fps, Qwen example 27 seconds, silent H.264. Safe-space layout, fixed axes, progressive family points, numeric rows, final observed frontier, computed comparative claims. The JSON is reusable with 2–4 family groups and exact configuration selectors; roles scaling, effort, comparison. Comparison uses the first row as denominator. The Qwen takeaway is evaluated against every selected Qwen 4 point, never assumed. Label placement may omit overlapping plot labels; numeric rows retain each configuration. No claims of causal model or runtime advantage, no matched-case guarantee. Source file hash, exact keys/signatures, optional matching decision metadata and actual values are retained in evidence.json. This renderer is a sibling command, not the existing 4:5 editorial compiler; old paths unchanged. Review on actual mobile social previews before publishing.

```bash
npm test
```

### Family clouds (mobile)
The opening and final scatter now group nearby configurations using the same complete-linkage and convex-hull primitives as the dashboard, with a mobile-specific distance threshold (48% of plot width (adjusted for the taller mobile plot)). Rounded translucent envelopes or individual halos preserve family identity without spanning distant configurations. The highlighted final cluster is slightly stronger. Shading is categorical, not a confidence interval, density estimate, or quality/latency range. The fixed axes, observed points, selected cohort and Pareto calculation are unchanged. Numeric-only family scenes are unchanged.

### Direct labels and phone-size review
The opening uses in-plot family names and the mode names of isolated points; the final scene progressively introduces individual configuration labels at a fixed 42 source-pixel minimum (14 CSS px at a 360px viewport). Family names use 46 source pixels. The deterministic layout places family names before configuration labels and uses leader lines, obstacle checks and a compact fallback legend only when required. It never jitters data points. Very dense or unusually long-name cohorts may omit secondary point labels; all configurations remain in their dedicated numeric scenes. Both chart axes keep the same scale within the video. Sample-only mode now emits actual last-frame phone renders at 320 and 360 CSS px, plus mobile-audit.json with measured font sizes and text outside the viewport. The report is diagnostic, not an automatic guarantee of visual quality or platform safe areas. Review at both sizes before encoding.
