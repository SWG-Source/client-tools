"""Run with python -m unittest discover -s web-client/tools -p test_build_web.py."""
import io
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import build_web as web


def stream_of(names):
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w") as tar:
        for name in names:
            entry = tarfile.TarInfo(name)
            data = b"\0asm\1\0\0\0" if name.endswith(".wasm") else b"loader"
            entry.size = len(data)
            tar.addfile(entry, io.BytesIO(data))
    return stream


class LocalWebTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="SWG build (test) ")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.stage = self.root / ".build-web-test"
        self.stage.mkdir()
        self.enter_patch(patch.object(web, "WEB", self.root))
        self.names = web.expected(True)

    def enter_patch(self, mock):
        self.addCleanup(mock.stop)
        return mock.start()

    def previous(self):
        for name in self.names + ["node_modules/three.txt"]:
            dest = self.root / name
            dest.parent.mkdir(exist_ok=True)
            dest.write_bytes(b"old")

    def assert_previous(self):
        for name in self.names + ["node_modules/three.txt"]:
            self.assertEqual((self.root / name).read_bytes(), b"old")

    @unittest.skipUnless(web.sys.platform == "linux", "runs the Linux build shell")
    def test_read_only_library_sets_are_removed(self):
        sdk = self.root / "emsdk"
        sdk.mkdir()
        (sdk / "emsdk_env.sh").write_text('export EMSDK_NODE="$EMSDK/node"\n')
        npm = sdk / "npm"
        npm.write_text("""#!/bin/bash
set -e
mkdir -p native/build/sets64/release
touch native/build/sets64/release/BUILDINFO
ln -s "$HOME/other" native/build/sets64/release/other
chmod a-w native/build/sets64/release
""")
        npm.chmod(0o700)
        other = self.root / "other"
        other.mkdir(mode=0o500)
        other.chmod(0o500)
        self.addCleanup(other.chmod, 0o700)
        env = dict(web.os.environ, HOME=str(self.root))
        subprocess.run(["bash", "-c", web.RUNNER, "build-web", "-", "1", "check", "solo"],
                       env=env, input=stream_of([]).getvalue(), check=True, timeout=20)
        self.assertEqual(list(self.root.glob("swg-web.*")), [])
        self.assertEqual(other.stat().st_mode & 0o777, 0o500)

    def test_windows_uses_wsl_and_linux_sdk(self):
        with patch.object(web.sys, "platform", "win32"), patch.object(web.shutil, "which", return_value="ok"), \
             patch.dict(web.os.environ, {"EMSDK": "C:/sdk"}, clear=True):
            cmd = web.command(multi=True, check=True)
        self.assertEqual(cmd[:4], ["wsl.exe", "--exec", "bash", "-c"])
        self.assertEqual(cmd[-4:], ["-", "8", "check", "multi"])

    def test_missing_wsl(self):
        with patch.object(web.sys, "platform", "win32"), patch.object(web.shutil, "which", return_value=None):
            with self.assertRaisesRegex(web.BuildError, "WSL2"):
                web.command(False, False)

    def test_missing_host_node(self):
        with patch.object(web, "command", return_value=["bash"]), patch.object(web.shutil, "which", return_value=None):
            with self.assertRaisesRegex(web.BuildError, "Node.js 24"):
                web.build()

    def test_dirty_tree_is_reported(self):
        with patch.object(subprocess, "check_output", return_value="a" * 40), \
             patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 1)):
            with self.assertRaisesRegex(web.BuildError, "web-client edits"):
                web.web_tree()

    def test_extra_duplicate_or_incomplete_output_rejected(self):
        self.previous()
        for seq in [self.names[:-1], [*self.names, "../other"], self.names + self.names[:1]]:
            with self.subTest(seq=seq), tempfile.TemporaryDirectory(dir=self.root) as work:
                with self.assertRaises(web.BuildError):
                    web.unpack(stream_of(seq), Path(work), self.names)
                self.assert_previous()

    def test_successful_solo_preserves_multi(self):
        self.previous()
        names = web.expected(False)
        web.unpack(stream_of(names), self.stage, names)
        (self.stage / "node_modules").mkdir()
        (self.stage / "node_modules/three.txt").write_bytes(b"new")
        web.install(self.stage, names)
        self.assertEqual((self.root / "node_modules/three.txt").read_bytes(), b"new")
        self.assertEqual((self.root / "native-app/SwgClient.mjs").read_bytes(), b"loader")
        self.assertEqual((self.root / "native-app-multi/SwgClient.mjs").read_bytes(), b"old")

    def test_failed_second_pair_restores_previous_outputs(self):
        self.previous()
        web.unpack(stream_of(self.names), self.stage, self.names)
        (self.stage / self.names[-1]).unlink()
        with self.assertRaises(OSError):
            web.install(self.stage, self.names)
        self.assert_previous()
        self.assertFalse((self.root / ".build-web-activate").exists())

    def test_failed_module_swap_restores_both_clients(self):
        self.previous()
        web.unpack(stream_of(self.names), self.stage, self.names)
        with self.assertRaises(OSError):
            web.install(self.stage, self.names)
        self.assert_previous()

    def test_failed_npm_uses_only_staging(self):
        self.previous()
        for name in ("package.json", "package-lock.json"):
            (self.root / name).write_text("{}")
        with patch.object(subprocess, "run", side_effect=subprocess.CalledProcessError(1, "npm")) as run:
            with self.assertRaises(subprocess.CalledProcessError):
                web.prepare_runtime(self.stage, "npm")
        self.assertEqual(run.call_args.kwargs["cwd"], self.stage)
        self.assert_previous()

    def test_overlapping_install_is_refused(self):
        self.previous()
        (self.root / ".build-web-activate").mkdir()
        with self.assertRaisesRegex(web.BuildError, "Another install"):
            web.install(self.stage, self.names)
        self.assert_previous()

    def test_check_does_not_install_or_modify_outputs(self):
        self.previous()
        with patch.object(web, "command", return_value=["bash"]), patch.object(web.shutil, "which", return_value="found"), \
             patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 0)), \
             patch.object(web, "web_tree", return_value="tree"), patch.object(web, "compile_web") as compile_web, \
             patch.object(web, "prepare_runtime") as prepare:
            web.build(multi=True, check=True)
        compile_web.assert_called_once()
        prepare.assert_not_called()
        self.assert_previous()


class WebSourceTests(unittest.TestCase):
    def test_checkout_is_portable_and_source_only(self):
        if not (web.ROOT / ".git").exists():
            self.skipTest("requires a Git checkout")
        files = subprocess.check_output(["git", "ls-files", "-z", "--", "web-client"],
                                        cwd=web.ROOT).decode().split("\0")
        seen = set()
        for name in filter(None, files):
            key = name.casefold()
            self.assertNotIn(key, seen, name)
            seen.add(key)
            self.assertNotRegex(key, r"/(node_modules|runtime|native-app(-multi)?|[.]build-web-[^/]+)/")
            self.assertNotRegex(key, r"([.](exe|dll|wasm|obj|o|lib|a|pdb|zip|msi|node|pyc)|/swgclient[.]mjs)$")
        self.assertIn("web-client/server.js", seen)


if __name__ == "__main__":
    unittest.main()
