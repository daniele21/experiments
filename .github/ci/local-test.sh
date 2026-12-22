#!/usr/bin/env bash
# Read-only summary of the one-shot pilot; no prompt/output bodies or process lists.
set -euo pipefail
python3 - <<'PY'
import json,pathlib
root=pathlib.Path.home()/".local-llm/benchmarks/loyal-6gb-pilot-51033960229"
p=root/"aggregates.jsonl"
assert p.is_file(),"Pilot artifact not present on this runner"
for line in p.read_text().splitlines():
    row=json.loads(line)
    safe={k:v for k,v in row.items() if k in {"model_key","model_id","capability","capability_id","benchmark_id","metric","metric_name","metric_id","score","value","count","n","sample_count","unit","metrics","group","group_key","aggregation","name","value_mean","mean","p50","p95","success_rate","total","type","subset","stratum"}}
    print("LOYAL_MCB_AGGREGATE",json.dumps(safe,sort_keys=True))
    print("LOYAL_MCB_AGGREGATE_KEYS",sorted(row))
PY
