"""Validate and summarize a completed v30 or later world visibility CSV."""
import argparse
import csv
from collections import Counter
from pathlib import Path

EXTRA = ("extra_guarded", "extra_no_depth", "extra_clear", "extra_terrain",
         "extra_geometry", "extra_either", "extra_combined")


ROOMS = ("shell", "local", "neighbor")
ROOM_FIELDS = ("owners", "candidates", "matched", "rejected_seen")


PROP_DECISIONS = ("keep", "fallback", "portal_only", "outside")


def summarize_decisions(row, counts, line, props):
    if not any(key.startswith("room_prop_") for key in row):
        return  # v53 and earlier
    values = {}
    for kind in PROP_DECISIONS:
        key = "room_prop_" + kind
        if key not in row or key + "_seen" not in row:
            raise ValueError(f"incomplete prop decisions at row {line}")
        total, seen = int(row[key]), int(row[key + "_seen"])
        if not 0 <= seen <= total:
            raise ValueError(f"invalid {kind} evidence at row {line}")
        values[kind] = total, seen
        counts[key] += total
        counts[key + "_seen"] += seen
    reported = sum(int(row[f"room_{group}_{field}"]) for group in ("local", "neighbor")
                   for field in ("matched", "rejected_seen"))
    rejected = sum(int(row[f"room_{group}_rejected_seen"]) for group in ("local", "neighbor"))
    outside_seen = values["outside"][1] + values["portal_only"][1]
    fallback = props if row["room_truncated"] == "1" else int(row["room_uncertain"])
    if (sum(n for n, _ in values.values()) != props or sum(n for _, n in values.values()) != reported
            or values["fallback"][0] != fallback or not outside_seen <= rejected <= outside_seen + values["fallback"][1]):
        raise ValueError(f"unbalanced prop decisions at row {line}")


ROOM_BLOCKS = ("secondary", "children", "scan", "bounds", "context", "parent",
               "unbounded", "write", "skeletal", "behind", "pose")


def summarize_trial(row, counts, line):
    if not any(key.startswith("room_trial_") for key in row):
        return
    fields = ("enabled", "checked", "eligible", "outside", "confirmed", "skipped")
    try:
        values = [int(row["room_trial_" + key]) for key in fields]
        seen = int(row["room_prop_outside_seen"])
    except KeyError as exc:
        raise ValueError(f"incomplete room trial at row {line}") from exc
    enabled, checked, eligible, outside, confirmed, skipped = values
    local_rejected = int(row["room_local_rejected_seen"])
    reports = int(row["room_local_matched"]) + local_rejected
    if (enabled not in (0, 1) or not 0 <= skipped <= confirmed <= outside <= eligible <= checked <= reports
            or outside > min(local_rejected, seen) or skipped > enabled
            or (checked and row["interior"] != "1") or (eligible and row["room_truncated"] != "0")):
        raise ValueError(f"inconsistent room trial at row {line}")
    if any(k.startswith(("room_block_", "room_local_outside")) for k in row):
        stages = ("room_local_outside", "room_local_outside_reported", "room_local_outside_checked")
        try:
            predicted, reported, examined = (int(row[k]) for k in stages)
            blocks = {"room_block_" + k: int(row["room_block_" + k]) for k in ROOM_BLOCKS}
        except KeyError as exc:
            raise ValueError(f"incomplete room checks at row {line}") from exc
        if (not outside <= examined <= reported <= predicted <= int(row["room_prop_outside"])
                or predicted > int(row["room_local_owners"]) - int(row["room_local_candidates"])
                or reported > min(local_rejected, seen) or examined > checked
                or min(blocks.values()) < 0 or sum(blocks.values()) != checked - eligible):
            raise ValueError(f"unbalanced room checks at row {line}")
        if any(k.startswith("room_detail_") for k in row):
            kinds = ("other", "changing", "unlinked", "writer", "unsafe", "current")
            try:
                details = {"room_detail_" + k: int(row["room_detail_" + k]) for k in kinds}
                stable = int(row["room_detail_eligible"])
                offscreen = int(row["room_detail_outside"])
            except KeyError as exc:
                raise ValueError(f"incomplete detail evidence at row {line}") from exc
            if (min(details.values()) < 0 or sum(details.values()) != blocks["room_block_secondary"]
                    or not 0 <= offscreen <= stable <= details["room_detail_current"]
                    or offscreen + outside > examined or (stable and row["room_truncated"] != "0")):
                raise ValueError(f"unbalanced detail evidence at row {line}")
            counts.update(details)
            counts.update(room_detail_eligible=stable, room_detail_outside=offscreen)
        counts.update(blocks)
        counts.update(dict(zip(stages, (predicted, reported, examined))))
    counts["room_trial_enabled_samples"] += enabled
    for key, value in zip(fields[1:], values[1:]):
        counts["room_trial_" + key] += value


