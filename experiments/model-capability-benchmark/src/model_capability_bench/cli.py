from __future__ import annotations

import argparse
import json
import os
from dataclasses import replace
from pathlib import Path
from typing import Any

# Guard Apple Silicon MPS memory footprint across all in-process benchmarks
os.environ.setdefault("PYTORCH_MPS_HIGH_WATERMARK_RATIO", "0.3")
os.environ.setdefault("PYTORCH_MPS_LOW_WATERMARK_RATIO", "0.1")

from benchmark_core import (
    create_run_identity,
    parse_csv_selection,
    preflight_models,
    to_jsonable,
)

from model_capability_bench.analytics.dashboard_build import build_dashboard
from model_capability_bench.analytics.dashboard_export import export_dashboard_data
from model_capability_bench.analytics.projector import project_results
from model_capability_bench.live_monitor import add_arguments as add_watch_arguments
from model_capability_bench.live_monitor import watch
from model_capability_bench.model_card_sampling import card_configuration_id, resolve_card_sampling
from model_capability_bench.reporting import (
    load_benchmark_report,
    load_reporting_config,
    write_report,
)
from model_capability_bench.runner import (
    CapabilityRunner,
    EvidenceStore,
    RunnerConfig,
    estimate_benchmark,
    expand_sweep,
    load_sweep,
)
from model_capability_bench.runner.config import load_runner_defaults
from model_capability_bench.runner.consolidation import consolidate_runs
from model_capability_bench.runner.manifest import write_run_artifacts
from model_capability_bench.runner.planning import plan_benchmark
from model_capability_bench.runner.progress import TerminalProgress
from model_capability_bench.runner.recovery import select_error_cases
from model_capability_bench.runtimes import RegistryRuntimeResolver
from model_capability_bench.sharing import create_share_snapshot, render_share_snapshot
from model_capability_bench.suite import (
    CAPABILITY_ALIASES,
    load_capability_suite,
    resolve_capability_id,
)

ROOT = Path(__file__).resolve().parents[2]


def _load_env_file(root: Path) -> None:
    env_file = root / ".env"
    if env_file.is_file():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, val = line.split("=", 1)
                os.environ.setdefault(key.strip(), val.strip().strip('"').strip("'"))


_load_env_file(ROOT)


def _json(value: Any) -> None:
    print(json.dumps(to_jsonable(value), indent=2, sort_keys=True))


def _selection(value: str, available: list[str]) -> tuple[str, ...]:
    return tuple(parse_csv_selection(value, available=available))


