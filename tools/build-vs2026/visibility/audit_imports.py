"""Map actual dPVS client imports to matching Win32 Release object references.

Run in a VS developer prompt after building SwgClient. Object files may contain
discarded functions or stale build products. Only the EXE proves a DLL import.
"""
from pathlib import Path
import re
import subprocess

BUILD = Path(__file__).resolve().parents[3] / "src/compile/win32"


def dump(option, path):
    return subprocess.check_output(["dumpbin", "/nologo", option, path], text=True, errors="replace")


def imports(text):
    return set(re.findall(r"^[ \t]*[\da-fA-F]+[ \t]+(\?\S+)", text, re.M))


def references(text):
    return set(re.findall(r"^[^\n]*\bUNDEF\b[^\n|]*\|\s*(?:__imp_)?(\?\S+)", text, re.M))


def inventory(build):
    required = imports(dump("/imports:dpvs.dll", build / "SwgClient/Release/SwgClient_r.exe"))
    if not required:
        raise RuntimeError("No named C++ dPVS imports found. Check the executable and dumpbin output.")
    print(f"Client imports: {len(required)}")
    covered = set()
    count = 0
    for obj in sorted(build.glob("*/Release/*.obj")):
        if obj.parent.parent.name.lower() == "dpvs":
            continue
        data = obj.read_bytes()
        if b"@DPVS@@" not in data or not any(name.encode("ascii") in data for name in required):
            continue
        used = references(dump("/symbols", obj)) & required
        if used:
            count += 1
            covered.update(used)
            print(f"{obj.parent.parent.name}/{obj.stem} ({len(used)})")
            for name in sorted(used):
                print("  " + name)
    print(f"Matching objects: {count}, imports accounted for: {len(covered)}/{len(required)}")
    for name in sorted(required - covered):
        print("Unattributed: " + name)


if __name__ == "__main__":
    inventory(BUILD)
