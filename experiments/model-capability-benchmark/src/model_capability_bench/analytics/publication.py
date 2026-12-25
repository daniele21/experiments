"""Reproject evidence and publish a coverage-checked snapshot on top of main."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from .advanced_configurations import (
    QWEN_MODEL,
    REQUIRED_BUDGETS,
    campaign_coverage,
    missing_historical_configurations,
    model_card_coverage,
)
from .public_contract import advanced_scope_regressions, validate_advanced_contract
from .publication_coverage import compare_coverage

SNAPSHOT = Path("results/published/dashboard-data.json")
_SKIP_DIRS = {".git", ".venv", "node_modules", "__pycache__", "models", ".cache"}


def _git(root: Path, *args: str) -> str:
    return subprocess.check_output(["git", "-C", str(root), *args], text=True)


def _identity(path: Path) -> tuple[str, str] | None:
    try:
        data = path.read_bytes()
        run_id = json.loads(data)["run"]["run_id"]
        if not isinstance(run_id, str) or not run_id:
            return None
        return run_id, hashlib.sha256(data).hexdigest()
    except (OSError, ValueError, TypeError, KeyError):
        return None


def recover_runs(prior: dict, missing: list[str], search_roots: list[Path]) -> dict[str, Path]:
    """Accept only exact published manifest identities, not arbitrary name matches."""
    wanted = {run_id: prior["runs"][run_id]["run"]["manifest_checksum"]
              for run_id in missing}
    recovered: dict[str, Path] = {}
    visited: set[Path] = set()
    for root in search_roots:
        for directory, dirs, files in os.walk(root):
            resolved = Path(directory).resolve()
            if resolved in visited:
                dirs.clear()
                continue
            visited.add(resolved)
            dirs[:] = sorted(d for d in dirs if d not in _SKIP_DIRS and not d.startswith("."))
            if "run_manifest.json" in files:
                identity = _identity(resolved / "run_manifest.json")
                if identity and identity[0] in wanted and wanted[identity[0]] == identity[1]:
                    recovered.setdefault(identity[0], resolved)
    return recovered


def _check_integrity(prior: dict, candidate: dict) -> list[str]:
    """A completed historical run must not become partial or change identity."""
    problems = []
    for run_id in sorted(prior["runs"].keys() & candidate["runs"].keys()):
        old = prior["runs"][run_id]["run"]
        new = candidate["runs"][run_id]["run"]
        if old.get("status") == "COMPLETED" and (
            new.get("status") != "COMPLETED"
            or old.get("manifest_checksum") != new.get("manifest_checksum")
        ) or (old.get("integrity_state") == "VALID" and new.get("integrity_state") != "VALID"):
            problems.append(run_id)
        else:
            def counts(payload):
                return {(cell["model_signature"], cell["capability_id"],
                         cell["benchmark_signature"]): cell.get("sample_count") or 0
                        for cell in payload.get("cells", [])}
            old_cells = counts(prior["runs"][run_id])
            new_cells = counts(candidate["runs"][run_id])
            if any(key not in new_cells or new_cells[key] < count
                   for key, count in old_cells.items()):
                problems.append(run_id)
    return problems


def _push_snapshot(repo: Path, baseline: str, relative: Path, candidate: Path) -> str:
    """Commit only the snapshot; normal fast-forward push protects concurrent updates."""
    with tempfile.TemporaryDirectory(prefix="mcb-publish-worktree-") as temp:
        checkout = Path(temp) / "checkout"
        _git(repo, "worktree", "add", "--detach", str(checkout), baseline)
        try:
            dest = checkout / relative
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(candidate, dest)
            _git(checkout, "add", "-f", "--", str(relative))
            _git(checkout, "commit", "-m", "Publish MCB dashboard results", "--", str(relative))
            commit = _git(checkout, "rev-parse", "HEAD").strip()
            _git(checkout, "push", "origin", "HEAD:refs/heads/main")
            return commit
        finally:
            _git(repo, "worktree", "remove", "--force", str(checkout))


def publish(root: Path, *, push: bool, required_models: list[str],
            search_roots: list[Path] | None = None, required_advanced_budget_campaign: str | None = None,
            required_advanced_model_cards: list[str] | None = None,
            required_advanced_budget_model: str | None = None,
            required_advanced_budgets: tuple[int, ...] | None = None) -> int:
    from .dashboard_export import export_dashboard_data
    from .projector import _run_dirs, project_results

    repo = Path(_git(root, "rev-parse", "--show-toplevel").strip())
    relative = (root / SNAPSHOT).relative_to(repo)
    _git(repo, "fetch", "origin", "refs/heads/main:refs/remotes/origin/main")
    baseline = _git(repo, "rev-parse", "origin/main").strip()
    prior = json.loads(_git(repo, "show", f"{baseline}:{relative.as_posix()}"))
    results = root / "results"
    with tempfile.TemporaryDirectory(prefix="mcb-publish-") as temp:
        stage = Path(temp)
        database = stage / "benchmark.duckdb"
        snapshot = stage / "dashboard-data.json"
        # Rebuild in isolation, never delete the user's analytics database.
        dirs = _run_dirs(results)
        local_identities = {}
        for path in dirs:
            identity = _identity(path / "run_manifest.json")
            if identity:
                local_identities.setdefault(identity[0], set()).add(identity[1])
        ambiguous = sorted(key for key, hashes in local_identities.items() if len(hashes) > 1)
        if ambiguous:
            print(json.dumps({"coverage_ok": False, "conflicting_local_runs": ambiguous}, indent=2))
            return 1
        missing = sorted(prior["runs"].keys() - local_identities.keys())
        roots = search_roots if search_roots is not None else [Path.home() / "Personal"]
        if missing:
            print(f"Searching for {len(missing)} historical run(s) in {', '.join(map(str, roots))}",
                  flush=True)
            recovered = recover_runs(prior, missing, roots)
            print(json.dumps({"recovered_runs": sorted(recovered),
                              "unrecovered_runs": sorted(set(missing) - recovered.keys())},
                             indent=2), flush=True)
            dirs += list(recovered.values())
        print("Projecting local and recovered evidence (no inference)...", flush=True)
        projection = project_results(results_root=results, database_path=database,
                                     run_dirs=tuple(dirs))
        if projection.quarantined_runs:
            print(f"Publication blocked: {projection.quarantined_runs} quarantined run(s).")
            return 1
        export_dashboard_data(database_path=database, output_dir=stage / "views",
                              public_output_path=snapshot)
        candidate = json.loads(snapshot.read_text())
        report = compare_coverage(prior, candidate, required_models)
        report["historical_integrity_conflicts"] = _check_integrity(prior, candidate)
        report["missing_advanced_configurations"] = missing_historical_configurations(prior, candidate)
        report["coverage_ok"] &= not (report["historical_integrity_conflicts"] or report["missing_advanced_configurations"])
        # Website evidence contract (docs: PUBLIC_CONTRACT.md); validates, never rescoring.
        report["advanced_public_contract"] = validate_advanced_contract(candidate)
        report["advanced_scope_regressions"] = advanced_scope_regressions(prior, candidate)
        report["coverage_ok"] &= not (report["advanced_public_contract"] or report["advanced_scope_regressions"])
        if required_advanced_budget_campaign:
            campaign_report = campaign_coverage(
                candidate, required_advanced_budget_campaign,
                model_key=required_advanced_budget_model or QWEN_MODEL,
                budgets=required_advanced_budgets if required_advanced_budgets is not None else REQUIRED_BUDGETS,
            )
            report["advanced_budget_campaign"] = campaign_report
            report["coverage_ok"] &= campaign_report["coverage_ok"]
        if required_advanced_model_cards:
            card_report = model_card_coverage(candidate, required_advanced_model_cards)
            report["advanced_model_card_coverage"] = card_report
            report["coverage_ok"] &= card_report["coverage_ok"]
        print(json.dumps(report, indent=2), flush=True)
        if not report["coverage_ok"]:
            print("Publication blocked; existing dashboard and main are unchanged.")
            return 1
        # Avoid creating a commit solely for the export timestamp.
        same = {k: v for k, v in prior.items() if k != "generated_at_utc"} == {
            k: v for k, v in candidate.items() if k != "generated_at_utc"}
        if not push:
            print("Preview only: nothing written or pushed. Use --push to publish.")
            return 0
        if same:
            print("Already published; no changes.")
            return 0
        commit = _push_snapshot(repo, baseline, relative, snapshot)
        print(f"Published origin/main: {commit}")
        return 0
