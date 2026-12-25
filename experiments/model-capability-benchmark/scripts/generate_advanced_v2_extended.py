"""Generate the frozen Advanced v2 Extended datasets (ids 17-32, no downloads or inference).

Extended = the 96 Advanced v2 cases + 16 more per capability in separate
``advanced-v2x-*`` datasets, so the 96-case datasets and signatures stay
untouched. Also merges the new cases' skill tags and twin pairs into
``data/advanced-v2-skills.json``. Run only for reproducibility; released
fixtures must never be edited in place.
"""

from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import advanced_v2x_cases as computed
import advanced_v2x_coding_cases as coding
import advanced_v2x_language_cases as language

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data"
PREFIX = {"math": "math", "structured": "struct", "qa": "qa", "intent": "intent", "oos": "oos", "coding": "code"}


def write_dataset(name, rows):
    expected = [f"adv2-{PREFIX[name]}-{i:02d}" for i in range(17, 33)]
    assert [r["sample_id"] for r in rows] == expected, name
    assert not any(r["metadata"]["quick"] for r in rows) and all(r["metadata"]["extended"] for r in rows)
    base = {r["sample_id"] for r in json.loads((OUT / f"advanced-v2-{name}.json").read_text())["cases"]}
    assert not base & set(expected)
    (OUT / f"advanced-v2x-{name}.json").write_text(
        json.dumps({"cases": rows}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


def merge_skills(tags, twins):
    path = OUT / "advanced-v2-skills.json"
    taxonomy = json.loads(path.read_text())
    cases = {k: v for k, v in taxonomy["cases"].items() if int(k.rsplit("-", 1)[1]) <= 16}
    cases.update(tags)
    known = {t["id"] for t in taxonomy["twins"]}
    order = ["math", "qa", "struct", "intent", "oos", "code"]
    taxonomy["cases"] = dict(sorted(cases.items(), key=lambda kv: (order.index(kv[0].split("-")[1]), kv[0])))
    taxonomy["twins"] = taxonomy["twins"] + [t for t in twins if t["id"] not in known]
    taxonomy["version"] = "2"
    path.write_text(dump_taxonomy(taxonomy), encoding="utf-8")


def dump_taxonomy(taxonomy):
    """One line per skill, case and twin, so taxonomy revisions stay reviewable as diffs."""
    line = lambda v: json.dumps(v, ensure_ascii=False)
    head = ",\n".join(f"  {line(k)}: {line(taxonomy[k])}" for k in ("taxonomy_id", "version", "description"))
    skills = ",\n".join(f"    {line(s)}" for s in taxonomy["skills"])
    cases = ",\n".join(f"    {line(k)}: {line(v)}" for k, v in taxonomy["cases"].items())
    twins = ",\n".join(f"    {line(t)}" for t in taxonomy["twins"])
    return (f"{{\n{head},\n  \"skills\": [\n{skills}\n  ],\n  \"cases\": {{\n{cases}\n  }},\n"
            f"  \"twins\": [\n{twins}\n  ]\n}}\n")


if __name__ == "__main__":
    datasets = [
        ("math", computed.math_cases_ext()),
        ("structured", computed.structured_cases_ext()),
        ("qa", language.qa_cases_ext()),
        ("intent", language.intent_cases_ext()),
        ("oos", language.oos_cases_ext()),
        ("coding", coding.coding_cases_ext()),
    ]
    for name, rows in datasets:
        write_dataset(name, rows)
        print(name, len(rows), dict(Counter(r["metadata"]["difficulty"] for r in rows)))
    merge_skills({**computed.SKILLS, **coding.SKILLS, **language.SKILLS}, computed.TWINS)
