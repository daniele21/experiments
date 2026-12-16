"""Read-only check of Qwen 3.5 campaign evidence against the published projection."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re

ARM = re.compile(r"qwen3\.5-(0\.8|2|4|9)b-q4km-compare-(on|off)")


def inspect(root: Path, campaign: str | None = None) -> list[dict]:
    bundle = json.loads((root / "published" / "dashboard-data.json").read_text())
    overview = bundle["overview"]
    current = overview.get("cells", [])
    summaries = overview.get("decision", {}).get("model_summaries", [])
    rows = []
    for path in sorted((root / "runs").rglob("run_manifest.json")):
        manifest = json.loads(path.read_text())
        run = manifest.get("run", {})
        run_id = run.get("run_id", path.parent.name)
        if campaign and run.get("run_group") != campaign and not run_id.startswith(campaign + "-"):
            continue
        for model in manifest.get("models", []):
            key = model.get("model_key", "")
            match = ARM.fullmatch(key)
            if not match:
                continue
            signature = model.get("model_signature") or run.get("metadata", {}).get("signatures", {}).get("models", {}).get(key)
            selected = sorted({cell["capability_id"] for cell in current
                               if cell.get("run_id") == run_id and cell.get("model_key") == key})
            visible = any(item.get("model_key") == key and item.get("model_signature") == signature for item in summaries)
            rows.append(dict(run_id=run_id, model_key=key, requested_thinking=model.get("requested_thinking") or match.group(2),
                             model_signature=signature, completed_cases=run.get("completed_cases"),
                             planned_cases=run.get("planned_cases"), failed_cases=run.get("failed_cases"),
                             projected_capabilities=selected, visible_in_decision=visible))
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results", type=Path, default=Path("results"))
    parser.add_argument("--campaign")
    args = parser.parse_args()
    print(json.dumps(inspect(args.results, args.campaign), indent=2))
