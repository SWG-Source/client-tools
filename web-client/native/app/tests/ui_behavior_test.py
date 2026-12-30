"""Run with Python 3 and a host C++14 compiler. Needs only this web client tree."""
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


HERE = Path(__file__).resolve().parent
SOURCE = HERE.parents[1] / "source"
UI = SOURCE / "external/3rd/library/ui/src/win32"
PAGES = SOURCE / "game/client/library/swgClientUserInterface/src/shared/page"
CAMERA = SOURCE / "engine/client/library/clientGame/src/shared/camera"


def section(path, start, end, *, after=False, through=False):
    """Compile the relevant game code between its neighboring declarations or actions."""
    text = path.read_text(encoding="latin1")

    def locate(marker, offset):
        pattern = re.escape(marker).replace(r"\ ", r"\s+")
        match = re.compile(pattern).search(text, offset)
        if not match:
            raise ValueError(f"{path.name} has no {marker!r} after offset {offset}")
        return match

    left = locate(start, 0)
    right = locate(end, left.end())
    return text[left.end() if after else left.start():right.end() if through else right.start()]


def prepare(out):
    # Keep the full packing algorithm and its string table. Replace the platform
    # precompiled header and memory manager with the fixture's host definitions.
    for name in ("UIPacking.h", "UIPacking.cpp"):
        shutil.copyfile(UI / name, out / name)
    for name in ("_precompile.h", "UITypes.h", "UiMemoryBlockManagerMacros.h", "UiMemoryBlockManager.h"):
        (out / name).touch()

    def emit(name, text):
        (out / (name + ".inc")).write_text(text + "\n", encoding="latin1")

    emit("row", section(PAGES / "SwgCuiClusterSelection.cpp", '"recommendedGalaxy");',
                        "getCodeDataObject (TUITable,", after=True))
    camera = CAMERA / "FreeChaseCamera.cpp"
    emit("mode", section(CAMERA / "FreeChaseCamera.h", "enum CameraMode", "};", through=True))
    emit("settings", section(camera, "int ms_cameraMode", "int ms_currentSetting"))
    emit("start", section(camera, "const bool useModeless", "alterCheckPostureOffsets ("))
    emit("toggle", section(camera, "case CM_chaseCamera:", "case CM_cameraYawMouse:"))
    emit("speed", section(camera, "float turnRate =", "const float maximumYawThisFrame"))
    emit("orbit", section(camera, "const CuiIoWin::MouseLookState mouseLookState", "if (shouldLock)"))
    emit("yaw", section(camera, "CameraTransition::resolveYaw(", ";", through=True))
    emit("accessors", section(camera, "void FreeChaseCamera::setCameraMode", "void FreeChaseCamera::setCameraZoomSpeed"))
    emit("owner", section(PAGES / "SwgCuiMahjongGame.cpp", "MahjongGame::MahjongGame(", "bool MahjongGame::isTileIdValid"))
    emit("factories", "\n".join(section(header, "class " + name + "\n", "\n};", through=True)
         for name, header in [
             ("UICanvasFactory", UI / "UICanvasGenerator.h"),
             ("AbstractFileFactory", SOURCE / "external/ours/library/fileInterface/src/shared/AbstractFile.h"),
             ("ParticleEmitterShape", SOURCE / "engine/client/library/clientParticle/src/shared/ParticleEmitterShape.h"),
         ]))


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        prepare(Path(tmp))
        exe = Path(tmp) / "ui_behavior_test"
        subprocess.run([os.environ.get("CXX", "c++"), "-std=c++14", "-I", tmp, "-I", CAMERA,
                        "-I", PAGES, HERE / "ui_behavior_test.cpp", "-o", exe], check=True)
        subprocess.run([exe], check=True)
