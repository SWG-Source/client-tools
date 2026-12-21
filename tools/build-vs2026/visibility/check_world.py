"""Validate and summarize a completed v30 or v31 world visibility CSV."""
import argparse
import csv
from collections import Counter
from pathlib import Path

EXTRA = ("extra_guarded", "extra_no_depth", "extra_clear", "extra_terrain",
         "extra_geometry", "extra_either", "extra_combined")


def summarize(rows):
    counts = Counter()
    for line, row in enumerate(rows, 2):
        if None in row or None in row.values():
            raise ValueError(f"row {line} has inconsistent column count")
        if row["valid"] != "1" or row["world_valid"] != "1":
            counts["excluded_samples"] += 1
            continue
        fields = {k: int(v) for k, v in row.items() if k.startswith(("world_", "extra_"))}
        if min(fields.values()) < 0:
            raise ValueError(f"negative count at row {line}")
        inside, matched = fields["world_inside"], fields["world_matched"]
        uncertain = fields["world_uncertain"]
        owners, scanned, total = fields["world_owners"], fields["world_scanned"], fields["world_total"]
        if not (matched <= inside and inside + uncertain + fields["world_rejected_seen"] <= owners
                and fields["world_uncertain_seen"] <= uncertain and owners <= scanned <= total):
            raise ValueError(f"inconsistent owner counts at row {line}")
        extra = inside - matched
        if any(k in fields for k in EXTRA):
            if not all(k in fields for k in EXTRA) or sum(fields[k] for k in EXTRA) != extra:
                raise ValueError(f"unbalanced depth results at row {line}")
            counts.update({k: fields[k] for k in EXTRA})
        else:
            counts["unclassified_v30"] += extra
        counts.update(samples=1, truncated=int(scanned < total), candidates=inside, matched=matched,
                      unmatched=extra, rejected_seen=fields["world_rejected_seen"],
                      indoor_owners=owners if row["interior"] == "1" else 0)
    if not counts["samples"]:
        raise ValueError("no valid world samples")
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture", type=Path)
    args = parser.parse_args()
    with args.capture.open(newline="", encoding="utf-8-sig") as stream:
        for key, value in sorted(summarize(csv.DictReader(stream)).items()):
            print(key, value)
