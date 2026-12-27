"""Exercise audit failures without installing an old compiler or modifying a build."""
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

import audit


class VisibilityImportTest(unittest.TestCase):
    def test_named_imports_and_undefined_references(self):
        from visibility.audit_imports import imports, references

        symbol = "?release@ReferenceCount@DPVS@@QBE_NXZ"
        self.assertEqual(imports("    A0 " + symbol + " (public: bool release())\n"), {symbol})
        for prefix in ("", "__imp_"):
            row = "0F4 00000000 UNDEF notype () External | " + prefix + symbol
            self.assertEqual(references(row), {symbol})
            self.assertFalse(references(row.replace("UNDEF", "SECT1")))

    def test_remaining_appearance_owners(self):
        root = Path(__file__).resolve().parents[2] / "src/engine/client/library"
        for path, factory in (
                ("clientGame/src/shared/appearance/DustAppearance", "createOriginSphere"),
                ("clientGame/src/shared/appearance/GlowAppearance", "createSphere"),
                ("clientGame/src/shared/appearance/FadingTextAppearance", "create"),
                ("clientGame/src/shared/space/NebulaManagerClient", "createUnbounded"),
                ("clientGame/src/shared/test/WaterTestAppearance", "createOriginSphere"),
                ("clientGraphics/src/shared/IndexedTriangleListAppearance", "createOrUpdateBox")):
            with self.subTest(path=path):
                source = (root / (path + ".cpp")).read_text(encoding="latin1")
                self.assertNotIn("m_dpvsObject", source)
                self.assertEqual(source.count("m_visibility." + factory + "("),
                                 2 if path.endswith("FadingTextAppearance") else 1)
                self.assertIn("m_visibility.reset();", source)


