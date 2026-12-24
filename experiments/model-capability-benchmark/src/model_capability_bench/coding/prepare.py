"""Reproducibly materialize selected public tasks locally, never redistribute upstream text."""

from __future__ import annotations

import argparse
import base64
import gzip
import hashlib
import json
import pickletools
import tempfile
import urllib.request
import zlib
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
MANIFEST = ROOT / "data/coding-sources-v1.json"
ORIGINAL = ROOT / "data/coding-original-v1.json"
OUTPUT = ROOT / "data/cache/advanced-coding-v1.json"


def digest(path: Path) -> str:
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def manifest_identity(manifest: dict) -> str:
    payload = {k: v for k, v in manifest.items() if k != "materialized_sha256"}
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def require_digest(path: Path, expected: str) -> None:
    if digest(path) != expected:
        raise ValueError(f"Digest mismatch: {path.name}")


def download(source: dict, directory: Path) -> Path:
    path = directory / source["file"]
    if not path.exists():
        directory.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as tmp:
            temporary = Path(tmp.name)
            try:
                with urllib.request.urlopen(source["url"], timeout=90) as response:
                    # All pinned upstream artifacts are currently < 150 MiB.
                    total = 0
                    while chunk := response.read(1024 * 1024):
                        total += len(chunk)
                        if total > 200 * 1024 * 1024:
                            raise ValueError("Upstream download exceeds the size limit")
                        tmp.write(chunk)
                tmp.flush()
                require_digest(temporary, source["sha256"])
                temporary.replace(path)
            finally:
                temporary.unlink(missing_ok=True)
    require_digest(path, source["sha256"])
    return path


def rows_for(path: Path, source: dict) -> dict:
    wanted = {x["id"] for x in source["selection"]}
    if source["provider"] == "BigCodeBench":
        import duckdb

        with duckdb.connect() as conn:
            result = conn.execute("SELECT * FROM read_parquet(?)", [str(path)])
            cols = [x[0] for x in result.description]
            return {
                row["task_id"]: row
                for r in result.fetchall()
                if (row := dict(zip(cols, r)))["task_id"] in wanted
            }
    opener = gzip.open if path.suffix == ".gz" else open
    out = {}
    with opener(path, "rt", encoding="utf-8") as file:
        for line in file:
            item = json.loads(line)
            key = item.get("task_id", item.get("question_id"))
            if key in wanted:
                if key in out:
                    raise ValueError(f"Duplicate upstream ID: {key}")
                out[key] = item
    return out


def private_cases(encoded: str) -> list:
    """LCB stores a compressed pickle of a JSON STRING. Parse opcodes; never unpickle."""
    stream = zlib.decompressobj()
    raw = stream.decompress(base64.b64decode(encoded, validate=True), 32 * 1024 * 1024 + 1)
    if (
        len(raw) > 32 * 1024 * 1024
        or not stream.eof
        or stream.unused_data
        or stream.unconsumed_tail
    ):
        raise ValueError("Invalid/oversized private test payload")
    strings = []
    allowed = {"PROTO", "FRAME", "BINUNICODE", "SHORT_BINUNICODE", "BINUNICODE8", "MEMOIZE", "STOP"}
    for op, value, _ in pickletools.genops(raw):
        if op.name not in allowed:
            raise ValueError(f"Unsafe private-test opcode: {op.name}")
        if op.name in {"BINUNICODE", "SHORT_BINUNICODE", "BINUNICODE8"}:
            strings.append(value)
    if len(strings) != 1:
        raise ValueError("Expected a single JSON string")
    result = json.loads(strings[0])
    if not isinstance(result, list):
        raise TypeError("Expected private tests list")
    return result


