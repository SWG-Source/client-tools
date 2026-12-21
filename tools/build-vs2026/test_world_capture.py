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
