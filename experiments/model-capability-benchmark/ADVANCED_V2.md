# MCB Advanced v2 — compact research benchmark

Advanced v2 is a new, independent **96-case** suite. It replaces neither Core
v3 (468 cases) nor Advanced v1 (300 cases). Its goal is discrimination per
minute on local models, rather than a large estimate of generalization.

| Capability | Full | Quick | Primary binary score |
|---|---:|---:|---|
| Structured output | 16 | 8 | Semantic exact match, valid schema |
| Grounded QA and abstention | 16 | 8 | Correct answer with an accepted evidence set (one redundant real passage tolerated); abstention judged by the flag |
| Mathematical reasoning | 16 | 8 | Exact-value final answer (a short work field precedes it, unscored) |
| Fine-grained intent | 16 | 8 | Exact label |
| Near-domain OOS | 16 | 8 | Invalid-aware in/out-of-scope correctness; detection, over-rejection and pairs reported |
| Coding | 16 | 8 | Pass@1 (all tests passed) |
| **Total** | **96** | **48** | Equal weight across six capabilities |

Full needs 68% fewer model requests than Advanced v1; Quick needs 84% fewer.
Neither percentage promises an identical runtime reduction: reasoning and
output lengths differ, as does coding sandbox overhead. Quick is a fixed,
nested screening subset, not an official ranking. One full case is worth
6.25 percentage points within its capability (12.5 for Quick); a full case
changes the equal-weight overall score by approximately 1.04 points.

## Dataset design

The source is MCB-original, repository-authored cases with distinct task
families, close-label taxonomy definitions, exception precedence, conflicting
documents, explicit abstention, multi-step numerical constraints and
counterfactual OOS pairs. The eight Quick OOS cases form four balanced pairs;
the eight Quick intent cases include every label once. The full set includes
75 hard/challenge and 21 medium cases (authored labels, not measured difficulty).
Some medium anchor cases are intentional to distinguish basic competence from
harder task failures. Cases are fixed, not sampled from v1. The generator and
trusted reference functions are included for audit and reproducibility.

The 16 coding problems contain **212 fixed functional test vectors**, including
bug repair, graph/state transitions, data transformations and adversarial edge
conditions. The model receives only the problem and function contract, not the
test inputs, expected outcomes or reference solution. All candidate code runs
in an isolated, pinned, non-root Docker container with no network or host
mounts, restricted memory/CPU/processes, read-only root and time limits. It
never executes on the host. A missing sandbox blocks the run; infrastructure
failure is not scored as a wrong answer. The grade is pass@1, not a judge
opinion. Test pass rate, syntax, runtime errors, timeouts, lines, complexity
and static risk count are diagnostics, not components of overall quality.
Input mutation is rejected when forbidden. Partial test success is useful
diagnostic evidence but does not award primary credit. This is a functional
Python benchmark, not a comprehensive measurement of software engineering,
maintainability, or adversarial sandbox resistance.

All 96 cases are independently versioned and pinned with the full profile's
benchmark signatures. The dashboard's Advanced v2 cohort requires all six
complete, exact-lineage cells with binary case evidence. Quick and partial
runs remain available as run evidence (and sensitivity points where relevant),
not as full scores. Core and Advanced v1 signatures, datasets and results
remain untouched. The per-capability confidence intervals and paired
comparisons describe this small fixed sample; difficulty and discrimination
remain provisional until tested with multiple model families.

## Scoring details (evaluator v3)

Calibration runs showed three ways the first scoring hid what models did:

- **Grounded QA.** An unanswerable case is correct whenever `abstain=true`;
  the free-text answer and citations are ignored, so "undetermined" is not a
  format error. An answerable case needs the right answer and cited IDs that
  contain an accepted minimal set with at most one redundant passage; an ID
  that does not exist in the context, or citing two or more extra passages,
  fails. `evidence_exact_match`, `evidence_precision` and `evidence_recall`
  remain diagnostics, so over-citation stays visible without failing a
  correct answer.
- **Math.** The response schema puts a short `work` string before `answer`.
  Without it, non-thinking models had to answer in a few tokens and the
  capability measured "thinking on/off" rather than mathematics. Only `answer`
  is scored, by exact numeric value ("3", "3/1" and "6/2" are equal).
- **Near-domain OOS.** The set is balanced, so answering everything one way
  scores 50%. Per case, `oos_detected` (out-of-scope cases), `false_oos` and
  `in_scope_label_correct` (in-scope cases) are recorded next to the primary
  `oos_correct`; the skill profile reports detection, in-scope retention and
  whole counterfactual pairs, and flags never/always out-of-scope behaviour.

These change the QA, Math and OOS benchmark signatures; v2 results recorded
before this revision are not comparable for those three capabilities.

## Skill profile

Every case also carries one to three **cross-capability skill tags** in
`data/advanced-v2-skills.json`: rule precedence, abstention, negation,
distractor filtering, multi-hop joins, state tracking, exact arithmetic,
constraint search, boundaries, ordering/ties, temporal scope and near-miss
meaning. Tags are an analysis lens only: they live outside the case files and
never change prompts, scoring or benchmark signatures, so the taxonomy can be
revised (bump its `version`) and recorded runs re-read. Six **twin pairs**
ask for the same procedure in two capabilities (for example a ledger computed
directly and implemented as code) to separate format from knowledge.

