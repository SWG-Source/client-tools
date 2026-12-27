"""Build pinned dependencies for the active VS target locally. No installers or system PATH changes."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
TARGET = "x64" if os.getenv("VSCMD_ARG_TGT_ARCH") == "x64" else "win32"
CACHE = ROOT / "src/compile" / TARGET / "vendor145"
PREFIX = CACHE / "prefix"
JPEG = (
    "https://github.com/libjpeg-turbo/libjpeg-turbo/releases/download/3.2.2/libjpeg-turbo-3.2.2.tar.gz",
    "6d47c2b56790451c118a7a5d6a905c7a0f0ca51ba7adeaf5321f576d95ed385a",
    ["ENABLE_SHARED", "WITH_CRT_DLL", "WITH_SIMD", "WITH_TOOLS", "WITH_TESTS", "WITH_TURBOJPEG"],
)
PCRE2 = (
    "https://github.com/PCRE2Project/pcre2/releases/download/pcre2-10.50/pcre2-10.50.tar.gz",
    "6b82c13aec938cc8187e31d067277160ebd2262524c3ecd2dbf392511d623e4d",
    ["BUILD_SHARED_LIBS", "PCRE2_BUILD_PCRE2GREP", "PCRE2_BUILD_TESTS", "PCRE2_SUPPORT_JIT"],
)
PACKAGES = [
    PCRE2,
    JPEG,
    ("https://zlib.net/zlib-1.4.tar.gz",
     "02dd159783677a749c04adbdd02b55b8a2bcc7e054f51b76b549199a916ad584",
     ["BUILD_SHARED_LIBS", "ZLIB_BUILD_SHARED", "ZLIB_BUILD_TESTING"]),
    ("https://download.gnome.org/sources/libxml2/2.15/libxml2-2.15.4.tar.xz",
     "98087fd181d9070724f3fbc65c7377db03038eb92bd882374daff44940138821",
     ["BUILD_SHARED_LIBS"] + ["LIBXML2_WITH_" + name for name in
      ("DOCS", "HTTP", "ICONV", "ICU", "MODULES", "PROGRAMS", "PYTHON", "TESTS")]),
]


def download(url, digest):
    filename = url.rsplit("/", 1)[1]
    archive = CACHE / filename
    if not archive.is_file():
        with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
            download = Path(tmp) / filename
            with urllib.request.urlopen(url, timeout=90) as response, download.open("wb") as f:
                shutil.copyfileobj(response, f)
            if hashlib.sha256(download.read_bytes()).hexdigest() != digest:
                raise RuntimeError(f"Checksum mismatch for {filename}")
            download.replace(archive)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
        raise RuntimeError(f"Checksum mismatch for {archive}")
    return archive


def sources(url, digest):
    archive = download(url, digest)
    source = CACHE / archive.name.split(".tar.")[0]
    if not source.exists():
        with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
            with tarfile.open(archive) as tar:
                tar.extractall(tmp, filter="data")
            (Path(tmp) / source.name).rename(source)
    return source


def build(packages=PACKAGES):
    base = Path(os.environ["VSINSTALLDIR"]) / "Common7/IDE/CommonExtensions/Microsoft/CMake"
    cmake = base / "CMake/bin/cmake.exe"
    ninja = base / "Ninja/ninja.exe"
    if not cmake.is_file() or not ninja.is_file():
        raise SystemExit("Select C++ CMake tools for Windows in VS2026 Desktop development with C++.")
    CACHE.mkdir(parents=True, exist_ok=True)
    for url, digest, disabled in packages:
        source = sources(url, digest)
        out = CACHE / (source.name + "-build")
        subprocess.run([cmake, "-S", source, "-B", out, "-G", "Ninja",
                        f"-DCMAKE_MAKE_PROGRAM={ninja.as_posix()}",
                        "-DCMAKE_C_COMPILER=cl", "-DCMAKE_BUILD_TYPE=Release",
                        "-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded",
                        f"-DCMAKE_INSTALL_PREFIX={PREFIX.as_posix()}",
                        *[f"-D{name}=OFF" for name in disabled]], check=True)
        subprocess.run([cmake, "--build", out, "--parallel", "8"], check=True)
        subprocess.run([cmake, "--install", out], check=True)


def test_jpeg():
    encoder = ROOT / "src/engine/client/application/Direct3d9/src/win32/ScreenshotJpeg.c"
    with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
        subprocess.run(["cl", "/nologo", "/O2", "/MT", "/I" + str(PREFIX / "include"),
                        Path(__file__).with_name("jpegtest.c").resolve(), encoder,
                        "/link", PREFIX / "lib/jpeg-static.lib"], cwd=tmp, check=True)
        subprocess.run([Path(tmp) / "jpegtest.exe"], cwd=tmp, check=True)


def test_regex():
    parser = ROOT / "src/game/client/library/swgClientUserInterface/src/shared/parser"
    with tempfile.TemporaryDirectory(dir=CACHE, ignore_cleanup_errors=True) as tmp:
        subprocess.run(["cl", "/nologo", "/O2", "/MT", "/EHsc", "/DSWG_PCRE2",
                        "/I" + str(PREFIX / "include"), "/I" + str(parser),
                        Path(__file__).with_name("regextest.cpp").resolve(),
                        "/link", PREFIX / "lib/pcre2-8-static.lib"], cwd=tmp, check=True)
        subprocess.run([Path(tmp) / "regextest.exe"], cwd=tmp, check=True)


def test_surfaces():
    renderer = ROOT / "src/engine/client/application/Direct3d9/src/win32"
    dx = ROOT / "src/external/3rd/library/directx9"
    CACHE.mkdir(parents=True, exist_ok=True)
    subprocess.run(["cl", "/nologo", "/O2", "/MT", "/EHsc", "/I" + str(renderer),
                    "/I" + str(dx / "include"), Path(__file__).with_name("surfacecopytest.cpp").resolve(),
                    "/link", "d3d9.lib", dx / "lib/d3dx9.lib", "advapi32.lib", "user32.lib",
                    "gdi32.lib", "legacy_stdio_definitions.lib"], cwd=CACHE, check=True)
    subprocess.run([CACHE / "surfacecopytest.exe"], cwd=CACHE, check=True)


def test_vertex_assembly():
    renderer = ROOT / "src/engine/client/application/Direct3d9/src/win32"
    dx = ROOT / "src/external/3rd/library/directx9"
    CACHE.mkdir(parents=True, exist_ok=True)
    subprocess.run(["cl", "/nologo", "/O2", "/MT", "/EHsc", "/I" + str(renderer),
                    "/I" + str(dx / "include"), Path(__file__).with_name("vertexassemblytest.cpp").resolve(),
                    "/link", dx / "lib/d3dx9.lib", "advapi32.lib", "user32.lib",
                    "gdi32.lib", "legacy_stdio_definitions.lib"], cwd=CACHE, check=True)
    subprocess.run([CACHE / "vertexassemblytest.exe"], cwd=CACHE, check=True)


def test_matrix():
    renderer = ROOT / "src/engine/client/application/Direct3d9/src/win32"
    dx = ROOT / "src/external/3rd/library/directx9"
    CACHE.mkdir(parents=True, exist_ok=True)
    subprocess.run(["cl", "/nologo", "/O2", "/MT", "/EHsc", "/fp:precise",
                    "/I" + str(renderer), "/I" + str(dx / "include"),
                    Path(__file__).with_name("matrixtest.cpp").resolve(),
                    "/link", dx / "lib/d3dx9.lib", "advapi32.lib"], cwd=CACHE, check=True)
    subprocess.run([CACHE / "matrixtest.exe"], cwd=CACHE, check=True)


def test_native_renderer():
    renderer = ROOT / "src/engine/client/application/Direct3d9/src/win32"
    CACHE.mkdir(parents=True, exist_ok=True)
    subprocess.run(["cl", "/nologo", "/O2", "/MT", "/EHsc", "/fp:precise",
                    "/I" + str(renderer), Path(__file__).with_name("native_renderer_test.cpp").resolve()],
                   cwd=CACHE, check=True)
    subprocess.run([CACHE / "native_renderer_test.exe"], cwd=CACHE, check=True)


def test():
    test_native_renderer()
    test_regex()
    test_jpeg()
    with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
        subprocess.run(["cl", "/nologo", "/O2", "/MT", "/EHsc", "/DLIBXML_STATIC",
                        "/I" + str(PREFIX / "include"), "/I" + str(PREFIX / "include/libxml2"),
                        Path(__file__).with_name("vendortest.cpp").resolve(),
                        "/link", PREFIX / "lib/libzs.lib", PREFIX / "lib/libxml2s.lib",
                        "ws2_32.lib", "bcrypt.lib"], cwd=tmp, check=True)
        subprocess.run([Path(tmp) / "vendortest.exe"], cwd=tmp, check=True)


if __name__ == "__main__":
    build()
    test()
