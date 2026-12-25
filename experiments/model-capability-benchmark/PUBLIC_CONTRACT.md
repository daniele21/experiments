# MCB public evidence contract: Advanced v1

Contract version: `advanced-public-v1`
Consumer: daniele21.github.io (daily sync, see [WEBSITE_PUBLICATION_PLAN.md](WEBSITE_PUBLICATION_PLAN.md))
Validator: `src/model_capability_bench/analytics/public_contract.py`, run by `model-bench publish` and `scripts/check_dashboard_publication.py`

## Source

- File: `results/published/dashboard-data.json` on `main` (bundle `schema_version` `"1"`). It is the only published file.
- Section: `overview.comparison_scopes.advanced`. It holds about 0.4 MB of the 12 MB bundle. Consumers should extract it and ignore the rest, in particular `diagnostics`, the other scopes and the top-level `runs`/`models` maps, except to resolve run IDs.
- Provenance: the consumer pins the Git commit it read and the blob SHA of the bytes. The bundle carries `generated_at_utc` (generation time, not experiment completion time).

Only Advanced v1 is in scope. `core`, `advanced-v2` and `advanced-v2-extended` are present in the bundle but are not part of this contract yet. Advanced v2 Quick is not published.

## Scope-level fields

| Field | Meaning |
| --- | --- |
| `expected_cases` | Capability ID → cases per configuration (5 × 60 = 300 today) |
| `benchmark_signatures` | Capability ID → exact benchmark lineage; a change means a different benchmark |
| `decision.quality_policy` | `aggregation` `mean_normalized_primary_metric`, `coverage_requirement` `complete`, scores on a 0–100 scale |
| `coverage` | Per configuration: `eligible` and `issues`. Ineligible configurations are not ranked |
| `frontier.points` | Precomputed points with `pareto_latency`, `pareto_artifact_size`, `pareto_parameters`, `pareto_peak_rss` |
| `binary_evidence` | Per configuration and capability: per-case 0/1 outcomes (for intervals or paired tests) |

## `decision.model_summaries[]` (one per ranked configuration)

| Field | Type | Notes |
| --- | --- | --- |
| `model_signature` | string | Stable identity of the configuration (derived budgets have their own) |
| `model_key`, `family`, `quantization`, `runtime_key`, `deployment` | string (`family`, `quantization` nullable) | Display and grouping |
| `parameters_b`, `artifact_size_bytes` | number or null, may be absent | Not measured, not zero |
| `configuration_id`, `source_model_signature`, `reasoning_budget`, `requested_thinking`, `sampling_policy` | nullable, may be absent | Absent on legacy configurations, which use recorded sampling and no budget. `reasoning_budget` is in tokens; effort levels (e.g. Qwen 4 low/high/xhigh) have `null` and are named by `model_key`/`requested_thinking` |
| `overall_quality_score` | number 0–100 | Equal-weight mean of the capability scores (checked) |
| `observed_case_count` | integer | Equals the total of `expected_cases` |
| `quality_coverage_complete` | `true` | Always `true` for ranked configurations |
| `failure_count` | integer | Failed or invalid cases, counted as incorrect |
| `latency_p50_ms`, `latency_p95_ms` | positive number or null | Per-case wall-clock response time on the recorded hardware, in milliseconds |
| `observed_quality_latency_pareto` | boolean or null | Non-dominated on quality vs p50 latency |
| `current_run_ids` | string[] | Published runs behind the measurement (keys of top-level `runs`) |
| `latest_completed_at_utc` | ISO 8601 or null | Experiment completion time |
| `execution_environment` | object or null | Recorded hardware (`cpu_model`, `total_memory_bytes`, ...); never inferred |

## `decision.capability_summaries[]` (one per configuration × capability)

`model_signature`, `capability_id`, `benchmark_signature` (equals the scope's), `primary_metric`, `normalized_quality_score` (0–100), `observed_case_count` (equals `expected_cases[capability]`), `failure_count`, `latency_p50_ms` (positive or null), `run_id`.

## Rules for consumers

- A null or absent measurement is "not measured", never zero.
- Rank only `model_summaries`; they are already restricted to the complete, aligned cohort.
- Sampling policies differ: `model-card` (the model's recommended settings) and legacy/absent (recorded settings). Present comparisons across them as observational.
- All configurations today ran locally on one machine (Apple M6, 32 GiB). Latency is relative to that hardware.
- With 300 cases, a score's 95% interval is roughly ±3–4 points. Do not present smaller gaps as differences. If the site claims a tie or a winner, it should use `binary_evidence` with a paired test, as the MCB dashboard does.
- Unknown contract versions or a missing `advanced` scope: keep the last good snapshot and show it as stale. Never show an empty or partial ranking.

## Guarantees enforced at publication

`model-bench publish` blocks (and `main` stays unchanged) when:

- a field above is missing or has the wrong type;
- a score is non-finite or outside 0–100;
- case counts differ from `expected_cases`;
- a capability lineage differs from the scope's, or the scope's benchmark signatures change;
- a configuration is duplicated or lacks a capability;
- the overall score is not the capability mean;
- a referenced run is not published;
- a previously published configuration leaves the cohort;
- a score changes while its run IDs are unchanged.

A deliberate correction requires a code change reviewed with the contract. Adding fields is backward compatible; removing or renaming one requires a new contract version, agreed with the website first.
