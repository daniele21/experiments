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
if the 45-minute central job window cannot fit all trials. The 38-minute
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
