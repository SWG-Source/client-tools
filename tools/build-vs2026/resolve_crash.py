"""Resolve EXE offsets from a saved SWG crash summary using a matching private build."""
import argparse
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess


def image_id(exe):
    with exe.open("rb") as f:
        f.seek(0x3C)
        offset, = struct.unpack("<I", f.read(4))
        f.seek(offset)
        header = f.read(84)
    if len(header) != 84 or header[:4] != b"PE\0\0":
        raise ValueError("Expected a Windows PE executable")
    stamp, = struct.unpack_from("<I", header, 8)
    size, = struct.unpack_from("<I", header, 24 + 56)
    return f"{stamp:08X}-{size:08X}"


def resolve(report, exe, symbolizer):
    text = report.read_text(encoding="utf-8-sig", errors="replace")
    build = re.search(r"^Build: .* / PE ([0-9A-Fa-f]{8}-[0-9A-Fa-f]{8})$", text, re.M)
    if not build or build[1].upper() != image_id(exe):
        raise ValueError("Missing or mismatched build ID. Use the original EXE and PDB for this report.")
    if not exe.with_suffix(".pdb").is_file():
        raise ValueError("Place the matching private PDB beside the executable.")
    offsets = re.findall(r"^(?:Fault:|  #\d+) " + re.escape(exe.name) + r"\+0x([0-9a-f]{8})\b",
                         text, re.M | re.I)
    if not offsets:
        raise ValueError("No frames for this executable. DLL frames require the matching DLL symbols.")
    for offset in dict.fromkeys(offsets[:13]):
        result = subprocess.run([symbolizer, "--obj=" + str(exe.resolve()), "--relative-address",
                                 "--no-inlines", "0x" + offset], check=True, capture_output=True,
                                text=True, errors="replace")
        lines = result.stdout.strip().splitlines()
        if not lines or lines[0] == "??":
            print(f"{exe.name}+0x{offset}  (unresolved)")
        else:
            source = re.split(r"[\\/]", lines[1])[-1] if len(lines) > 1 else ""
            print(f"{exe.name}+0x{offset}  {lines[0]}  {source}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("exe", type=Path)
    parser.add_argument("--symbolizer", default=shutil.which("llvm-symbolizer") or
                        str(Path(os.environ.get("VSINSTALLDIR", "")) / "VC/Tools/Llvm/x64/bin/llvm-symbolizer.exe"))
    args = parser.parse_args()
    try:
        resolve(args.report, args.exe, args.symbolizer)
    except (ValueError, OSError, struct.error, subprocess.CalledProcessError) as error:
        parser.error(str(error))
