"""Check BMP screenshots from a VS2026 x86 developer prompt with Direct3D 9."""
from pathlib import Path
import struct
import subprocess
import tempfile

from vendor import ROOT, CACHE


def check(path, pixels):
    data = path.read_bytes()
    header = struct.unpack_from("<2sI4xIIiiHHI", data)
    if header != (b"BM", len(data), 54, 40, 5, 3, 1, 32, 0) or data[54:114] != pixels:
        raise ValueError(f"Incorrect BMP header or pixels in {path.name}")
    print(f"{path.name} passed")


def main():
    renderer = ROOT / "src/engine/client/application/Direct3d9/src/win32"
    dx = ROOT / "src/external/3rd/library/directx9"
    CACHE.mkdir(parents=True, exist_ok=True)
    subprocess.run(["cl", "/nologo", "/O2", "/MT", "/EHsc", "/I" + str(renderer),
                    "/I" + str(dx / "include"), Path(__file__).with_suffix(".cpp").resolve(),
                    "/link", dx / "lib/d3dx9.lib", "d3d9.lib", "advapi32.lib", "user32.lib",
                    "gdi32.lib", "legacy_stdio_definitions.lib"], cwd=CACHE, check=True)
    with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
        folder = Path(tmp)
        subprocess.run([CACHE / "bmptest.exe"], cwd=folder, check=True)
        pixels = bytes(c for y in (3, 2, 1) for x in range(2, 7)
                       for c in (x + y, 20 * y, 10 * x, 40 + x))
        for name in ("a.bmp", "x.bmp"):
            check(folder / name, pixels)
            if (folder / name).read_bytes() != (folder / ("ref-" + name)).read_bytes():
                raise ValueError(f"{name} differs from D3DX9")
        check(folder / "target.bmp", bytes.fromhex("563412ff") * 15)
        if (folder / "msaa.bmp").exists():
            check(folder / "msaa.bmp", bytes.fromhex("563412ff") * 15)


if __name__ == "__main__":
    main()
