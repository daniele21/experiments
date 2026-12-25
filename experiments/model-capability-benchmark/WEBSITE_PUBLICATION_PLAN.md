# MCB public evidence contract for daniele21.github.io

Status: proposed implementation plan, not implemented
Date: 2026-12-25
Owner: experiments / model-capability-benchmark
Companion plan: [Website synchronization and executive research view](https://github.com/daniele21/daniele21.github.io/blob/master/docs/workstreams/mcb-executive-dashboard-plan.md)

## 1. Goal

Make MCB the single authoritative source of public benchmark evidence so the personal website can consume it automatically, while retaining historical results, reproducibility, methodological comparability, privacy and the current local research workflow. The website checks for updates once per day; experiments does not trigger or deploy the website.

The website audience is executives, founders, engineers and decision makers evaluating local-first AI. It needs reliable comparisons and interpretable quality/latency trade-offs, not a copy of the full MCB diagnostic dashboard.

### Success criteria

- The existing public bundle changes only through an intentional, validated publication.
- A downstream consumer can discover suite/profile scope, model configurations, comparable cohorts, selected measurements, metric definitions, coverage and provenance without reconstructing scientific policy.
- Previously public runs, model configurations and benchmark lineages remain accessible; partial/new-suite results cannot silently replace old complete results.
- Core, Advanced v1, Advanced v2 Quick, Advanced v2 Full and Advanced v2 Extended (v2 XL) remain distinguishable; future suites are discoverable from metadata, not hardcoded lists on the website.
- Publication performs no inference. No new deployment workflow, cross-repository secret, API judge, paid API, Mac runner job or database is introduced.

## 2. Current baseline

Existing paths under this benchmark directory:

- `results/published/dashboard-data.json`: canonical public bundle (schema version 1 at the time of this plan), containing overview, capabilities, models and runs; this is the only file the website monitors.
- `scripts/check_dashboard_publication.py`: historical inventory/coverage check.
- `HOW_TO_USE.md`: guarded one-command publication and public data runbook.
- `src/model_capability_bench/analytics/`: existing analytics and publication-coverage code; inspect exact exporter, decision/frontier builders and schema before changing them.
- `dashboard/`: full MCB research and diagnostic interface; remains available independently.
- `ADVANCED_V2.md`: suite contracts, including 48-case Quick screening, 96-case Full, 192-case Extended, deterministic coding and pinned evaluator lineages.

Current command (from the benchmark directory):

```bash
uv run --frozen model-bench publish --push
```

This already uses a temporary projection/worktree, recovers original run manifests as needed, checks historical coverage and pushes the sanitized bundle to main. Do not duplicate or replace that path.

The website currently extracts legacy overview data; it is not sufficient to assume the legacy global core view represents every new suite. Inspect the current bundle and exporters before deciding the smallest additive change.

## 3. Ownership and boundaries

| Responsibility | MCB | Website |
| --- | --- | --- |
| Test definitions, scoring, datasets, signatures | Authoritative | Display only |
| Eligibility, scope, comparability, run selection, scientific metrics | Authoritative | Filter/display |
| Public inventory, historical coverage and validation | Authoritative | Defensive checks |
| Derived presentation, filters, charts, current-view arithmetic | Supplies evidence | Renders and explains |
| Daily change detection, site build and deployment | None | Owns |

The Mac remains the experiment execution environment. A finished local run is not automatically public. The user explicitly publishes reviewed, sanitized evidence using the existing command. Publishing to main is the public boundary.

## 4. Public data contract workstream

### 4.1 Keep one publication surface

Use the existing public bundle path. Do not add a separately updated website-only source file that creates two independent publication clocks. Evolve the bundle additively: introduce a versioned executive evidence section (working name `portfolio`) only if existing public suite/cohort views cannot directly supply the contract. Reuse existing canonical analytics; do not make a second scorer. Exact key names and location are design proposals, to be finalized against the actual exporter and agreed with the website adapter before implementation.

Keep legacy bundle keys and consumers functional. New schema versions must be explicit, documented, and fail closed for unsupported consumers. A missing optional field is not an implicit zero. The website must be able to consume the old snapshot while migration is staged; unavailable newer views are labeled as such.

### 4.2 Logical data requirements

| Entity | Minimum contents / semantics |
| --- | --- |
| Source metadata | Public contract version, bundle generation time in UTC, source/analytics version if known, counts, coverage policy, metric metadata |
| Suite and profile | Stable suite ID, version, display name, profile, expected capability IDs, expected case counts, official vs diagnostic status, dataset/evaluator lineage/signatures, score policy |
| Configuration | Stable existing registry/model keys and model/configuration signatures, family, artifact and quantization identity, reasoning mode/budget and sampling policy when known, runtime/version, deployment type, hardware class and memory when measured |
| Cohort | Stable comparability ID or authoritative eligibility representation, suite/profile, exact benchmark signatures, expected coverage, sampling/seed/output policy, relevant execution/host scope |
| Aggregate measurement | Selected underlying run IDs and selection rule, valid sample count, expected count, coverage, primary quality score/scale, p50 measured response latency with timing scope, status, completion time, optional resource metrics and missingness |
| Capability measurement | Capability ID, benchmark signature, model/configuration and cohort IDs, score/scale/primary metric, tested and expected cases, failure count, observed p50 if available, run reference |
| Coding | Deterministic pass@1, actual case count, separate test-pass diagnostic if published; no judge and no mixing diagnostics into quality |
| Provenance | Stable links/identifiers sufficient to trace a point or insight to the published run and immutable bundle revision; no private paths or raw prompts |

The consumer pins the source Git commit and calculates the Git blob SHA of the actual bytes. Do not embed the final self-referential Git SHA inside the same JSON. Generation time is distinct from experiment completion time and website deployment time.

Prefer stable existing identifiers over new aliases. Define units explicitly (quality scale and latency in milliseconds; memory bytes where available); preserve null/status for missing values. Report observed case counts; do not infer missing hardware, timing or reasoning budget.

### 4.3 Comparability policy

- Preserve all historical suite and evaluator signatures. Never relabel existing measurements.
- Core and Advanced v1 are distinct. Advanced v2 Quick (48) is diagnostic screening, never a Full leaderboard member; Full (96) and Extended (192) are separate scopes. Do not normalize these into a universal ranking. Coding is a capability in an applicable suite, not a second independent overall score.
- Enforce exact benchmark lineage, expected cases, scoring/selection policy and complete coverage for official aggregate comparison; use existing authoritative rules rather than reproducing them here.
- Preserve relevant result policy, seed, output limits, sampling/reasoning configuration and hardware/runtime timing context. Comparison between runtimes is allowed only as an explicitly scoped experiment; remote/API and local latency are not a common controlled cohort.
- Rank comparable configuration measurements, not ambiguous family averages or arbitrary mixtures of runs. A partial/smoke/failed run may remain visible in evidence with a status but must not be silently promoted to an official rank or frontier point.
- When comparing reasoning or quantization variants, require a matched experiment context; report remaining confounders. For insufficient matched evidence, emit no derived claim.
- Use measured uncertainty/paired statistics where available and applicable. Small fixed samples are not a guarantee of wider generalization.

### 4.4 Public evidence and integrity

Use the current sanitizer and guarded publication pipeline. Public export is allowlisted; exclude unpublished prompts, responses, local absolute paths, credentials, raw manifests, private evaluation material, databases, and machine-specific sensitive metadata. Run links must resolve only to approved public evidence.

Historical coverage check must compare stable identities (run IDs/model/config signatures), not just aggregate counts. Preserve hashes, samples, suite lineage and previously published eligible evidence. Detect duplicate identities, invalid references, nonfinite/out-of-range scores, missing required coverage, integrity conflicts and incompatible schema. A correction is explicit and auditable, not an accidental disappearing run.

Generate and validate the candidate fully before replacing the bundle; existing atomic export and normal non-force push stay in place. If validation or push fails, published main remains unchanged. Do not change raw evidence, branch or runtime to publish.

## 5. Implementation sequence

| Phase | Deliverable | Acceptance |
| --- | --- | --- |
| M1 | Audit current bundle, suite-specific analytics, coverage code, frontier and selection policy; map actual fields to section 4 | Document present/missing fields, real examples and producer/consumer owners; no inference |
| M2 | Agree additive versioned contract and migration with website plan; create small synthetic fixture plus a sanitized sample | Consumer can validate old and new snapshots; suite/profile, provenance and metric semantics are unambiguous |
| M3 | Extend existing dashboard exporter / canonical analytics projection only for missing contract data | Identical canonical measurements and eligible cohorts; no duplicate scientific logic or separate publication file |
| M4 | Integrate focused contract and historical integrity checks into existing publish path | Prior identities and new-suite evidence retained; invalid/partial candidates cannot replace valid public data |
| M5 | Validate against existing published bundle and original local evidence if needed; compare historical inventory and MCB dashboard output | Zero unintended score, signature or coverage regression; no model invocation |
| M6 | Review and publish a complete sanitized snapshot to main with current publish command; hand off pinned provenance to website | Website can sync from the single public path and verify exact blob; no outbound notification or new Actions secret |
| M7 | Record contract, runbook, compatibility examples and deprecation/migration rules in existing documentation | Future suite metadata can be added without editing hardcoded website selectors |

M1-M2 should be completed jointly with the website adapter before either side enables automatic production updates. Preserve the latest supported legacy version until the site understands the additive contract.

## 6. Lean verification

Extend existing focused unit/contract tests and publication coverage checks; follow repository AGENTS.md. No new workflow per milestone, no inference, no paid calls, no full offline benchmark rerun, no new Mac CI lane. Prefer small fixtures for:

- Existing legacy snapshot and additive contract accepted.
- Full vs Quick vs Extended separation, changed evaluator/dataset signature and missing capability excluded from the same official cohort.
- Duplicate/missing historical run or model identity, invalid numerical data and incompatible versions rejected.
- Metric null remains null; incorrect case count/coverage rejected; p50 and quality are paired with the same eligible record.
- Public allowlist excludes private content and unauthorized fields.
- Sanitized candidate matches canonical MCB existing metrics and publication coverage; no changes to historical scores.

Run only affected deterministic tests and the existing coverage check, then a dry-run publication preview before an explicitly requested push. Do not run full campaigns as CI.

## 7. Definition of done and non-goals

Done when a successful publication of existing/new completed runs updates the one bundle on main with documented suite-aware evidence, all historical coverage checks remain green, the website consumer verifies the exact source SHA and can show supported suites without confusing diagnostic and official results, and no new service/trigger or inference has been introduced.

Non-goals: redesigning the MCB internal dashboard, replacing local storage, changing benchmark questions/weights, creating a database or API service, publicizing private local run output, generating benchmark results solely for this integration, or auto-publishing every completed run.

The companion website plan owns UI, daily schedule and deployment. This document proposes work only; no implementation, publication or CI changes are included in this commit.