class VisibilityProjectTest(unittest.TestCase):
    def test_camera_preference_registered_before_scene_creation(self):
        game = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientGame/src/shared"
        setup = (game / "core/SetupClientGame.cpp").read_text(encoding="latin1")
        camera = (game / "camera/FreeChaseCamera.cpp").read_text(encoding="latin1")
        self.assertLess(setup.index("ConfigClientGame::install"), setup.index("FreeChaseCamera::installOptions()"))
        self.assertLess(setup.index("FreeChaseCamera::installOptions()"), setup.index("ClientObject::install"))
        install = camera.split("void FreeChaseCamera::installOptions()", 1)[1].split("FreeChaseCamera::FreeChaseCamera", 1)[0]
        self.assertIn("if (!s_installed)", install)
        self.assertIn('"ClientGame/FreeChaseCamera"', install)
        self.assertRegex(install, r'registerOption\s*\(ms_cameraMode,\s*section, "cameraMode", 1\)')
        update = camera.split("const bool useModeless =", 1)[1].split("void FreeChaseCamera::setCameraMode", 1)[0]
        self.assertIn("effectiveMode(ms_cameraMode, useModeless)", update)
        self.assertNotRegex(update, r"ms_cameraMode\s*=(?!=)")

    def test_automatic_keymap_reset_preserves_ground_camera_preference(self):
        game = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientGame/src/shared"
        scheme = (game / "core/InputScheme.cpp").read_text(encoding="latin1")
        self.assertIn("applyScheme(s_lastInputSchemeTypes[sceneType], true, true)", scheme)
        self.assertIn("applyScheme(type, confirmed, false)", scheme)
        self.assertRegex(scheme, r"if \(!automatic && sceneType == Game::ST_ground\)\s+FreeChaseCamera::setCameraMode")

    def test_camera_adapter_is_in_control_and_comparison_builds(self):
        from xml.etree import ElementTree

        graphics = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientGraphics"
        tree = ElementTree.parse(graphics / "build/win32/clientGraphics.vcxproj")
        units = [unit for unit in tree.iterfind(".//{*}ClCompile[@Include]")
                 if unit.get("Include").endswith("DpvsVisibilityCamera.cpp")]
        self.assertEqual(len(units), 1)
        self.assertEqual(units[0].get("Condition"), "'$(SwgNativeScene)' != 'true'")
        native = [unit for unit in tree.iterfind(".//{*}ClCompile[@Include]")
                  if unit.get("Include").endswith("NativeScene.cpp")]
        self.assertEqual(len(native), 2)
        for platform in ("Win32", "x64"):
            matches = [unit for unit in native if "Release|" + platform in unit.get("Condition")]
            self.assertEqual(len(matches), 1)
            self.assertIn("'$(SwgNativeScene)' == 'true'", matches[0].get("Condition"))
        self.assertIsNone(units[0].find("{*}ExcludedFromBuild"))
        shared = graphics / "src/shared"
        self.assertNotIn("DPVS::", (shared / "SceneVisibility.h").read_text())
        source = (shared / "RenderWorld.cpp").read_text(encoding="latin1")
        self.assertNotIn("DPVS::Camera", source)
        self.assertNotIn("->resolveVisibility(", source)

    def test_scene_callbacks_are_shared_and_provider_independent(self):
        from xml.etree import ElementTree

        graphics = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientGraphics"
        tree = ElementTree.parse(graphics / "build/win32/clientGraphics.vcxproj")
        units = [unit for unit in tree.iterfind(".//{*}ClCompile[@Include]")
                 if unit.get("Include").endswith("SceneVisibilityCallbacks.cpp")]
        self.assertEqual(len(units), 1)
        self.assertIsNone(units[0].get("Condition"))
        self.assertIsNone(units[0].find("{*}ExcludedFromBuild"))
        shared = graphics / "src/shared"
        for ext in ("h", "cpp"):
            source = (shared / ("SceneVisibilityCallbacks." + ext)).read_text()
            self.assertNotIn("DPVS::", source)
            self.assertNotIn("VisibilityProbe", source)
        commander = (shared / "RenderWorldCommander.cpp").read_text(encoding="latin1")
        for call in ("ShaderPrimitiveSorter::", "Graphics::setScissorRect", "->setRenderedThisFrame("):
            self.assertNotIn(call, commander)

    def test_registration_uses_the_render_world_probe_settings(self):
        from xml.etree import ElementTree

        graphics = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientGraphics"
        tree = ElementTree.parse(graphics / "build/win32/clientGraphics.vcxproj")
        units = {}
        for unit in tree.iterfind(".//{*}ClCompile[@Include]"):
            name = unit.get("Include").split("\\")[-1]
            if name in ("RenderWorld.cpp", "DpvsSceneRegistration.cpp", "DpvsSceneModels.cpp"):
                self.assertIsNone(unit.get("Condition"))
                self.assertIsNone(unit.find("{*}ExcludedFromBuild"))
                units[name] = [(setting.tag, setting.get("Condition"), setting.text)
                               for setting in unit if "SwgVisibility" in setting.get("Condition", "")]
        self.assertTrue(units["RenderWorld.cpp"])
        self.assertEqual(units["RenderWorld.cpp"], units["DpvsSceneModels.cpp"])
        self.assertEqual(units["RenderWorld.cpp"], units["DpvsSceneRegistration.cpp"])
        for name in ("RenderWorld.cpp", "RenderWorld_CellNotification.cpp"):
            source = (graphics / "src/shared" / name).read_text(encoding="latin1")
            for call in ("->setCell(", "->setCellToWorldMatrix(", "DPVS::PhysicalPortal::create("):
                self.assertNotIn(call, source)

    def test_placement_and_notifications_do_not_write_backend_handles(self):
        shared = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientGraphics/src/shared"
        for name in ("ScenePlacement.cpp", "ScenePlacement.h", "RenderWorld_OcclusionNotification.cpp"):
            source = (shared / name).read_text(encoding="latin1")
            for token in ("DPVS::", "getDpvsObjects(", "getDpvsCell(", "VisibilityProbe::",
                          "setObjectToCellMatrix("):
                self.assertNotIn(token, source)

    def test_camera_owns_commander_and_query_context(self):
        shared = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientGraphics/src/shared"
        world = (shared / "RenderWorld.cpp").read_text(encoding="latin1")
        self.assertNotIn("ms_commander", world)
        self.assertIn("createDpvsCamera(*ms_callbacks)", world)
        camera = (shared / "DpvsVisibilityCamera.cpp").read_text(encoding="latin1")
        self.assertLess(camera.index("RenderWorldCommander m_commander;"), camera.index("DPVS::Camera *const m_camera;"))
        self.assertLess(camera.index("m_camera->release()"), camera.index("checkLiveObjects(&m_commander)"))
        self.assertIn("m_commander.setCamera(", camera)
        self.assertIn("resolveVisibility(&m_commander,", camera)
        commander = (shared / "RenderWorldCommander.cpp").read_text(encoding="latin1")
        self.assertNotIn("ms_camera", commander)
        self.assertNotIn("ms_numberOf", commander)

    def test_query_uses_the_configured_camera(self):
        shared = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientGraphics/src/shared"
        world = (shared / "RenderWorld.h").read_text(encoding="latin1")
        self.assertNotIn("friend class RenderWorldCommander", world)
        commander = (shared / "RenderWorldCommander.cpp").read_text(encoding="latin1")
        self.assertIn("m_camera->getViewportX0(), m_camera->getViewportY0()", commander)
        self.assertNotIn("RenderWorld::getViewport", commander)
        camera = (shared / "DpvsVisibilityCamera.cpp").read_text(encoding="latin1")
        self.assertLess(camera.index("m_commander.beginQueryProfile();"), camera.index("m_camera->resolveVisibility("))
        self.assertIn("NP_PROFILER_BLOCK_LEAVE(ms_queryProfilerBlock)", commander)
        self.assertIn("DpvsSceneModels::reportLeakedObject(", commander)

    def test_runtime_outlives_visibility_resources(self):
        shared = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientGraphics/src/shared"
        world = (shared / "RenderWorld.cpp").read_text(encoding="latin1")
        self.assertNotIn("DPVS::Library::", world)
        order = ["DpvsRuntime::install();", "ms_callbacks = new",
                 "ms_visibilityCamera = SceneVisibility::createDpvsCamera", "delete ms_visibilityCamera;",
                 "delete ms_callbacks;", "DpvsRuntime::remove();"]
        positions = [world.index(step) for step in order]
        self.assertEqual(positions, sorted(positions))
        services = (shared / "RenderWorldServices.cpp").read_text(encoding="latin1")
        self.assertLess(services.index("ms_services = new"), services.index("DPVS::Library::init("))
        self.assertLess(services.index("DPVS::Library::exit();"), services.index("delete ms_services;"))

    def test_model_factory_is_shared_by_both_clients(self):
        from xml.etree import ElementTree

        graphics = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientGraphics"
        tree = ElementTree.parse(graphics / "build/win32/clientGraphics.vcxproj")
        units = [unit for unit in tree.iterfind(".//{*}ClCompile[@Include]")
                 if unit.get("Include").endswith("DpvsSceneModels.cpp")]
        self.assertEqual(len(units), 1)
        self.assertIsNone(units[0].get("Condition"))
        self.assertIsNone(units[0].find("{*}ExcludedFromBuild"))
        shared = graphics / "src/shared"
        self.assertNotIn("DPVS::", (shared / "SceneBounds.h").read_text())
        world = (shared / "RenderWorld.cpp").read_text(encoding="latin1")
        for kind in ("SphereModel", "OBBModel", "MeshModel", "Object", "RegionOfInfluence"):
            self.assertNotIn("DPVS::" + kind + "::create(", world)

    def test_appearance_templates_use_client_model_cache(self):
        folder = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientObject/src/shared/appearance"
        for kind in ("Mesh", "Component", "Detail"):
            with self.subTest(kind=kind):
                for suffix in (".cpp", ".h"):
                    source = (folder / (kind + "AppearanceTemplate" + suffix)).read_text(encoding="latin1")
                    self.assertNotIn("dpvs", source.lower())
                instance = (folder / (kind + "Appearance.cpp")).read_text(encoding="latin1")
                for token in ("DPVS::Model", "->setTestModel(", "->setWriteModel(", "fetchDefaultModel("):
                    self.assertNotIn(token, instance)

    def test_appearance_instance_teardown_order(self):
        folder = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientObject/src/shared/appearance"
        for kind, cleanup, release_first in (
                ("Mesh", "delete m_shaderPrimitiveSet", True),
                ("Component", "m_objectList->removeAll(true)", True),
                ("Detail", "delete m_appearanceList [i]", False)):
            with self.subTest(kind=kind):
                name = kind + "Appearance"
                source = (folder / (name + ".cpp")).read_text(encoding="latin1")
                header = (folder / (name + ".h")).read_text(encoding="latin1")
                self.assertNotIn("m_dpvsObject", header + source)
                destructor = source.split(name + "::~" + name + "()", 1)[1].split("\n}", 1)[0]
                self.assertEqual(destructor.count("m_visibility.reset()"), 1)
                self.assertEqual(destructor.index("m_visibility.reset()") < destructor.index(cleanup),
                                 release_first)

    def test_dynamic_bounds_use_client_instances(self):
        library = Path(__file__).resolve().parents[2] / "src/engine/client/library"
        for name in ("SkeletalAppearance2", "BeamAppearance", "RibbonAppearance",
                     "TrailAppearance", "RibbonTrailAppearance"):
            with self.subTest(name=name):
                skeletal = name == "SkeletalAppearance2"
                folder = library / ("clientSkeletalAnimation" if skeletal else "clientObject")
                source = (folder / "src/shared/appearance" / (name + ".cpp")).read_text(encoding="latin1")
                for token in ("m_dpvsObject", "dpvsModel.hpp", "dpvsObject.hpp", "->setTestModel("):
                    self.assertNotIn(token, source)
                self.assertIn("return m_visibility.borrow();", source)
                self.assertIn("m_visibility.reset();", source)
                if skeletal:
                    self.assertLess(source.index("fixBoxExtentMinMax(m_extent);"),
                                    source.index("m_visibility.setTestBox(m_extent.getBox());"))
                    # Initial bounds, pending load, skeleton alone and attached objects.
                    self.assertEqual(source.count("updateVisibilityBounds();"), 4)
                else:
                    self.assertIn("m_visibility.createOrUpdateBox(*this, box);", source)

    def test_client_object_appearance_bounds_keep_their_original_centers(self):
        folder = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientObject/src/shared/appearance"
        for method, names in (
                ("createSphere", ("Sprite", "Marker", "DynamicMesh")),
                ("createOriginSphere", ("Shader", "ViewerLight")),
                ("createOrUpdateBox", ("Grid", "ForceField", "PortalBarrier"))):
            for name in names:
                with self.subTest(name=name):
                    source = (folder / (name + "Appearance.cpp")).read_text(encoding="latin1")
                    self.assertIn("m_visibility." + method + "(*this,", source)
                    self.assertIn("m_visibility.reset();", source)
                    self.assertNotIn("m_dpvsObject", source)
        diagnostic = (folder / "ExtentAppearance.cpp").read_text(encoding="latin1")
        self.assertNotIn("m_visibility.create", diagnostic)
        self.assertNotIn("m_dpvsObject", diagnostic)

    def test_effect_visibility_transitions(self):
        library = Path(__file__).resolve().parents[2] / "src/engine/client/library"
        folder = library / "clientParticle/src/shared"
        effects = (folder / "ParticleEffectAppearance.cpp").read_text(encoding="latin1")
        lightning = (folder / "LightningAppearance.cpp").read_text(encoding="latin1")
        trails = (folder / "SwooshAppearance.cpp").read_text(encoding="latin1")
        saber = (library / "clientGame/src/shared/appearance/LightsaberAppearance.cpp").read_text(encoding="latin1")
        for source in (effects, lightning, trails, saber):
            self.assertNotIn("m_dpvsObject", source)
            self.assertNotIn("dpvsModel.hpp", source)
            self.assertIn("m_visibility.reset();", source)
        for source in (effects, lightning, trails):
            self.assertIn("m_visibility.setUnbounded(m_unBounded)", source)
            self.assertIn("m_visibility.setTestSphere(sphere)", source)
        self.assertRegex(effects, r"(?s)sphere\.getRadius\(\) > 500\.0f.*?setUnbounded\(true\);\s*"
                                  r"m_visibility\.useDefaultTestModel\(\);\s*}\s*else\s*"
                                  r"m_visibility\.setTestSphere\(sphere\)")
        self.assertEqual(trails.count("m_visibility.create(*this);\n\tm_visibility.setEnabled(false);"), 4)
        self.assertLess(trails.index("m_visibility.setEnabled(true)"), trails.index("m_visibility.setTestSphere"))
        self.assertGreater(trails.rindex("m_visibility.setEnabled(false)"), trails.index("m_visibility.setTestSphere"))
        self.assertEqual(saber.count("m_visibility.linkChild("), 2)
        self.assertIn("m_visibility.setTestBox(m_boxExtent.getBox())", saber)

    def test_environment_root_visibility_bounds(self):
        folder = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientTerrain/src/shared/appearance"
        for name in ("Star", "SkyBox", "SkyBox6Sided", "Celestial", "CloudLayer",
                     "GradientSky", "ClientSpaceTerrain", "ClientServerProceduralTerrain",
                     "ClientProceduralTerrain", "Planet"):
            with self.subTest(name=name):
                source = (folder / (name + "Appearance.cpp")).read_text(encoding="latin1")
                self.assertNotIn("m_dpvsObject", source)
                self.assertEqual(source.count("m_visibility.reset();"), 1)
                self.assertIn("return m_visibility.borrow();", source)
                if name == "Planet":
                    self.assertIn("m_visibility.createOriginSphere(*this, m_sphere.getRadius());", source)
                    self.assertNotIn("createUnbounded", source)
                else:
                    self.assertEqual(source.count("m_visibility.createUnbounded(*this);"),
                                     2 if name == "SkyBox" else 1)

    def test_detail_write_model_stays_separate_from_test_bounds(self):
        folder = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientObject/src/shared/appearance"
        template = (folder / "DetailAppearanceTemplate.cpp").read_text(encoding="latin1")
        self.assertIn("m_writeModel.setMesh(*m_writeShape)", template)
        self.assertIn("m_testModel.setMesh(*m_testShape)", template)
        instance = (folder / "DetailAppearance.cpp").read_text(encoding="latin1")
        self.assertIn("m_visibility.clearWriteModel()", instance)
        self.assertIn("m_visibility.setWriteModel(getDetailAppearanceTemplate()->getWriteModel())",
                      instance)

    def test_detail_and_mesh_use_the_same_visibility_switch(self):
        from xml.etree import ElementTree

        project = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientObject/build/win32/clientObject.vcxproj"
        tree = ElementTree.parse(project)
        switches = {}
        for unit in tree.iterfind(".//{*}ClCompile[@Include]"):
            name = unit.get("Include").split("\\")[-1]
            if name in ("DetailAppearance.cpp", "MeshAppearance.cpp"):
                switches[name] = [(setting.get("Condition"), setting.text) for setting in unit
                                  if "SwgVisibility" in setting.get("Condition", "")]
        self.assertEqual(switches["MeshAppearance.cpp"], switches["DetailAppearance.cpp"])
        self.assertTrue(any("SWG_VISIBILITY_COMPARE" in value for _, value in switches["DetailAppearance.cpp"]))


class AuditTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        folder = root / "app/Release/app.tlog"
        folder.mkdir(parents=True)
        self.log = folder / "CL.read.1.tlog"
        self.log.write_text("v145", encoding="utf-16")
        (folder / "link.read.1.tlog").write_text("v145", encoding="utf-16")
        self.image = folder.parent / "app.exe"
        self.write_image(0x14C)

        build = patch.multiple(audit, BUILD=root, OUTPUTS={"app.exe": "app"})
        build.start()
        self.addCleanup(build.stop)
        dump = patch.object(audit.subprocess, "check_output", return_value="    KERNEL32.dll\n")
        self.dump = dump.start()
        self.addCleanup(dump.stop)

    def write_image(self, machine):
        self.image.write_bytes(bytes(60) + struct.pack("<I4sH", 64, b"PE\0\0", machine))

    def check(self):
        with redirect_stdout(StringIO()):
            audit.audit()

    def test_win32(self):
        self.check()

    def test_missing_log(self):
        self.log.unlink()
        with self.assertRaisesRegex(SystemExit, "missing cl"):
            self.check()

    def test_old_toolset(self):
        self.log.write_text("Microsoft Visual Studio 12.0", encoding="utf-16")
        with self.assertRaisesRegex(SystemExit, "legacy input"):
            self.check()

    def test_dpvs_library_origin(self):
        local = str(audit.BUILD / "dpvs/Release/dpvs.lib")
        for inputs in (set(), {"old/dpvs.lib"}, {local, "vendor/dpvs.lib"}):
            self.assertIn("local dpvs.lib", audit.check_dpvs(inputs)[0])

    def test_dpvs_import_contract(self):
        local = str(audit.BUILD / "dpvs/Release/dpvs.lib").upper()
        imports = "    dpvs.dll\n  4D ?visible@DPVS@@QAEHXZ\n"
        exports = "  78  4D 00012ABC ?visible@DPVS@@QAEHXZ = (name)\n"
        self.dump.side_effect = [imports, exports, imports, exports.replace("QAE", "QBE"),
                                 "", exports, imports, ""]
        with redirect_stdout(StringIO()):
            self.assertEqual([], audit.check_dpvs({local}))
        self.assertIn("missing client import", audit.check_dpvs({local})[0])
        self.assertIn("No named", audit.check_dpvs({local})[0])
        self.assertIn("No named", audit.check_dpvs({local})[0])

    def test_old_runtime(self):
        self.dump.return_value = "    MSVCR120.dll\n"
        with self.assertRaisesRegex(SystemExit, "legacy dependency"):
            self.check()

    def test_unknown_format(self):
        self.dump.return_value = "no data"
        with self.assertRaisesRegex(SystemExit, "no DLL imports"):
            self.check()

    def test_directx_sdk(self):
        sdk = "C:/Windows Kits/10/Lib/10.0.26100.0/um/x86/"
        inputs = {sdk + "dxguid.lib", sdk + "dinput8.lib"}
        self.assertEqual(audit.check_directx("SwgClient", inputs), [])
        for path in ("C:/directx9/lib/", sdk.replace("x86", "x64")):
            self.assertTrue(audit.check_directx("SwgClient", inputs | {path + "dxguid.lib"}))
        self.assertTrue(audit.check_directx("Direct3d9_vsps", inputs))

    def test_unicows_library(self):
        self.log.with_name("link.read.1.tlog").write_text(
            r"C:\legacy\UNICOWS.LIB", encoding="utf-16")
        with self.assertRaisesRegex(SystemExit, "legacy Unicows library"):
            self.check()

    def test_unicows_dynamic_load(self):
        for encoding in ("ascii", "utf-16-le"):
            with self.subTest(encoding=encoding):
                self.write_image(0x14C)
                with self.image.open("ab") as f:
                    f.write("UniCows.DLL".encode(encoding))
                with self.assertRaisesRegex(SystemExit, "legacy Unicows DLL"):
                    self.check()

    def test_dxerr_removed(self):
        for ext in ("h", "lib"):
            self.log.write_text("C:/legacy/DxErr9." + ext, encoding="utf-16")
            with self.assertRaisesRegex(SystemExit, "legacy DXErr9"):
                self.check()

    def test_retired_launcher(self):
        with patch.object(audit, "OUTPUTS", {"app.exe": "SwgClient"}):
            (audit.BUILD / "app").rename(audit.BUILD / "SwgClient")
            exe = audit.BUILD / "SwgClient/Release/app.exe"
            folder = exe.parent / "app.tlog"
            with exe.open("ab") as f:
                f.write(b"SWGTCG\x00misc_tcg_card\x00")
            (folder / "link.read.1.tlog").write_text(
                "\n".join("C:/Lib/10.0.26100.0/um/x86/" + lib for lib in ("dinput8.lib", "dxguid.lib")),
                encoding="utf-16")
            self.check()
            with exe.open("ab") as f:
                f.write(b"SWGTCG.dll\x00")
            with self.assertRaisesRegex(SystemExit, "old TCG launcher"):
                self.check()

    def test_legacy_bink_sdk(self):
        self.log.write_text(r"C:\src\external\3rd\library\bink\include\bink.h", encoding="utf-16")
        with self.assertRaisesRegex(SystemExit, "legacy Bink SDK"):
            self.check()

    def test_capture_sdk_headers(self):
        self.log.write_text(r"C:\src\external\3rd\library\VideoCapture\AudioCapture\AudioCapture.h",
                            encoding="utf-16")
        with self.assertRaisesRegex(SystemExit, "legacy capture SDK"):
            self.check()

    def test_retired_runtime_names(self):
        for name in ("BLAT.dll", "Blat.exe", "VivoxSDK.dll", "SWGTCG.dll"):
            for encoding in ("ascii", "utf-16-le"):
                with self.subTest(name=name, encoding=encoding):
                    self.write_image(0x14C)
                    with self.image.open("ab") as f:
                        f.write(name.encode(encoding))
                    with self.assertRaisesRegex(SystemExit, "retired runtime reference"):
                        self.check()

    def test_dynamic_ffmpeg(self):
        for dll in ("avcodec-62.dll", "avformat.dll", "swresample-6.DLL", "swscale.dll", "avutil.dll"):
            with self.subTest(dll=dll):
                self.dump.return_value = f"    {dll}\n"
                with self.assertRaisesRegex(SystemExit, "expected static FFmpeg"):
                    self.check()

    def test_runtime_miles(self):
        with self.image.open("ab") as f:
            f.write(b"Mss32.DLL")
        with self.assertRaisesRegex(SystemExit, "legacy Miles DLL"):
            self.check()

    def test_legacy_miles_sdk(self):
        self.log.write_text(r"C:\src\external\3rd\library\miles\include\mss.h", encoding="utf-16")
        with self.assertRaisesRegex(SystemExit, "legacy Miles SDK"):
            self.check()

    def test_runtime_bink(self):
        with patch.object(audit, "OUTPUTS", {"app.exe": "SwgClient"}):
            (audit.BUILD / "app").rename(audit.BUILD / "SwgClient")
            with (audit.BUILD / "SwgClient/Release/app.exe").open("ab") as f:
                f.write(b"BinkW32.DLL")
            with self.assertRaisesRegex(SystemExit, "legacy Bink DLL"):
                self.check()

    def test_retired_link_inputs(self):
        for lib in ("libEverQuestTCG", "libMozilla", "QtCore4", "xul", "lcdui", "lgLcd",
                    "mss32", "binkw32", "vivoxsdk", "vivoxSharedWrapper_release", "blat", "clientBugReporting",
                    "OpenMayaUI", "libclient", "MFCM80UD", "VideoCapture_release",
                    "zlib", "libxml2-win32-release"):
            with self.subTest(lib=lib):
                self.assertRegex("a.lib\nC:\\libs\\" + lib + ".LIB\n", audit.RETIRED_LINK)
        self.assertNotRegex(r"C:\libMozilla\other.lib", audit.RETIRED_LINK)

    def test_old_pcre(self):
        for path in (r"C:\src\external\3rd\library\pcre\4.1\pcre.h", r"C:\lib\libpcre.a"):
            self.log.write_text(path, encoding="utf-16")
            with self.assertRaisesRegex(SystemExit, "legacy PCRE"):
                self.check()

    def test_dynamic_pcre(self):
        self.dump.return_value = "    pcre2-8.dll\n"
        with self.assertRaisesRegex(SystemExit, "expected static PCRE2"):
            self.check()

    def test_old_jpeg(self):
        self.log.write_text(r"C:\src\external\3rd\library\libjpeg\include\jpeglib.h", encoding="utf-16")
        with self.assertRaisesRegex(SystemExit, "legacy JPEG"):
            self.check()

    def test_dynamic_jpeg(self):
        self.dump.return_value = "    jpeg62.dll\n"
        with self.assertRaisesRegex(SystemExit, "expected static JPEG"):
            self.check()

    def test_legacy_mesh_optimizer(self):
        folder = self.image.parent
        (folder / "Direct3d9.obj").touch()
        for symbol in ("_D3DXCreateMeshFVF@24", "_D3DXCreateMesh@24"):
            self.dump.return_value = "_writeScreenshotJpeg\n?write@WriteTGA@@\n" + symbol
            self.assertIn("legacy D3DX mesh", audit.check_renderer_symbols(folder)[0])

    def test_renderer_exports(self):
        folder = self.image.parent
        self.assertTrue(audit.check_renderer_symbols(folder))
        (folder / "Direct3d9.obj").touch()
        self.assertTrue(audit.check_renderer_symbols(folder))
        writers = "_writeScreenshotJpeg\n?write@WriteTGA@@"
        for symbol in ("_D3DXSaveTextureToFileA@16", "_D3DXSaveSurfaceToFileW@20"):
            self.dump.return_value = writers + "\n" + symbol
            self.assertIn("retired image export", audit.check_renderer_symbols(folder)[0])
        self.dump.return_value = writers
        self.assertEqual([], audit.check_renderer_symbols(folder))

    def test_renderer_assembler_retired(self):
        folder = self.image.parent
        (folder / "Direct3d9.obj").touch()
        shader = folder / "Direct3d9_VertexShaderData.obj"
        shader.touch()
        writers = "_writeScreenshotJpeg\n?write@WriteTGA@@\n"
        self.dump.return_value = writers + "143 00000000 UNDEF notype () External | _D3DXAssembleShader@28\n"
        self.assertIn("unexpected D3DX9 reference D3DXAssembleShader", audit.check_renderer_symbols(folder)[0])
        self.assertIn(shader, self.dump.call_args.args[0])
        self.dump.return_value = writers + "144 00000000 UNDEF notype () External | _D3DXCompileShader@40\n"
        self.assertIn("unexpected D3DX9 reference D3DXCompileShader", audit.check_renderer_symbols(folder)[0])
        self.dump.return_value = writers + "144 00000000 UNDEF notype () External | _D3DXLoadSurfaceFromSurface@32\n"
        self.assertIn("unexpected D3DX9 reference D3DXLoadSurfaceFromSurface", audit.check_renderer_symbols(folder)[0])

    def test_d3dx_link(self):
        self.log.with_name("link.read.1.tlog").write_text(r"C:\legacy\d3dx9.lib", encoding="utf-16")
        with self.assertRaisesRegex(SystemExit, "legacy D3DX9 library"):
            self.check()

    def test_renderer_uses_local_jpeg(self):
        project = "Direct3d9_ffp"
        with patch.object(audit, "OUTPUTS", {"app.exe": project}):
            (audit.BUILD / "app").rename(audit.BUILD / project)
            folder = audit.BUILD / project / "Release/app.tlog"
            (folder.parent / "Direct3d9.obj").touch()
            self.dump.return_value = "_writeScreenshotJpeg\n?write@WriteTGA@@\n    KERNEL32.dll\n"
            prefix = audit.BUILD / "vendor145/prefix"
            with self.assertRaisesRegex(SystemExit, "missing JPEG input"):
                self.check()
            (folder / "CL.read.1.tlog").write_text(str(prefix / "include/jpeglib.h"), encoding="utf-16")
            with self.assertRaisesRegex(SystemExit, "jpeg-static.lib"):
                self.check()
            libs = ["C:/Lib/10.0.26100.0/um/x86/" + lib for lib in ("d3d9.lib", "ddraw.lib", "dxguid.lib")]
            libs.append(str(prefix / "lib/jpeg-static.lib"))
            (folder / "link.read.1.tlog").write_text("\n".join(libs), encoding="utf-16")
            self.check()

    def test_x64(self):
        self.write_image(0x8664)
        with self.assertRaisesRegex(SystemExit, "expected a Win32 x86 image"):
            self.check()


if __name__ == "__main__":
    unittest.main()
