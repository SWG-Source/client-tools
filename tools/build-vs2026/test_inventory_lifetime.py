"""Verify item replacement releases both inventory and icon references."""

from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
CONTAINER = Path("game/client/library/swgClientUserInterface/src/shared/page/SwgCuiInventoryContainer.cpp")
ICON = Path("engine/client/library/clientUserInterface/src/shared/core/CuiIconManager.cpp")


def definition(path, signature):
    """Take the method from the checkout, preserving nested blocks."""
    source = path.read_text(encoding="latin1")
    begin = source.index(signature)
    return source[begin:source.index("\n}\n", begin) + 2]


def compile_and_run(root):
    compiler = shutil.which("cl.exe") or shutil.which("c++")
    if not compiler:
        raise unittest.SkipTest("C++17 compiler required for the inventory test")
    methods = [
        definition(root / ICON, "void CuiIconManager::registerObjectIcon "),
        definition(root / ICON, "void CuiIconManager::unregisterObjectIcon "),
        definition(root / CONTAINER, "CuiWidget3dObjectListViewer *     SwgCuiInventoryContainer::getViewerForObject "),
        definition(root / CONTAINER, "void SwgCuiInventoryContainer::removeViewer("),
    ]
    harness = Path(__file__).with_name("inventory_lifetime.cpp.in").read_text(encoding="ascii")
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / "check.cpp"
        source.write_text(harness.replace("@METHODS@", "\n".join(methods)), encoding="utf-8")
        program = Path(tmp) / "check.exe"
        if Path(compiler).name.lower() == "cl.exe":
            flags = ["/nologo", "/std:c++17", "/EHsc", "/O2", source]
        else:
            flags = ["-std=c++17", "-O2", source, "-o", program]
        subprocess.run([compiler, *flags], check=True, cwd=tmp, timeout=90)
        subprocess.run([program], check=True, cwd=tmp, timeout=10)


class InventoryLifetimeTests(unittest.TestCase):
    def test_native_replaced_item(self):
        compile_and_run(ROOT / "src")
