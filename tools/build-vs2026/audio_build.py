"""Build miniaudio with the same MSVC toolset as the client."""
import os
import subprocess

from vendor import CACHE, PREFIX, ROOT, download


def build():
    if os.getenv("VSCMD_ARG_TGT_ARCH") not in ("x86", "x64") or os.getenv("VisualStudioVersion") != "18.0":
        raise SystemExit("Use a VS2026 x86 or x64 developer prompt.")
    CACHE.mkdir(parents=True, exist_ok=True)
    (PREFIX / "lib").mkdir(parents=True, exist_ok=True)
    download("https://raw.githubusercontent.com/mackron/miniaudio/0.11.23/miniaudio.h",
             "7e4f3f13c8fe66df2080ac3dd12a89193e3c2463cb7f067c798abd7331cd8ee6")
    source = ROOT / "src/engine/client/library/clientAudio/src/win32/GameAudio.cpp"
    subprocess.run(["cl", "/nologo", "/MT", "/O2", "/EHsc", "/Z7", "/I.", "/c", source],
                   cwd=CACHE, check=True)
    subprocess.run(["lib", "/nologo", "/machine:" + os.environ["VSCMD_ARG_TGT_ARCH"], "/out:" + str(PREFIX / "lib/swgaudio.lib"),
                    "GameAudio.obj"], cwd=CACHE, check=True)


if __name__ == "__main__":
    build()
