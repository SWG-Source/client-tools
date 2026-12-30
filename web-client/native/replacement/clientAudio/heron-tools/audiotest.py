"""Test the private Win32 audio backend against the baseline game archive indexes."""
import argparse
from pathlib import Path
import struct
import subprocess
import zlib

from vendor import CACHE, PREFIX


def entries(game):
    for index in sorted(game.glob("sku*_client.toc")):
        with index.open("rb") as toc:
            tag, version, tc, nc, _, _, count, ts, ns, _, _, fs = struct.unpack("<4s4s4B6I", toc.read(36))
            if tag != b" COT" or version != b"1000":
                raise ValueError("Expected a SWG v1 TOC")
            trees = toc.read(fs).split(b"\0")
            table, names = toc.read(ts), toc.read(ns)
            if tc:
                table = zlib.decompress(table)
            if nc:
                names = zlib.decompress(names)
        if len(table) != count*24:
            raise ValueError("TOC count mismatch")
        for name, row in zip(names.split(b"\0"), struct.iter_unpack("<BBH5I", table)):
            compression, _, tree, _, _, offset, size, packed = row
            if size and name.startswith((b"music/", b"sample/", b"sound/")) and name.endswith((b".wav", b".mp3")):
                path = (game / trees[tree].decode("ascii")).resolve()
                if path.parent != game or size > 32*1024*1024:
                    raise ValueError(name)
                yield path, offset, size, compression, packed, name


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("game", type=Path)
    game = parser.parse_args().game.resolve()
    rows = sorted(entries(game))
    if not rows:
        raise ValueError("No game audio found")
    subprocess.run(["cl", "/nologo", "/MT", "/O2", "/EHsc", Path(__file__).with_suffix(".cpp").resolve(),
                    PREFIX / "lib/swgaudio.lib", "winmm.lib", "ole32.lib", "user32.lib"],
                   cwd=CACHE, check=True)
    with (CACHE / "audio-inputs.txt").open("w") as manifest:
        for i, row in enumerate(rows):
            print(i, row[-1].decode("ascii"), file=manifest)
    with subprocess.Popen([CACHE / "audiotest.exe"], stdin=subprocess.PIPE, cwd=CACHE) as proc:
        for path, offset, size, compression, packed, name in rows:
            with path.open("rb") as f:
                f.seek(offset)
                data = zlib.decompress(f.read(packed)) if compression else f.read(size)
            if len(data) != size:
                raise ValueError(name)
            proc.stdin.write(struct.pack("<I", size))
            proc.stdin.write(data)
        proc.stdin.close()
        raise SystemExit(proc.wait())


if __name__ == "__main__":
    main()
