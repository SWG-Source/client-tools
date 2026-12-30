"""Build and check the STLport archive from a matching VS2026 developer prompt."""
import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import subprocess
import sys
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
    parser.add_argument("--x64", action="store_true", help="Target x64 from the VS2026 x64 prompt")
    parser.add_argument("--client-only", action="store_true", help="Use already built libraries")
    parser.add_argument("--with-web", action="store_true", help="Also build the local browser client with WSL2")
    parser.add_argument("--web-multi", action="store_true", help="Include the shared GPU browser client with --with-web")
    options = parser.parse_args()
    if options.web_multi and not options.with_web:
        parser.error("--web-multi requires --with-web.")
    if options.with_web and (not options.x64 or not options.native_scene or options.streams_only):
        parser.error("--with-web requires --x64 --native-scene and cannot use --streams-only.")
    if options.x64 and not (options.streams_only or options.native_scene):
        parser.error("Use --native-scene for the x64 client.")
    arch = "x64" if options.x64 else "x86"
    out = ROOT / "src/compile/x64/stlport145" if options.x64 else OUT
    if (os.getenv("VSCMD_ARG_TGT_ARCH") != arch
            or os.getenv("VisualStudioVersion") != "18.0"):
        parser.error(f"Run from the VS2026 {arch} developer prompt.")

    if options.client_only and (options.streams_only or options.check_crash_summary):
        parser.error("--client-only cannot run dependency checks")
    if options.with_web:
        # Check WSL and the web toolchain before spending time on the native build.
        run_web(parser, options.web_multi, check=True)
    build_native(options, arch, out)
    if options.with_web:
        run_web(parser, options.web_multi)


def run_web(parser, multi, check=False):
    command = [sys.executable, ROOT / "web-client/tools/build_web.py"]
    if multi:
        command.append("--multi")
    if check:
        command.append("--check")
    phase = "web preflight" if check else "web build"
    try:
        run(*command, cwd=ROOT)
    except subprocess.CalledProcessError as error:
        parser.exit(error.returncode, f"{parser.prog}: {phase} failed (exit {error.returncode}).\n")
    except OSError as error:
        parser.exit(1, f"{parser.prog}: could not start {phase}: {error}\n")


def build_native(options, arch, out):
    if options.client_only:
        return build_client(options.native_scene, options.x64)
    out.mkdir(parents=True, exist_ok=True)
    flags = ["/nologo", "/O2", "/MT", "/EHsc", "/Zc:wchar_t-", "/DNDEBUG",
             "/DWIN32", "/D_CRT_SECURE_NO_WARNINGS", "/I" + str(STL / "stlport")]
    sources = sorted((STL / "src").glob("*.cpp")) + [STL / "src/c_locale.c"]
    run("cl", *flags, "/MP6", "/c", *sources, cwd=out)
    run("lib", "/nologo", f"/machine:{arch}", "/out:stlport_ucrt.lib",
        *(s.with_suffix(".obj").name for s in sources), cwd=out)

    with tempfile.TemporaryDirectory(dir=out) as tmp:
        run("cl", *flags, Path(__file__).with_name("streamtest.cpp").resolve(),
            "/link", "/LIBPATH:" + str(out), cwd=tmp)
        run(Path(tmp) / "streamtest.exe", cwd=tmp, input=b"9876\n")

    if options.check_crash_summary:
        # Keep the test binary available for inspection if Windows denies execution.
        run("cl", "/nologo", "/O2", "/MT", "/EHsc",
            Path(__file__).with_name("crashsummarytest.cpp").resolve(), cwd=out)
        run(out / "crashsummarytest.exe", cwd=out)

    if not options.streams_only:
        import vendor
        vendor.build()
        vendor.test()
        import audio_build
        audio_build.build()
        import ffmpeg_build
        ffmpeg_build.build()
        ffmpeg_build.build_player()
        build_client(options.native_scene, options.x64)


def build_client(native=False, x64=False):
    """Link using already built vendor libraries, then audit the result."""
    import vendor
    platform = "x64" if x64 else "Win32"
    out = ROOT / "src/compile/x64/stlport145" if x64 else OUT
    env = os.environ.copy()
    # VC targets replace LIB during evaluation. Supply the local archive to link.exe.
    env["LINK"] = f'/LIBPATH:"{out}" ' + env.get("LINK", "")
    with solution(native) as sln:
        run("MSBuild.exe", sln, "-nologo", "-m:8", "-t:SwgClient",
            "-p:Configuration=Release", f"-p:Platform={platform}", "-p:PlatformToolset=v145",
            f"-p:SwgVendor={vendor.PREFIX}", "-p:MultiProcessorCompilation=false",
            f"-p:SwgNativeScene={str(native).lower()}", "-p:SwgVisibility=false",
            "-v:minimal", cwd=ROOT, env=env)
    from audit import audit
    audit(native=native, x64=x64)


if __name__ == "__main__":
    main()