def _select_capabilities(bundle, raw_value: str) -> tuple[str, ...]:
    canonical = [c.spec.capability_id for c in bundle.resolved_capabilities]
    available = canonical + [alias for alias, target in CAPABILITY_ALIASES.items() if target in canonical]
    selected = _selection(raw_value, available)
    return tuple(dict.fromkeys(resolve_capability_id(c) for c in selected))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="model-bench",
        description="Unified model capability benchmark runner.",
    )
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--suite", choices=("core", "advanced", "advanced-v2", "advanced-v2-extended"), default="core",
                        help="Independent suite; default keeps historical Core behavior.")
    sub = parser.add_subparsers(dest="command", required=True)

    monitor = sub.add_parser("watch", help="Watch live benchmark progress and quality (read-only).")
    add_watch_arguments(monitor)

    publication = sub.add_parser("publish", help="Validate and publish dashboard results.")
    publication.add_argument("--push", action="store_true", help="Commit the snapshot to origin/main.")
    publication.add_argument("--require-model", action="append", default=[])
    publication.add_argument("--require-advanced-model-card", action="append", default=[],
        help="Require a complete comparable 300-case Advanced publisher run for this model alias.")
    publication.add_argument("--require-advanced-budget-campaign",
        help="Require aligned model-card budgets in a campaign (default Qwen 64/128/256/512, 300 cases each).")
    publication.add_argument("--require-advanced-budget-model", help="Exact model key for custom budget coverage.")
    publication.add_argument("--require-advanced-budgets", help="Comma-separated required token budgets.")
    publication.add_argument("--search-root", type=Path, action="append",
                             help="Search missing historical evidence (default: ~/Personal).")

    evidence = sub.add_parser("case-evidence", help="Build local-only per-case inputs/outputs for dashboard error analysis.")
    evidence.add_argument("--bundle", type=Path, help="Dashboard bundle (default: results/published/dashboard-data.json).")
    evidence.add_argument("--output-dir", type=Path, help="Default: results/analytics/case-evidence (git-ignored).")
    evidence.add_argument("--search-root", type=Path, action="append",
                          help="Search runs missing from results/runs (default: ~/Personal).")

    run = sub.add_parser("run", help="Execute a model × capability benchmark matrix.")
    run.add_argument("--models", default="all")
    run.add_argument("--sampling-policy", choices=("legacy", "model-card"), default="legacy",
                     help="Opt into reviewed publisher sampling settings (one model per run).")
    run.add_argument("--capabilities", default="all")
    run.add_argument("--profile")
    run.add_argument("--seed", type=int)
    run.add_argument("--run-group", required=True)
    run.add_argument("--run-id")
    run.add_argument("--output-dir", type=Path)
    run.add_argument("--cache-dir", type=Path)
    run.add_argument("--max-output-tokens", type=int)
    run.add_argument("--live-stream", action="store_true",
                     help="Opt into local Korgis SSE and a private live transcript; use a fresh run ID.")
    run.add_argument(
        "--rerun-errors-from", type=Path, action="append", default=[],
        help="Select invalid/failed latest cases from a source run directory; repeat for multiple runs.",
    )
    run.add_argument("--plan-only", action="store_true", help="Print selection without inference.")
    run.add_argument(
        "--progress",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Show live status, case progress and estimated remaining time on stderr.",
    )
    run.add_argument(
        "--resume",
        action=argparse.BooleanOptionalAction,
        default=None,
    )
    run.add_argument(
        "--retry-failures",
        action=argparse.BooleanOptionalAction,
        default=None,
    )
    run.add_argument(
        "--max-consecutive-failures",
        type=int,
        default=10,
        help="Circuit breaker: abort capability after N consecutive failures or invalid responses (default: 10, set 0 to disable).",
    )

    estimate = sub.add_parser(
        "estimate",
        help="Run a small pilot and project runtime/cost for a benchmark tier.",
    )
    estimate.add_argument("--models", default="all")
    estimate.add_argument("--capabilities", default="all")
    estimate.add_argument("--profile")
    estimate.add_argument("--pilot-cases", type=int, default=5)
    estimate.add_argument("--seed", type=int)
    estimate.add_argument("--cache-dir", type=Path)

    sweep = sub.add_parser(
        "sweep",
        help="Execute a controlled parameter-sensitivity experiment for one model.",
    )
    sweep.add_argument("--model", required=True)
    sweep.add_argument("--sampling-policy", choices=("legacy", "model-card"), default="legacy",
                       help="Use reviewed publisher sampling as the fixed sampling baseline.")
    sweep.add_argument("--sweep", default="generation-sensitivity")
    reasoning_group = sweep.add_mutually_exclusive_group()
    reasoning_group.add_argument("--reasoning-efforts", help="Comma-separated supported levels; first is baseline.")
    reasoning_group.add_argument("--reasoning-strengths", help="Comma-separated numeric conditioning values; first is baseline.")
    reasoning_group.add_argument("--reasoning-budgets", help="Comma-separated token budgets; first is baseline.")
    sweep.add_argument("--capabilities", default="all")
    sweep.add_argument("--profile")
    sweep.add_argument("--seed", type=int)
    sweep.add_argument("--run-group", required=True)
    sweep.add_argument("--output-root", type=Path)
    sweep.add_argument("--cache-dir", type=Path)
    sweep.add_argument(
        "--max-consecutive-failures", type=int, default=10,
        help="Abort a capability after N consecutive failures or invalid outputs (0 disables).",
    )
    sweep.add_argument("--plan-only", action="store_true")
    sweep.add_argument("--live-stream", action="store_true",
                       help="Opt into local Korgis SSE and a private live transcript.")
    sweep.add_argument(
        "--progress",
        action=argparse.BooleanOptionalAction,
        default=True,
    )

    validate = sub.add_parser(
        "validate-config",
        help="Validate suite composition and provider environment.",
    )
    validate.add_argument("--models", default="all")

    plan = sub.add_parser(
        "plan",
        help="Show vertical case counts and configured budgets without inference.",
    )
    plan.add_argument("--capabilities", default="all")
    plan.add_argument("--profile")

    report = sub.add_parser(
        "report",
        help="Render a persisted run without invoking models or providers.",
    )
    report.add_argument("--run-dir", type=Path, required=True)
    report.add_argument("--html", type=Path)
    report.add_argument("--json", type=Path)

    skills = sub.add_parser(
        "skills",
        help="Cross-capability skill profile of persisted Advanced v2 runs (no inference).",
    )
    skills.add_argument("--run-dir", type=Path, action="append", required=True)
    skills.add_argument("--taxonomy", type=Path)
    skills.add_argument("--json", type=Path)

    project = sub.add_parser(
        "project",
        help="Build or refresh the rebuildable cross-run DuckDB analytics model.",
    )
    project.add_argument("--results-root", type=Path)
    project.add_argument("--database", type=Path)
    project.add_argument("--run-dir", type=Path, action="append")
    project.add_argument("--rebuild", action="store_true")
    project.add_argument("--export-dashboard", action="store_true")
    project.add_argument("--result-view", choices=("latest", "standard"), default="latest")

    consolidate = sub.add_parser("consolidate", help="Create an immutable latest-attempt consolidated run.")
    consolidate.add_argument("--run-dir", type=Path, action="append", required=True)
    consolidate.add_argument("--run-id", required=True)
    consolidate.add_argument("--run-group", required=True)
    consolidate.add_argument("--output-dir", type=Path)
    consolidate.add_argument("--plan-only", action="store_true")

    dashboard_data = sub.add_parser(
        "dashboard-data",
        help="Export typed dashboard JSON from the analytics database.",
    )
    dashboard_data.add_argument("--results-root", type=Path)
    dashboard_data.add_argument("--database", type=Path)
    dashboard_data.add_argument("--output-dir", type=Path)
    dashboard_data.add_argument("--result-view", choices=("latest", "standard"), default="latest")

    dashboard_build = sub.add_parser(
        "dashboard-build",
        help="Build a single-file dashboard with projected CURRENT payloads.",
    )
    dashboard_build.add_argument("--results-root", type=Path)
    dashboard_build.add_argument("--data-dir", type=Path)
    dashboard_build.add_argument("--output", type=Path)
    dashboard_build.add_argument(
        "--capability",
        default="structured-output",
    )

    share = sub.add_parser(
        "share",
        help="Create immutable share artifacts from projected CURRENT results.",
    )
    share_sub = share.add_subparsers(dest="share_command", required=True)
    share_create = share_sub.add_parser(
        "create",
        help="Freeze one comparable capability result into a share snapshot.",
    )
    share_create.add_argument("--capability", required=True)
    share_create.add_argument("--models", required=True)
    share_create.add_argument("--title")
    share_create.add_argument("--results-root", type=Path)
    share_create.add_argument("--database", type=Path)

    share_render = share_sub.add_parser(
        "render",
        help="Render an immutable share snapshot into PNG cards and/or PDF.",
    )
    share_render.add_argument("--snapshot", required=True)
    share_render.add_argument("--format", default="png,pdf")
    share_render.add_argument("--results-root", type=Path)
    share_render.add_argument("--chrome")

    sub.add_parser("models", help="List configured models.")
    sub.add_parser("tasks", help="List configured tasks.")
    sub.add_parser("datasets", help="List configured datasets.")
    sub.add_parser("capabilities", help="List configured capabilities.")
    return parser


