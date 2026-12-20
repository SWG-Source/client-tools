"""Check tracked Release inputs and direct imports of the six Win32 outputs."""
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


def check_directx(project, inputs):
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
            if not re.search(r"/lib/10\.[0-9.]+/um/x86/", path):
                errors.append(f"{project}: expected x86 Windows SDK input, found {path}")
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
    allowed = {"D3DXLoadSurfaceFromSurface"}
    if folder.parent.name != "Direct3d9_ffp":
        allowed.add("D3DXCompileShader")
    calls = set(re.findall(r"\bUNDEF\b[^\n]*\|\s+(?:__imp_)?_?(D3DX\w+)", symbols))
    for call in sorted(calls - allowed):
        errors.append(f"{folder}: unexpected D3DX9 reference {call}")
    if calls:
        print(f"{folder.parent.name} remaining D3DX9 calls: {', '.join(sorted(calls))}")
    return errors


def audit():
    logs = list(BUILD.glob("*/Release/**/*.read.*.tlog"))
    errors = []
    client_inputs = set()
    renderer_inputs = {}
    ui_inputs = set()
    for log in logs:
        text = log.read_text(encoding="utf-16")
        if log.name.lower().startswith("link.read.") and log.parents[2].name == "SwgClient":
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
        project = log.parents[2].name
        if project == "swgClientUserInterface" and log.name.lower().startswith("cl.read."):
            ui_inputs.update(text.lower().splitlines())
        if project.startswith("Direct3d9"):
            step = log.name.lower().split(".")[0]
            renderer_inputs.setdefault((project, step), set()).update(text.lower().splitlines())
        match = LEGACY.search(text)
        if match:
            errors.append(f"{log}: possible legacy input {match.group()}")
    print(f"Checked {len(logs)} Release input logs")
    for name, project in OUTPUTS.items():
        folder = BUILD / project / "Release"
        for step in ("cl", "link"):
            if not any(folder in p.parents and p.name.lower().startswith(step + ".read.") for p in logs):
                errors.append(f"{name}: missing {step} input log")
        link_inputs = client_inputs if project == "SwgClient" else renderer_inputs.get((project, "link"), set())
        errors.extend(check_directx(project, link_inputs))
        if project.startswith("Direct3d9"):
            errors.extend(check_renderer_symbols(folder))
            for step, relative in (("cl", "include/jpeglib.h"), ("link", "lib/jpeg-static.lib")):
                expected = BUILD / "vendor145/prefix" / relative
                if str(expected).lower() not in renderer_inputs.get((project, step), set()):
                    errors.append(f"{name}: missing JPEG input {expected}")
        binary = folder / name
        with binary.open("rb") as image:
            image.seek(60)
            image.seek(struct.unpack("<I", image.read(4))[0])
            if image.read(6) != b"PE\0\0\x4c\x01":
                errors.append(f"{name}: expected a Win32 x86 image")
        data = binary.read_bytes()
        lower = data.lower()
        # The compatibility shim resolves this DLL dynamically on older systems.
        if b"unicows.dll" in lower or "unicows.dll".encode("utf-16-le") in lower:
            errors.append(f"{name}: legacy Unicows DLL reference")
        if b"mss32.dll" in lower:
            errors.append(f"{name}: legacy Miles DLL reference")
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
            if LEGACY.search(dll):
                errors.append(f"{name}: legacy dependency {dll}")
        print(f"{name}: {', '.join(imports)}")
    if "SwgClient_r.exe" in OUTPUTS:
        header = BUILD / "vendor145/prefix/include/pcre2.h"
        if str(header).lower() not in ui_inputs:
            errors.append(f"Missing PCRE2 header input {header}")
        for name in ("pcre2-8-static.lib", "libzs.lib", "libxml2s.lib", "swgaudio.lib", "swgmovie.lib", "avformat.lib",
                     "avcodec.lib", "swscale.lib", "avutil.lib"):
            expected = BUILD / "vendor145/prefix/lib" / name
            if str(expected).lower() not in client_inputs:
                errors.append(f"Missing modern static link input {expected}")
    if errors:
        raise SystemExit("\n".join(errors))
    print("No VS2013 markers in tracked inputs or direct DLL imports")


if __name__ == "__main__":
    audit()
