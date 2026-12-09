# Consolidated Qwen4 optimization qualification

Four isolated branches were combined into one experimental tree. No Korgis
production settings, memory safety caps, model download, or serving changes.

`python3 optimize_campaign.py --plan` prints the 20-trial matrix:
- 12 matched serially executed upload comparisons (smoke and document; three
  repeats per profile/workload), using the existing output reference/quality gate;
- one public fixture MCT1 trace; only aggregate policy replay is persisted;
- one 32-token probe each for compact two and three waves;
- five cache capacity screens (1, 2, 4, 6, 8 GiB; same existing reclaim-sweep limits).

`--phase screen` or `--phase upload-replicated` separates shorter campaigns
if the 90-minute dedicated central job window cannot fit all trials. The 78-minute
start-budget is checked between children; the child guard still enforces
existing timeouts, pressure, paging, identity and allocation bounds.
All raw reports and incremental summary are retained in a new run-owned
evidence directory outside the checkout. Unknown or correctness failures stop
the campaign, safe capacity refusals are preserved without being ranked.

Physical execution requires reviewed source and exact v10 artifact identity,
the existing local model and an exclusive runner. The central runner task is
not registered or enabled by this PR. No new trusted execution route or
automatic dispatch. The standard source local-test.sh remains static.
No performance claims until physical evidence is available.

Hosted pull-request merge receipts may name a different build commit. The optional `--reviewed-source` must match the checkout HEAD and its full Git tree must exactly equal the artifact tree; the receipt and binary digest still bind the build commit. Central owner-reviewed main ancestry is independently required. No partial tree or arbitrary supervisor substitution.

## Reclaim-aware retry

Both matched upload profiles and the fixed public trace use the existing bounded reclaim-aware policy (normal or stable warning, 4 GiB standard reserve, 128 MiB trial paging cap, 16 MiB/3s warning paging window). Critical/unknown pressure still refuses, and the upload comparison still excludes any new swap and incorrect output. Strict comparison outside this exclusive fixed guarded-artifact scope is unchanged. Only known pre-context capacity refusals with verified cleanup, known noncritical pressure and single worker can continue after a new stable host check against the original counters. Partial inference or unexplained refusal stops. No native change.

Supervisor-only retries can additionally use the original immutable native artifact when the reviewed source full tree is pinned separately and the central workflow verifies both native subtree and build recipe blob against the artifact checkout. The supervisor independently checks the reviewed tree and both local native identities. No arbitrary binary substitution.
