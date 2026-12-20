"""Run the muted movie regression against a local game copy without extracting assets."""
import argparse
from pathlib import Path
import struct
import subprocess
import zlib

from vendor import CACHE, PREFIX


def entries(game):
    # SWG TOC v1 stores name lengths in the on-disk fileNameOffset field.
    with (game / "sku0_client.toc").open("rb") as toc:
        tag, version, tc, nc, _, _, count, ts, ns, _, _, fs = struct.unpack("<4s4s4B6I", toc.read(36))
        if tag != b" COT" or version != b"1000":
            raise ValueError("Expected a SWG v1 TOC")
        trees = toc.read(fs).split(b"\0")
        table, names = toc.read(ts), toc.read(ns)
        if tc:
            table = zlib.decompress(table)
        if nc:
            names = zlib.decompress(names)
    if len(table) != count * 24:
        raise ValueError("Entry count mismatch")
    for name, row in zip(names.split(b"\0"), struct.iter_unpack("<BBH5I", table)):
        if not name.lower().endswith(b".bik"):
            continue
        compression, _, index, _, _, offset, size, _ = row
        path = Path(trees[index].decode("ascii"))
        if compression or not size or path.name != str(path) or not (game / path).is_file():
            raise ValueError(f"Unsupported movie entry {name!r}")
        yield f"{path} {offset} {size} {name.decode('ascii')}\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("game", type=Path)
    game = parser.parse_args().game.resolve()
    rows = list(entries(game))
    if len(rows) != 13:
        raise ValueError(f"Expected 13 baseline movies, got {len(rows)}")
    out = CACHE / "ffmpeg-build"
    libs = [PREFIX / "lib" / (n + ".lib")
            for n in ("swgmovie", "avformat", "avcodec", "swscale", "swresample", "avutil")]
    subprocess.run(["cl", "/nologo", "/MT", "/O2", "/EHsc", "/D_CRT_SECURE_NO_WARNINGS",
                    Path(__file__).resolve().with_suffix(".cpp"), *libs,
                    "winmm.lib", "user32.lib", "ole32.lib", "bcrypt.lib"],
                   cwd=out, check=True)
    subprocess.run([out / "movietest.exe"], cwd=game, input="".join(rows).encode("ascii"), check=True)


if __name__ == "__main__":
    main()