def _catalog_payload(bundle, command: str) -> Any:
    if command == "models":
        return [
            {
                "model_key": resolved.model.model_key,
                "model_id": resolved.model.model_id,
                "effective_model_id": resolved.effective_model_id,
                "runtime_key": resolved.runtime.runtime_key,
                "provider_key": resolved.provider.provider_key,
                "deployment": resolved.runtime.deployment,
                "tags": list(resolved.model.tags),
            }
            for resolved in bundle.models.select()
        ]
    if command == "tasks":
        return [
            {
                "task_id": task.spec.task_id,
                "version": task.spec.version,
                "evaluator": task.spec.evaluator_id,
                "evaluator_version": task.spec.evaluator_version,
                "datasets": list(task.spec.compatible_datasets),
            }
            for task in bundle.tasks.select()
        ]
    if command == "datasets":
        return [
            {
                "dataset_id": dataset.spec.dataset_id,
                "version": dataset.spec.version,
                "adapter": dataset.spec.adapter_id,
                "revision": dataset.spec.revision,
                "split": dataset.spec.split,
            }
            for dataset in bundle.datasets.select()
        ]
    return [
        {
            "capability_id": item.spec.capability_id,
            "task_id": item.spec.task_id,
            "dataset_ids": list(item.spec.dataset_ids),
            "primary_metric": next(
                metric.name for metric in item.spec.metrics if metric.primary
            ),
        }
        for item in bundle.resolved_capabilities
    ]


