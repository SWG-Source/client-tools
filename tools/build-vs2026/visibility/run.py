"""Optional Win32 visibility experiment. No client build, asset export or deployment."""
import argparse
import csv
import tempfile
from collections import defaultdict
import os
from pathlib import Path
import struct
import subprocess
import zlib

HERE = Path(__file__).resolve().parent
WORK = HERE.parents[2] / "src/compile/win32/visibility-check"
MOC = WORK / "moc"
REV = "1fd7974456cffa481a1a534328a1d02523d19ce8"


def build():
    if os.getenv("VSCMD_ARG_TGT_ARCH") != "x86":
        raise SystemExit("Use a VS2026 x86 developer prompt")
    WORK.mkdir(parents=True, exist_ok=True)
    if not MOC.exists():
        subprocess.run(["git", "clone", "--no-checkout",
                        "https://github.com/GameTechDev/MaskedOcclusionCulling.git", MOC], check=True)
        subprocess.run(["git", "checkout", "--detach", REV], cwd=MOC, check=True)
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=MOC, text=True).strip()
    if head != REV or subprocess.check_output(["git", "status", "--porcelain"], cwd=MOC):
        raise SystemExit(f"Expected an unmodified MOC checkout of {REV} in {MOC}")
    flags = ["cl", "/nologo", "/MT", "/O2", "/EHsc"]
    # Keep CPU dispatch in the baseline translation unit. AVX-512 is off by default.
    sources = [MOC / f"MaskedOcclusionCulling{suffix}.cpp" for suffix in ("", "AVX2", "AVX512")]
    subprocess.run([*flags, "/c", sources[0]], cwd=WORK, check=True)
    subprocess.run([*flags, "/c", "/arch:AVX2", *sources[1:]], cwd=WORK, check=True)
    subprocess.run([*flags, "/W4", "/I", MOC, HERE / "VisibilityTest.cpp",
                    *(path.with_suffix(".obj").name for path in sources)], cwd=WORK, check=True)
    subprocess.run([*flags, "/W4", "/I", MOC, "/c", HERE / "VisibilityProbe.cpp"], cwd=WORK, check=True)
    library = WORK / "VisibilityProbe.lib"
    subprocess.run(["lib", "/nologo", "/out:VisibilityProbe.lib", "VisibilityProbe.obj",
                    *(path.with_suffix(".obj").name for path in sources)], cwd=WORK, check=True)
    check_probe(flags, library)