A skill is reported as weak or strong only when it departs from what the
model's own scores on the *same capabilities* predict: each tagged case is
compared with the model's Laplace-smoothed accuracy on the untagged cases of
its capability, using an exact Poisson-binomial one-sided tail below 0.025 and
at least four comparable cases. Failing a whole capability therefore does not
show up as a skill weakness. Near-miss meaning covers every Intent and OOS
case, so it has no within-capability baseline and is descriptive only. With
4-20 cases per skill only large effects reach significance.

The dashboard's **Skill Profile** page shows published Advanced v2 cohorts.
For saved local runs (including Quick and calibration runs) no inference is
needed:

```bash
uv run --frozen model-bench --suite advanced-v2 skills \
  --run-dir results/runs/<run-a> --run-dir results/runs/<run-b> [--json skills.json]
```

To preview an unpublished dashboard bundle (for example one exported from a
scratch results root), start the dev server with
`MCB_DASHBOARD_SNAPSHOT=/path/to/dashboard-data.json npm run dev`; the
published snapshot is left untouched.

## Extended profile (192 cases)

**Advanced v2 Extended** nests the 96 cases with 16 more per capability (ids
17-32 in `data/advanced-v2x-*.json`, generated by
`scripts/generate_advanced_v2_extended.py`): 32 cases per capability, 192 in
total. It roughly halves the run-to-run noise of the 96-case profile
(95% interval about ±16 instead of ±22 points per capability at 50%), so
differences of 15-20 points stop being statistical ties and every skill in
the skill profile has at least 16 cases.

The new cases target what the 96-case calibration showed: harder intent
requests (keyword traps from other labels, explicitly rejected alternatives),
eight more counterfactual OOS pairs whose out-of-scope half reuses the
in-scope vocabulary, five more unanswerable QA cases and injected
instructions, structured cases with null/unknown handling and superseded or
unsigned data, new math families with independently verified golds, and 16
coding problems (5 repairs of flawed functions, 12-14 hidden tests each).
Six new twin pairs (12 in total) link structured or math cases to the coding
problem implementing the same procedure.

Extended is a sibling suite (`suite-advanced-v2-extended.yaml`) sharing the
v2 tasks, datasets and profiles, so the 96-case signatures do not change. It
has its own pinned signatures and dashboard cohort (`v2 XL`). A full Extended
run contains every Advanced v2 case, but the two leaderboards are kept
separate. Run it with:

```bash
uv run --frozen model-bench --suite advanced-v2-extended run \
  --models <alias> --profile advanced-v2-extended --capabilities all \
  --run-group <group> --run-id <id> --max-consecutive-failures 3
```

It doubles the runtime of the 96-case profile; plan thinking models for when
the machine has free memory.

## Local execution

From the repository:

```bash
cd experiments/model-capability-benchmark
uv sync --frozen --extra dev
# Start Docker Desktop (or a compatible Docker VM) first.
docker pull python@sha256:2199a62885a12290dc9c5be3ca0681d367576ab7bf037da120e564723292a2f0

uv run --frozen model-bench --suite advanced-v2 plan --profile quick
uv run --frozen model-bench --suite advanced-v2 plan --profile advanced-v2
```

With the local Korgis server already running, run **one explicit local model
alias** per campaign. No API judge or cloud inference is configured for v2.

```bash
export KORGIS_BASE_URL=http://127.0.0.1:1235/v1
export MCB_RESOURCE_TELEMETRY=1
MODEL=muse-glimmer-1.5-30b-q4k-lmstudio-thinking-low-32
CAMPAIGN=muse-low32-adv2-quick-01
uv run --frozen model-bench --suite advanced-v2 run \
  --models "$MODEL" --profile quick --capabilities all \
  --run-group "$CAMPAIGN" --max-consecutive-failures 3 --progress
```

Use the same campaign name in a separate terminal:

```bash
uv run --frozen model-bench --suite advanced-v2 watch \
  --campaign muse-low32-adv2-quick-01 --profile quick --full-suite
```

For the complete official suite, use a fresh campaign and profile:

```bash
uv run --frozen model-bench --suite advanced-v2 run \
  --models "$MODEL" --profile advanced-v2 --capabilities all \
  --run-group muse-low32-adv2-full-01 --max-consecutive-failures 3 --progress

uv run --frozen model-bench project --rebuild --export-dashboard
```

Inspect the Advanced v2 scope in Insights, Methodology or Pareto Frontier.
The existing optional model-card sampling policy is supported for reviewed,
aligned full configurations; use the same fixed sampling regime across
comparisons or identify policy differences explicitly. Existing archived
results must not be relabelled as v2.

For a one-off local Docker validation, after pulling the image:

```bash
MCB_RUN_DOCKER_TESTS=1 uv run --frozen pytest -q tests/test_advanced_v2.py -k docker
```

No new CI workflow or inference is necessary. A fresh empirical calibration
should compare a small and a strong model plus reasoning variants on Quick,
then promote selected configurations to Full. Check saturation, paired
disagreements, parse failures, quality versus measured latency and coding
partial success. Keep the released sample identities fixed; revise in a new
benchmark version if calibration exposes defects.
