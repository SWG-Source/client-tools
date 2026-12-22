"""Compile the native x86 scene tests and optionally test local building graphs."""
import argparse
import csv
from pathlib import Path
import subprocess
import tempfile

from visibility.run import WORK, graph, records


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--game", type=Path)
    args = parser.parse_args()
    WORK.mkdir(exist_ok=True, parents=True)
    subprocess.run(["cl", "/nologo", "/W4", "/O2", "/MT", "/EHsc",
                    Path(__file__).resolve().with_name("native_scene_test.cpp")],
                   cwd=WORK, check=True)
    command = [WORK / "native_scene_test.exe"]
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run([*command, "--stats-test"], cwd=tmp, check=True)
        with (Path(tmp) / "native-visibility-v2.csv").open(newline="") as stream:
            row, = csv.DictReader(stream)
        keys = ("depth", "coverage", "views", "candidates", "depth_skipped", "small_skipped", "submitted")
        if tuple(int(row[key]) for key in keys) != (1, 1, 1, 7, 2, 1, 4) or int(row["working_set_kib"]) <= 0:
            raise RuntimeError("Invalid native visibility counters")
        coverage = ("size_tested", "non_static", "protected_static", "unstable_mesh", "direct_small", "detail_small")
        if tuple(int(row[key]) for key in coverage) != (5, 2, 1, 0, 0, 1):
            raise RuntimeError("Invalid coverage breakdown")
    data = []
    if args.game:
        command.append("--graphs")
        for name, raw in records(args.game.resolve()):
            n, edges = graph(name, raw)
            data.append(" ".join(map(str, [n, len(edges), *(i for pair in edges for i in pair)])))
    subprocess.run(command, cwd=WORK, input=("\n".join(data) + "\n").encode("ascii"), check=True)


if __name__ == "__main__":
    main()