def check_probe(flags, library):
    with tempfile.TemporaryDirectory(dir=WORK, ignore_cleanup_errors=True) as folder:
        directory = Path(folder)
        exe = directory / "ProbeTest.exe"
        log = directory / "visibility-compare-v69.csv"
        subprocess.run([*flags, "/W4", HERE / "ProbeTest.cpp", library], cwd=directory, check=True)
        subprocess.run([exe], cwd=WORK, check=True)
        if log.exists():
            raise RuntimeError("Unexpected log without marker")
        (directory / "visibility-compare.enabled").touch()
        for _ in range(2):
            subprocess.run([exe, "--enabled"], cwd=WORK, check=True)
        (directory / "visibility-wearables.enabled").touch()
        subprocess.run([exe, "--enabled", "--wearables"], cwd=WORK, check=True)
        (directory / "visibility-static.enabled").touch()
        subprocess.run([exe, "--enabled", "--wearables", "--static"], cwd=WORK, check=True)
        (directory / "visibility-parent-first.enabled").touch()
        subprocess.run([exe, "--enabled", "--wearables", "--static", "--parent-first"], cwd=WORK, check=True)
        (directory / "visibility-combined.enabled").touch()
        subprocess.run([exe, "--enabled", "--wearables", "--static", "--parent-first", "--combined"],
                       cwd=WORK, check=True)
        with log.open(newline="") as stream:
            rows = list(csv.DictReader(stream))
        expected = dict(valid=1, interior=0, cells=2, open=1, closed=1, cell_reports=3,
                        cell_misses=1, cell_not_captured=1, pad2_valid=1, pad2_cells_kept=0, pad2_objects_kept=1,
                        pad8_valid=1, pad8_cells=0, pad8_objects=0, visible_reports=18, unbounded=2, unbounded_outside=1,
                        write_models=1, terrain_attempts=1, terrain_meshes=1, unmapped=1, uncertain=1,
                        portal_or_frustum_misses=4, other_cell_misses=1, neighbor_classes="Unknown=0:0:0:0:1:0", behind_near=1, edge_kept=1,
                        beyond_edge=1, guarded_misses=3, screen_classes="Unknown=3:1", meshes=1, triangles=2, depth_tests=8, depth_misses=5,
                        margin_kept=1, skeletal_kept=2, conservative_misses=2,
                        pose_mismatch=2, pose_position=2, pose_rotation=0, pose_scale=0, pose_invalid=0,
                        pose_other_cell=0, pose_local_match=1, pose_local_mismatch=1,
                        pose_tested=2, pose_hidden=1, pose_retested=2, pose_cleared=1, pose_newly_hidden=1,
                        write_missing=0, write_registration=0, write_cell=0, write_transform=1,
                        write_other_owner=0, write_attached=1, write_secondary=0, write_during_sample=1,
                        write_matches_stored=1, write_matches_expected=0,
                        worn=1, worn_no_updates=1, worn_mismatch=1, worn_mismatch_no_updates=1,
                        other_mismatch_no_updates=0, worn_tested=1, worn_hidden=1,
                        aux_enabled=0, aux_created=0, aux_unworn=0, aux_in_world=0,
                        world_valid=1, world_total=6, world_scanned=6, world_owners=6,
                        world_inside=4, world_uncertain=1, world_matched=1, world_rejected_seen=0,
                        world_uncertain_seen=0, extra_guarded=1, extra_no_depth=0, extra_clear=1,
                        extra_terrain=1, extra_geometry=0, extra_either=0, extra_combined=0,
                        room_valid=1, room_truncated=0, room_uncertain=1, room_cell_mismatch=0,
                        room_shell_owners=1, room_shell_candidates=1, room_shell_matched=0, room_shell_rejected_seen=0,
                        room_local_owners=3, room_local_candidates=2, room_local_matched=1, room_local_rejected_seen=0,
                        room_local_outside=1, room_local_outside_reported=0, room_local_outside_checked=0,
                        room_detail_other=0, room_detail_changing=0, room_detail_unlinked=0,
                        room_detail_writer=0, room_detail_unsafe=0, room_detail_current=0,
                        room_detail_eligible=0, room_detail_outside=0,
                        room_block_secondary=0, room_block_children=0, room_block_scan=0,
                        room_block_bounds=0, room_block_context=0, room_block_parent=0,
                        room_block_unbounded=0, room_block_write=0, room_block_skeletal=0,
                        room_block_behind=0, room_block_pose=0,
                        room_pre_enabled=0, room_pre_candidates=0, room_pre_control=0,
                        room_pre_excluded=0, room_pre_restored=0, room_pre_seen=0, room_pre_limit=1, room_pre_halted=0,
                        room_pre_visit=0, room_pre_step=0, room_pre_mask=0, room_pre_unmatched=0,
                        room_pre_burst=0, room_pre_frame=0, room_pre_length=3,
                        room_pre_continuous=0, room_pre_interval_us=0,
                        room_path_cells=0, room_path_clipped=0, room_path_bypassed=0,
                        room_path_conflicts=0, room_path_halted=0, room_walk_mode=0, room_walk_expanded=0,
                        room_walk_reused=0, room_walk_verified=0,
                        room_guard_near=0, room_guard_edge=0, room_guard_back=0, room_guard_side=0,
                        room_guard_other=1, capture_dropped=0,
                        room_trial_enabled=0, room_trial_checked=0, room_trial_eligible=0,
                        room_trial_outside=0, room_trial_confirmed=0, room_trial_skipped=0,
                        room_prop_keep=2, room_prop_keep_seen=2, room_prop_fallback=1, room_prop_fallback_seen=0,
                        room_prop_portal_only=1, room_prop_portal_only_seen=1, room_prop_outside=1, room_prop_outside_seen=0,
                        room_neighbor_owners=2, room_neighbor_candidates=1,
                        room_neighbor_matched=1, room_neighbor_rejected_seen=1,
                        lod_parent_first=0, lod_zero_linked=0, lod_zero_missing=0,
                        static_enabled=0, static_candidates=3, static_tested=1, static_rechecks=1, static_skipped=0, grid_tests=1, grid_kept=0,
                        cooldown_kept=0, sample_interval_ms=1000,
                        cached_stable=0, uncached_seen=0, uncached_stable=0, mesh_direct=5, mesh_detail=0, mesh_context=1, mesh_guard=1,
                        mesh_terrain=0, mesh_bounds=2, mesh_budget=0,
                        parent_missing=1, current_parent_missing=1, missing_level_zero=1,
                        missing_stable=1, missing_owned=1, missing_same_cell=1, missing_safe_root=1,
                        missing_context=1, missing_terrain=1, missing_tested=1, missing_hidden=1,
                        mesh_detail_parent=2, mesh_detail_write=1, parent_nested=1, current_parent_nested=1,
                        parent_writer=1, current_parent_writer=0,
                        bounds_uncertain=0, bounds_margin=1, bounds_under32=1, bounds_32_to_64=0,
                        hidden_under32=0, hidden_32_to_64=0, static_raw_hidden=0,
                        static_late_terrain=0, static_late_mixed=0,
                        edge_near_plane=0, edge_offscreen=0, edge_close=0, edge_partial=1,
                        edge_padding=0, edge_hidden=0, edge_grids=0, edge_covered=0,
                        terrain_timing="TestChunk=1:0:0:0|Unknown=1:1:0:0", diagnostic_grid="Unknown=1:0:0:0",
                        by_class=("Actor=1:1:0:0:0:0:1:0:1:1:0:0:0:0:1:0:0|"
                                  "Border=1:0:0:0:0:0:0:0:1:0:0:0:0:0:0:0:0|"
                                  "Edge=1:1:0:0:0:1:0:0:1:0:0:0:0:0:0:0:0|"
                                  "Moving=2:1:0:0:0:0:1:0:2:2:0:0:0:2:0:0:0|"
                                  "TestChunk=1:1:1:1:0:0:0:1:1:0:0:1:0:0:0:0:0|"
                                  "Unknown=2:1:0:0:0:0:0:1:1:0:0:1:1:0:0:4:1"))
        aux = dict(expected, aux_enabled=1, aux_created=1)
        variants = [expected, expected, aux, dict(aux, static_enabled=1, static_skipped=1, sample_interval_ms=500),
                    dict(aux, lod_parent_first=1, lod_zero_linked=1, lod_zero_missing=1),
                    dict(aux, lod_parent_first=1, lod_zero_linked=1, lod_zero_missing=1,
                         static_enabled=1, static_skipped=1, sample_interval_ms=500)]
        if len(rows) != len(variants) or any(row[k] != str(value) for row, variant in zip(rows, variants)
                                             for k, value in variant.items()):
            raise RuntimeError(f"Unexpected probe results {rows}")
        (directory / "visibility-room.enabled").touch()
        subprocess.run([exe, "--enabled", "--wearables", "--static", "--parent-first", "--combined", "--room"],
                       cwd=WORK, check=True)
        with log.open(newline="", encoding="utf-8-sig") as stream:
            trial = list(csv.DictReader(stream))
        evidence = dict(room_trial_enabled=1, room_trial_checked=4, room_trial_eligible=3,
                        room_trial_outside=3, room_trial_confirmed=2, room_trial_skipped=1,
                        room_local_outside=4, room_local_outside_reported=4, room_local_outside_checked=4,
                        room_block_secondary=1, room_detail_current=1, room_detail_eligible=1, room_detail_outside=1)
        if len(trial) != len(variants) + 1 or any(trial[-1][k] != str(n) for k, n in evidence.items()):
            raise RuntimeError("Unexpected indoor trial counts")
        print("Passed probe opt-in, append, portal, room and depth checks")


