# WebGL renderer and shader translator

Use the [host test](#vertex-shader-tests) to isolate vertex translation and cache errors. The [wasm64 build](#wasm64-libraries) checks the renderer and program linker against the game’s headers and compiler flags.

Run both checks from `web-client/`.

## Vertex shader tests

The test needs Bash and a compiler that accepts `-std=gnu++14`. Set `CXX` to override `c++`. It runs without game files, a GPU or the Emscripten SDK.

```bash
bash native/graphics/webgl/tests/classic_vertex_test.sh
```

The test translates assembly and HLSL into GLSL and checks that an empty program returns an error. Translating the assembly twice must read its include file once and produce identical bytes.

If installed, `glslangValidator` checks both generated shaders. A successful run ends with **WebGL vertex translation passed**.

![The host test submits the same vertex assembly twice. The translator reads coordinates.inc once. The cmp command checks that assembly.vert and cached.vert match byte for byte.](../../../docs/assets/shader-cache.svg)

### Missing draw calls

1. Find `VERTEX PROGRAM NOT UNDERSTOOD` in the log. Save the fingerprint, byte count and parse error. The [vertex translator](translator/Vertex.cpp#L119-L130) caches failures and logs each one only once.
2. Check the startup log even if the draw disappeared later. On the first vertex shader, a [background worker](draw/Ahead.inc) begins translating selected assembly and HLSL programs from the player’s files.
3. Compare the failing program’s instructions and includes with the test cases. The host test uses synthetic inputs and never loads the player’s material.

[Test script](tests/classic_vertex_test.sh) · [Test cases](tests/classic_vertex_test.cpp) · [Vertex translator](translator/Vertex.cpp) · [Material passes](draw/Shaders.inc)

## Lighting tests

Run these checks from `web-client/` with Node.js 24 or newer, Bash, a C++17 compiler and Mesa’s EGL and GLES 3 development libraries. The tests use synthetic geometry and shader inputs. They need no game installation or server.

```bash
node --test --import ./test/real-tmpdir.mjs test/web-lighting.test.js
for test in web_shadow_cascades web_shadow_atlas web_lighting web_probe_bounds web_material; do
  bash "native/graphics/webgl/tests/${test}_test.sh" || break
done
```

The launcher test covers all 32 combinations in single-client and MULTI startup. The cascade and probe tests check camera and room transforms. The GLES tests read back atlas depth and scene color, exercise material fallback, and verify that the next draw inherits the original GL state. The atlas test deliberately forces one link failure to check recovery.

For [in-game verification](../../../docs/performance/rendering.md#lighting), rebuild the program and compare the same camera position across launches. A saved setting by itself cannot confirm that a material was eligible.

## Optional sky gradient dithering

At dawn or dusk, an 8-bit sky gradient can show visible bands. To try a fine, stable pattern between color steps, add this entry to the active client configuration before starting the Web Client.

```ini
[ClientTerrain]
skyNoise=1
```

The default is off. Set `skyNoise=0` and restart to return to the original shader. The setting is read once at the first program link. It only affects the stock gradient sky pair with a recognised pixel program. A custom pixel shader, a different resource path or a failed variant link uses the ordinary translation. The pattern adds less than one colour step to the RGB channels after fog and leaves alpha unchanged.

For a visual check, compare the same sky and camera twice at native resolution. Inspect a smooth section of the sky for banding, then move the camera and check that the pattern stays fixed on screen. Also inspect clouds, water and text, which should look unchanged.

Run this optional host check from `web-client/`. It uses a synthetic constant-colour shader and requires a C++14 compiler. It checks the program filter and generated source. If available, `glslangValidator` also checks the fragment shader.

```bash
(
  set -eu
  base=native/graphics/webgl
  scratch=$(mktemp -d)
  trap 'rm -rf "$scratch"' EXIT
  "${CXX:-c++}" -std=gnu++14 -I"$base/translator" \
    "$base/tests/sky_gradient_test.cpp" "$base/translator/Pixel.cpp" -o "$scratch/sky"
  "$scratch/sky" > "$scratch/gradient.frag"
  if command -v glslangValidator >/dev/null; then
    glslangValidator "$scratch/gradient.frag"
  fi
)
```

## Wasm64 libraries

Complete the [first Web Client build](../../README.md#first-build) and load the [same SDK environment](../../README.md#shell-environment) in your shell. This check reuses the frozen headers and compiler flags. It writes to `native/build64/renderer-check/` without changing the playable client.

```bash
(
  set -e
  cd native
  export SWG_PORT_ROOT="$PWD" SWG_JSPI=1
  SWG_SRC_TREE=$(awk '/ frozen: / {print $1}' build64/web-freeze.log)
  export SWG_SRC_TREE
  out=build64/renderer-check
  bash graphics/webgl/build.sh graphics/webgl "$out"
  cd "$out"
  sha256sum --check sha
)
```

The build verifies that all four object files target wasm64. Expect `OK` for each archive when `sha256sum` reads the checksums the script just wrote.

| Archive | Contents |
| --- | --- |
| `screen2/libswg_webgl.a` | Terrain, material and water passes, gamma correction and presentation |
| `shader1/libswg_shader.a` | Vertex and pixel translators and the program linker |

### Link order

The [renderer build](build.sh) compiles four translation units with `SWG_CLASSIC_ONLY`. If the frozen tree is missing, check that `SWG_SRC_TREE` points to a directory containing `FLAGS.sh`. A full build refreshes the [source snapshot](../../freeze64.sh) and records its path in `native/build64/web-freeze.log`.

Use the same `SWG_JSPI` value for the renderer and the [application link](../../app/build-app.sh). The default, `1`, enables direct presentation on supported browsers and links `FrameYield.cpp` so the game worker can suspend between frames.

The [graphics build](../../build-graphics-set.sh) copies the renderer archive from `screen2/` to `screen1/` and keeps the shader archive in `shader1/`. The application links those copies and ignores `renderer-check/`.

Rebuild the client to use the new code.

```bash
npm run build:web
```

---

[← Isolation](../../../docs/SECURITY-ISOLATION.md) · [Contents](../../../docs/README.md) · [Source inventory →](../../HELD.md)
