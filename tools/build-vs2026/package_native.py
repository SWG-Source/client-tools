"""Prepare an unsigned, side-by-side native test installer from archived outputs."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import subprocess
import tempfile

from package_test import OUTPUTS, ROOT

HERE = Path(__file__).resolve().parent
FILES = tuple(name for name in OUTPUTS if name.lower() != "dpvs.dll")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def notices(x64=False):
    vendor = ROOT / "src/compile" / ("x64" if x64 else "win32") / "vendor145"
    platform = "Win64" if x64 else "Win32"
    parts = [f"SWG {platform} QA | Third-party notices",
             "This software is based in part on the work of the Independent JPEG Group.",
             "Movie playback uses FFmpeg 8.1.4 (https://ffmpeg.org/), linked statically.",
             "STLport 4.5.3 includes modifications for this build.",
             (ROOT / "src/external/3rd/library/stlport453/README").read_text(encoding="latin1"),
             "miniaudio 0.11.23",
             (vendor / "miniaudio.h").read_text(encoding="utf-8").rsplit("/*", 1)[-1].rstrip("*/\n")]
    for path in ("pcre2-10.50/LICENCE.md", "libjpeg-turbo-3.2.2/LICENSE.md",
                 "libjpeg-turbo-3.2.2/README.ijg", "zlib-1.4/LICENSE", "libxml2-2.15.4/Copyright",
                 "ffmpeg-8.1.4/LICENSE.md", "ffmpeg-8.1.4/COPYING.LGPLv2.1"):
        parts.extend((path, (vendor / path).read_text(encoding="utf-8")))
    return "\n\n".join(parts)


def manifest_for(folder):
    return "".join(f"{digest(folder / name)}  {name}\n" for name in FILES)


def payload_id(folder):
    return hashlib.sha256(manifest_for(folder).encode("ascii")).hexdigest()


def package(archive, dest, x64=False):
    platform = "Win64" if x64 else "Win32"
    build = ROOT / "src/compile" / ("x64" if x64 else "win32")
    if x64:
        # The tested worktree may include changes beyond its Git revision.
        build_id = payload_id(archive)
    else:
        build_id = (archive / "COMMIT.txt").read_text(encoding="ascii").strip()
        if not re.fullmatch("[0-9a-f]{40}", build_id):
            raise ValueError("Invalid archive revision")
    dest.mkdir(parents=True, exist_ok=True)
    setup = dest / f"SWG-Native-{platform}-{build_id[:9]}-Setup.exe"
    if setup.exists() or setup.with_suffix(".sha256").exists():
        raise FileExistsError(setup)
    from audit import audit
    audit(native=True, x64=x64)
    payload = []
    for name in FILES:
        file = archive / name
        binary = build / OUTPUTS[name] / "Release" / name
        for ext in (file.suffix, ".pdb"):
            if digest(file.with_suffix(ext)) != digest(binary.with_suffix(ext)):
                raise ValueError(f"Archive differs from audited output for {name} {ext}")
        payload.append(file)
    compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    with tempfile.TemporaryDirectory(dir=dest) as work:
        folder = Path(work)
        manifest = manifest_for(archive)
        readme = (HERE / "native-tester.txt").read_text(encoding="ascii").format(commit=build_id, platform=platform)
        if x64:
            readme += ("\nWin64 flight check\n"
                       "Fire both guns after a fresh ground launch and again after returning from space.\n"
                       "Record the ship, planet, active group, firing control and any silent shots.\n")
        credits = notices(x64)
        for name, text in (("BUILD.txt", build_id + "\n"), ("SHA256SUMS.txt", manifest),
                           ("READ-ME.txt", readme), ("THIRD-PARTY.txt", credits)):
            file = folder / name
            file.write_text(text, encoding="utf-8", newline="\n")
            payload.append(file)
        tmp = folder / setup.name
        subprocess.run([compiler, "/nologo", "/target:winexe", *(["/platform:x64", "/define:SWG_X64"] if x64 else ["/platform:anycpu"]), "/optimize+",
                        "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll", f"/out:{tmp}",
                        *(f"/resource:{f},{f.name}" for f in payload), HERE / "NativeSetup.cs"], check=True)
        tmp.rename(setup)
    setup.with_suffix(".sha256").write_text(f"{digest(setup)}  {setup.name}\n", encoding="ascii")
    (dest / "READ-ME.txt").write_text(readme, encoding="ascii")
    (dest / "THIRD-PARTY.txt").write_text(credits, encoding="utf-8")
    print(setup)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--x64", action="store_true")
    args = parser.parse_args()
    package(args.archive.resolve(), args.destination.resolve(), x64=args.x64)
