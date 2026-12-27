"""Run the standalone archive fixtures against VS2026 Release libraries."""
import os
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[2]
src = root / "src"
ours = src / "external/ours/library"


def main():
    arch = os.getenv("VSCMD_ARG_TGT_ARCH")
    if arch not in ("x86", "x64") or os.getenv("VisualStudioVersion") != "18.0":
        raise SystemExit("Run in a VS2026 x86 or x64 prompt.")
    out = src / "compile" / ("x64" if arch == "x64" else "win32")
    includes = [src / "external/3rd/library/stlport453/stlport",
                ours / "archive/src/shared", ours / "archive/include",
                ours / "unicode/include", ours / "unicodeArchive/include/public",
                src / "engine/shared/library/sharedNetworkMessages/src/shared"]
    libs = [out / name / "Release" / (name + ".lib")
            for name in ("archive", "unicodeArchive", "unicode")]
    subprocess.run(["cl", "/nologo", "/MT", "/EHsc", "/O2", "/Zc:wchar_t-",
                    "/DNDEBUG", "/DWIN32", *("/I" + str(i) for i in includes),
                    Path(__file__).resolve().with_name("fixtures.cpp"), *libs,
                    "/link", "/LIBPATH:" + str(out / "stlport145")], cwd=out, check=True)
    subprocess.run([out / "fixtures.exe"], cwd=out, check=True)


if __name__ == "__main__":
    main()
