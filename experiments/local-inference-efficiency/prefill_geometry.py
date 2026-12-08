"""Read-only prefill geometry screen; no inference or device allocation."""
import argparse
import json


def positive(value, limit=65536):
    if type(value) is not int or not 1 <= value <= limit:
        raise ValueError("invalid geometry")
    return value


def assess(total_experts, active, slots, ubatch, wave_limit):
    total_experts, active, slots, ubatch, wave_limit = (
        positive(x) for x in (total_experts, active, slots, ubatch, wave_limit))
    if active > total_experts:
        raise ValueError("active exceeds expert count")
    worst = min(total_experts, active * ubatch)
    # A single token can also span waves; native support is NOT implied.
    waves = (worst + slots - 1) // slots
    cover = min(total_experts, slots * wave_limit)
    safe = ubatch if cover == total_experts else min(ubatch, cover // active)
    return {"ubatch": ubatch, "slots": slots, "wave_limit": wave_limit,
            "worst_distinct": worst, "required_waves": waves,
            "geometry_feasible": waves <= wave_limit,
            "conservative_ubatch": safe,
            "dense_mask_entries_upper": waves * active * ubatch,
            "sparse_route_entries": active * ubatch}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--experts", type=int, required=True)
    parser.add_argument("--active", type=int, required=True)
    parser.add_argument("--slots", type=int, nargs="+", required=True)
    parser.add_argument("--ubatch", type=int, nargs="+", default=[8,16,32,64,128,256])
    parser.add_argument("--waves", type=int, nargs="+", default=[1,2,4,8])
    a = parser.parse_args()
    print(json.dumps({"schema": "prefill-geometry/v1", "native_supported": False,
                      "experts": a.experts, "active": a.active,
                      "rows": [assess(a.experts,a.active,s,u,w)
                               for s in a.slots for u in a.ubatch for w in a.waves]}, indent=2))


if __name__ == "__main__":
    main()
