"""Check tracked Release inputs and direct imports of the selected Windows outputs."""
import re
import struct
import subprocess

from package_test import OUTPUTS, ROOT

BUILD = ROOT / "src/compile/win32"
LEGACY = re.compile(
    r"Visual Studio 12\.0|\\v120(?:_xp)?\\|VS2013|vc120|_v120|"
    r"(?:msvc[pr]|mfc[m]?|vcomp|vccorlib|concrt|vcamp)120", re.I)


# The TCG wrapper loaded these at runtime, outside the PE import table.
# Keep the SWGTCG account flag and misc_tcg_card item type valid.
RETIRED_LAUNCHER = re.compile(rb"SWGTCG\.dll|SwgCuiTcgWindow|/pda\.Tcg\b|tcgDirectory\x00", re.I)
RETIRED_LINK = re.compile(
    r"(?:^|[\\/])(?:libEverQuestTCG|libMozilla|lcdui|lgLcd|mss32|binkw32|blat|clientBugReporting|"
    r"OpenMaya[^\\/]*|Foundation|libclient|librpc|libsupp|MFCM?S?80U?D|DejaDLL.Win32|"
    r"VideoCapture_release|ImageCapture_release|AudioCapture|vivox[^\\/]*|zlib|libxml2-win32-[a-z]+|xpcom|xul|qt-mt334|QtCore[d]?4|QtGui[d]?4)\.lib$",
    re.I | re.M)


def check_directx(project, inputs, arch="x86"):
    if project == "SwgClient":
        required = {"dinput8.lib", "dxguid.lib"}
    elif project.startswith("Direct3d9"):
        required = {"d3d9.lib", "ddraw.lib", "dxguid.lib"}
    else:
        return []
    errors = []
    for path in inputs:
        path = path.lower().replace("\\", "/")
        name = path.rsplit("/", 1)[-1]
        if name in {"dinput8.lib", "dxguid.lib", "d3d9.lib", "ddraw.lib"}:
            if not re.search(rf"/lib/10\.[0-9.]+/um/{arch}/", path):
                errors.append(f"{project}: expected {arch} Windows SDK input, found {path}")
            required.discard(name)
    return errors + [f"{project}: missing Windows SDK input {lib}" for lib in sorted(required)]


def check_renderer_symbols(folder):
    # D3DX9 is static, so its utility functions are invisible in DLL import lists.
    obj = folder / "Direct3d9.obj"
    if not obj.is_file():
        return [f"{obj}: missing renderer object"]
    symbols = subprocess.check_output(["dumpbin", "/nologo", "/symbols", *sorted(folder.glob("*.obj"))],
                                      text=True, errors="replace")
    if "writeScreenshotJpeg" not in symbols or "WriteTGA" not in symbols:
        return [f"{obj}: missing screenshot writer symbols"]
    retired = re.findall(r"\b_?D3DXSave(?:Texture|Surface)ToFile[AW]?", symbols)
    errors = [f"{obj}: retired image export {symbol}" for symbol in sorted(set(retired))]
    if re.search(r"\b_?D3DXCreateMesh(?:FVF)?(?:@\d+)?\b", symbols):
        errors.append(f"{obj}: legacy D3DX mesh creation")
    # Inspect undefined C entry points across all renderer translation units.
    calls = set(re.findall(r"\bUNDEF\b[^\n]*\|\s+(?:__imp_)?_?(D3DX\w+)", symbols))
    for call in sorted(calls):
        errors.append(f"{folder}: unexpected D3DX9 reference {call}")
    return errors


def check_dpvs(client_inputs):
    """Check the Release link input and named C++ imports, not object layout."""
    folder = BUILD / "dpvs/Release"
    expected = (folder / "dpvs.lib").as_posix().lower()
    libraries = {line.replace("\\", "/").lower() for line in client_inputs
                 if re.search(r"(?:^|[\\/])dpvs\.lib$", line, re.I)}
    if libraries != {expected}:
        return [f"Expected only the local dpvs.lib at {expected}, found {sorted(libraries)}"]

    client = BUILD / "SwgClient/Release/SwgClient_r.exe"
    imports = subprocess.check_output(["dumpbin", "/nologo", "/imports:dpvs.dll", client],
                                      text=True, errors="replace")
    exports = subprocess.check_output(["dumpbin", "/nologo", "/exports", folder / "dpvs.dll"],
                                      text=True, errors="replace")
    # Import rows start with a hexadecimal hint. Export rows add ordinal and RVA.
    # Compare decorated names verbatim, including calling convention and parameter types.
    required = set(re.findall(r"^[ \t]*[\da-fA-F]+[ \t]+(\?\S+)", imports, re.M))
    provided = set(re.findall(r"^[ \t]*\d+[ \t]+[\da-fA-F]+[ \t]+[\da-fA-F]+[ \t]+(\?\S+)", exports, re.M))
    if not required or not provided:
        return ["No named dPVS C++ imports or exports parsed"]
    missing = required - provided
    if missing:
        return [f"dpvs.dll missing client import {name}" for name in sorted(missing)]
    print(f"dpvs.dll: matched {len(required)} client imports against {len(provided)} named C++ exports")
    return []