def summarize_rooms(row, counts, line):
    if not any(key.startswith("room_") for key in row):
        return
    if row["room_valid"] == "0":
        if row["interior"] == "1":
            counts["room_unavailable"] += 1
        return
    if row["room_valid"] != "1" or row["room_truncated"] not in ("0", "1"):
        raise ValueError(f"invalid room flags at row {line}")
    props = 0
    counts["room_samples"] += 1
    for group in ROOMS:
        prefix = f"room_{group}_"
        values = [int(row[prefix + key]) for key in ROOM_FIELDS]
        owners, candidates, matched, rejected = values
        if min(values) < 0 or matched > candidates or candidates + rejected > owners:
            raise ValueError(f"inconsistent {group} counts at row {line}")
        counts[prefix + "samples_with_owners"] += int(owners > 0)
        counts[prefix + "samples_with_matches"] += int(matched > 0)
        if group != "shell":
            props += owners
        for key, value in zip(ROOM_FIELDS, values):
            counts[prefix + key] += value
    if not 0 <= int(row["room_uncertain"]) <= props or int(row["room_cell_mismatch"]) < 0:
        raise ValueError(f"inconsistent room diagnostics at row {line}")
    summarize_decisions(row, counts, line, props)
    summarize_trial(row, counts, line)
    for key in ("room_truncated", "room_uncertain", "room_cell_mismatch"):
        counts[key] += int(row[key])


def summarize_capture(row, counts, line):
    if "capture_dropped" not in row and not any(k.startswith("room_guard_") for k in row):
        return
    try:
        near, edge, back, side, other = (
            int(row["room_guard_" + key]) for key in ("near", "edge", "back", "side", "other"))
        dropped = int(row["capture_dropped"])
        if (min(near, edge, back, side, other, dropped) < 0 or near + edge > int(row["open"])
                or back + side + other != int(row["cell_not_captured"])
                or ((near or edge or back or side) and row["interior"] != "1")
                or (dropped and int(row.get("room_pre_step", 0)) > 1)):
            raise ValueError(f"inconsistent portal capture at row {line}")
    except KeyError as exc:
        raise ValueError(f"incomplete portal capture at row {line}") from exc
    counts.update(room_guard_near=near, room_guard_edge=edge, room_guard_back=back,
                  room_guard_side=side, room_guard_other=other, capture_dropped=dropped)