def main() -> int:
    args = build_parser().parse_args()
    root = args.root.resolve()

    if args.command == "publish":
        from model_capability_bench.analytics.publication import publish

        custom_budget_coverage = args.require_advanced_budget_model or args.require_advanced_budgets
        if custom_budget_coverage and not (
            args.require_advanced_budget_campaign and args.require_advanced_budget_model and args.require_advanced_budgets
        ):
            raise ValueError("Custom budget coverage requires campaign, model and budgets")
        budgets = None
        if args.require_advanced_budgets:
            budgets = tuple(int(value) for value in args.require_advanced_budgets.split(","))
            if not budgets or len(set(budgets)) != len(budgets) or any(not 0 < b < 2048 for b in budgets):
                raise ValueError("Expected unique positive reasoning budgets below 2048")
        return publish(root, push=args.push, required_models=args.require_model,
                       search_roots=args.search_root,
                       required_advanced_budget_campaign=args.require_advanced_budget_campaign,
                       required_advanced_model_cards=args.require_advanced_model_card,
                       required_advanced_budget_model=args.require_advanced_budget_model,
                       required_advanced_budgets=budgets)

    if args.command == "watch":
        return watch(args, root)

    if args.command == "case-evidence":
        from model_capability_bench.analytics.case_evidence import build_case_evidence
        from model_capability_bench.analytics.projector import _run_dirs
        from model_capability_bench.analytics.publication import _identity, recover_runs

        bundle_path = (args.bundle or root / "results" / "published" / "dashboard-data.json").resolve()
        bundle = json.loads(bundle_path.read_text())
        dirs = _run_dirs(root / "results")
        local = {identity[0] for path in dirs if (identity := _identity(path / "run_manifest.json"))}
        missing = sorted(bundle.get("runs", {}).keys() - local)
        recovered = recover_runs(bundle, missing, args.search_root or [Path.home() / "Personal"]) if missing else {}
        dirs += list(recovered.values())
        defaults = load_runner_defaults(root)
        summary = build_case_evidence(
            root=root, bundle_path=bundle_path,
            output_dir=(args.output_dir or root / "results" / "analytics" / "case-evidence").resolve(),
            run_dirs=dirs, cache_dir=(root / defaults.cache_dir).resolve(), seed=defaults.default_seed)
        _json({**summary, "runs_local": len(local), "runs_recovered": len(recovered),
               "runs_unrecovered": sorted(set(missing) - recovered.keys())})
        return 0

    if args.command == "consolidate":
        output = args.output_dir or root / "results" / "runs" / args.run_id
        summary = consolidate_runs(
            sources=args.run_dir, output_dir=output, run_id=args.run_id,
            run_group=args.run_group, suite=load_capability_suite(root, suite_name=args.suite), plan_only=args.plan_only,
        )
        if not args.plan_only:
            reporting_config = load_reporting_config(root)
            report = load_benchmark_report(output, reporting_config)
            write_report(report, reporting_config, output)
        _json(summary)
        return 0

    if args.command == "project":
        results_root = (
            args.results_root.resolve()
            if args.results_root is not None
            else root / "results"
        )
        database = (
            args.database.resolve()
            if args.database is not None
            else results_root / "analytics" / "benchmark.duckdb"
        )
        summary = project_results(
            results_root=results_root,
            database_path=database,
            rebuild=args.rebuild,
            run_dirs=(
                tuple(path.resolve() for path in args.run_dir)
                if args.run_dir
                else None
            ),
        )
        payload: dict[str, Any] = {"projection": summary}
        if args.export_dashboard:
            payload["dashboard"] = export_dashboard_data(
                database_path=database,
                output_dir=results_root / "analytics" / "dashboard",
                result_view=args.result_view,
                public_output_path=results_root / "published" / "dashboard-data.json",
            )
        _json(payload)
        return 0

    if args.command == "dashboard-data":
        results_root = (
            args.results_root.resolve()
            if args.results_root is not None
            else root / "results"
        )
        database = (
            args.database.resolve()
            if args.database is not None
            else results_root / "analytics" / "benchmark.duckdb"
        )
        output_dir = (
            args.output_dir.resolve()
            if args.output_dir is not None
            else results_root / "analytics" / "dashboard"
        )
        _json(
            export_dashboard_data(
                database_path=database,
                output_dir=output_dir,
                result_view=args.result_view,
                public_output_path=results_root / "published" / "dashboard-data.json",
            )
        )
        return 0

    if args.command == "dashboard-build":
        results_root = (
            args.results_root.resolve()
            if args.results_root is not None
            else root / "results"
        )
        data_dir = (
            args.data_dir.resolve()
            if args.data_dir is not None
            else results_root / "analytics" / "dashboard"
        )
        output = (
            args.output.resolve()
            if args.output is not None
            else results_root / "analytics" / "dashboard.html"
        )
        _json(
            build_dashboard(
                root=root,
                dashboard_data_dir=data_dir,
                output_path=output,
                capability_id=args.capability,
            )
        )
        return 0

    if args.command == "share":
        results_root = (
            args.results_root.resolve()
            if args.results_root is not None
            else root / "results"
        )
        if args.share_command == "create":
            database = (
                args.database.resolve()
                if args.database is not None
                else results_root / "analytics" / "benchmark.duckdb"
            )
            model_keys = tuple(
                value.strip()
                for value in args.models.split(",")
                if value.strip()
            )
            _json(
                create_share_snapshot(
                    results_root=results_root,
                    database_path=database,
                    capability_id=args.capability,
                    model_keys=model_keys,
                    title=args.title,
                )
            )
            return 0

        if args.share_command == "render":
            snapshot_arg = Path(args.snapshot)
            snapshot_path = (
                snapshot_arg.resolve()
                if snapshot_arg.is_file()
                else results_root / "shares" / args.snapshot / "snapshot.json"
            )
            formats = tuple(
                value.strip()
                for value in args.format.split(",")
                if value.strip()
            )
            _json(
                render_share_snapshot(
                    snapshot_path=snapshot_path,
                    formats=formats,
                    chrome_binary=args.chrome,
                )
            )
            return 0

        raise ValueError(f"Unsupported share command: {args.share_command}")

    if args.command == "skills":
        from model_capability_bench.analytics.skills import (
            build_skill_profiles,
            load_oos_pairs,
            load_skill_taxonomy,
            outcomes_from_run_dirs,
            primary_metrics_from_tasks,
            render_skill_report,
        )

        outcomes, labels = outcomes_from_run_dirs(
            [path.resolve() for path in args.run_dir],
            primary_metrics_from_tasks(root / "tasks-advanced-v2.yaml"),
        )
        payload = build_skill_profiles(outcomes, load_skill_taxonomy(args.taxonomy), labels, oos=load_oos_pairs())
        if args.json is not None:
            args.json.write_text(json.dumps(payload, indent=2) + "\n")
        print(render_skill_report(payload, labels))
        return 0

    if args.command == "report":
        reporting_config = load_reporting_config(root)
        run_dir = args.run_dir.resolve()
        report = load_benchmark_report(run_dir, reporting_config)
        outputs = write_report(
            report,
            reporting_config,
            run_dir,
            html_path=args.html.resolve() if args.html is not None else None,
            json_path=args.json.resolve() if args.json is not None else None,
        )
        _json(
            {
                "run_id": report.run_id,
                "html_path": outputs.html_path,
                "json_path": outputs.json_path,
            }
        )
        return 0

    bundle = load_capability_suite(root, suite_name=args.suite)
    defaults = load_runner_defaults(root)
    default_profile = defaults.default_profile if args.suite == "core" else bundle.suite.default_profile

    if args.command in {"models", "tasks", "datasets", "capabilities"}:
        _json(_catalog_payload(bundle, args.command))
        return 0

    if args.command == "plan":
        capability_ids = _select_capabilities(bundle, args.capabilities)
        profile = args.profile or default_profile
        _json(
            plan_benchmark(
                bundle,
                profile_id=profile,
                capability_ids=capability_ids,
            )
        )
        return 0

    available_models = list(bundle.models.models)

    if args.command == "sweep":
        if args.model not in available_models:
            raise ValueError(
                f"Unknown model {args.model!r}; available: "
                + ", ".join(sorted(available_models))
            )
        capability_ids = _select_capabilities(bundle, args.capabilities)
        profile = args.profile or default_profile
        seed = args.seed if args.seed is not None else defaults.default_seed
        cache_dir = (
            args.cache_dir.resolve()
            if args.cache_dir is not None
            else defaults.cache_dir
        )
        custom = args.reasoning_efforts or args.reasoning_budgets or args.reasoning_strengths
        if custom:
            dimension = ("reasoning_effort" if args.reasoning_efforts else
                         "reasoning_strength" if args.reasoning_strengths else "reasoning_budget")
            sweep_id = dimension.replace("_", "-")
            if args.sweep not in ("generation-sensitivity", sweep_id):
                raise ValueError("Reasoning values conflict with the selected sweep")
            args.sweep = sweep_id
            values = [value.strip() for value in custom.split(",") if value.strip()]
            if not values:
                raise ValueError("Provide at least one reasoning value")
            if dimension in {"reasoning_budget", "reasoning_strength"}:
                values = [int(value) for value in values]
            sweep_spec = load_sweep(root, sweep_id)
            sweep_spec = replace(
                sweep_spec,
                baseline_inference={**sweep_spec.baseline_inference, dimension: values[0]},
                dimensions={f"inference.{dimension}": tuple(values)},
            )
        else:
            sweep_spec = load_sweep(root, args.sweep)
        sampling_metadata = {}
        if args.sampling_policy == "model-card":
            card_settings, sampling_metadata = resolve_card_sampling(root, (args.model,))
            sweep_spec = replace(sweep_spec, baseline_inference={**sweep_spec.baseline_inference, **card_settings})
        points = expand_sweep(sweep_spec)
        if sampling_metadata:
            points = tuple(replace(p, configuration_id=card_configuration_id(
                p.inference_config, {**sampling_metadata, "runtime": p.runtime_config, "sweep_id": p.sweep_id}
            )) for p in points)
        if args.plan_only:
            _json(
                {
                    "sweep_id": args.sweep,
                    "strategy": sweep_spec.strategy,
                    "model": args.model,
                    "point_count": len(points),
                    "points": points,
                    **sampling_metadata,
                    **({"inference_transport": "sse"} if args.live_stream else {}),
                }
            )
            return 0

        output_root = (
            args.output_root.resolve()
            if args.output_root is not None
            else defaults.output_root
        )
        results: list[dict[str, Any]] = []
        failed = False
        for point in points:
            identity = create_run_identity(
                run_group=args.run_group,
                suite=bundle.suite.suite_id,
                runner_location="model-capability-benchmark",
            )
            output_dir = output_root / identity.run_id
            config = RunnerConfig(
                run_group=args.run_group,
                profile=profile,
                model_keys=(args.model,),
                capability_ids=capability_ids,
                seed=seed,
                resume=defaults.resume,
                retry_failures=defaults.retry_failures,
                max_consecutive_failures=args.max_consecutive_failures or None,
                run_id=identity.run_id,
                configuration_id=point.configuration_id,
                inference_config=point.inference_config,
                runtime_config=point.runtime_config,
                metadata={
                    "experiment_kind": "sensitivity",
                    **sampling_metadata,
                    **({"inference_transport": "sse"} if args.live_stream else {}),
                    "sweep_id": point.sweep_id,
                    "sweep_label": point.label,
                    "changed_dimension": point.changed_dimension,
                    "is_baseline": point.is_baseline,
                },
            )
            with TerminalProgress(enabled=args.progress) as progress:
                runner = CapabilityRunner(
                    suite=bundle,
                    runtime_resolver=RegistryRuntimeResolver(os.environ),
                    evidence_store=EvidenceStore(
                        output_dir,
                        on_event=progress.on_event,
                    ),
                    cache_dir=cache_dir,
                    environ=os.environ,
                )
                summary = runner.run(config)
                progress.phase("writing manifest")
                write_run_artifacts(
                    suite=bundle,
                    config=config,
                    summary=summary,
                    output_dir=output_dir,
                )
                progress.phase("rendering report")
                reporting_config = load_reporting_config(root)
                report = load_benchmark_report(output_dir, reporting_config)
                outputs = write_report(report, reporting_config, output_dir)
            failed = (
                failed
                or summary.failed_cases > 0
                or summary.model_failures > 0
            )
            results.append(
                {
                    "configuration_id": point.configuration_id,
                    "label": point.label,
                    "changed_dimension": point.changed_dimension,
                    "is_baseline": point.is_baseline,
                    "run_id": summary.run_id,
                    "summary": summary,
                    "report": {
                        "html_path": outputs.html_path,
                        "json_path": outputs.json_path,
                    },
                }
            )
        _json(
            {
                "sweep_id": args.sweep,
                "model": args.model,
                "point_count": len(points),
                "results": results,
            }
        )
        return 1 if failed else 0

    model_keys = _selection(args.models, available_models)
    if args.suite.startswith("advanced-v2") and any(m.runtime.deployment != "local" for m in bundle.models.select(model_keys=model_keys)):
        raise ValueError("Advanced v2 is local-only; select explicit local model aliases")

    if args.command == "estimate":
        capability_ids = _select_capabilities(bundle, args.capabilities)
        profile = args.profile or default_profile
        seed = args.seed if args.seed is not None else defaults.default_seed
        cache_dir = (
            args.cache_dir.resolve()
            if args.cache_dir is not None
            else defaults.cache_dir
        )
        runtime_resolver = RegistryRuntimeResolver(os.environ)
        _json(
            estimate_benchmark(
                bundle,
                runtime_resolver=runtime_resolver,
                cache_dir=cache_dir,
                environ=os.environ,
                profile_id=profile,
                model_keys=model_keys,
                capability_ids=capability_ids,
                pilot_cases=args.pilot_cases,
                seed=seed,
            )
        )
        return 0

    if args.command == "validate-config":
        models = bundle.models.select(model_keys=model_keys)
        result = preflight_models(bundle.models, models, os.environ)
        _json(
            {
                "ok": result.ok,
                "models": list(model_keys),
                "issues": list(result.issues),
                "suite_id": bundle.suite.suite_id,
                "suite_version": bundle.suite.version,
            }
        )
        return 0 if result.ok else 2

    capability_ids = _select_capabilities(bundle, args.capabilities)
    profile = args.profile or default_profile
    seed = args.seed if args.seed is not None else defaults.default_seed
    resume = defaults.resume if args.resume is None else args.resume
    retry_failures = (
        defaults.retry_failures
        if args.retry_failures is None
        else args.retry_failures
    )
    resolved_run_id = args.run_id
    if resolved_run_id is None:
        resolved_run_id = create_run_identity(
            run_group=args.run_group,
            suite=bundle.suite.suite_id,
            runner_location="model-capability-benchmark",
        ).run_id
    output_dir = (
        args.output_dir.resolve()
        if args.output_dir is not None
        else defaults.output_root / resolved_run_id
    )
    cache_dir = (
        args.cache_dir.resolve()
        if args.cache_dir is not None
        else defaults.cache_dir
    )

    max_consecutive_failures = (
        args.max_consecutive_failures
        if getattr(args, "max_consecutive_failures", None) not in (0, None)
        else None
    )
    if args.max_output_tokens is not None and args.max_output_tokens < 1:
        raise ValueError("--max-output-tokens must be positive")
    inference_config = (
        {"max_output_tokens": args.max_output_tokens}
        if args.max_output_tokens is not None else {}
    )
    sampling_metadata = {}
    configuration_id = "default"
    if args.sampling_policy == "model-card":
        if args.rerun_errors_from:
            raise ValueError("Do not change sampling policy while recovering an earlier run")
        card_settings, sampling_metadata = resolve_card_sampling(root, model_keys)
        inference_config = {**inference_config, **card_settings}
        configuration_id = card_configuration_id(inference_config, sampling_metadata)
        if output_dir.exists() and any(output_dir.iterdir()):
            manifest = output_dir / "run_manifest.json"
            if not manifest.exists():
                raise ValueError("Model-card sampling requires a new or matching manifested run")
            previous = json.loads(manifest.read_text())
            if (previous["configuration"]["inference"] != inference_config or
                    previous["run"].get("metadata", {}).get("model_card_profile") != sampling_metadata["model_card_profile"]):
                raise ValueError("Sampling changed: use a new run ID")
    selected_cases = None
    recovery_metadata = {}
    if args.rerun_errors_from:
        if output_dir.resolve() in {path.resolve() for path in args.rerun_errors_from}:
            raise ValueError("Recovery output must differ from source run directories")
        selected_cases, recovery_metadata = select_error_cases(
            args.rerun_errors_from, models=model_keys, capabilities=capability_ids,
            profile=profile, seed=seed,
        )
        if resolved_run_id in {item["run_id"] for item in recovery_metadata["recovery_sources"]}:
            raise ValueError("Recovery requires a new run ID")
        existing_manifest = output_dir / "run_manifest.json"
        if existing_manifest.exists():
            existing = json.loads(existing_manifest.read_text())
            previous = existing["run"].get("metadata", {})
            if (existing["configuration"]["experiment_kind"] != "recovery"
                or existing["configuration"]["inference"] != inference_config
                or any(previous.get(key) != value for key, value in recovery_metadata.items())):
                raise ValueError("Use a new run ID: recovery selection or configuration changed")
        elif output_dir.exists() and any(output_dir.iterdir()):
            raise ValueError("Recovery requires an empty output directory or a matching recovery manifest")
    if args.plan_only:
        _json({"selected_cases": selected_cases, "selected_case_count": len(selected_cases) if selected_cases else None,
               "inference": inference_config, "output_dir": str(output_dir), "metadata": {**recovery_metadata, **sampling_metadata,
                            **({"inference_transport": "sse"} if args.live_stream else {})}})
        return 0
    config = RunnerConfig(
        run_group=args.run_group,
        profile=profile,
        model_keys=model_keys,
        capability_ids=capability_ids,
        seed=seed,
        resume=resume,
        retry_failures=retry_failures,
        max_consecutive_failures=max_consecutive_failures,
        run_id=resolved_run_id,
        configuration_id=configuration_id,
        inference_config=inference_config,
        selected_cases=selected_cases,
        metadata={**recovery_metadata, **sampling_metadata,
                  **({"inference_transport": "sse"} if args.live_stream else {})},
    )
    with TerminalProgress(enabled=args.progress) as progress:
        runtime_resolver = RegistryRuntimeResolver(os.environ)
        runner = CapabilityRunner(
            suite=bundle,
            runtime_resolver=runtime_resolver,
            evidence_store=EvidenceStore(output_dir, on_event=progress.on_event),
            cache_dir=cache_dir,
            environ=os.environ,
        )
        summary = runner.run(config)
        progress.phase("writing manifest")
        write_run_artifacts(
            suite=bundle,
            config=config,
            summary=summary,
            output_dir=output_dir,
        )
        progress.phase("rendering report")
        reporting_config = load_reporting_config(root)
        report = load_benchmark_report(output_dir, reporting_config)
        outputs = write_report(
            report,
            reporting_config,
            output_dir,
        )
    _json(
        {
            "summary": summary,
            "report": {
                "html_path": outputs.html_path,
                "json_path": outputs.json_path,
            },
        }
    )
    return 0 if summary.failed_cases == 0 and summary.model_failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
