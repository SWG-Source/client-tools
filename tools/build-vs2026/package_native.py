"""Prepare an unsigned, side-by-side Win32 native test installer from archived outputs."""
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


def notices():
    vendor = ROOT / "src/compile/win32/vendor145"
    parts = ["SWG Win32 QA | Third-party notices",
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


def package(archive, dest):
    commit = (archive / "COMMIT.txt").read_text(encoding="ascii").strip()
    if not re.fullmatch("[0-9a-f]{40}", commit):
        raise ValueError("Invalid archive revision")
    dest.mkdir(parents=True, exist_ok=True)
    setup = dest / f"SWG-Native-Win32-{commit[:9]}-Setup.exe"
    if setup.exists() or setup.with_suffix(".sha256").exists():
        raise FileExistsError(setup)
    from audit import audit
    audit(native=True)
    payload = []
    for name in FILES:
        file = archive / name
        binary = ROOT / "src/compile/win32" / OUTPUTS[name] / "Release" / name
        for ext in (file.suffix, ".pdb"):
            if digest(file.with_suffix(ext)) != digest(binary.with_suffix(ext)):
                raise ValueError(f"Archive differs from audited output for {name} {ext}")
        payload.append(file)
    compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    with tempfile.TemporaryDirectory(dir=dest) as work:
        folder = Path(work)
        manifest = "".join(f"{digest(f)}  {f.name}\n" for f in payload)
        readme = (HERE / "native-tester.txt").read_text(encoding="ascii").format(commit=commit)
        credits = notices()
        for name, text in (("BUILD.txt", commit + "\n"), ("SHA256SUMS.txt", manifest),
                           ("READ-ME.txt", readme), ("THIRD-PARTY.txt", credits)):
            file = folder / name
            file.write_text(text, encoding="utf-8", newline="\n")
            payload.append(file)
        tmp = folder / setup.name
        subprocess.run([compiler, "/nologo", "/target:winexe", "/platform:anycpu", "/optimize+",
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
    args = parser.parse_args()
    package(args.archive.resolve(), args.destination.resolve())
