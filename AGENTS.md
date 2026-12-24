# Experiments — Coding Agent Guide

## Shared Mac CI (local-runner-infra)

- `daniele21/local-runner-infra` owns the native Mac runner registrations. **Do not** attempt to assign these runners directly via `runs-on` in this repository.
- `.github/workflows/local-ci.yml` submits the exact source SHA through `repository_dispatch`; `.github/ci/local-test.sh` is the bounded source-owned deterministic entrypoint executed on the central Mac runner.
- Observe `local-ci/mac` on the commit and the corresponding central workflow logs, **not** merely the dispatch job's status.
- Per-benchmark hosted PR validation and native specialist checks remain authoritative. The central lane is a small Mac-native sanity check, not their replacement. Never turn missing tools, models, datasets or other required inputs into a false green result.
- Full operating contract: https://github.com/daniele21/local-runner-infra/blob/main/docs/integration-guide.md

## Lean CI policy

This is an experimental research repository, not a production service. Prefer
a single path-scoped validation job per component. For MCB use the backend
and dashboard workflows; do not introduce a new workflow for each experiment
milestone. Backend PRs run a small stable smoke set and any changed test files;
full offline MCB/core regression is opt-in via manual dispatch. The dashboard
workflow runs its fast unit tests, lint and build only for frontend changes.
Jev has its own check, including changes to shared benchmark-core.

No inference, paid API calls, or full evaluation campaigns are required for
ordinary PR validation. Publication keeps its own historical coverage and
integrity checks. Data-only MCB publication and documentation changes do not
trigger MCB hosted checks. Keep central Mac dispatch and native qualification
separate and do not bypass their existing security controls.
