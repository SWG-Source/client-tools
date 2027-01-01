"""Stream every music/sample/sound .wav/.mp3 listed in the game's sku*_client.toc to stdout in
Heron's audiotest framing (<u32 size><bytes>..., then 0). Heron's audiotest.py entries()
plus player_music/ (the band pieces) and voice/; read-only on the game folder. Usage: feed_archive_audio.py <game> | <test command>"""
import struct, sys, zlib
from pathlib import Path

def entries(game):
    for index in sorted(game.glob("sku*_client.toc")):
        with index.open("rb") as toc:
            tag, version, tc, nc, _, _, count, ts, ns, _, _, fs = struct.unpack("<4s4s4B6I", toc.read(36))
            if tag != b" COT" or version != b"1000":
                raise ValueError("Expected a SWG v1 TOC")
            trees = toc.read(fs).split(b"\0")
            table, names = toc.read(ts), toc.read(ns)
            if tc: table = zlib.decompress(table)
            if nc: names = zlib.decompress(names)
        if len(table) != count*24:
            raise ValueError("TOC count mismatch")
        for name, row in zip(names.split(b"\0"), struct.iter_unpack("<BBH5I", table)):
            compression, _, tree, _, _, offset, size, packed = row
            if size and name.startswith((b"music/", b"player_music/", b"sample/", b"sound/", b"voice/")) and name.endswith((b".wav", b".mp3")):
                path = (game / trees[tree].decode("ascii")).resolve()
                if path.parent != game or size > 32*1024*1024:
                    raise ValueError(name)
                yield path, offset, size, compression, packed, name

def main():
    game = Path(sys.argv[1]).resolve()
    rows = sorted(entries(game))
    if not rows: raise SystemExit("No game audio found")
    out = sys.stdout.buffer
    kinds = {}
    for path, offset, size, compression, packed, name in rows:
        with path.open("rb") as f:
            f.seek(offset)
            data = zlib.decompress(f.read(packed)) if compression else f.read(size)
        if len(data) != size: raise ValueError(name)
        k = name.rsplit(b".", 1)[1].decode(); kinds[k] = kinds.get(k, 0) + 1
        out.write(struct.pack("<I", size)); out.write(data)
    out.write(struct.pack("<I", 0)); out.flush()
    print("fed %d inputs %s" % (len(rows), kinds), file=sys.stderr)

if __name__ == "__main__":
    main()
