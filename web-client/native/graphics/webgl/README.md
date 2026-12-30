# WebGL renderer and shader translator

The [Wasm64 build](#wasm64-libraries) compiles the renderer and program linker with the game’s headers and compiler flags. Run the build commands from `web-client/`.

## Vertex shader tests

[Build the client](../../README.md#first-build) and [enter the game](../../../docs/TESTING-AND-BENCH.md#in-game-tests) on the intended galaxy. Move to the affected area, confirm the character’s position through the server and examine the material from a fixed camera angle. Record the build and graphics settings before comparing shader output.

### Missing draw calls

1. Find `VERTEX PROGRAM NOT UNDERSTOOD` in the log. Save the fingerprint, byte count and parse error. The [vertex translator](translator/Vertex.cpp#L119-L130) caches failures and logs each one only once.
2. Check the startup log even if the draw disappeared later. On the first vertex shader, a [background worker](draw/Ahead.inc) begins translating selected assembly and HLSL programs from the player’s files.
3. Return to the affected scene after the change and compare the draw at the same angle. Record whether the warning recurs and whether the expected surface is visible.

[Vertex translator](translator/Vertex.cpp) · [Material passes](draw/Shaders.inc)

## Optional sky gradient dithering

At dawn or dusk, an 8-bit sky gradient can show visible bands. To try a fine, stable pattern between color steps, add this entry to the active client configuration before starting the Web Client.

```ini
[ClientTerrain]
skyNoise=1
```

The default is off. Set `skyNoise=0` and restart to return to the original shader. The setting is read once at the first program link. It only affects the stock gradient sky pair with a recognised pixel program. A custom pixel shader, a different resource path or a failed variant link uses the ordinary translation. The pattern adds less than one colour step to the RGB channels after fog and leaves alpha unchanged.

For a visual check, compare the same sky and camera twice at native resolution. Inspect a smooth section of the sky for banding, then move the camera and check that the pattern stays fixed on screen. Also inspect clouds, water and text, which should look unchanged.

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
