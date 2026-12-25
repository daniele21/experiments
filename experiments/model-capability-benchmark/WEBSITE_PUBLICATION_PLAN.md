# MCB public evidence for daniele21.github.io

Status: phase 1 (Advanced v1) contract implemented; later phases proposed
Date: 2026-12-25
Owner: experiments / model-capability-benchmark
Companion plan: [Website synchronization and executive research view](https://github.com/daniele21/daniele21.github.io/blob/master/docs/workstreams/mcb-executive-dashboard-plan.md)
Contract: [PUBLIC_CONTRACT.md](PUBLIC_CONTRACT.md)

## 1. Goal

MCB is the single authoritative source of public benchmark evidence. The website reads it once per day; experiments never triggers or deploys the website. The audience (executives, founders, engineers) needs reliable comparisons and interpretable quality/latency trade-offs, not the full diagnostic dashboard.

**Phase 1 shows Advanced v1 only.** Core, Advanced v2, v2 Extended and Quick are out of scope until there is a reason to publish them (section 5).

## 2. Baseline audit (done)

The published bundle `results/published/dashboard-data.json` already contains what phase 1 needs, in `overview.comparison_scopes.advanced`:

- the complete aligned cohort: 11 configurations × 300 cases (5 capabilities × 60), with the policy "mean of normalized primary metrics, complete coverage";
- per configuration: score, p50/p95 latency, reasoning budget, sampling policy, quantization, runtime, recorded hardware, run IDs and completion time;
- per capability: score, primary metric, case count and run;
- the precomputed Pareto frontier, per-configuration eligibility with reasons, and per-case outcomes;
- no local paths, prompts or responses.

The existing publication path (`uv run --frozen model-bench publish --push`) already:

- reprojects in a temporary worktree;
- recovers historical runs by manifest hash;
- rejects lost run or model identities, runs that became partial, and lost model-card configurations;
- pushes only the snapshot, with a normal fast-forward.

So no new exporter, no separate website file and no new bundle section (`portfolio`) is needed for phase 1.

## 3. What phase 1 adds (this change)

| Gap found in the audit | Change |
| --- | --- |
| The fields the website relies on were implicit | `PUBLIC_CONTRACT.md` documents fields, units, nullability and consumer rules, with contract version `advanced-public-v1` |
| A non-derived configuration (e.g. the current #1, a legacy configuration) could leave the cohort unnoticed | `advanced_scope_regressions`: every published Advanced configuration must stay |
| A score could change without new runs | Same check: unchanged run IDs must keep identical overall and capability scores; scope signatures must not change |
| No check of field types, ranges, counts or internal consistency | `validate_advanced_contract`: types; finite 0–100 scores; positive or null latencies; exact case counts; lineage; no duplicates; overall score = capability mean; run references resolve |

Both checks run in `model-bench publish` and `scripts/check_dashboard_publication.py`. They validate the canonical projection and never rescore. Tests use a small synthetic fixture for the negative cases, plus the currently published bundle.

The bundle itself is unchanged, so no republication is needed for the website to start reading it.

## 4. Handoff to the website (phase 1)

- Read `overview.comparison_scopes.advanced` from the pinned `main` commit, and verify the blob SHA.
- Rank `decision.model_summaries`. Use `frontier.points` or the `observed_quality_latency_pareto` flags for the Pareto view, and `decision.capability_summaries` for the capability breakdown.
- Show the caveats listed in the contract:
  - mixed sampling policies, so comparisons are observational;
  - one local machine, so latency is relative to it;
  - about ±3–4 points of interval at 300 cases;
  - null means not measured.
- Statistical claims ("tied with #1", "significantly better"): either omit them, or compute a paired test on `binary_evidence` exactly as the MCB dashboard does (`dashboard/src/insightStats.ts`). If the site needs them, the preferred follow-up is for MCB to export these verdicts in the bundle, so there is a single implementation.
- On an unknown contract version or a missing scope: keep the last good snapshot and mark it stale.

Not included: the Gemma 4 configurations from PR #212 are not in the published bundle yet. They appear after the next `model-bench publish`, and the new checks then guard them like the rest.

## 5. Later phases (not started)

Each phase is triggered by a concrete need, not scheduled.

1. **Advanced v2 Full / Extended.** Prerequisites:
   - calibration runs published for a few models (today both scopes have 0 configurations);
   - for Extended, the pinned-Docker check of the 16 new coding references.

   Then extend the contract to those scopes. They stay separate from Advanced v1 and from each other.
2. **Scope metadata in the bundle** (display name, version, official/diagnostic status, units). Do this when the website must discover scopes without hardcoding. It is an additive exporter change with a contract version bump.
3. **Statistical verdicts in the bundle** (score interval, top group versus #1). Do this if the site shows ties or winners.
4. **Quick (48 cases).** Keep it unpublished: it is screening only, with an interval of about ±30 points per capability.
5. **Core.** Publish only if the website needs it, as a separate, clearly older scope.

## 6. Verification policy

Follow the repository AGENTS.md:

- run only the affected deterministic tests and the coverage check;
- no inference, paid calls, new workflow, Mac CI lane or full benchmark rerun;
- publish to `main` only by explicit request, with the existing command.

## 7. Non-goals

- Redesigning the internal MCB dashboard.
- A database or API service.
- Publishing private run output or auto-publishing every completed run.
- Changing benchmark questions or weights.
- Generating results solely for the website.