def summarize_paths(row, counts, line):
    if not any(k.startswith(("room_path_", "room_walk_")) for k in row):
        return
    try:
        cells, clipped, bypassed, conflicts, halted = (
            int(row["room_path_" + k]) for k in ("cells", "clipped", "bypassed", "conflicts", "halted"))
        mode = int(row.get("room_walk_mode", 0))
        expanded = int(row.get("room_walk_expanded", 0))
        if (("room_walk_mode" in row) != ("room_walk_expanded" in row)
                or mode not in (0, 1, 2) or expanded < 0 or (not mode and expanded)
                or (mode and (row["interior"] != "1" or expanded > int(row["cells"])))
                or (mode and not halted and not 1 <= expanded <= cells - clipped)):
            raise ValueError(f"inconsistent portal walk at row {line}")
        reused = int(row.get("room_walk_reused", 0))
        verified = int(row.get("room_walk_verified", 0))
        if (("room_walk_reused" in row) != ("room_walk_verified" in row)
                or not 0 <= verified <= reused <= 1 or (reused and (mode != 2 or not cells))
                or (reused != verified and not halted)):
            raise ValueError(f"inconsistent portal reuse at row {line}")
        if (min(cells, clipped, bypassed, conflicts) < 0 or halted not in (0, 1)
                or (cells and (cells != int(row["cells"]) or row["interior"] != "1" or clipped >= cells))
                or (not cells and (clipped or (conflicts and not mode))) or (bypassed and not clipped)
                or (conflicts and not halted)):
            raise ValueError(f"inconsistent room traversal at row {line}")
    except KeyError as exc:
        raise ValueError(f"incomplete room traversal at row {line}") from exc
    if mode:
        counts.update(room_walk_reused=reused, room_walk_verified=verified,
                      room_walk_controls=int(mode == 1), room_walk_live=int(mode == 2),
                      room_walk_expanded=expanded if mode == 2 else 0,
                      room_walk_clipped=clipped if mode == 2 else 0)
    counts.update(room_path_samples=int(cells > 0), room_path_cells=cells, room_path_clipped=clipped,
                  room_path_bypassed=bypassed, room_path_conflicts=conflicts, room_path_halted_samples=halted)


def summarize_prequery(row, counts, line):
    if not any(k.startswith("room_pre_") for k in row):
        return
    try:
        enabled, candidates, control, excluded, restored, seen = (
            int(row["room_pre_" + k]) for k in ("enabled", "candidates", "control", "excluded", "restored", "seen"))
        local = int(row["room_local_outside"])
        limit = int(row.get("room_pre_limit", 1))
        halted = int(row.get("room_pre_halted", 0))
    except KeyError as exc:
        raise ValueError(f"incomplete pre-query counters at row {line}") from exc
    if excluded != restored:
        raise ValueError(f"unconfirmed indoor mesh restoration at row {line}")
    selected = control + excluded
    if (enabled not in (0, 1) or halted not in (0, 1) or limit not in (1, 3)
            or ("room_pre_limit" in row) != ("room_pre_halted" in row)
            or (limit == 3 and not enabled) or min(control, excluded) != 0
            or not 0 <= seen <= selected <= min(limit, candidates) or not 0 <= candidates <= min(16, local)
            or (enabled and row["room_trial_enabled"] != "1")
            or (candidates and (not enabled or row["interior"] != "1" or row["room_truncated"] != "0"))
            or (selected and (row["room_valid"] != "1" or row["room_trial_skipped"] != "0"))):
        raise ValueError(f"inconsistent pre-query counts at row {line}")
    if enabled and row["room_valid"] == "1":
        counts["room_pre_enabled_samples"] += 1
    counts.update(room_pre_candidates=candidates, room_pre_control=control,
                  room_pre_excluded=excluded, room_pre_restored=restored,
                  room_pre_control_seen=seen if control else 0, room_pre_excluded_seen=seen if excluded else 0,
                  room_pre_multi_control=int(control > 1), room_pre_multi_live=int(excluded > 1),
                  room_pre_halted_samples=halted)


