"""Package a verified Win32 playtest build for distribution outside Git."""
import argparse
import hashlib
from pathlib import Path
import struct
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[2]
OUTPUTS = {
    "SwgClient_r.exe": "SwgClient",
    "gl05_r.dll": "Direct3d9",
    "gl06_r.dll": "Direct3d9_ffp",
    "gl07_r.dll": "Direct3d9_vsps",
    "dpvs.dll": "dpvs",
    "DllExport.dll": "DllExport",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("playtest", type=Path, help="client copy used for testing")
    parser.add_argument("archive", type=Path, help="private build folder with COMMIT.txt and symbols")
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    commit = (args.archive / "COMMIT.txt").read_text(encoding="utf-8-sig").strip()
    if len(commit) != 40 or any(c not in "0123456789abcdef" for c in commit):
        parser.error("Expected a full Git revision in COMMIT.txt")
    files = {}
    for name, project in OUTPUTS.items():
        path = ROOT / "src/compile/win32" / project / "Release" / name
        data = path.read_bytes()
        pe = struct.unpack_from("<I", data, 60)[0]
        if data[pe:pe+6] != b"PE\0\0\x4c\x01":
            parser.error(f"Expected an x86 binary for {name}")
        for folder in (args.playtest, args.archive):
            if (folder / name).read_bytes() != data:
                parser.error(f"{name} differs in {folder}")
        pdb = path.with_suffix(".pdb")
        with pdb.open("rb") as local, (args.archive / pdb.name).open("rb") as saved:
            if hashlib.file_digest(local, "sha256").digest() != hashlib.file_digest(saved, "sha256").digest():
                parser.error(f"Archived symbols differ for {name}")
        files["Copy into test client/" + name] = data

    files["READ ME FIRST.txt"] = (Path(__file__).with_name("tester.txt").read_text(
        encoding="utf-8").replace("{commit}", commit).encode("utf-8"))
    files["SHA256SUMS.txt"] = "".join(
        f"{hashlib.sha256(data).hexdigest()}  {name}\n"
        for name, data in files.items()
    ).encode("ascii")
    args.destination.mkdir(parents=True, exist_ok=True)
    package = args.destination / f"SWG-Experimental-VS2026-Win32-{commit[:9]}.zip"
    with ZipFile(package, "x", compression=ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)
    with ZipFile(package) as z:
        if z.namelist() != list(files) or any(z.read(n) != b for n, b in files.items()):
            raise RuntimeError("ZIP verification failed")
    print(package)


if __name__ == "__main__":
    main()
