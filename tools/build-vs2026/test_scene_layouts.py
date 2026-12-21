"""Compile the native x86 scene tests and optionally test local building graphs."""
import argparse
from pathlib import Path
import subprocess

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
    data = []
    if args.game:
        command.append("--graphs")
        for name, raw in records(args.game.resolve()):
            n, edges = graph(name, raw)
            data.append(" ".join(map(str, [n, len(edges), *(i for pair in edges for i in pair)])))
    subprocess.run(command, cwd=WORK, input=("\n".join(data) + "\n").encode("ascii"), check=True)


if __name__ == "__main__":
    main()
