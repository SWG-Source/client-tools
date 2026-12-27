"""Run an unsigned QA setup against disposable fixtures and check the payload."""
import argparse
from pathlib import Path
import subprocess
import tempfile

from package_native import FILES, digest


def check(setup, archive, x64=False):
    if setup.with_suffix(".sha256").read_text().split()[0] != digest(setup):
        raise ValueError("Setup checksum mismatch")
    with tempfile.TemporaryDirectory(prefix="SWG QA ") as tmp:
        root = Path(tmp)
        source = root / "Original client"
        target = root / "New client"
        source.mkdir()

        def run(dest, expected):
            result = subprocess.run([setup, "--copy", source, dest], timeout=120)
            if result.returncode != expected:
                raise RuntimeError(f"Setup returned {result.returncode}, expected {expected}")

        run(target, 1)
        if target.exists():
            raise RuntimeError("Incomplete source accepted")
        keep = ("client.cfg", "login.cfg", "base.tre", "base.toc", "profiles/test/options.iff")
        omit = ("legacy.dll", "miles/test.dat", "mozilla/test.dat", "screenshots/one.png",
                "diagnostics.enabled", "private.log", "profiles/test/old.exe")
        for name in (*keep, *omit, "SwgClient_r.exe"):
            path = source / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(name.encode())
        run(source, 1)
        run(source / "nested", 1)
        run(target, 0)
        run(target, 1)
        if (source / "nested").exists() or any((target / n).exists() for n in omit):
            raise RuntimeError("Invalid copy or legacy file found")
        for name in (*keep, *omit, "SwgClient_r.exe"):
            if (source / name).read_bytes() != name.encode():
                raise RuntimeError(f"Changed original {name}")
        for name in keep:
            if (target / name).read_bytes() != name.encode():
                raise RuntimeError(f"Missing or changed asset {name}")
        for name in FILES:
            if digest(target / name) != digest(archive / name):
                raise RuntimeError(f"Wrong payload {name}")
        from package_native import payload_id
        expected_id = payload_id(archive) if x64 else (archive / "COMMIT.txt").read_text().strip()
        if (target / "BUILD.txt").read_text().strip() != expected_id:
            raise RuntimeError("Build ID mismatch")
        for name in ("READ-ME.txt", "THIRD-PARTY.txt", "SHA256SUMS.txt"):
            if not (target / name).read_text(encoding="utf-8").strip():
                raise RuntimeError(f"Missing {name}")
        print("Verified separate copy, source preservation, exclusions, payload and overwrite refusal")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("setup", type=Path)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--x64", action="store_true")
    args = parser.parse_args()
    check(args.setup.resolve(), args.archive.resolve(), x64=args.x64)
