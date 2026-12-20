"""Export a private Win32 build kit from committed files only."""
import argparse
from hashlib import sha256
from pathlib import Path, PurePosixPath
import subprocess
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[2]
THIRD = "src/external/3rd/library/"
LIBS = {
    "directx9/lib/" + name + ".lib"
    for name in ("dinput8", "dxguid", "d3d9", "d3dx9", "ddraw", "dxerr9")
} | {"libjpeg/lib/libjpeg.lib", "ms_unicode/unicows.lib",
     "miles/lib/win/mss32.lib", "pcre/4.1/win32/lib/libpcre.a"}
VENDORS = set("boost debughelp directx9 dpvs libjpeg miles pcre stlport453 trackir udplibrary ui videocapture".split())
SOURCE = set(".c .cpp .cc .h .hpp .inl .inc .def .rc .ico .rc2 .asm .ipp .hxx .cxx .tcc".split())


def include(name):
    path = PurePosixPath(name.lower())
    if path.parts[0] != "src":
        return True
    if path.suffix in {".vcxproj", ".props", ".targets", ".sln"}:
        return True
    if path.name.startswith(("copyright", "license", "copying", "notice")):
        return True
    relative = str(path).removeprefix(THIRD)
    if path.suffix in {".a", ".lib"}:
        return relative in LIBS
    if str(path).startswith("src/external/3rd/"):
        if relative.split("/")[0] not in VENDORS:
            return False
    return path.suffix in SOURCE or (not path.suffix and relative.startswith("stlport453/"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    args.destination.mkdir(exist_ok=True, parents=True)
    output = args.destination / f"SWG-Private-Win32-{revision[:9]}.zip"
    with tempfile.TemporaryDirectory() as tmp:
        snapshot = Path(tmp) / "tracked.zip"
        subprocess.run(["git", "archive", "--format=zip", "-0", "-o", snapshot, revision,
                        "src", "tools/build-vs2026", "docs/vs2026-win32-test.md",
                        "docs/win32-baseline.md"], cwd=ROOT, check=True)
        with ZipFile(snapshot) as archive:
            names = [n for n in archive.namelist() if not n.endswith("/") and include(n)]
            missing = LIBS - {n.lower().removeprefix(THIRD) for n in names}
            if missing:
                raise RuntimeError(f"Missing prebuilt libraries {missing}")
            with ZipFile(output, "x", ZIP_DEFLATED, compresslevel=3) as kit:
                kit.writestr("START-HERE.txt", f"""Private Win32 build test from {revision}
Keep local. Redistribution review is pending. See docs/win32-baseline.md.
Extract to a new short path such as C:/swg-test and open the VS2026 x86
Native Tools prompt there. Python 3.14+, Git for Windows, C++ CMake tools and Internet required.
Skip the Git revision command in docs/vs2026-win32-test.md.
Run python -B tools/build-vs2026/build.py > build.log 2>&1
Then run echo %ERRORLEVEL% and check build.log for the final audit.
""")
                for name in names:
                    kit.writestr(name, archive.read(name))
    digest = sha256(output.read_bytes()).hexdigest()
    output.with_suffix(".zip.sha256").write_text(f"{digest}  {output.name}\n", encoding="ascii")
    print(output, len(names), digest)


if __name__ == "__main__":
    main()
