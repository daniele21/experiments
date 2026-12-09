"""Compare three Qwen4 profiles on the same Mac under the strict memory guard."""
import argparse
import hashlib
import json
from pathlib import Path
import statistics
import subprocess
from types import SimpleNamespace

import guarded_loader as guard
import host
from sweep import TOKEN_DIGEST
import verify_inputs

ROOT = Path(__file__).resolve().parent
PROFILES = ("official-lazy", "serial-1g", "pipeline-2w")
ORDERS = (PROFILES, PROFILES[::-1], (PROFILES[1], PROFILES[0], PROFILES[2]))
BATCHED_PROFILES = ("pipeline-2w", "pipeline-batched-2w")
BATCHED_ORDERS = (BATCHED_PROFILES, BATCHED_PROFILES[::-1], BATCHED_PROFILES)
CAPACITY = {"host_headroom", "native_allocation_cap"}
TIMINGS = ("load_s", "ttft_s", "prefill_tps", "decode_tps")


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args], text=True).strip()


def preflight(rows, expected_workers):
    def sample():
        if host.runner_workers() != expected_workers:
            raise guard.Refusal("shared_runner_busy_or_unavailable")
        return host.sample()

    guard.idle_preflight(rows, sample)


def result(report, profile, workload):
    if report["cleanup_complete"] is not True:
        return "stop", "cleanup_not_confirmed"
    if report["status"] != "observed":
        reason = report["reason"]
        if reason in CAPACITY and not report["inference_exercised"]:
            return "refused", reason
        return "stop", reason
    generation = report["generation"]
    if not generation["complete"] or not report["identity_verified"]:
        return "stop", "missing_completion_or_identity"
    if workload == "smoke" and profile != "official-lazy":
        ids = [row["token_id"] for row in generation["tokens"]]
        digest = hashlib.sha256(json.dumps(ids, separators=(",", ":")).encode()).hexdigest()
        if digest != TOKEN_DIGEST:
            return "stop", "greedy_reference_mismatch"
    if workload == "document" and not generation["quality_pass"]:
        return "excluded", "document_answer_failed"
    metrics = report["metrics"]
    if profile in BATCHED_PROFILES:
        chunks, fences = metrics.get("upload_chunks"), metrics.get("upload_fences")
        # Old baseline receipts remain comparable only in the original campaign.
        if profile == "pipeline-batched-2w" and (type(chunks) is not int or type(fences) is not int or not 0 < fences <= chunks):
            return "excluded", "missing_upload_fence_evidence"
    if metrics["peak_swap_growth_bytes"] is None or any(not metrics.get(key) for key in TIMINGS):
        return "excluded", "missing_comparison_measurement"
    if metrics["peak_swap_growth_bytes"] > 0 or metrics["swap_delta_bytes"] > 0:
        return "excluded", "new_swap"
    return "observed", "strict_guard_and_output_checks_passed"


def summarize(trials, profiles=PROFILES):
    summary = []
    for profile in profiles:
        for workload in ("smoke", "document"):
            group = [row for row in trials if row["profile"] == profile and row["workload"] == workload]
            if len(group) != 3 or any(row["outcome"] != "observed" for row in group):
                continue
            summary.append({"profile": profile, "workload": workload, "repetitions": 3,
                            "median": {key: statistics.median(row["metrics"][key] for row in group)
                                       for key in TIMINGS},
                            "ttft_s_range": [min(row["metrics"]["ttft_s"] for row in group),
                                             max(row["metrics"]["ttft_s"] for row in group)]})
    return summary


