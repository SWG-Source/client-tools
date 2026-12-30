"""Compile the checked-out Web Client with Linux tools (WSL2 on Windows)."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "web-client"
CLIENT = ("SwgClient.mjs", "SwgClient.wasm")


class BuildError(Exception):
    pass


# Keep the Git stream binary and preserve modes and LF even from an NTFS
# checkout. Nothing in the Windows build tree is used as a Linux compiler
# cache. Only the two requested, already validated file pairs can come back.
RUNNER = r"""
set -eo pipefail
umask 077
exec 3>&1 1>&2
work=$(mktemp -d "$HOME/swg-web.XXXXXXXX")
cleanup() {
    # build-all.sh makes published library sets read-only. Restore directory
    # permissions inside this private build only. Never follow overlay links.
    find "$work" -type d ! -perm -0200 -exec chmod u+w -- {} +
    rm -rf -- "$work"
}
trap cleanup EXIT
cd "$work"
tar -xf -
export EMSDK="$1" JOBS="$2"
if [ "$EMSDK" = - ]; then export EMSDK="$HOME/emsdk"; fi
if [ ! -f "$EMSDK/emsdk_env.sh" ]; then
    echo "Activate Emscripten 7.0.5 in Linux at ~/emsdk or set SWG_WEB_EMSDK to its Linux path."
    exit 2
fi
source "$EMSDK/emsdk_env.sh"
export PATH="$(dirname "$EMSDK_NODE"):$EMSDK/upstream/bin:$PATH"
set -u
npm run build:web -- --check
if [ "$4" = multi ]; then npm run build:web -- --check --shared-gpu; fi
if [ "$3" = check ]; then exit 0; fi
npm run build:web
files=(native-app/SwgClient.{mjs,wasm})
if [ "$4" = multi ]; then
    npm run build:web -- --shared-gpu
    files+=(native-app-multi/SwgClient.{mjs,wasm})
