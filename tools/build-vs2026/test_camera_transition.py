"""Run the real Win64 camera's input and collision blocks against a controlled scene."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


CAMERA = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientGame/src/shared/camera"


def fixture():
    source = (CAMERA / "FreeChaseCamera.cpp").read_text(encoding="latin1")

    def block(start, end):
        begin = source.index(start)
        return source[begin:source.index(end, begin)]

    shoulder = source.index("// prevent shoulder cam")
    after_shoulder = source.index("\n\t}", shoulder) + 3
    parts = {
        "MODE": block("constexpr FreeChaseCamera::CameraMode effectiveMode", "int   ms_currentSetting"),
        "START": block("const bool useModeless =", "alterCheckPostureOffsets ();"),
        "INPUT": block("float turnTotal =", "m_lastTurnRate = turnTotal;"),
        "RENDER": block("yaw_o (m_yaw_w +", ";") + ";",
        "ZOOM": source[after_shoulder:source.index("//-- handle the mode callback", after_shoulder)],
    }
    check = Path(__file__).with_name("camera_transition.cpp.in").read_text(encoding="ascii")
    for name, part in parts.items():
        check = check.replace("@" + name + "@", part)
    return check


class CameraTransitionTest(unittest.TestCase):
    def test_queued_motion_and_wall_hits(self):
        compiler = shutil.which("cl.exe") or shutil.which("c++")
        if not compiler:
            self.skipTest("requires a Visual Studio developer prompt or C++ compiler")
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "check.cpp"
            source.write_text(fixture(), encoding="utf-8")
            program = Path(tmp) / "check.exe"
            if Path(compiler).name.lower() == "cl.exe":
                flags = ["/nologo", "/std:c++17", "/EHsc", "/O2", "/I", CAMERA, source]
            else:
                flags = ["-std=c++17", "-O2", "-I", CAMERA, source, "-o", program]
            subprocess.run([compiler, *flags], check=True, cwd=tmp, timeout=90)
            subprocess.run([program], check=True, cwd=tmp, timeout=10)
