"""Build the Windows movie decoder with MSVC, Git for Windows and local GNU Make."""
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import sys

from vendor import CACHE, sources, download

VERSION = "8.1.4"
DIGEST = "8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac"
MAKE = "make-4.4.1-3-x86_64.pkg.tar.zst"
MAKE_HASH = "af0bdba17f06fe037f0194069adaa31a8fe45f1a11381501896aea1fae37bd5d"
CONFIG = [
    "--toolchain=msvc", "--arch=x86_64" if os.getenv("VSCMD_ARG_TGT_ARCH") == "x64" else "--arch=x86", "--enable-cross-compile", "--target-os=win32", "--disable-x86asm",
    "--disable-autodetect", "--disable-everything", "--disable-programs",
    "--disable-network", "--disable-avdevice", "--disable-avfilter",
    "--disable-doc", "--disable-debug", "--disable-iconv", "--disable-runtime-cpudetect",
    "--enable-demuxer=bink", "--enable-decoder=bink,binkaudio_rdft,binkaudio_dct",
    "--extra-cflags=-MT",
]


def configure_command(src, out):
    # The MSVC probes reuse one output. Retry only a locked probe output,
    # never a missing library, another linker error or a failed execution.
    wrapper = out / "probe-link"
    wrapper.write_text(f"""#!/bin/sh
linker=../{src.name}/compat/windows/mslink
for delay in 1 2 4; do
    result=$("$linker" "$@" 2>&1)
    status=$?
    case "$result" in
        *LNK1104*ffconf.*test.exe*) echo "Retrying busy FFmpeg probe output in $delay s" >&2; sleep "$delay" ;;
        *) printf '%s\\n' "$result"; exit "$status" ;;
    esac
done
exec "$linker" "$@"
""", encoding="ascii", newline="\n")
    return f"../{src.name}/configure --ld=./probe-link " + " ".join(CONFIG)


def build():
    if os.getenv("VSCMD_ARG_TGT_ARCH") not in ("x86", "x64") or os.getenv("VisualStudioVersion") != "18.0":
        raise SystemExit("Use a VS2026 x86 or x64 developer prompt.")
    if sys.version_info < (3, 14):
        raise SystemExit("Python 3.14+ is required for the Zstandard-compressed Make archive.")
    executable = shutil.which("git")
    if not executable:
        raise SystemExit("Install Git for Windows including Git Bash.")
    git = Path(executable).resolve().parents[1] / "usr/bin"
    shell = git / "bash.exe"
    if not shell.is_file():
        raise SystemExit("Install Git for Windows including Git Bash.")
    CACHE.mkdir(parents=True, exist_ok=True)
    archive = download("https://repo.msys2.org/msys/x86_64/" + MAKE, MAKE_HASH)
    with tarfile.open(archive) as package:
        (CACHE / "make.exe").write_bytes(package.extractfile("usr/bin/make.exe").read())
    src = sources(f"https://ffmpeg.org/releases/ffmpeg-{VERSION}.tar.xz", DIGEST)
    out = CACHE / "ffmpeg-build"
    out.mkdir(exist_ok=True)
    env = os.environ.copy()
    env["PATH"] = str(CACHE) + ";" + env["PATH"] + ";" + str(git)
    env["MSYS2_ARG_CONV_EXCL"] = ""
    def bash(command):
        subprocess.run([shell, "--noprofile", "--norc", "-c", command],
                       cwd=out, env=env, check=True)
    if not (out / "config.h").exists():
        bash(configure_command(src, out))
        log = (out / "ffbuild/config.log").read_text(errors="replace")
        if "LNK1104" in log:
            (out / "config.h").replace(out / "config.h.incomplete")
            raise SystemExit("FFmpeg configuration could not write a probe. Inspect ffbuild/config.log before retrying.")
    # Validate the UCRT math functions together before correcting false negatives.
    math = "atanf atan2f cbrt cbrtf copysign cosf erf exp2 exp2f expf hypot isfinite isinf isnan ldexpf llrint llrintf log2 log2f log10f lrint lrintf powf rint round roundf sinf trunc truncf"
    header = out / "config.h"
    config = header.read_text()
    missing = [fn for fn in math.split() if f"#define HAVE_{fn.upper()} 0\n" in config]
    if missing:
        lines = ["#include <math.h>", "int main(void) { volatile float x = 1;"]
        for fn in missing:
            args = "x,x" if fn in ("atan2f", "copysign", "hypot", "powf") else "x,1" if fn == "ldexpf" else "x"
            lines.append(f"x = (float){fn}({args});")
            config = config.replace(f"#define HAVE_{fn.upper()} 0\n", f"#define HAVE_{fn.upper()} 1\n")
        (out / "ucrt.c").write_text("\n".join(lines + ["return 0; }"]))
        subprocess.run(["cl", "/nologo", "/MT", "/std:c17", "ucrt.c"], cwd=out, check=True)
        header.write_text(config, newline="\n")
    bash("make -j8")


def build_player():
    from vendor import ROOT, PREFIX
    source = ROOT / "src/engine/client/library/clientGraphics/src/Bink"
    out = CACHE / "ffmpeg-build"
    libs = [out / ("lib" + n) / (n + ".lib")
            for n in ("avformat", "avcodec", "swscale", "swresample", "avutil")]
    subprocess.run(["cl", "/nologo", "/MT", "/EHsc", "/O2", "/Z7", "/c",
                    "/I.", "/I" + str(CACHE / ("ffmpeg-" + VERSION)),
                    source / "MovieDecoder.cpp", source / "MoviePlayer.cpp"],
                   cwd=out, check=True)
    (PREFIX / "lib").mkdir(parents=True, exist_ok=True)
    subprocess.run(["lib", "/nologo", "/machine:" + os.environ["VSCMD_ARG_TGT_ARCH"], "/out:" + str(PREFIX / "lib/swgmovie.lib"),
                    "MovieDecoder.obj", "MoviePlayer.obj"], cwd=out, check=True)
    for library in libs:
        shutil.copyfile(library, PREFIX / "lib" / library.name)


if __name__ == "__main__":
    build()
