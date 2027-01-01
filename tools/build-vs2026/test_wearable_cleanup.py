"""Expired wearable watchers must be removed by the pass that invalidates the mesh."""
from pathlib import Path
import unittest


SOURCE = (Path(__file__).resolve().parents[2] / "src/engine/client/library/clientSkeletalAnimation"
          / "src/shared/appearance/SkeletalAppearance2.cpp")


def method(text, name):
    start = text.index(f"SkeletalAppearance2::{name}(")
    return text[start:text.index("\n}", start)]


class WearableCleanupTest(unittest.TestCase):
    def test_only_cleanup_consumes_expired_wearables(self):
        source = SOURCE.read_text(encoding="latin1")
        for operation in ("areAllMeshGeneratorsReadyForDetailLevel", "buildCompositeMesh", "addSkeletonSegments"):
            with self.subTest(operation=operation):
                read = method(source, operation)
                self.assertIn("m_wornAppearanceObjects->begin()", read)
                self.assertNotIn("m_wornAppearanceObjects->erase", read)
        cleanup = method(source, "removeDeletedWearables")
        self.assertLess(cleanup.index("m_wornAppearanceObjects->erase"), cleanup.index("markAsDirty()"))
        self.assertLess(cleanup.index("markAsDirty()"), cleanup.index("s_destroyedAttachmentWearableCallback"))
