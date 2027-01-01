"""Check toolbar restore, optional cooldown labels and detached inventory icons."""
from pathlib import Path
import unittest


SRC = Path(__file__).resolve().parents[2] / "src"
UI = SRC / "game/client/library/swgClientUserInterface/src/shared/page"


def method(path, signature):
    text = path.read_text(encoding="latin1")
    start = text.index(signature)
    opening = text.index("{", start)
    indent = text[text.rindex("\n", start, opening) + 1:opening]
    closing = "\n" + indent + "}"
    return text[start:text.index(closing, opening) + len(closing)]


class ToolbarInventoryTests(unittest.TestCase):
    def test_timer_label_is_optional_when_preference_off(self):
        toolbar = UI / "SwgCuiToolbar.cpp"
        lookup = method(toolbar, "UIText* SwgCuiToolbar::getToolbarCooldownTimer(")
        self.assertIn("return nullptr;", lookup)
        update = method(toolbar, "void SwgCuiToolbar::update (float")
        # A theme can provide the radial indicator without the numeric label.
        branch = update.split("CuiPreferences::getShowToolbarCooldownTimer()", 1)[1]
        self.assertRegex(branch, r"else\s+if\s*\(cooldownTimer != nullptr\)\s*\{"
                                 r"\s*(?://[^\n]*\s*)?cooldownTimer->SetVisible\(false\);")

    def test_both_bars_restore_within_the_new_parent(self):
        toolbar = UI / "SwgCuiToolbar.cpp"
        load = method(toolbar, "void SwgCuiToolbar::loadSettings ")
        for page in ("m_toolbarPage", "m_petToolbarPage"):
            self.assertIn(f"setBarLocation(*{page}, locationX, locationY);", load)
        helper = method(toolbar, "void setBarLocation (")
        self.assertIn("parent->GetSize () - bar.GetSize ()", helper)
        for axis in ("x", "y"):
            self.assertIn(f"std::max (0, std::min ({axis}, static_cast<int>(room.{axis})))", helper)

    def test_releasing_a_viewer_after_clear(self):
        update = method(UI / "SwgCuiInventoryContainerIcons.cpp",
                        "void SwgCuiInventoryContainerIcons::updateIcons()")
        self.assertLess(update.index("m_volume->Clear()"), update.index("currentViewerObjectMap.erase"))
        orphans = update.split("itOrphanedViewer->second;", 1)[1]
        self.assertIn("!viewer->GetParent() || viewer->GetParent() == m_volume", orphans)
        self.assertRegex(orphans, r"if \(viewer->GetParent\(\)\)\s+m_volume->RemoveChild\(viewer\);"
                                 r"\s+m_containerMediator->removeViewer\(")
