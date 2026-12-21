import unittest

from visibility.check_world import EXTRA, summarize


class WorldCaptureTest(unittest.TestCase):
    def setUp(self):
        self.row = dict(valid="1", world_valid="1", interior="0", world_total="12",
                        world_scanned="11", world_owners="10", world_inside="9",
                        world_matched="2", world_uncertain="1", world_rejected_seen="0",
                        world_uncertain_seen="1")

    def test_original_capture_has_no_depth_evidence(self):
        counts = summarize([self.row])
        self.assertEqual(counts["unclassified_v30"], 7)
        self.assertEqual(counts["truncated"], 1)

    def test_every_category(self):
        row = dict(self.row, **dict.fromkeys(EXTRA, "1"))
        counts = summarize([row, dict(row, valid="0"), dict(row, interior="1")])
        self.assertEqual(counts["unmatched"], 14)
        self.assertEqual(counts["extra_terrain"], 2)
        self.assertEqual(counts["indoor_owners"], 10)
        self.assertEqual(counts["excluded_samples"], 1)

    def test_invalid_depth_counts(self):
        row = dict(self.row, **dict.fromkeys(EXTRA, "1"))
        for value in ("0", "2", "-1"):
            with self.assertRaises(ValueError):
                summarize([dict(row, extra_combined=value)])
        with self.assertRaises(ValueError):
            summarize([dict(self.row, extra_clear="7")])

    def test_invalid_owner_counts(self):
        for key in ("world_matched", "world_rejected_seen", "world_uncertain_seen", "world_scanned"):
            with self.assertRaises(ValueError):
                summarize([dict(self.row, **{key: "13"})])

    def room_row(self):
        row = dict(self.row, interior="1", room_valid="1", room_truncated="0",
                   room_uncertain="1", room_cell_mismatch="0")
        for kind in ("shell", "local", "neighbor"):
            row.update({f"room_{kind}_{field}": value for field, value in
                        zip(("owners", "candidates", "matched", "rejected_seen"), ("4", "3", "2", "1"))})
        return row

    def test_room_groups(self):
        row = self.room_row()
        counts = summarize([row, dict(row, room_truncated="1"), self.row])
        self.assertEqual(counts["room_samples"], 2)
        self.assertEqual(counts["room_truncated"], 1)
        self.assertEqual(counts["room_local_matched"], 4)
        self.assertEqual(counts["room_neighbor_rejected_seen"], 2)

    def test_shell_only_does_not_count_as_prop_coverage(self):
        shell = self.room_row()
        shell["room_uncertain"] = "0"
        for key in shell:
            if key.startswith(("room_local_", "room_neighbor_")):
                shell[key] = "0"
        counts = summarize([shell, dict(shell, room_local_owners="2", room_local_candidates="1")])
        self.assertEqual(counts["room_shell_samples_with_matches"], 2)
        self.assertEqual(counts["room_local_samples_with_owners"], 1)
        self.assertEqual(counts["room_local_samples_with_matches"], 0)
        self.assertEqual(counts["room_neighbor_samples_with_owners"], 0)

    def decision_row(self):
        return dict(self.room_row(), room_prop_keep="4", room_prop_keep_seen="3",
                    room_prop_fallback="1", room_prop_fallback_seen="1",
                    room_prop_portal_only="1", room_prop_portal_only_seen="1",
                    room_prop_outside="2", room_prop_outside_seen="1")

    def test_prop_decisions_exclude_shells(self):
        counts = summarize([self.decision_row(), self.room_row()])
        self.assertEqual(counts["room_prop_outside_seen"], 1)
        self.assertEqual(counts["room_prop_keep"], 4)
        self.assertEqual(counts["room_samples"], 2)

    def test_incomplete_prop_decisions(self):
        row = self.decision_row()
        for field in ("room_prop_keep", "room_prop_outside_seen", "room_prop_fallback"):
            with self.assertRaises(ValueError):
                summarize([dict(row, **{field: "0"})])
        del row["room_prop_keep_seen"]
        with self.assertRaises(ValueError):
            summarize([row])

    def test_truncated_props_all_fall_back(self):
        row = dict(self.decision_row(), room_truncated="1")
        with self.assertRaises(ValueError):
            summarize([row])
        for key in row:
            if key.startswith("room_prop_"):
                row[key] = "0"
        row.update(room_prop_fallback="8", room_prop_fallback_seen="6")
        self.assertEqual(summarize([row])["room_prop_fallback_seen"], 6)

    def trial_row(self):
        return dict(self.decision_row(), room_trial_enabled="1", room_trial_checked="3",
                    room_trial_eligible="2", room_trial_outside="1", room_trial_confirmed="1",
                    room_trial_skipped="1")

    def test_trial_keeps_diagnostics_separate(self):
        row = self.trial_row()
        counts = summarize([row, dict(row, room_trial_enabled="0", room_trial_skipped="0"), self.decision_row()])
        self.assertEqual(counts["room_trial_enabled_samples"], 1)
        self.assertEqual(counts["room_trial_confirmed"], 2)
        self.assertEqual(counts["room_trial_skipped"], 1)

    def test_trial_rejects_invalid_skips(self):
        row = self.trial_row()
        for key, value in (("interior", "0"), ("room_trial_enabled", "0"), ("room_trial_checked", "4"),
                           ("room_trial_confirmed", "0"), ("room_trial_skipped", "2"),
                           ("room_trial_eligible", "0"), ("room_trial_outside", "2")):
            with self.subTest(key=key), self.assertRaises(ValueError):
                summarize([dict(row, **{key: value})])
        del row["room_trial_confirmed"]
        with self.assertRaises(ValueError):
            summarize([row])

    def checks_row(self):
        from visibility.check_world import ROOM_BLOCKS
        row = self.trial_row()
        row.update({"room_block_" + k: "0" for k in ROOM_BLOCKS})
        return dict(row, room_local_outside="1", room_local_outside_reported="1",
                    room_local_outside_checked="1", room_block_secondary="1")

    def test_room_checks_balance(self):
        row = self.checks_row()
        counts = summarize([row, self.trial_row()])
        self.assertEqual(counts["room_block_secondary"], 1)
        self.assertEqual(counts["room_local_outside_reported"], 1)
        self.assertEqual(counts["room_trial_checked"], 6)

    def test_room_checks_reject_missing_or_double_counts(self):
        row = self.checks_row()
        for key in ("room_local_outside", "room_local_outside_checked", "room_local_outside_reported",
                    "room_block_secondary", "room_block_context"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                summarize([dict(row, **{key: "2"})])
        del row["room_block_parent"]
        with self.assertRaises(ValueError):
            summarize([row])

    def detail_row(self):
        return dict(self.checks_row(), room_detail_other="0", room_detail_changing="0",
                    room_detail_unlinked="0", room_detail_writer="0", room_detail_unsafe="0",
                    room_detail_current="1", room_detail_eligible="1", room_detail_outside="1",
                    room_trial_outside="0", room_trial_confirmed="0", room_trial_skipped="0")

    def test_detail_observation_never_counts_as_a_skip(self):
        counts = summarize([self.checks_row(), self.detail_row()])
        self.assertEqual(counts["room_detail_outside"], 1)
        self.assertEqual(counts["room_trial_skipped"], 1)
        self.assertEqual(counts["room_block_secondary"], 2)

    def test_detail_counts_must_balance(self):
        row = self.detail_row()
        for field in ("room_detail_current", "room_detail_other", "room_detail_eligible", "room_detail_outside"):
            with self.subTest(field=field), self.assertRaises(ValueError):
                summarize([dict(row, **{field: "2"})])
        with self.assertRaises(ValueError):
            summarize([dict(row, room_trial_outside="1")])
        del row["room_detail_changing"]
        with self.assertRaises(ValueError):
            summarize([row])

    def prequery_row(self):
        return dict(self.detail_row(), room_pre_enabled="1", room_pre_candidates="1",
                    room_pre_control="1", room_pre_excluded="0", room_pre_restored="0", room_pre_seen="1")

    def test_prequery_distinguishes_control_and_live_reports(self):
        row = self.prequery_row()
        live = dict(row, room_pre_control="0", room_pre_excluded="1", room_pre_restored="1")
        counts = summarize([self.detail_row(), row, live])
        self.assertEqual(counts["room_pre_control_seen"], 1)
        self.assertEqual(counts["room_pre_excluded_seen"], 1)
        self.assertEqual(counts["room_pre_restored"], 1)

    def test_portal_capture_guards(self):
        row = dict(self.room_row(), open="7", room_guard_near="2", room_guard_edge="1",
                   room_guard_back="1", room_guard_side="2", room_guard_other="1",
                   cell_not_captured="4", capture_dropped="1")
        counts = summarize([row, dict(row, valid="0")])
        self.assertEqual(counts["capture_dropped"], 2)
        self.assertEqual(counts["room_guard_side"], 4)
        for change in (dict(open="2"), dict(interior="0"), dict(room_guard_side="0"),
                       dict(capture_dropped="-1"), dict(room_pre_step="3")):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "portal capture"):
                summarize([dict(row, **change)])
        del row["room_guard_other"]
        with self.assertRaisesRegex(ValueError, "portal capture"):
            summarize([row])

    def test_portal_reuse_requires_replay_or_halt(self):
        row = dict(self.room_row(), cells="4", room_path_cells="4", room_path_clipped="2",
                   room_path_bypassed="7", room_path_conflicts="0", room_path_halted="0",
                   room_walk_mode="2", room_walk_expanded="2", room_walk_reused="1", room_walk_verified="1")
        halted = dict(row, valid="0", room_walk_verified="0", room_path_conflicts="1", room_path_halted="1")
        counts = summarize([row, halted])
        self.assertEqual(counts["room_walk_reused"], 2)
        self.assertEqual(counts["room_walk_verified"], 1)
        for change in (dict(room_walk_mode="1"), dict(room_walk_verified="0"),
                       dict(room_walk_reused="0"), dict(room_walk_verified="2")):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "portal reuse"):
                summarize([dict(row, **change)])
        del row["room_walk_verified"]
        with self.assertRaisesRegex(ValueError, "portal reuse"):
            summarize([row])

    def test_portal_walk_counts(self):
        row = dict(self.room_row(), cells="4", room_path_cells="4", room_path_clipped="2",
                   room_path_bypassed="7", room_path_conflicts="0", room_path_halted="0",
                   room_walk_mode="2", room_walk_expanded="2")
        counts = summarize([row, dict(row, room_walk_mode="1"), dict(row, room_walk_expanded="1")])
        self.assertEqual(counts["room_walk_controls"], 1)
        self.assertEqual(counts["room_walk_live"], 2)
        self.assertEqual(counts["room_walk_expanded"], 3)
        self.assertEqual(counts["room_walk_clipped"], 4)
        halted = dict(row, room_path_halted="1", room_path_conflicts="1", room_path_cells="0",
                      room_path_clipped="0", room_path_bypassed="0", valid="0")
        self.assertEqual(summarize([row, halted])["room_path_conflicts"], 1)
        for changes in (dict(room_walk_mode="0"), dict(room_walk_mode="3"),
                        dict(room_walk_expanded="0"), dict(room_walk_expanded="3"), dict(interior="0")):
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, "portal walk"):
                summarize([dict(row, **changes)])

    def test_precomputed_room_paths(self):
        row = dict(self.room_row(), cells="4", room_path_cells="4", room_path_clipped="2",
                   room_path_bypassed="7", room_path_conflicts="0", room_path_halted="0")
        stopped = dict(row, valid="0", room_path_conflicts="1", room_path_halted="1")
        counts = summarize([row, stopped])
        self.assertEqual(counts["room_path_samples"], 2)
        self.assertEqual(counts["room_path_bypassed"], 14)
        self.assertEqual(counts["room_path_conflicts"], 1)
        self.assertEqual(counts["room_path_halted_samples"], 1)
        for change in (dict(room_path_clipped="4"), dict(room_path_cells="3"),
                       dict(room_path_clipped="0"), dict(room_path_conflicts="1"), dict(interior="0")):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "room traversal"):
                summarize([dict(row, **change)])

    def test_continuous_room_frames(self):
        control = dict(self.prequery_row(), room_pre_limit="3", room_pre_halted="0",
                       room_pre_visit="1", room_pre_step="1", room_pre_seen="0",
                       room_pre_mask="1", room_pre_unmatched="0", room_pre_burst="1",
                       room_pre_frame="1", room_pre_length="9", room_pre_continuous="1",
                       room_pre_interval_us="0")
        rows = []
        for i in range(18):
            row = dict(control, room_pre_step=str(i % 9 + 1), room_pre_frame=str(i + 1),
                       room_pre_interval_us="16000" if i else "0")
            if i % 9:
                row.update(room_pre_control="0", room_pre_excluded="1", room_pre_restored="1")
            rows.append(row)
        rows[9]["room_pre_interval_us"] = "27000"
        counts = summarize(rows + [dict(control, room_pre_visit="2", room_pre_frame="19")])
        self.assertEqual(counts["room_pre_continuous_frames"], 19)
        self.assertEqual(counts["room_pre_longest_streak"], 18)
        self.assertEqual(counts["room_pre_extended_complete"], 2)
        self.assertEqual(counts["room_pre_intervals"], 17)
        self.assertEqual(counts["room_pre_p50_us"], 16000)
        self.assertEqual(counts["room_pre_p95_us"], 27000)
        for change in (dict(room_pre_continuous="0", room_pre_interval_us="0"),
                       dict(room_pre_interval_us="-1"), dict(room_pre_continuous="2")):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "continuous"):
                summarize([control, dict(rows[1], **change)])

    def test_extended_room_frames(self):
        control = dict(self.prequery_row(), room_pre_limit="3", room_pre_halted="0",
                       room_pre_visit="1", room_pre_step="1", room_pre_seen="0",
                       room_pre_mask="1", room_pre_unmatched="0", room_pre_burst="1",
                       room_pre_frame="101", room_pre_length="9")
        rows = [control] + [dict(control, room_pre_control="0", room_pre_excluded="1",
                                 room_pre_restored="1", room_pre_step=str(i), room_pre_frame=str(100+i))
                            for i in range(2, 10)]
        self.assertEqual(summarize(rows[:-1])["room_pre_extended_complete"], 0)
        self.assertEqual(summarize(rows)["room_pre_matched_eight"], 1)
        for i, change in ((1, dict(room_pre_length="3")), (7, dict(room_pre_frame="109")),
                          (8, dict(room_pre_step="10")), (0, dict(room_pre_burst="0")),
                          (6, dict(room_pre_mask="2")), (5, dict(room_pre_visit="2"))):
            with self.subTest(i=i), self.assertRaises(ValueError):
                summarize(rows[:i] + [dict(rows[i], **change)] + rows[i+1:])

    def test_prequery_consecutive_frames(self):
        control = dict(self.prequery_row(), room_pre_limit="3", room_pre_halted="0",
                       room_pre_visit="1", room_pre_step="1", room_pre_seen="0",
                       room_pre_mask="1", room_pre_unmatched="0", room_pre_burst="1",
                       room_pre_frame="4294967295")
        live = dict(control, room_pre_control="0", room_pre_excluded="1",
                    room_pre_restored="1", room_pre_step="2", room_pre_frame="0")
        second = dict(live, room_pre_step="3", room_pre_frame="1")
        counts = summarize([control, live, second])
        self.assertEqual(counts["room_pre_burst_controls"], 1)
        self.assertEqual(counts["room_pre_burst_pairs"], 1)
        for change in (dict(room_pre_frame="0"), dict(room_pre_frame="2"),
                       dict(room_pre_burst="0"), dict(room_pre_frame="-1")):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "frame sequence"):
                summarize([control, live, dict(second, **change)])

    def test_prequery_matched_owners(self):
        control = dict(self.prequery_row(), room_pre_limit="3", room_pre_halted="0",
                       room_pre_visit="1", room_pre_step="1", room_pre_seen="0",
                       room_pre_mask="1", room_pre_unmatched="0")
        live = dict(control, room_pre_control="0", room_pre_excluded="1",
                    room_pre_restored="1", room_pre_step="2")
        second = dict(live, room_pre_step="3")
        miss = dict(control, room_pre_control="0", room_pre_mask="0",
                    room_pre_step="0", room_pre_unmatched="1")
        counts = summarize([control, live, second, control, miss])
        self.assertEqual(counts["room_pre_matched_twice"], 1)
        self.assertEqual(counts["room_pre_unmatched"], 1)
        for field, value in (("room_pre_mask", "2"), ("room_pre_mask", "3"),
                             ("room_pre_mask", "0"), ("room_pre_unmatched", "1")):
            with self.subTest(field=field, value=value), self.assertRaisesRegex(ValueError, "unmatched"):
                summarize([control, live, dict(second, **{field: value})])

    def test_prequery_visit_sequence(self):
        control = dict(self.prequery_row(), room_pre_limit="3", room_pre_halted="0",
                       room_pre_visit="1", room_pre_step="1", room_pre_seen="0")
        first = dict(control, room_pre_control="0", room_pre_excluded="1",
                     room_pre_restored="1", room_pre_step="2")
        second = dict(first, room_pre_step="3")
        counts = summarize([control, first, second, dict(control, room_pre_visit="2")])
        self.assertEqual(counts["room_pre_indoor_visits"], 2)
        self.assertEqual(counts["room_pre_live_pairs"], 1)
        self.assertEqual(counts["room_pre_multi_pairs"], 0)
        for rows in ([control, second], [first], [control, dict(first, room_pre_visit="2")],
                     [control, first, first], [dict(control, room_pre_step="0")]):
            with self.assertRaisesRegex(ValueError, "room sequence"):
                summarize(rows)

    def test_prequery_batches(self):
        from collections import Counter
        from visibility.check_world import summarize_prequery
        control = dict(self.prequery_row(), room_pre_limit="3", room_pre_halted="1",
                       room_local_outside="3", room_pre_candidates="3", room_pre_control="3", room_pre_seen="2")
        live = dict(control, room_pre_control="0", room_pre_excluded="3", room_pre_restored="3")
        counts = Counter()
        for row in (control, live):
            summarize_prequery(row, counts, 1)
        self.assertEqual(counts["room_pre_control_seen"], 2)
        self.assertEqual(counts["room_pre_excluded_seen"], 2)
        self.assertEqual(counts["room_pre_multi_live"], 1)
        self.assertEqual(counts["room_pre_multi_control"], 1)
        self.assertEqual(counts["room_pre_halted_samples"], 2)
        for changes in (dict(room_pre_limit="1"), dict(room_pre_restored="2", valid="0"),
                        dict(room_pre_control="1", room_pre_excluded="2", room_pre_restored="2"),
                        dict(room_pre_control="-1"), dict(room_pre_seen="4")):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                summarize_prequery(dict(live, **changes), counts, 1)

    def test_prequery_restoration_even_on_invalid_frames(self):
        row = dict(self.prequery_row(), room_pre_control="0", room_pre_excluded="1", valid="0")
        with self.assertRaisesRegex(ValueError, "restoration"):
            summarize([self.detail_row(), row])

    def test_prequery_refuses_invalid_counts(self):
        row = self.prequery_row()
        for key, value in (("room_pre_enabled", "0"), ("room_pre_candidates", "17"),
                           ("room_pre_candidates", "0"), ("room_pre_seen", "2"),
                           ("room_trial_skipped", "1"), ("room_pre_control", "0")):
            with self.subTest(key=key), self.assertRaises(ValueError):
                summarize([dict(row, **{key: value})])
        del row["room_pre_seen"]
        with self.assertRaises(ValueError):
            summarize([row])

    def test_unavailable_room_scan(self):
        counts = summarize([dict(self.room_row(), room_valid="0")])
        self.assertEqual(counts["room_unavailable"], 1)
        self.assertEqual(counts["room_samples"], 0)

    def test_bad_room_counts(self):
        for field in ("room_local_matched", "room_neighbor_rejected_seen",
                      "room_shell_candidates", "room_uncertain", "room_truncated"):
            with self.assertRaises(ValueError):
                summarize([dict(self.room_row(), **{field: "10"})])
