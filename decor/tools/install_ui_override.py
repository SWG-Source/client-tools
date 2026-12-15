"""Install (or remove) the decoration mode UI page into a client folder.

The client loads one root UI file, ui/ui_root.ui, which pulls in every page
with <include> lines. Decoration mode needs one more include, so this script:

  1. reads the stock ui/ui_root.ui out of the client's sku*_client.toc archives
     (it is SOE data, so it is extracted at install time, never kept in git),
  2. adds  <include>ui_decoration.inc</include>  after the structure placement
     include,
  3. writes it and decor/ui_decoration.inc into <client>/<override>/ui/.

The override folder must be a [SharedFile] searchPath with a higher priority
than the TOCs (the test client has searchPath_00_4=custom_override).

Usage:
  python -I install_ui_override.py <client folder> [--override custom_override] [--uninstall]
"""

import argparse
import os
import shutil
import struct
import sys
import zlib

INCLUDE_LINE = "\t<include>ui_decoration.inc</include>"
ANCHOR = "<include>ui_structure_placement.inc</include>"


def read_from_tocs(client_dir, wanted):
    """Return the bytes of `wanted` from the highest-priority TOC that has it."""
    found = None
    for sku in range(4):
        toc_path = os.path.join(client_dir, "sku%d_client.toc" % sku)
        if not os.path.isfile(toc_path):
            continue
        data = open(toc_path, "rb").read()
        header = struct.unpack_from("<4s4s4B6I", data, 0)
        count, size_toc, size_names, _unused, tree_count, size_tree_names = header[6:]
        pos = 36
        trees = data[pos:pos + size_tree_names].split(b"\0")[:tree_count]
        pos += size_tree_names
        toc = data[pos:pos + size_toc]
        pos += size_toc
        names = data[pos:pos + size_names]
        name_pos = 0
        for i in range(count):
            comp, _u, tree, _crc, name_len, offset, length, comp_len = struct.unpack_from("<BBHIIIII", toc, i * 24)
            name = names[name_pos:name_pos + name_len].decode("latin1")
            name_pos += name_len + 1
            if name == wanted:
                found = (trees[tree].decode("latin1"), comp, offset, length, comp_len)
    if not found:
        raise SystemExit("%s not found in %s/sku*_client.toc" % (wanted, client_dir))
    tree_name, comp, offset, length, comp_len = found
    with open(os.path.join(client_dir, tree_name), "rb") as f:
        f.seek(offset)
        raw = f.read(comp_len if comp else length)
    return zlib.decompress(raw) if comp else raw


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("client_dir")
    parser.add_argument("--override", default="custom_override")
    parser.add_argument("--uninstall", action="store_true")
    args = parser.parse_args()

    ui_dir = os.path.join(args.client_dir, args.override, "ui")
    root_out = os.path.join(ui_dir, "ui_root.ui")
    inc_out = os.path.join(ui_dir, "ui_decoration.inc")

    if args.uninstall:
        for path in (root_out, inc_out):
            if os.path.isfile(path):
                os.remove(path)
                print("removed", path)
        return

    stock = read_from_tocs(args.client_dir, "ui/ui_root.ui").decode("latin1")
    if INCLUDE_LINE.strip() in stock:
        patched = stock
    else:
        anchor_at = stock.find(ANCHOR)
        if anchor_at < 0:
            raise SystemExit("anchor include not found in stock ui_root.ui")
        line_end = stock.index("\n", anchor_at) + 1
        newline = "\r\n" if stock[line_end - 2:line_end] == "\r\n" else "\n"
        patched = stock[:line_end] + INCLUDE_LINE + newline + stock[line_end:]

    os.makedirs(ui_dir, exist_ok=True)
    with open(root_out, "w", encoding="latin1", newline="") as f:
        f.write(patched)
    here = os.path.dirname(os.path.abspath(__file__))
    shutil.copyfile(os.path.join(here, "..", "ui_decoration.inc"), inc_out)
    print("wrote", root_out)
    print("wrote", inc_out)


if __name__ == "__main__":
    sys.exit(main())
