import unittest

from build import ROOT, without_dpvs


class NativeSolutionTest(unittest.TestCase):
    def test_keeps_client_and_removes_only_dpvs(self):
        original = (ROOT / "src/build/win32/swg.sln").read_bytes().decode("latin1")
        new = without_dpvs(original)
        self.assertEqual(new.count("Project("), original.count("Project(") - 1)
        self.assertNotIn("17C00DDF-0E33-40DD-94E8-9A300C9BC15D", new.upper())
        self.assertIn('= "SwgClient",', new)
        with self.assertRaises(ValueError):
            without_dpvs(new)

    def test_rejects_unknown_project(self):
        with self.assertRaises(ValueError):
            without_dpvs('Project("a") = "dpvs", "bad", "{bad}"\nEndProject\n')
