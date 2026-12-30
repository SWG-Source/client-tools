"""Exercise terrain chunk handoff and owner lifetime without a renderer."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
TERRAIN = HERE.parents[1] / "src/engine/client/library/clientTerrain/src/shared/appearance"


def method(source, signature):
    start = source.index(signature)
    return source[start:source.index("\n}", start) + 2]


class TerrainOwnerTest(unittest.TestCase):
    def test_chunk_handoff_and_shutdown(self):
        compiler = shutil.which("cl.exe") or shutil.which("c++")
        if not compiler:
            self.skipTest("requires a Visual Studio developer prompt or C++ compiler")

        main = (TERRAIN / "ClientProceduralTerrainAppearance.cpp").read_text(encoding="latin1")
        lod = (TERRAIN / "ClientProceduralTerrainAppearance_LevelOfDetail.cpp").read_text(encoding="latin1")

        # Preserve the actual allocation and any adjacent owner access. The
        # generator and geometry are irrelevant, but must also stay owner-free.
        worker = method(main, "ClientProceduralTerrainAppearance::ClientChunk *"
                              "ClientProceduralTerrainAppearance::createClientChunk (")
        begin = worker.index("ClientChunk* chunk = new ClientChunk")
        end = worker.index("ClientCreateChunkData createChunkData", begin)
        self.assertNotRegex(worker[:begin] + worker[end:], r"\b(?:get|set)Owner\s*\(")
        allocation = worker[:worker.index("{") + 1] + "\n" + worker[begin:end] + "return chunk;\n}"

        methods = [allocation,
                   method(main, "void ClientProceduralTerrainAppearance::createChunk ("),
                   method(lod, "void ClientProceduralTerrainAppearance::threadRoutine()"),
                   method(lod, "void ClientProceduralTerrainAppearance::retrieveCompletedChunkCreationRequests ()")]
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            (directory / "terrain.inc").write_text("\n\n".join(methods), encoding="latin1")
            source = directory / "terrain_owner.cpp"
            shutil.copyfile(HERE / "terrain_owner.cpp.in", source)
            program = directory / "terrain_owner.exe"
            if Path(compiler).name.lower() == "cl.exe":
                flags = ["/nologo", "/std:c++17", "/EHsc", "/UNDEBUG", source.name]
            else:
                flags = ["-std=c++17", "-pthread", "-UNDEBUG", source.name, "-o", program.name]
            subprocess.run([compiler, *flags], cwd=temp, check=True, timeout=90)
            subprocess.run([program], cwd=temp, check=True, timeout=15)
