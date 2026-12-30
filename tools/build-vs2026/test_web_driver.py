"""Check the opt-in Win64 and browser build sequence without invoking either compiler."""
from contextlib import redirect_stderr
from io import StringIO
import os
import subprocess
import sys
import unittest
from unittest.mock import ANY, Mock, call, patch

import build


def web(*args):
    command = (sys.executable, build.ROOT / "web-client/tools/build_web.py", *args)
    return call.run(command, cwd=build.ROOT, check=True)


class WebDriverTests(unittest.TestCase):
    def setUp(self):
        self.calls = Mock()
        self.stderr = StringIO()
        self.enterContext(redirect_stderr(self.stderr))
        self.enterContext(patch.dict(os.environ, VSCMD_ARG_TGT_ARCH="x64", VisualStudioVersion="18.0"))
        self.enterContext(patch.object(subprocess, "run", self.calls.run))
        self.enterContext(patch.object(build, "build_client", self.calls.client))

    def invoke(self, *args):
        with patch.object(sys, "argv", ["build.py", *args]):
            build.main()

    def test_native_only_never_invokes_web(self):
        self.invoke("--x64", "--native-scene", "--client-only")
        os.environ["VSCMD_ARG_TGT_ARCH"] = "x86"
        self.invoke("--client-only")
        self.assertEqual(self.calls.mock_calls, [call.client(True, True), call.client(False, False)])

    def test_full_build_checks_web_then_builds_solo_after_native(self):
        with patch.object(build, "build_native", self.calls.native):
            self.invoke("--x64", "--native-scene", "--with-web")
        self.assertEqual(self.calls.mock_calls, [web("--check"), call.native(ANY, "x64", ANY), web()])
        self.assertFalse(self.calls.native.call_args.args[0].client_only)

    def test_client_only_can_include_both_web_modes(self):
        self.invoke("--x64", "--native-scene", "--client-only", "--with-web", "--web-multi")
        self.assertEqual(self.calls.mock_calls, [
            web("--multi", "--check"), call.client(True, True), web("--multi")])

    def test_invalid_combinations_never_start_work(self):
        self.enterContext(patch.object(build, "build_native", self.calls.native))
        for flags in (["--web-multi", "--x64", "--native-scene"],
                      ["--with-web", "--native-scene"], ["--with-web", "--x64"],
                      ["--with-web", "--x64", "--native-scene", "--streams-only"],
                      ["--with-web", "--x64", "--native-scene", "--client-only", "--check-crash-summary"]):
            with self.subTest(flags=flags):
                with self.assertRaises(SystemExit) as caught:
                    self.invoke(*flags)
                self.assertEqual(caught.exception.code, 2)
        self.assertEqual(self.calls.mock_calls, [])

    def test_preflight_failure_prevents_native_build(self):
        self.calls.run.side_effect = subprocess.CalledProcessError(3, "preflight")
        with self.assertRaises(SystemExit) as caught:
            self.invoke("--x64", "--native-scene", "--with-web", "--client-only")
        self.assertEqual(caught.exception.code, 3)
        self.assertIn("web preflight failed", self.stderr.getvalue())
        self.assertEqual(self.calls.mock_calls, [web("--check")])

    def test_child_start_failure_exits_cleanly(self):
        self.calls.run.side_effect = OSError("cannot start Python")
        with self.assertRaises(SystemExit) as caught:
            self.invoke("--x64", "--native-scene", "--with-web", "--client-only")
        self.assertEqual(caught.exception.code, 1)
        self.assertIn("cannot start Python", self.stderr.getvalue())
        self.calls.client.assert_not_called()

    def test_native_failure_prevents_web_build_and_preserves_native_error(self):
        failure = subprocess.CalledProcessError(4, "MSBuild.exe")
        self.calls.client.side_effect = failure
        with self.assertRaises(subprocess.CalledProcessError) as caught:
            self.invoke("--x64", "--native-scene", "--with-web", "--client-only")
        self.assertIs(caught.exception, failure)
        self.assertEqual(self.calls.mock_calls, [web("--check"), call.client(True, True)])

    def test_web_failure_after_native_is_a_failed_build(self):
        self.calls.run.side_effect = [None, subprocess.CalledProcessError(5, "link")]
        with self.assertRaises(SystemExit) as caught:
            self.invoke("--x64", "--native-scene", "--with-web", "--client-only")
        self.assertEqual(caught.exception.code, 5)
        self.assertIn("web build failed", self.stderr.getvalue())
        self.assertEqual(self.calls.mock_calls, [web("--check"), call.client(True, True), web()])
