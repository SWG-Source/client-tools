"""Exercise the FFmpeg configure linker with a local stub, without fetching sources."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from ffmpeg_build import configure_command


class ProbeTest(unittest.TestCase):
    def setUp(self):
        git = shutil.which("git")
        bash = Path(git).resolve().parents[1] / "usr/bin/bash.exe" if git and os.name == "nt" else shutil.which("bash")
        if not bash or not Path(bash).is_file():
            self.skipTest("Git Bash unavailable")
        self.shell = Path(bash)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.out = root / "build"
        self.out.mkdir()
        src = root / "ffmpeg"
        self.link = src / "compat/windows/mslink"
        self.link.parent.mkdir(parents=True)
        self.assertIn("--ld=./probe-link", configure_command(src, self.out))

    def probe(self, script):
        self.link.write_text("#!/bin/sh\n" + script, encoding="ascii", newline="\n")
        self.link.chmod(0o755)
        return subprocess.run([self.shell, "--noprofile", "--norc", "./probe-link", "two words"],
                              cwd=self.out, text=True, capture_output=True, timeout=15,
                              env=dict(os.environ, PATH=str(self.shell.parent) + os.pathsep + os.environ["PATH"]))

    def test_busy_output(self):
        result = self.probe("""if [ ! -e called ]; then
    : > called
    echo 'LINK : fatal error LNK1104: cannot open file ./ffconf.xyz/test.exe' >&2
    exit 1
fi
test "$1" = "two words"
""")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr.count("Retrying"), 1)

    def test_missing_library(self):
        result = self.probe("echo 'LNK1104: missing.lib' >&2\nexit 3\n")
        self.assertEqual(result.returncode, 3)
        self.assertIn("LNK1104", result.stdout)
        self.assertNotIn("Retrying", result.stderr)