def summarize(rows):
    counts = Counter()
    previous_visit = previous_step = previous_mask = 0
    previous_multi = False
    previous_burst = previous_frame = 0
    previous_length = 3
    previous_continuous = streak = 0
    intervals = []
    for line, row in enumerate(rows, 2):
        if None in row or None in row.values():
            raise ValueError(f"row {line} has inconsistent column count")
        # Restoration matters even when another diagnostic invalidated the sample.
        summarize_capture(row, counts, line)
        summarize_paths(row, counts, line)
        summarize_prequery(row, counts, line)
        visit = int(row.get("room_pre_visit", 0))
        step = int(row.get("room_pre_step", 0))
        length = int(row.get("room_pre_length", 3))
        if (("room_pre_visit" in row) != ("room_pre_step" in row)
                or visit < 0 or length not in (3, 9) or not 0 <= step <= length or (not visit and step)):
            raise ValueError(f"invalid room visit at row {line}")
        mask = int(row.get("room_pre_mask", 0))
        unmatched = int(row.get("room_pre_unmatched", 0))
        if (("room_pre_mask" in row) != ("room_pre_unmatched" in row)
                or not 0 <= mask <= 7 or unmatched < 0 or (not visit and (mask or unmatched))):
            raise ValueError(f"invalid room mask at row {line}")
        burst = int(row.get("room_pre_burst", 0))
        frame = int(row.get("room_pre_frame", 0))
        if (("room_pre_frame" in row) != ("room_pre_burst" in row)
                or burst not in (0, 1) or not 0 <= frame <= 0xffffffff
                or (burst and (not visit or row["interior"] != "1" or "room_pre_mask" not in row))
                or (length == 9 and not burst)
                or (step > 1 and (burst != previous_burst or length != previous_length
                                 or (burst and frame != (previous_frame + 1) % (1 << 32))))):
            raise ValueError(f"invalid room frame sequence at row {line}")
        continuous = int(row.get("room_pre_continuous", 0))
        interval = int(row.get("room_pre_interval_us", 0))
        adjacent = (continuous and previous_continuous and previous_visit == visit
                    and frame == (previous_frame + 1) % (1 << 32))
        if (("room_pre_continuous" in row) != ("room_pre_interval_us" in row)
                or continuous not in (0, 1) or interval < 0 or (interval and not continuous)
                or (continuous and length != 9)
                or (step > 1 and continuous != previous_continuous)):
            raise ValueError(f"invalid continuous room sample at row {line}")
        if continuous:
            streak = streak + 1 if adjacent else 1
            counts["room_pre_continuous_frames"] += 1
            counts["room_pre_longest_streak"] = max(streak, counts["room_pre_longest_streak"])
            if adjacent and interval:
                intervals.append(interval)
        previous_continuous = continuous
        previous_burst, previous_frame, previous_length = burst, frame, length
        if burst:
            counts["room_pre_burst_controls"] += int(step == 1)
            counts["room_pre_burst_pairs"] += int(step == 3)
        if visit:
            control = int(row.get("room_pre_control", 0))
            live = int(row.get("room_pre_excluded", 0))
            if (row.get("room_pre_limit") != "3" or (step == 1) != bool(control)
                    or (step > 1) != bool(live)
                    or (live and (previous_visit != visit or previous_step != step - 1))):
                raise ValueError(f"invalid room sequence at row {line}")
            if "room_pre_mask" in row:
                if (mask.bit_count() != control + live or (live and mask & ~previous_mask)
                        or (control and (mask != (1 << control) - 1 or unmatched))
                        or control + live + unmatched > int(row["room_pre_candidates"])):
                    raise ValueError(f"unmatched room selection at row {line}")
                counts["room_pre_unmatched"] += unmatched
                counts["room_pre_matched_twice"] += live if step == 3 else 0
            counts["room_pre_indoor_visits"] += int(visit != previous_visit and row["interior"] == "1")
            counts["room_pre_live_pairs"] += int(step == 3)
            counts["room_pre_multi_pairs"] += int(step == 3 and previous_multi and live > 1)
            if length == 9:
                counts["room_pre_extended_controls"] += int(step == 1)
                counts["room_pre_extended_complete"] += int(step == length)
                counts["room_pre_extended_multi"] += int(step == length and live > 1)
                counts["room_pre_matched_eight"] += live if step == length else 0
            previous_multi = live > 1
        previous_visit, previous_step, previous_mask = visit, step, mask
        if row["valid"] != "1" or row["world_valid"] != "1":
            counts["excluded_samples"] += 1
            continue
        summarize_rooms(row, counts, line)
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
    if intervals:
        intervals.sort()
        counts["room_pre_intervals"] = len(intervals)
        counts["room_pre_p50_us"] = intervals[(len(intervals) - 1) // 2]
        counts["room_pre_p95_us"] = intervals[(95 * len(intervals) - 1) // 100]
        counts["room_pre_max_us"] = intervals[-1]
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
