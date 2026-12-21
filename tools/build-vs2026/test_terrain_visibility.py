"""Compile the chunk membership methods against a recording visibility instance."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


@unittest.skipUnless(shutil.which("cl.exe"), "requires a Visual Studio developer prompt")
class TerrainVisibilityTest(unittest.TestCase):
    def test_chunk_selection_and_reuse(self):
        folder = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientTerrain/src/shared/appearance"
        source = (folder / "ClientProceduralTerrainAppearance_ClientChunk.cpp").read_text(encoding="latin1")

        def method(name):
            start = source.index("{", source.index("void ClientProceduralTerrainAppearance::ClientChunk::" + name))
            return "constexpr void " + name + "() " + source[start:source.index("\n}", start) + 2]

        # Only the adapter and geometry are stand-ins. Keep production control
        # flow, including the order of writes relative to attachment.
        code = """
namespace SceneVisibility {
    struct Model {
        int mesh = 0;
        constexpr void setMesh(int value) { mesh = value; }
    };
}
struct Chunk {
    bool m_inWorld = false;
    int const *m_writeIndexedTriangleList = nullptr;
    struct Box { constexpr int getBox() const { return 7; } } m_boxExtent;
    constexpr int getOwner() const { return 8; }
    struct Instance {
        int boxes = 0, writes = 0, adds = 0, removes = 0;
        bool valid = true;
        constexpr bool empty() const { return boxes == 0; }
        constexpr void createOrUpdateBox(Chunk &, int box) {
            valid &= box == 7 && adds == 0;
            ++boxes;
        }
        constexpr void setWriteModel(SceneVisibility::Model const &model) {
            valid &= boxes == 1 && adds == 0 && model.mesh == 9;
            ++writes;
        }
        constexpr void attach(int owner) {
            valid &= boxes == 1 && adds == removes && owner == 8;
            ++adds;
        }
        constexpr void detach() {
            valid &= adds == removes + 1;
            ++removes;
        }
    } m_visibility;
""" + method("addObjectToWorld") + method("removeObjectFromWorld") + """
};
constexpr bool run(bool occlusion) {
    Chunk chunk{};
    int mesh = 9;
    if (occlusion) chunk.m_writeIndexedTriangleList = &mesh;
    chunk.removeObjectFromWorld();
    for (int i = 0; i < 3; ++i) {
        chunk.addObjectToWorld();
        chunk.addObjectToWorld();
        if (!chunk.m_inWorld) return false;
        chunk.removeObjectFromWorld();
        chunk.removeObjectFromWorld();
        if (chunk.m_inWorld) return false;
    }
    auto const &v = chunk.m_visibility;
    return v.valid && v.boxes == 1 && v.writes == (occlusion ? 1 : 0)
        && v.adds == 3 && v.removes == 3;
}
static_assert(run(false), "bounds only");
static_assert(run(true), "bounds with occluder");
"""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ChunkMembership.cpp"
            path.write_text(code, encoding="ascii")
            result = subprocess.run(["cl.exe", "/nologo", "/Zs", "/std:c++17", path.name],
                                    cwd=directory, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