fi
tar -cf - "${files[@]}" >&3
"""


def command(multi, check):
    windows = sys.platform == "win32"
    if not windows and sys.platform != "linux":
        raise BuildError("Use Windows with WSL2 or Linux.")
    shell = ["wsl.exe", "--exec", "bash"] if windows else ["bash"]
    if not shutil.which(shell[0]):
        raise BuildError("Install WSL2 and a Linux distribution." if windows else "Install Bash.")
    sdk = os.getenv("SWG_WEB_EMSDK") or ("" if windows else os.getenv("EMSDK", ""))
    return [*shell, "-c", RUNNER, "build-web", sdk or "-", os.getenv("JOBS") or "8",
            "check" if check else "compile", "multi" if multi else "solo"]


def web_tree():
    # Building an older commit underneath a modified launcher is surprising.
    tree = subprocess.check_output(["git", "rev-parse", "--verify", "HEAD:web-client"], cwd=ROOT,
                                   text=True).strip()
    if subprocess.run(["git", "diff", "--quiet", "HEAD", "--", "web-client"], cwd=ROOT).returncode:
        raise BuildError("Commit web-client edits first or build the working files with npm run build:web in Linux.")
    return tree


def compile_web(tree, cmd, output):
    source = ["git", "-c", "core.autocrlf=false", "archive", "--format=tar", tree,
              "native", "lib", "package.json", "package-lock.json"]
    with subprocess.Popen(source, cwd=ROOT, stdout=subprocess.PIPE) as archive:
        try:
            result = subprocess.run(cmd, cwd=ROOT, stdin=archive.stdout, stdout=output)
        finally:
            archive.stdout.close()
    if result.returncode or archive.returncode:
        raise BuildError("Linux build failed. See the first error above and web-client/native/README.md.")


def expected(multi):
    folders = ["native-app", "native-app-multi"] if multi else ["native-app"]
    return [folder + "/" + name for folder in folders for name in CLIENT]


def unpack(stream, stage, names):
    missing = set(names)
    stream.seek(0)
    with tarfile.open(fileobj=stream, mode="r:") as package:
        for member in package:
            if not member.isfile() or member.name not in missing or not member.size:
                raise BuildError(f"Unexpected browser build output {member.name!r}")
            missing.remove(member.name)
            dest = stage / member.name
            dest.parent.mkdir(exist_ok=True)
            with package.extractfile(member) as source, dest.open("xb") as output:
                shutil.copyfileobj(source, output)
            if dest.suffix == ".wasm":
                with dest.open("rb") as f:
                    if f.read(8) != b"\0asm\1\0\0\0":
                        raise BuildError(f"Invalid WebAssembly file {member.name}")
    if missing:
        raise BuildError("Missing browser output " + ", ".join(sorted(missing)))


def check_paths(names):
    modules = WEB / "node_modules"
    if modules.is_symlink() or getattr(modules, "is_junction", lambda: False)() or (
            modules.exists() and not modules.is_dir()):
        raise BuildError("Expected a local node_modules directory.")
    for name in names:
        dest = WEB / name
        for path in (dest.parent, dest):
            if path.is_symlink() or getattr(path, "is_junction", lambda: False)():
                raise BuildError(f"Refusing linked build output {path}")
        if (dest.parent.exists() and not dest.parent.is_dir()) or (dest.exists() and not dest.is_file()):
            raise BuildError(f"Unexpected build output {dest}")


def install(stage, names):
    # A second builder must never interleave the two modes. Keep the previous
    # dependency directory and files until all the replacements have worked.
    lock = WEB / ".build-web-activate"
    try:
        lock.mkdir()
    except FileExistsError as exc:
        raise BuildError(f"Another install is active. Check {lock} before retrying.") from exc
    applied = []
    try:
        check_paths(names)
        for name in [*names, "node_modules"]:
            dest = WEB / name
            dest.parent.mkdir(exist_ok=True)
            original = stage / (name + ".previous") if dest.exists() else None
            if original:
                dest.rename(original)
            applied.append((dest, original))
            (stage / name).rename(dest)
    except OSError:
        for dest, original in reversed(applied):
            if dest.exists():
                dest.rename(stage / dest.relative_to(WEB))
            if original:
                original.rename(dest)
        raise
    finally:
        lock.rmdir()


def prepare_runtime(stage, npm):
    # npm ci clears node_modules first. A failed download should leave the
    # last working gateway intact.
    for name in ("package.json", "package-lock.json"):
        shutil.copyfile(WEB / name, stage / name)
    subprocess.run([npm, "ci", "--ignore-scripts", "--no-fund", "--no-audit"], check=True, cwd=stage)


def build(multi=False, check=False):
    try:
        cmd = command(multi, check)
        npm = shutil.which("npm.cmd" if sys.platform == "win32" else "npm")
        if not npm or not shutil.which("node") or subprocess.run(
                ["node", "-e", "process.exit(+process.versions.node.split('.')[0] < 24 ? 1 : 0)"],
                cwd=ROOT).returncode:
            raise BuildError("Install Node.js 24 or newer with npm on the gateway host.")
        tree = web_tree()
        names = expected(multi)
        check_paths(names)
        print(f"Web Client source {tree}", flush=True)
        with tempfile.TemporaryFile() as stream:
            compile_web(tree, cmd, stream)
            if check:
                return
            with tempfile.TemporaryDirectory(dir=WEB, prefix=".build-web-") as temp:
                stage = Path(temp)
                unpack(stream, stage, names)
                prepare_runtime(stage, npm)
                if tree != web_tree():
                    raise BuildError("The web source changed during compilation. Please rebuild.")
                install(stage, names)
    except (OSError, subprocess.SubprocessError, tarfile.TarError) as exc:
        raise BuildError(str(exc)) from exc
    print("Web Client built locally. See web-client/native/README.md to launch the gateway.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check tools without compiling or installing packages")
    parser.add_argument("--multi", action="store_true", help="Also build the shared GPU client")
    args = parser.parse_args()
    try:
        build(multi=args.multi, check=args.check)
    except BuildError as exc:
        parser.exit(1, f"Web build failed: {exc}\n")