def records(game):
    for index in sorted(game.glob("sku*_client.toc")):
        with index.open("rb") as toc:
            tag, ver, tc, nc, _, _, count, ts, ns, _, _, fs = struct.unpack("<4s4s4B6I", toc.read(36))
            if (tag, ver) != (b" COT", b"1000"):
                raise ValueError(f"Unsupported TOC {index.name}")
            trees = toc.read(fs).split(b"\0")
            table, names = toc.read(ts), toc.read(ns)
            if tc:
                table = zlib.decompress(table)
            if nc:
                names = zlib.decompress(names)
        if len(table) != 24 * count:
            raise ValueError("Invalid TOC row count")
        for name, row in zip(names.split(b"\0"), struct.iter_unpack("<BBH5I", table)):
            compression, _, tree, _, _, offset, size, packed = row
            if not name.endswith(b".pob") or not size:
                continue
            path = (game / trees[tree].decode("ascii")).resolve()
            if path.parent != game or max(size, packed) > 32 * 1024 * 1024:
                raise ValueError(name)
            with path.open("rb") as stream:
                stream.seek(offset)
                raw = stream.read(packed if compression else size)
            if compression:
                decoder = zlib.decompressobj()
                raw = decoder.decompress(raw, size + 1)
                if not decoder.eof:
                    raise ValueError(name)
            if len(raw) != size:
                raise ValueError(name)
            yield name, raw


