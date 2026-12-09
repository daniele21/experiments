"""Fixed, sequential Qwen4 optimization campaign. No download or serving.

Run only from a reviewed clean checkout on the exclusive Mac lane, with a
trusted exact guarded artifact and the already-local verified GGUF bundle.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import time
from types import SimpleNamespace

import comparison
import guarded_loader as guard
import host
import sweep
import verify_inputs as vi

ROOT = Path(__file__).resolve().parent


def matrix(phase):
    uploads = [(workload, profile) for workload in ("smoke", "document")
               for order in comparison.BATCHED_ORDERS for profile in order]
    screen = [("trace", "pipeline-2w"), ("prefill", "prefill-compact"),
              ("prefill", "prefill-compact-3w")]
    screen += [("capacity", p) for p in ("pipeline-2w", "pipeline-2w-2g",
               "pipeline-2w-4g", "pipeline-2w-6g", "pipeline-2w-8g")]
    if phase == "screen":
        return screen
    if phase == "upload-replicated":
        return uploads
    if phase == "all":
        return uploads + screen
    raise ValueError("unknown campaign phase")


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args], text=True).strip()


def verify_checkout_identity(args):
    # A hosted pull_request build may package a synthetic merge commit.
    # A separately reviewed source commit is permitted only with EXACT
    # full-tree equality; the binary receipt still binds the build commit.
    # The central owner gate independently verifies reviewed main ancestry.
    reviewed = args.reviewed_source or args.expected_source
    if not vi.ishex(reviewed,40) or not vi.ishex(args.expected_source,40):
        raise ValueError("invalid source commit pin")
    reviewed_tree = getattr(args,"reviewed_tree",None) or args.expected_tree
    if not vi.ishex(reviewed_tree,40):
        raise ValueError("invalid reviewed tree pin")
    if git("rev-parse","HEAD") != reviewed or git("rev-parse","HEAD^{tree}") != reviewed_tree:
        raise ValueError("source identity mismatch")
    if reviewed_tree != args.expected_tree:
        # Central verifies these exact subtree/blob IDs against the immutable
        # artifact checkout tree via GitHub before invoking this process.
        native = getattr(args,"artifact_native_tree",None)
        recipe = getattr(args,"artifact_recipe_blob",None)
        if not (vi.ishex(native,40) and vi.ishex(recipe,40)
                and git("rev-parse","HEAD:./native")==native
                and git("rev-parse","HEAD:.github/workflows/inference-lab-native.yml")==recipe):
            raise ValueError("artifact native equivalence mismatch")
    return reviewed


def trace_result(report):
    if not report.get("cleanup_complete"):
        return "fatal", "cleanup_not_confirmed"
    if report.get("status") != "observed" or not report.get("identity_verified"):
        return "fatal", report.get("reason", "trace_not_observed")
    generation = report.get("generation", {})
    ids = [row["token_id"] for row in generation.get("tokens", [])]
    digest = hashlib.sha256(json.dumps(ids, separators=(",", ":")).encode()).hexdigest()
    if not generation.get("complete") or digest != sweep.TOKEN_DIGEST:
        return "regression", "greedy_reference_mismatch"
    trace = report.get("public_trace", {})
    if not trace.get("records") or len(trace.get("results", [])) != 16:
        return "fatal", "missing_public_trace_summary"
    return "qualified", "public_trace_aggregate_only"


def upload_result(report, profile, workload):
    outcome, reason = comparison.result(report, profile, workload)
    if outcome == "observed":
        m = report["metrics"]
        chunks, fences = m.get("upload_chunks"), m.get("upload_fences")
        if (type(chunks) is not int or type(fences) is not int or not 0 < fences <= chunks
                or (profile == "pipeline-2w" and fences != chunks)):
            return "excluded", "missing_or_invalid_upload_fence_evidence"
    if outcome == "observed" and report.get("memory_policy") == "reclaim-aware":
        return outcome, "reclaim_aware_guard_and_output_checks_passed"
    return outcome, reason


# Only bounded pre-inference refusals can be retried after stable cleanup.
# Never treat a pressure-critical event, paging growth, runner contention,
# runtime failure, or partial generation as a harmless capacity refusal.
RECOVERABLE_CAPACITY = {"host_headroom", "native_allocation_cap",
                        "memory_not_settled", "preflight_not_stable",
                        "preflight_warning_timeout"}


def recoverable_capacity(report):
    if (report.get("status") == "observed" or report.get("reason") not in RECOVERABLE_CAPACITY
            or report.get("cleanup_complete") is not True
            or report.get("inference_exercised") or "context_ready" in report.get("phases", {})):
        return False
    samples = list(report.get("timeline", []))
    for phase in report.get("preflight_memory", {}).values():
        samples.extend(phase)
    if report.get("memory_after") is not None:
        samples.append(report["memory_after"])
    return bool(samples) and all(row.get("native_pressure") in (1, 2)
                                and row.get("runner_workers") == 1 for row in samples)


def recover_host(report, campaign_reference):
    # Preserve the pre-refusal counters to prevent resetting paging budgets.
    before = report.get("memory_before")
    if before is None:
        samples = report.get("preflight_memory", {}).get("before_hash", [])
        before = samples[0] if samples else None
    if before is None:
        raise guard.Refusal("missing_recovery_reference")
    def sample():
        row = host.sample()
        row["runner_workers"] = host.runner_workers()
        if row["runner_workers"] != 1:
            raise guard.Refusal("shared_runner_busy_or_unavailable")
        if campaign_reference is not None:
            guard.guard(row,campaign_reference,campaign_reference,
                        reclaim_aware=True,sweep=True,campaign=True)
        return row
    rows = []
    guard.idle_preflight(rows, sample, reference=before, reclaim_aware=True,
                         sweep=report.get("memory_policy") == "reclaim-sweep")
    return rows


def run(args):
    expected = matrix(args.phase)
    dest = Path(args.evidence_dir).resolve()
    checkout = Path(git("rev-parse", "--show-toplevel")).resolve()
    if dest == checkout or checkout in dest.parents:
        raise ValueError("evidence must be outside source checkout")
    if git("status", "--porcelain", "--untracked-files=all"):
        raise ValueError("experiment checkout must be clean")
    reviewed = verify_checkout_identity(args)
    guard.artifact(args.candidate_dir, args.expected_source, args.expected_tree,
                   args.expected_binary_sha256, generate=True)
    dest.mkdir()
    rows = []
    skipped = set()
    started = time.monotonic()
    stop = None
    comparison_session = vi.BundleSession(avoid_cache=True)
    sweep_session = vi.BundleSession()
    reference = None

    def summary():
        uploads = comparison.summarize(rows, comparison.BATCHED_PROFILES)
        return {"schema": "qwen4-optimization-campaign/v1", "phase": args.phase,
                "source": reviewed, "build_checkout_commit": args.expected_source,
                "tree": args.expected_tree, "reviewed_tree": args.reviewed_tree or args.expected_tree,
                "binary_sha256": args.expected_binary_sha256,
                "planned_trials": len(expected), "trials": rows,
                "upload_memory_policy": "reclaim-aware",
                "replicated_uploads": uploads, "stopped_reason": stop,
                "complete": len(rows) == len(expected) and stop is None,
                "elapsed_s": time.monotonic()-started, "serving_authorized": False}

    def save_summary():
        temp = dest / "summary.tmp"
        temp.write_text(json.dumps(summary(), indent=2, allow_nan=False)+"\n")
        temp.replace(dest / "summary.json")

    try:
        for index, (workload, profile) in enumerate(expected, 1):
            # Existing dedicated central Qwen4 lane has a 90-minute timeout.
            # Reserve 12 minutes for cleanup and evidence, plus preflight.
            limit = (600 if workload == "document" else 180) + 120
            if time.monotonic()-started + limit > 78*60:
                raise guard.Refusal("campaign_time_budget")
            if host.runner_workers() != 1:
                raise guard.Refusal("shared_runner_busy_or_unavailable")
            if (workload, profile) in skipped:
                rows.append({"trial": index, "workload": workload, "profile": profile,
                             "outcome": "skipped", "reason": "prior_capacity_refusal", "metrics": {}})
                save_summary()
                continue
            request = SimpleNamespace(command="guarded-infer", profile=profile,
                first_shard=args.first_shard, candidate_dir=args.candidate_dir,
                expected_source=args.expected_source, expected_tree=args.expected_tree,
                expected_binary_sha256=args.expected_binary_sha256,
                require_single_runner=True, memory_policy="reclaim-aware", prefill_strategy="native")
            if workload in ("smoke", "document"):
                request.comparison = workload
                request.guarded_streaming_artifact = True
                request.bundle_session = comparison_session
            elif workload == "trace":
                request.capture_public_trace = True
                request.bundle_session = comparison_session
            else:
                if reference is None:
                    reference = sweep.host_check()
                else:
                    sweep.host_check(reference)
                request.memory_policy = "reclaim-sweep"
                request.campaign_reference = reference
                request.bundle_session = sweep_session
                if workload == "prefill":
                    request.command = "guarded-prefill"
                    request.prompt_tokens = 32
            print(f"QWEN4_OPT_START={index}:{workload}:{profile}", flush=True)
            report = guard.run(request)
            # Retain exact partial evidence before evaluating the report.
            comparison.write(dest / f"trial-{index:02d}-{workload}-{profile}.json", report)
            if workload in ("smoke", "document"):
                outcome, reason = upload_result(report, profile, workload)
            elif workload == "trace":
                outcome, reason = trace_result(report)
            else:
                outcome, reason = sweep.qualify(report, profile,
                    "prefill" if workload == "prefill" else "generation", args)
            if recoverable_capacity(report):
                outcome, reason = "refused", report["reason"]
            row = {"trial": index, "workload": workload, "profile": profile,
                   "outcome": outcome, "reason": reason, "metrics": report.get("metrics", {}),
                   "effective_config": report.get("effective_config", {}),
                   "cleanup_complete": report.get("cleanup_complete"),
                   "memory_policy": report.get("memory_policy"),
                   "reclaim_observation": report.get("reclaim_observation"),
                   "last_native_pressure": (report.get("timeline") or [{}])[-1].get("native_pressure")}
            if workload == "trace":
                row["public_trace"] = report.get("public_trace")
            rows.append(row)
            save_summary()
            print("QWEN4_OPT_RESULT="+json.dumps(row, separators=(",", ":"), allow_nan=False), flush=True)
            if outcome in ("fatal", "regression", "stop", "excluded"):
                raise guard.Refusal(reason)
            if outcome == "refused":
                if recoverable_capacity(report):
                    row["recovery_samples"] = recover_host(report, reference)
                    save_summary()
                elif reason not in sweep.SAFE_REFUSALS:
                    raise guard.Refusal(reason)
                else:
                    raise guard.Refusal("capacity_recovery_not_verified")
                skipped.add((workload, profile))
            if reference is not None:
                sweep.host_check(reference)
    except guard.Refusal as exc:
        stop = str(exc)
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        stop = "campaign_input_or_supervisor_failure"
    finally:
        save_summary()
        print("QWEN4_OPT_SUMMARY="+json.dumps({k:v for k,v in summary().items() if k != "trials"},
              separators=(",", ":"), allow_nan=False), flush=True)
    return 0 if summary()["complete"] and any(r["outcome"] in ("qualified","observed") for r in rows) else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--phase", choices=("all","screen","upload-replicated"), default="all")
    parser.add_argument("--plan", action="store_true")
    for key in ("first-shard","candidate-dir","expected-source","expected-tree",
                "expected-binary-sha256","evidence-dir"):
        parser.add_argument("--"+key)
    parser.add_argument("--reviewed-source", help="Reviewed source commit")
    parser.add_argument("--reviewed-tree", help="Exact reviewed supervisor tree for native-equivalent reuse")
    parser.add_argument("--artifact-native-tree", help="Native subtree from immutable artifact checkout tree")
    parser.add_argument("--artifact-recipe-blob", help="Native build recipe blob from immutable artifact checkout tree")
    parser.add_argument("--confirm-isolated-campaign", action="store_true")
    parser.add_argument("--require-single-runner", action="store_true")
    args = parser.parse_args()
    if args.plan:
        print(json.dumps({"phase": args.phase, "matrix": matrix(args.phase),
                          "physical_inference": False}, indent=2))
        return 0
    if not (args.confirm_isolated_campaign and args.require_single_runner and all(
            getattr(args,k) for k in ("first_shard","candidate_dir","expected_source",
              "expected_tree","expected_binary_sha256","evidence_dir"))):
        parser.error("exact local inputs and exclusive runner confirmation required")
    return run(args)


if __name__ == "__main__":
    raise SystemExit(main())
