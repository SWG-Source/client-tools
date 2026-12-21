"""Build and check the Win32 STLport archive from a VS2026 x86 developer prompt."""
import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[2]
STL = ROOT / "src/external/3rd/library/stlport453"
OUT = ROOT / "src/compile/win32/stlport145"


def run(*args, cwd=OUT, **kwargs):
    subprocess.run(args, cwd=cwd, check=True, **kwargs)


def without_dpvs(text):
    """Remove the optional library and only its dependency/configuration rows."""
    lines = text.splitlines(keepends=True)
    indexes = [i for i, line in enumerate(lines) if line.startswith("Project(") and '= "dpvs",' in line]
    if len(indexes) != 1 or lines[indexes[0] + 1].strip() != "EndProject":
        raise ValueError("Unexpected dpvs solution entry")
    start = indexes[0]
    guid = lines[start].split('"')[-2]
    if guid.upper() != "{17C00DDF-0E33-40DD-94E8-9A300C9BC15D}":
        raise ValueError("Unexpected dpvs project ID")
    del lines[start:start + 2]
    return "".join(line for line in lines if guid.upper() not in line.upper())


@contextmanager
def solution(native):
    original = ROOT / "src/build/win32/swg.sln"
    if not native:
        yield original
        return
    # Preserve SolutionDir for relative project includes. Never edit swg.sln.
    with tempfile.NamedTemporaryFile(dir=original.parent, suffix=".sln", prefix="native-",
                                     delete_on_close=False) as temp:
        temp.write(without_dpvs(original.read_bytes().decode("latin1")).encode("latin1"))
        temp.close()
        yield Path(temp.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--streams-only", action="store_true", help="Skip the client build")
    parser.add_argument("--check-crash-summary", action="store_true",
                        help="Also build and run the synthetic crash formatter test")
    parser.add_argument("--native-scene", action="store_true", help="Build experimental native visibility without dPVS")
    options = parser.parse_args()
    if (os.getenv("VSCMD_ARG_TGT_ARCH") != "x86"
            or os.getenv("VisualStudioVersion") != "18.0"):
        parser.error("Run from the VS2026 x86 developer prompt.")

    OUT.mkdir(parents=True, exist_ok=True)
    flags = ["/nologo", "/O2", "/MT", "/EHsc", "/Zc:wchar_t-", "/DNDEBUG",
             "/DWIN32", "/D_CRT_SECURE_NO_WARNINGS", "/I" + str(STL / "stlport")]
    sources = sorted((STL / "src").glob("*.cpp")) + [STL / "src/c_locale.c"]
    run("cl", *flags, "/MP6", "/c", *sources)
    run("lib", "/nologo", "/machine:x86", "/out:stlport_ucrt.lib",
        *(s.with_suffix(".obj").name for s in sources))

    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        run("cl", *flags, Path(__file__).with_name("streamtest.cpp").resolve(),
            "/link", "/LIBPATH:" + str(OUT), cwd=tmp)
        run(Path(tmp) / "streamtest.exe", cwd=tmp, input=b"9876\n")

    if options.check_crash_summary:
        # Keep the test binary available for inspection if Windows denies execution.
        run("cl", "/nologo", "/O2", "/MT", "/EHsc",
            Path(__file__).with_name("crashsummarytest.cpp").resolve())
        run(OUT / "crashsummarytest.exe")

    if not options.streams_only:
        import vendor
        vendor.build()
        vendor.test()
        import audio_build
        audio_build.build()
        import ffmpeg_build
        ffmpeg_build.build()
        ffmpeg_build.build_player()
        build_client(options.native_scene)


def build_client(native=False):
    """Link using already built vendor libraries, then audit the result."""
    import vendor
    env = os.environ.copy()
    # VC targets replace LIB during evaluation. Supply the local archive to link.exe.
    env["LINK"] = f'/LIBPATH:"{OUT}" ' + env.get("LINK", "")
    with solution(native) as sln:
        run("MSBuild.exe", sln, "-nologo", "-m:8", "-t:SwgClient",
            "-p:Configuration=Release", "-p:Platform=Win32", "-p:PlatformToolset=v145",
            f"-p:SwgVendor={vendor.PREFIX}", "-p:MultiProcessorCompilation=false",
            f"-p:SwgNativeScene={str(native).lower()}", "-p:SwgVisibility=false",
            "-v:minimal", cwd=ROOT, env=env)
    from audit import audit
    audit(native=native)


if __name__ == "__main__":
    main()
