"""Build pinned Win32 dependencies locally. No installers or system PATH changes."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "src/compile/win32/vendor145"
PREFIX = CACHE / "prefix"
PACKAGES = [
    ("https://zlib.net/zlib-1.4.tar.gz",
     "02dd159783677a749c04adbdd02b55b8a2bcc7e054f51b76b549199a916ad584",
     ["ZLIB_BUILD_SHARED", "ZLIB_BUILD_TESTING"]),
    ("https://download.gnome.org/sources/libxml2/2.15/libxml2-2.15.4.tar.xz",
     "98087fd181d9070724f3fbc65c7377db03038eb92bd882374daff44940138821",
     ["LIBXML2_WITH_" + name for name in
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


def build():
    base = Path(os.environ["VSINSTALLDIR"]) / "Common7/IDE/CommonExtensions/Microsoft/CMake"
    cmake = base / "CMake/bin/cmake.exe"
    ninja = base / "Ninja/ninja.exe"
    if not cmake.is_file() or not ninja.is_file():
        raise SystemExit("Select C++ CMake tools for Windows in VS2026 Desktop development with C++.")
    CACHE.mkdir(parents=True, exist_ok=True)
    for url, digest, disabled in PACKAGES:
        source = sources(url, digest)
        out = CACHE / (source.name + "-build")
        subprocess.run([cmake, "-S", source, "-B", out, "-G", "Ninja",
                        f"-DCMAKE_MAKE_PROGRAM={ninja.as_posix()}",
                        "-DCMAKE_C_COMPILER=cl", "-DCMAKE_BUILD_TYPE=Release",
                        "-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded",
                        "-DBUILD_SHARED_LIBS=OFF", f"-DCMAKE_INSTALL_PREFIX={PREFIX.as_posix()}",
                        *[f"-D{name}=OFF" for name in disabled]], check=True)
        subprocess.run([cmake, "--build", out, "--parallel", "8"], check=True)
        subprocess.run([cmake, "--install", out], check=True)


def test():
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
