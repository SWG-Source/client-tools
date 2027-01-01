"""Exercise the real mesh template registry at the final release boundary."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
LIBRARY = Path("engine/client/library/clientSkeletalAnimation")
SOURCE = HERE.parents[1] / "src" / LIBRARY / "src/shared/appearance"


class MeshTemplateLifetimeTest(unittest.TestCase):
    def test_loader_lookup_during_last_release(self):
        compiler = shutil.which("cl.exe") or shutil.which("c++")
        if not compiler:
            self.skipTest("requires a C++17 compiler")

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            include = root / LIBRARY / "include"
            public = include / "clientSkeletalAnimation"
            public.mkdir(parents=True)
            for stem in ("MeshGeneratorTemplate", "MeshGeneratorTemplateList"):
                for extension in (".h", ".cpp"):
                    name = stem + extension
                    shutil.copyfile(SOURCE / name, public / name)

            # The fixture defines just the engine interfaces used by these files.
            for name in ("clientSkeletalAnimation/FirstClientSkeletalAnimation", "sharedDebug/DataLint",
                         "sharedFile/AsynchronousLoader", "sharedFile/Iff", "sharedFoundation/CrcString",
                         "sharedFoundation/TemporaryCrcString", "sharedFoundation/ExitChain",
                         "sharedFoundation/LessPointerComparator", "sharedFoundation/PointerDeleter",
                         "sharedSynchronization/Mutex"):
                path = include / (name + ".h")
                path.parent.mkdir(exist_ok=True)
                path.touch()
            foundation = root / "engine/shared/library/sharedFoundation/include/public/sharedFoundation"
            foundation.mkdir(parents=True)
            for name in ("PersistentCrcString.h", "Tag.h"):
                (foundation / name).touch()

            source = HERE / "mesh_template_lifetime.cpp"
            exe = root / "mesh_test.exe"
            if Path(compiler).name.lower() == "cl.exe":
                args = ["/nologo", "/std:c++17", "/EHsc", "/O2", "/UNDEBUG", f"/I{include}", source, f"/Fe{exe}"]
            else:
                args = ["-std=c++17", "-O2", "-UNDEBUG", "-pthread", "-I", include, source, "-o", exe]
            subprocess.run([compiler, *args], check=True, cwd=root, timeout=90)
            subprocess.run([exe], check=True, cwd=root, timeout=30)
