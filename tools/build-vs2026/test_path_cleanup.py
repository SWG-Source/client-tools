"""Check native path search lifetime on a cyclic graph without game data."""

from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
BOUNDARIES = {
    "sharedPathfinding": ("FirstSharedPathfinding", "PathGraph", "PathEdge"),
    "sharedFoundation": ("ExitChain", "MemoryBlockManager", "MemoryBlockManagerMacros"),
    "sharedMath": ("Vector",),
    "sharedFile": ("Iff",),
    "sharedDebug": ("PerformanceTimer",),
}


def compile_and_run(root):
    compiler = shutil.which("cl.exe") or shutil.which("c++")
    if not compiler:
        raise unittest.SkipTest("C++17 compiler required for pathfinding tests")
    library = root / "engine/shared/library/sharedPathfinding"
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        for group, headers in BOUNDARIES.items():
            (directory / group).mkdir()
            for header in headers:
                (directory / group / (header + ".h")).touch()
        source = directory / "check.cpp"
        shutil.copyfile(Path(__file__).with_name("path_cleanup.cpp.in"), source)
        program = directory / "check.exe"
        includes = [directory, library / "include/public", library / "src/shared"]
        if Path(compiler).name.lower() == "cl.exe":
            flags = ["/nologo", "/std:c++17", "/EHsc", "/O2", *("/I" + str(p) for p in includes), source]
        else:
            flags = ["-std=c++17", "-O2", *("-I" + str(p) for p in includes), source, "-o", program]
        subprocess.run([compiler, *flags], cwd=directory, check=True, timeout=90)
        subprocess.run([program], cwd=directory, check=True, timeout=10)


class PathCleanupTests(unittest.TestCase):
    def test_native_path_cleanup(self):
        compile_and_run(ROOT / "src")