def write(path, value):
    with path.open("x") as stream:
        json.dump(value, stream, indent=2, allow_nan=False)
        stream.write("\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence-dir", required=True, type=Path)
    parser.add_argument("--first-shard")
    parser.add_argument("--official-artifact", type=Path)
    parser.add_argument("--streaming-artifact", type=Path)
    parser.add_argument("--preflight-only", action="store_true")
    parser.add_argument("--streaming-only", action="store_true",
                        help="Replicate serial and two-worker profiles after the upstream capacity test")
    parser.add_argument("--batched-upload-only", action="store_true", help="Matched two-worker fence experiment; no official baseline")
    parser.add_argument("--document-only", action="store_true", help="Run the document fixture after the smoke screen")
    parser.add_argument("--require-single-runner", action="store_true")
    args = parser.parse_args()
    if args.batched_upload_only and not args.require_single_runner:
        parser.error("batched upload comparison requires exclusive central runner")
    profiles = BATCHED_PROFILES if args.batched_upload_only else PROFILES
    orders = BATCHED_ORDERS if args.batched_upload_only else ORDERS
    supplied = {"streaming": args.streaming_artifact}
    if not (args.streaming_only or args.batched_upload_only):
        supplied["official"] = args.official_artifact
    if not args.preflight_only and (not args.first_shard or not all(supplied.values())):
        parser.error("comparison requires the exact local bundle and the selected artifacts")
    args.evidence_dir.mkdir()
    rows = []
    trials = []
    excluded = {"official-lazy"} if args.streaming_only or args.batched_upload_only else set()
    reason = None
    bundle_session = verify_inputs.BundleSession(avoid_cache=True)
    identity = {}
    try:
        preflight(rows, 1 if args.require_single_runner else 0)
        if not args.preflight_only:
            if git("status", "--porcelain", "--untracked-files=all"):
                raise guard.Refusal("experiment_checkout_dirty")
            source = git("rev-parse", "HEAD")
            tree = git("rev-parse", "HEAD:./native")
            identity = {"supervisor_source": source, "native_tree": tree}
            shas = {kind: verify_inputs.digest_file(directory / "korgis-qwen4-guarded-loader")[0]
                    for kind, directory in supplied.items()}
            for kind, directory in supplied.items():
                guard.artifact(directory, source, tree, shas[kind], generate=True, comparison_kind=kind)
            for workload in (("document",) if args.document_only else ("smoke", "document")):
                for order in orders:
                    for profile in order:
                        if profile in excluded:
                            continue
                        kind = "official" if profile == "official-lazy" else "streaming"
                        request = SimpleNamespace(command="guarded-infer", comparison=workload,
                                                  profile=profile, require_single_runner=args.require_single_runner,
                                                  first_shard=args.first_shard, candidate_dir=supplied[kind],
                                                  expected_source=source, expected_tree=tree, expected_binary_sha256=shas[kind],
                                                  bundle_session=bundle_session)
                        report = guard.run(request)
                        outcome, explanation = result(report, profile, workload)
                        if args.batched_upload_only and outcome == "observed":
                            m = report["metrics"]
                            chunks, fences = m.get("upload_chunks"), m.get("upload_fences")
                            if (type(chunks) is not int or type(fences) is not int or not 0 < fences <= chunks
                                    or (profile == "pipeline-2w" and fences != chunks)):
                                outcome, explanation = "excluded", "missing_or_invalid_upload_fence_evidence"
                        row = {"profile": profile, "workload": workload, "outcome": outcome,
                               "reason": explanation, "metrics": report["metrics"]}
                        for key in ("native_refusal", "runner_refusal"):
                            if key in report:
                                row[key] = report[key]
                        trials.append(row)
                        write(args.evidence_dir / f"trial-{len(trials):02d}.json", report)
                        print(json.dumps(row, allow_nan=False), flush=True)
                        if outcome == "stop":
                            raise guard.Refusal(explanation)
                        if outcome == "refused" or (outcome == "excluded" and explanation == "new_swap"):
                            excluded.add(profile)
    except guard.Refusal as exc:
        reason = str(exc)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        reason = "comparison_input_or_supervisor_failure"
    finally:
        replicated = summarize(trials, profiles)
        rankable = reason is None and sum(row["workload"] == "document" for row in replicated) >= 2
        if args.batched_upload_only:
            rankable = rankable and all(any(r["profile"] == p and r["workload"] == "document" for r in replicated) for p in BATCHED_PROFILES)
        summary = {"schema": "qwen4-m6-comparison/v1", "identity": identity,
                   "preflight": rows, "preflight_only": args.preflight_only,
                   "batched_upload_only": args.batched_upload_only,
                   "streaming_only": args.streaming_only, "document_only": args.document_only,
                   "completed": reason is None, "stopped_reason": reason, "trials": trials,
                   "replicated": replicated, "rankable": rankable, "serving_authorized": False}
        write(args.evidence_dir / "summary.json", summary)
        print(json.dumps({key: value for key, value in summary.items() if key != "preflight"},
                         allow_nan=False), flush=True)
    if reason is not None:
        return 1
    return 0 if args.preflight_only or rankable else 2


if __name__ == "__main__":
    raise SystemExit(main())
