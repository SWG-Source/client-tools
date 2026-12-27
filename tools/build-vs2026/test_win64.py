"""Win64-specific build, SDK and setup checks."""
from pathlib import Path
import tempfile
import unittest

from audit import check_directx
from package_native import FILES, payload_id


class Win64Tests(unittest.TestCase):
    def test_sdk_architecture(self):
        for project, names in (("SwgClient", ("dinput8.lib", "dxguid.lib")),
                               ("Direct3d9", ("d3d9.lib", "ddraw.lib", "dxguid.lib"))):
            libs = ["C:/SDK/Lib/10.0.26100.0/um/x64/" + name for name in names]
            self.assertEqual(check_directx(project, libs, "x64"), [])
            libs[0] = libs[0].replace("x64", "x86")
            self.assertTrue(check_directx(project, libs, "x64"))

    def test_payload_id_tracks_all_binaries_but_excludes_private_files(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            for name in FILES:
                (folder / name).write_bytes(b"original")
            expected = payload_id(folder)
            (folder / "SwgClient_r.pdb").write_bytes(b"private")
            self.assertEqual(payload_id(folder), expected)
            for name in FILES:
                (folder / name).write_bytes(b"updated")
                self.assertNotEqual(payload_id(folder), expected)
                (folder / name).write_bytes(b"original")