def chunks(raw):
    pos = 0
    while pos < len(raw):
        tag, size = struct.unpack_from(">4sI", raw, pos)
        end = pos + 8 + size
        if end > len(raw) or (tag == b"FORM" and size < 4):
            raise ValueError("Invalid IFF chunk size")
        if tag == b"FORM":
            yield raw[pos+8:pos+12], raw[pos+12:end]
        else:
            yield tag, raw[pos+8:end]
        pos = end


def graph(name, raw):
    _, root = next(chunks(dict(chunks(raw))[b"PRTO"]))
    cells = list(chunks(dict(chunks(root))[b"CELS"]))
    sides = defaultdict(list)
    for i, (tag, cell) in enumerate(cells):
        if tag != b"CELL":
            raise ValueError((name, tag))
        for kind, portal in chunks(next(chunks(cell))[1]):
            if kind != b"PRTL":
                continue
            version, side = next(chunks(portal))
            if version not in (b"0002", b"0003", b"0004", b"0005"):
                raise ValueError((name, version))
            # Pair the sides by shared geometry. Passability is independent
            # of visibility. Only v5 has an explicit disabled flag.
            v5 = version == b"0005"
            index = struct.unpack_from("<i", side, 2 if v5 else 1)[0]
            sides[index].append((i, v5 and bool(side[0])))
    edges = []
    for pair in sides.values():
        if len(pair) != 2:
            raise ValueError((name, pair))
        for (a, disabled), (b, _) in (pair, pair[::-1]):
            if not disabled:
                edges.append((a, b))
    return len(cells), edges


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--game", type=Path, help="also check room graphs from an existing client copy")
    args = parser.parse_args()
    build()
    command = [WORK / "VisibilityTest.exe"]
    rows = []
    if args.game:
        command.append("--graphs")
        for name, raw in records(args.game.resolve()):
            count, edges = graph(name, raw)
            rows.append(" ".join(map(str, [count, len(edges), *(i for edge in edges for i in edge)])))
        if not rows:
            parser.error("No baseline portal records found")
    subprocess.run(command, cwd=WORK, input=("\n".join(rows) + "\n").encode("ascii"), check=True)


if __name__ == "__main__":
    main()