def spread(items: list, limit: int) -> list:
    if len(items) <= limit:
        return items
    return [items[i * (len(items) - 1) // (limit - 1)] for i in range(limit)]


def case_from_public(source: dict, selection: dict, row: dict) -> dict:
    provider, key = source["provider"], selection["id"]
    if provider in ("HumanEval+", "MBPP+"):
        family = "code-generation"
        # Selected MBPP tasks require no upstream tuple/complex deserialization.
        base = row["base_input"]
        plus = spread(row["plus_input"], 32)
        problem = (
            row["prompt"]
            + "\nImplement the function "
            + row["entry_point"]
            + " as complete Python source."
        )
        reference = (row["prompt"] if provider == "HumanEval+" else "") + row["canonical_solution"]
        expected = {
            "mode": "function",
            "entry_point": row["entry_point"],
            "reference": reference,
            "atol": row["atol"],
            "tests": [{"args": args} for args in base + plus],
        }
        input_ = {"problem": problem, "format": "function", "entry_point": row["entry_point"]}
    elif provider == "LiveCodeBench":
        family = "algorithmic-reasoning"
        if row["starter_code"]:
            raise ValueError(f"Expected stdin task: {key}")
        public = json.loads(row["public_test_cases"])
        private = private_cases(row["private_test_cases"])

        def length(t):
            return len(t["input"]) + len(t["output"])

        if any(t["testtype"] != "stdin" for t in public + private):
            raise ValueError(f"Non-stdin tests: {key}")
        eligible = sorted((t for t in private if length(t) <= 512_000), key=length)
        if not eligible:
            raise ValueError(f"No bounded private test cases: {key}")
        # Keep largest available input within the explicit resource envelope.
        tests = public + spread(eligible, 8)
        input_ = {"problem": row["question_content"], "format": "stdin-stdout"}
        expected = {
            "mode": "stdin",
            "tests": [{"stdin": t["input"], "expected": t["output"]} for t in tests],
        }
    else:
        family = "practical-programming"
        input_ = {
            "problem": row["instruct_prompt"],
            "format": "function",
            "entry_point": row["entry_point"],
        }
        expected = {
            "mode": "unittest",
            "entry_point": row["entry_point"],
            "test_code": row["test"],
            "reference": row["complete_prompt"] + row["canonical_solution"],
        }
    metadata = {
        "source": provider,
        "source_id": key,
        "source_revision": source["revision"],
        "family": family,
        "difficulty": selection["difficulty"],
        "challenge_type": family,
    }
    if provider == "LiveCodeBench":
        metadata.update(
            {"upstream_difficulty": row["difficulty"], "contest_date": row["contest_date"]}
        )
    return {
        "sample_id": f"{provider.lower().replace('+', '-plus')}-{key.replace('/', '-')}",
        "input": input_,
        "expected": expected,
        "metadata": metadata,
    }


def materialize(directory: Path, *, output: Path = OUTPUT, fetch: bool = True) -> dict:
    manifest = json.loads(MANIFEST.read_text())
    require_digest(ORIGINAL, manifest["original_sha256"])
    cases = []
    for source in manifest["sources"]:
        path = download(source, directory) if fetch else directory / source["file"]
        require_digest(path, source["sha256"])
        rows = rows_for(path, source)
        for selection in source["selection"]:
            cases.append(case_from_public(source, selection, rows[selection["id"]]))
    cases.extend(json.loads(ORIGINAL.read_text())["cases"])
    expected_counts = {
        "code-generation": 20,
        "algorithmic-reasoning": 15,
        "bug-fixing": 15,
        "practical-programming": 10,
    }
    if (
        len({c["sample_id"] for c in cases}) != 60
        or len(cases) != 60
        or Counter(c["metadata"]["family"] for c in cases) != expected_counts
        or Counter(c["metadata"]["difficulty"] for c in cases)
        != {"medium": 20, "hard": 20, "challenge": 20}
    ):
        raise ValueError("Frozen cohort count/strata mismatch")
    payload = {"manifest_sha256": manifest_identity(manifest), "cases": cases}
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=output.parent, delete=False
    ) as file:
        temporary = Path(file.name)
        try:
            json.dump(
                payload,
                file,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
                allow_nan=False,
            )
            file.write("\n")
            file.flush()
            require_digest(temporary, manifest["materialized_sha256"])
            temporary.replace(output)
        finally:
            temporary.unlink(missing_ok=True)
    return {
        "path": str(output),
        "sha256": digest(output),
        "case_count": len(cases),
        "families": expected_counts,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, default=ROOT / "data/cache/coding-upstream-v1")
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Require previously downloaded, verified source files",
    )
    args = parser.parse_args()
    print(json.dumps(materialize(args.source_dir, fetch=not args.offline), indent=2))


if __name__ == "__main__":
    main()