def audit(native=False, x64=False):
    if x64 and not native:
        raise ValueError("x64 requires native visibility")
    build = ROOT / "src/compile/x64" if x64 else BUILD
    arch = "x64" if x64 else "x86"
    outputs = {k: v for k, v in OUTPUTS.items() if not native or k != "dpvs.dll"}
    logs = list(build.glob("*/Release/**/*.read.*.tlog"))
    errors = []
    client_inputs = set()
    renderer_inputs = {}
    ui_inputs = set()
    for log in logs:
        text = log.read_text(encoding="utf-16")
        if log.name.lower().startswith("link.read.") and log.relative_to(build).parts[0] == "SwgClient":
            client_inputs.update(line.lower() for line in text.splitlines())
            retired = RETIRED_LINK.search(text)
            if retired:
                errors.append(f"{log}: retired link input {retired.group()}")
        if re.search(r"[\\/]external[\\/]3rd[\\/]library[\\/]bink[\\/]", text, re.I):
            errors.append(f"{log}: legacy Bink SDK input")
        if re.search(r"[\\/]external[\\/]3rd[\\/]library[\\/]miles(?:-7\.2e)?[\\/]", text, re.I):
            errors.append(f"{log}: legacy Miles SDK input")
        if re.search(r"[\\/]external[\\/]3rd[\\/]library[\\/]libjpeg[\\/]", text, re.I):
            errors.append(f"{log}: legacy JPEG input")
        if re.search(r"[\\/]external[\\/]3rd[\\/]library[\\/]pcre[\\/]|[\\/]libpcre\.a$", text, re.I | re.M):
            errors.append(f"{log}: legacy PCRE input")
        if re.search(r"(?:^|[\\/])dxerr9\.(?:lib|h)$", text, re.I | re.M):
            errors.append(f"{log}: legacy DXErr9 input")
        if re.search(r"(?:^|[\\/])unicows\.lib$", text, re.I | re.M):
            errors.append(f"{log}: legacy Unicows library")
        if re.search(r"[\\/]external[\\/]3rd[\\/]library[\\/]videocapture[\\/]", text, re.I):
            errors.append(f"{log}: legacy capture SDK input")
        project = log.relative_to(build).parts[0]
        if project == "swgClientUserInterface" and log.name.lower().startswith("cl.read."):
            ui_inputs.update(text.lower().splitlines())
        if project.startswith("Direct3d9"):
            step = log.name.lower().split(".")[0]
            renderer_inputs.setdefault((project, step), set()).update(text.lower().splitlines())
        if re.search(r"(?:^|[\\/])d3dx9(?:d|_\d+)?\.lib$", text, re.I | re.M):
            errors.append(f"{log}: legacy D3DX9 library")
        match = LEGACY.search(text)
        if match:
            errors.append(f"{log}: possible legacy input {match.group()}")
    print(f"Checked {len(logs)} Release input logs")
    for name, project in outputs.items():
        folder = build / project / "Release"
        for step in ("cl", "link"):
            if not any(folder in p.parents and p.name.lower().startswith(step + ".read.") for p in logs):
                errors.append(f"{name}: missing {step} input log")
        link_inputs = client_inputs if project == "SwgClient" else renderer_inputs.get((project, "link"), set())
        errors.extend(check_directx(project, link_inputs, arch))
        if project.startswith("Direct3d9"):
            errors.extend(check_renderer_symbols(folder / "obj" if x64 else folder))
            for step, relative in (("cl", "include/jpeglib.h"), ("link", "lib/jpeg-static.lib")):
                expected = build / "vendor145/prefix" / relative
                if str(expected).lower() not in renderer_inputs.get((project, step), set()):
                    errors.append(f"{name}: missing JPEG input {expected}")
        binary = folder / name
        with binary.open("rb") as image:
            image.seek(60)
            image.seek(struct.unpack("<I", image.read(4))[0])
            if image.read(6) != b"PE\0\0" + struct.pack("<H", 0x8664 if x64 else 0x14c):
                expected = "Win64 AMD64" if x64 else "Win32 x86"
                errors.append(f"{name}: expected a {expected} image")
        data = binary.read_bytes()
        lower = data.lower()
        if native and (b"dpvs.dll" in lower or "dpvs.dll".encode("utf-16-le") in lower):
            errors.append(f"{name}: unexpected dPVS dependency in native build")
        # The compatibility shim resolves this DLL dynamically on older systems.
        if b"unicows.dll" in lower or "unicows.dll".encode("utf-16-le") in lower:
            errors.append(f"{name}: legacy Unicows DLL reference")
        if b"mss32.dll" in lower:
            errors.append(f"{name}: legacy Miles DLL reference")
        for retired_dll in ("blat.dll", "blat.exe", "vivoxsdk.dll", "swgtcg.dll"):
            if any(retired_dll.encode(enc) in lower for enc in ("ascii", "utf-16-le")):
                errors.append(f"{name}: retired runtime reference {retired_dll}")
        if project == "SwgClient":
            if b"binkw32.dll" in lower:
                errors.append(f"{name}: legacy Bink DLL reference")
            if RETIRED_LAUNCHER.search(data):
                errors.append(f"{name}: old TCG launcher found")
            if re.search(rb"vivoxsdk\.dll|mail\.station\.sony\.com", data, re.I):
                errors.append(f"{name}: retired voice or email service found")
        report = subprocess.check_output(
            ["dumpbin", "/nologo", "/dependents", binary],
            text=True, errors="replace")
        imports = re.findall(r"^\s*([\w.-]+\.dll)\s*$", report, re.I | re.M)
        if not imports:
            errors.append(f"{name}: no DLL imports parsed")
        for dll in imports:
            if re.match(r"(?:lib)?(?:turbo)?jpeg[^.]*\.dll$", dll, re.I):
                errors.append(f"{name}: expected static JPEG, found {dll}")
            if re.match(r"(?:lib)?pcre.*\.dll$", dll, re.I):
                errors.append(f"{name}: expected static PCRE2, found {dll}")
            if re.fullmatch(r"(?:avcodec|avformat|avutil|swscale|swresample)(?:-\d+)?\.dll", dll, re.I):
                errors.append(f"{name}: expected static FFmpeg, found {dll}")
            if LEGACY.search(dll):
                errors.append(f"{name}: legacy dependency {dll}")
        print(f"{name}: {', '.join(imports)}")
    if "SwgClient_r.exe" in OUTPUTS:
        header = build / "vendor145/prefix/include/pcre2.h"
        if str(header).lower() not in ui_inputs:
            errors.append(f"Missing PCRE2 header input {header}")
        for name in ("pcre2-8-static.lib", "libzs.lib", "libxml2s.lib", "swgaudio.lib", "swgmovie.lib", "avformat.lib",
                     "avcodec.lib", "swscale.lib", "swresample.lib", "avutil.lib"):
            expected = build / "vendor145/prefix/lib" / name
            if str(expected).lower() not in client_inputs:
                errors.append(f"Missing modern static link input {expected}")
    if native:
        if any(p.replace("\\", "/").split("/")[-1] == "dpvs.lib" for p in client_inputs):
            errors.append("Native client still links dpvs.lib")
        library = build / "clientGraphics/Release/clientGraphics.lib"
        listing = subprocess.check_output(["lib", "/nologo", "/list", library], text=True).lower()
        if "nativescene.obj" not in listing or any(name in listing for name in
                ("dpvsvisibilitycamera.obj", "renderworldcommander.obj", "renderworldservices.obj")):
            errors.append("Expected only the native camera provider")
    if "dpvs.dll" in outputs and "SwgClient_r.exe" in outputs:
        errors.extend(check_dpvs(client_inputs))
    if errors:
        raise SystemExit("\n".join(errors))
    print("No VS2013 markers in tracked inputs or direct DLL imports")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--native-scene", action="store_true")
    parser.add_argument("--x64", action="store_true")
    args = parser.parse_args()
    audit(native=args.native_scene, x64=args.x64)
