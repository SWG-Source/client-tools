# WebGL 2 renderer

The Web Client uses WebGL 2 in place of the Windows Direct3D 9 device. For a single client, the game worker owns the graphics context. In [MULTI](../MULTI.md#shared-vram), the host page owns one context for all clients. Each C++ game still chooses its objects, materials and draw order.

A crate hidden behind a wall can fail the visibility test before the game issues a draw call. The renderer prepares shaders in advance, combines compatible draws and skips redundant state changes.

At 3840 × 2160, displaying the worker’s canvas directly avoids a **31.64 MiB** readback per frame. At 60 FPS that readback alone would move **1.85 GiB/s** before the page copied any rows.

[Graphics interface](#graphics-interface) · [Lighting](#lighting) · [Shader translation](#shader-translation) ·
[Uploads](#gpu-uploads) · [Presentation](#frame-presentation) ·
[Verification](#renderer-tests)

## Graphics interface

The Windows client loads a renderer DLL and looks up `GetApi`. The Web Client calls the linked function directly. Both return the same C++ graphics interface.

![Both clients use a 119-slot C++ graphics interface. Windows looks up GetApi in a Direct3D 9 DLL. A single Web Client uses WebGL 2 on the game worker. MULTI shares one context on the host page.](../assets/renderer-interface.svg)

The renderer translates material passes, buffer bindings and indexed draws into WebGL 2 calls. Game configuration files and saved graphics settings can override the defaults below.

<details>
<summary>Device requirements and build files</summary>

The [graphics loader](../../native/source/engine/client/library/clientGraphics/src/win32/Graphics.cpp#L248-L291) selects the renderer. The [WebGL implementation](../../native/graphics/webgl/draw/Api.inc) checks that the API table occupies 119 pointer-sized slots. Some optional slots are empty, including the generic instanced draw entry. Repeated meshes use a separate path.

[Device setup](../../native/graphics/webgl/draw/State.inc#L291-L357) requires at least 16 fragment texture units and 13 vertex attributes. It requests depth and stencil buffers and preserves the drawing buffer for screenshots and other readbacks. User clip planes are unavailable.

[Web Client build script](../../native/build-web.sh) · [Renderer and shader translator](../../native/graphics/webgl/build.sh) · [WebGL 2 and canvas transfer](../../native/app/build-app.sh)

</details>

### Wireframe mode

In wireframe mode, a square panel shows a diagonal where the [quad renderer](../../native/graphics/webgl/draw/Buffers.inc#L528-L544) splits it into two triangles.

WebGL 2 has no polygon line mode. The renderer [draws triangle edges as lines](../../native/graphics/webgl/draw/Wireframe.inc#L1-L56) and skips triangles with repeated indices, including strip connectors. Lines retain the depth test but have no front or back face, so back edges can appear.

Text and other interface elements already in screen coordinates stay filled.

### Shadow volume seams

Where three triangles share an edge, a gap in a shadow volume can cast a long, narrow streak across the ground.

With volume shadows enabled, the game pairs an edge running from A to B only with one running from B to A. The third edge remains available to complete the outline.

<details>
<summary>Edge direction and shadow options</summary>

The [desktop shadow builder](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientObject/src/shared/appearance/ShadowVolume.cpp#L1077-L1097) accepts either direction, so it can pair two faces that both point toward the light. The Web Client [pairs opposing edges](../../native/source/engine/client/library/clientObject/src/shared/appearance/ShadowVolume.cpp#L1528-L1545) and [uses the lit face](../../native/source/engine/client/library/clientObject/src/shared/appearance/ShadowVolume.cpp#L2278-L2295) to orient the side of the shadow volume.

Under `[ClientObject]`, [`closedOutlines` is on by default](../../native/source/engine/client/library/clientObject/src/shared/appearance/ShadowVolume.cpp#L324-L346). Two separate options default to off. `outlineLargeParts` includes parts above 3,640 triangles and `bodiesFreeOfOwnShadow` excludes a body from its own shadow.

</details>

### Visibility culling

The game sets culling flags for the camera. At a doorway the visibility test narrows the view to the opening. Objects in the next room remain candidates if any part lies inside that view.

With occlusion enabled, a **160 × 90 depth grid** can reject objects behind solid geometry. An object passes this test if even one cell might expose a corner. Space scenes disable the grid.

![The 160 × 90 depth grid can reject a crate hidden behind a wall. If even one cell of its projected bounds may be open, the crate passes the occlusion test.](../assets/occlusion-grid.svg)

<details>
<summary>Depth and coverage at a mesh edge</summary>

Several faces can cover a cell together. The visibility test uses the farthest depth needed to cover the entire cell. A single near corner therefore cannot hide an object behind the rest of that cell. If coverage is uncertain, the object stays visible as the camera moves.

[Camera flags in RenderWorld](../../native/source/engine/client/library/clientGraphics/src/shared/RenderWorld.cpp#L907-L922) · [Visibility through openings](../../native/platform/sdk-replacements/visibility/src/SwgVisibility.cpp#L1073-L1168) · [Depth grid](../../native/platform/sdk-replacements/visibility/src/DepthTiles.h) · [Space scenes](../../native/source/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp#L720)

</details>

### Draw batching

Reversing two layers of translucent smoke can change their color. The renderer groups draws by shader and buffer only where the render phase permits reordering. Other phases preserve depth or submission order.

Terrain can reuse vertex pages across frames. Adjacent emitters can share a draw for **up to 5,000 particles**. Grouping repeated copies of a mesh is off by default.

<details>
<summary>Batch limits for terrain, particles and repeated meshes</summary>

The [primitive sorter](../../native/source/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSorter.cpp) controls which draws can change order within a phase.

| Geometry | Conditions and limits |
| --- | --- |
| Terrain | [Static batches](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientTerrainStaticBatches.inc) use nine vertices per tile by default and target 4,096 tiles per page. The 7,281-tile limit keeps the page at 65,529 vertices, below the reserved 16-bit index. The renderer can [update only the changed range](../../native/graphics/webgl/draw/Buffers.inc#L143-L152). |
| Particles | `[ClientParticle] mergeNeighbours` is on by default. [Adjacent emitters](../../native/source/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSorter.cpp#L980-L1008) must share a single non-heat pass, shader, lights and fade. The [emitter](../../native/source/engine/client/library/clientParticle/src/shared/ParticleEmitter.cpp#L392-L437) combines quads in order, up to 5,000 particles per run. |
| Repeated meshes | With `[ClientGraphics] mergeObjects` enabled, the [sorter](../../native/source/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSorter.cpp#L862-L897) finds adjacent, unfaded copies of the same mesh and pass. The [instanced draw path](../../native/graphics/webgl/draw/Instances.inc) splits the run when lighting changes and sends [up to 113 transforms](../../native/graphics/webgl/translator/SwgProgram.h#L24-L30) per call. |

The renderer draws the meshes separately if the shader cannot use those transforms or the indices need rewriting.

</details>

### Toolbar draw order

Three toolbar icons sit in a row, each eight pixels wide. The interface submits them from left to right at x = 0, 8 and 16. The outer icons use shader A and the middle icon uses shader B.

The icons share no pixels. The renderer can draw all three in **two batches**, first the two A icons together, then B.

Move the third icon one pixel left to x = 15. It now overlaps the middle icon in column 15. To paint the third icon on top, the renderer preserves the order A, B, A in **three batches**.

<details>
<summary>UI batch rules</summary>

The [desktop interface](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientUserInterface/src/shared/core/CuiLayerRenderer.cpp#L170-L183) flushes its quads whenever the shader changes. The Web Client [searches open batches](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiLayerBatcher.h#L57-L73) from newest to oldest for a matching shader. It stops at the first intervening overlap. [Touching edges](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiLayerBatcher.h#L139-L156) do not count as overlap.

The [interface renderer](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiLayerRenderer.cpp#L118-L141) flushes before it would exceed [16 batches or 16,384 vertices](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiLayerBatcher.h#L36-L48). [`[ClientUserInterface] joinSheets`](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiLayerRenderer.cpp#L221-L230) enables this grouping by default.

</details>

## Lighting

The [sign-in controls](../PLAYING.md#lighting) select five optional WebGL 2 effects. The [shader capability](../../native/graphics/webgl/draw/Api.inc#L23) stays at 2.0 so the game continues to select compatible material binaries. The Web Client uses the managers’ CPU calculations and supplies its own GLSL ES 3.00 programs, textures and uniforms. The desktop render targets and shader registers are separate.

In the game page’s developer console, run `__swgLightingSnapshot()`. In MULTI, select the frame for the character you want to inspect. The result might look like this after an outdoor scene.

```js
{ requested: ["shadows", "reflections", "haze"], seen: ["shadows", "haze"] }
```

`requested` lists the startup settings. `seen` records which programs the renderer has used since launch. An indoor reflection appears in that list only after a compatible material binds in a room. A program can run without changing a visible pixel. Compare the same view with the effect off and on to check the image.

### World pass

[GroundScene](../../native/source/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp#L2601-L2618) brackets the world draw, ending before labels and the HUD. The [frame data](../../native/source/engine/client/library/clientGame/src/shared/scene/WebWorldLighting.h#L111-L165) comes from the active perspective camera and environment. Loading screens, structure placement, letterboxed scenes and space skip this path. An indoor or underwater camera permits only occlusion and room reflections. With the camera outside, the depth pass also covers rooms visible through doorways. Transparent surfaces without depth writes can inherit shading from the surface behind them.

| Effect | Input and limits |
| --- | --- |
| Cascaded shadows | The [caster list](../../native/source/engine/client/library/clientGame/src/shared/scene/WebShadowCasters.h#L51-L151) uses loaded, opaque, shadow-casting static triangles at the current level of detail. The [four cascades](../../native/source/engine/client/library/clientGraphics/src/shared/NextGen/CascadedShadowMapManager.cpp#L735-L840) cover up to 120 m. Each tile is 1,024 × 1,024 pixels. Each tile filters nine depth samples without crossing the tile boundary. Hidden and fading meshes are excluded. In-game volumetric mesh shadows take priority over cascades. Animated bodies retain the game’s shadow path. |
| Ambient occlusion | The [sample kernel](../../native/source/engine/client/library/clientGraphics/src/shared/NextGen/AmbientOcclusionManager.cpp#L470-L489) supplies 16 offsets within a 1.2 m radius. The shader estimates normals from the nearer depth neighbors at each edge. Occlusion fades between 85 and 160 m. Offscreen geometry contributes nothing. |
| Atmospheric haze | The renderer combines height, distance, [planet settings](../../native/source/engine/client/library/clientGraphics/src/shared/NextGen/AtmosphereWaterManager.cpp#L352-L440) and the direction and color of the main light. Pixels at clear depth are skipped. The haze adds to any fog already applied by the material. |

The [receiver](../../native/graphics/webgl/draw/WebLightingPass.inc#L172-L269) copies depth once for all three effects. A target without 24-bit depth and 8-bit stencil skips this pass. It reconstructs view-space depth from the camera projection, then blends the result over the scene without reading back color. A 3,840 × 2,160 depth-stencil texture occupies **31.64 MiB** at four bytes per pixel. The [shadow atlas](../../native/graphics/webgl/draw/WebShadowAtlas.inc) adds 4,194,304 depth texels. These targets belong to each client, including in MULTI. With all three effects off, the renderer allocates neither target.

### Material selection

The [material selector](../../native/graphics/webgl/draw/WebMaterials.inc) checks the shader pair, sampler layout and bound textures on each eligible draw. It keeps the original program available if a variant fails to link or the material does not match.

- **Indoor reflections** use the active cell’s existing `ENVM` cubemap. [Box projection](../../native/source/engine/client/library/clientGraphics/src/shared/NextGen/ReflectionProbeManager.cpp#L459-L505) corrects the lookup direction using the room bounds. The renderer restores the parent room’s bounds on portal exit. It captures no new cubemaps.
- **Water highlights** use the main light and [four animated wave slopes](../../native/source/engine/client/library/clientGraphics/src/shared/NextGen/AtmosphereWaterManager.cpp#L684-L697) in the [water shader](../../native/graphics/webgl/program/WebMaterials.h#L110-L147). A water draw must supply the expected surface texture, two normal stages and an environment map. Lava and unsupported materials keep their authored shaders.

[Lighting tests](../../native/graphics/webgl/README.md#lighting-tests) · [Frame measurements](measurements.md)

## Shader translation

A material describes a surface in one or more passes. Each pass sets textures, lights, blending and tests for depth, stencil and alpha.

### Programmable passes

A vertex shader positions geometry and a pixel shader computes color. The renderer translates both into GLSL ES, the shading language of WebGL 2, and links them into one program.

The pass records the program and its sampler types. A missing stage, unsupported instruction or mismatch in texture dimensions can prevent the geometry from appearing.

<details>
<summary>Supported programs and translation checks</summary>

[Material passes](../../native/graphics/webgl/draw/Shaders.inc#L396-L472) · [Blending, depth and stencil](../../native/graphics/webgl/draw/Shaders.inc#L160-L190)

- **Vertex programs.** The [vertex translator](../../native/graphics/webgl/translator/Vertex.cpp) recognizes twelve [terrain programs](../../native/graphics/webgl/translator/Terrain.inc) by size and content fingerprint. For other programs it parses a subset of [assembly and HLSL](../../native/graphics/webgl/translator/VertexSource.inc), follows supported includes and resolves constant branches. It caches successful translations and failures by source fingerprint, so a repeated failure needs no second parse.
- **Pixel programs.** The [pixel translator](../../native/graphics/webgl/translator/Pixel.cpp) reads instructions for supported `ps_1_1`, `ps_1_4` and `ps_2_0` programs. It checks instruction lengths, registers and outputs, then emits GLSL ES that incorporates the pass’s alpha test and fog.
- **Linking.** The [program linker](../../native/graphics/webgl/program/SwgProgram.cpp) checks sampler dimensions before combining the two stages.

</details>

Far from the world origin, rounding errors can make scenery jitter as the camera moves. To reduce the error, the renderer subtracts the camera position from the object position in double precision.

<details>
<summary>Camera precision, depth and face winding</summary>

The renderer uses this subtraction only when the view matrix agrees with the camera position. Otherwise it uses ordinary matrix multiplication.

The vertex code adjusts pixel centers and converts clip depth with `z = 2z − w`. Rendering into a texture flips the vertical axis, so the renderer also reverses which winding counts as front-facing.

[Camera transforms](../../native/graphics/webgl/draw/State.inc#L117-L149) · [Face culling](../../native/graphics/webgl/draw/State.inc#L166-L171)

</details>

### Fixed-function passes

Some materials specify texture operations without supplying shaders. A dedicated GLSL program handles up to four unlit stages. A failed programmable pass cannot use it.

<details>
<summary>Fixed-function support and limits</summary>

The [fixed-function program](../../native/graphics/webgl/draw/Fixed.inc#L158-L191) supports color and alpha operations and scrolling texture coordinates. It rejects unsupported lighting, texture transforms and temporary registers.

</details>

### Shader compilation

A surface’s first draw can stall while the browser compiles its shader. To prepare programs in advance, the renderer uses a list of **289 candidate pairs**. When the game requests its first vertex shader, a low-priority worker translates each distinct vertex program on the list that it finds in the player’s files.

With parallel compilation available, the graphics thread starts linking programs as the game creates effects. After presentation it works through the list, spending less time on it in busy scenes.

<details>
<summary>Link time, pending programs and cache reuse</summary>

The default `[ClientGraphics] shaderLinkAhead=1` requires `KHR_parallel_shader_compile`. With that extension, the previous frame’s draw count sets the time and pending link thresholds.

| Previous draws | Time target | Pending link threshold |
| --- | ---: | ---: |
| Under 400 | 6 ms | 24 |
| 400 or more | 1 ms | 4 |

Set `shaderLinkAhead=0` to disable early linking. Setting it to `2` also permits early linking without the extension if the previous frame had fewer than 400 draws. In that case the list scheduler allows one pending link at a time.

The list contains 142 distinct vertex programs and 254 pixel programs. The scheduler skips a pair if either file is missing. It checks the clock between operations, so a single operation can exceed the target.

Once a program links, the renderer draws a zero-area triangle to exercise it without covering a pixel. Reusing a program requires identical shader bytes, sampler types and translation options.

A surface needed before its program is ready can still wait for a link or require compilation on demand.

[Translation worker](../../native/graphics/webgl/draw/Shaders.inc#L29-L36) · [Link scheduler](../../native/graphics/webgl/draw/Ahead.inc) · [Candidate pairs](../../native/graphics/webgl/draw/AheadPairs.inc) · [Completed links](../../native/graphics/webgl/program/LinkAhead.inc)

</details>

### State cache

Two consecutive draws can use the same texture without binding it twice. The desktop renderer already caches Direct3D state. In the Web Client, skipping a redundant WebGL call also avoids a call through JavaScript.

<details>
<summary>Lighting, bindings, framebuffers, uniforms and errors</summary>

- **Lights.** The [desktop sorter](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSorter.cpp#L1130-L1145) rebuilds the active light list for each call. The Web Client [compares light masks](../../native/source/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSorter.cpp#L1472-L1493) and reuses the list for objects under the same lights. [`skipEqualLights`](../../native/source/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSorter.cpp#L248-L265) is on by default. The comparison resets at each phase boundary.
- **Bindings.** Like the [desktop state cache](../../native/source/engine/client/application/Direct3d9/src/win32/Direct3d9_StateCache.cpp), the [WebGL state cache](../../native/graphics/webgl/draw/GlState.h) tracks bindings, the viewport, masks and other state. It skips duplicate changes and queries WebGL only for unknown values. Context loss invalidates the cache.
- **Targets.** [Framebuffer attachments](../../native/graphics/webgl/draw/State.inc#L194-L223) normally stay in place until the selected cube face, mip level or size changes.
- **Programs.** A [1,024-slot table](../../native/graphics/webgl/program/SwgProgram.cpp#L38-L60) checks the full program ID. On a collision the renderer searches a linked list. For a changed uniform array it skips matching registers at both ends and uploads the remaining span in one call.
- **Errors.** [Setup checks](../../native/graphics/webgl/draw/Common.h#L59-L98) remain strict. During rendering, `[Direct3d9] lazyGlChecks` is on by default and skips queries after individual groups of calls. Direct presentation favors checks when the GPU has caught up. An error can restore detailed checks.

</details>

## GPU uploads

### Vertex and index buffers

When the GPU is still reading a shared buffer, changing a few vertices can force the browser to preserve a much larger block of data.

The desktop renderer appends vertices to shared storage and discards its contents on wraparound. The Web Client normally gives each dynamic vertex buffer separate WebGL storage. For buffers of **64 KiB or less**, it can reuse the WebGL object name and replace the contents.

![Direct3D 9 appends dynamic vertices to shared storage and discards it on wrap. WebGL 2 normally gives each dynamic vertex buffer its own storage. Up to 256 names can be reused for buffers of 64 KiB or less.](../assets/vertex-storage.svg)

<details>
<summary>Buffer reuse, upload views and 16-bit indices</summary>

[Desktop dynamic buffer](../../native/source/engine/client/application/Direct3d9/src/win32/Direct3d9_DynamicVertexBufferData.cpp) · [WebGL buffer storage](../../native/graphics/webgl/draw/Buffers.inc)

When the browser accepts a view of the whole heap, the [WebAssembly bindings](../../native/platform/wasm/webgl/library_swg_webgl_views.js) pass that view with a byte offset and length. Otherwise they create a smaller view. Reusing the view saves a JavaScript allocation. The upload still transfers the bytes to the GPU.

The [indexed draw path](../../native/graphics/webgl/draw/Buffers.inc#L467-L527) can cache the lowest and highest index until the next upload. If those bounds cannot establish that the draw is valid, it scans the requested subset.

WebGL reserves `0xffff` for primitive restart in a 16-bit draw. If the game uses that value as a vertex index or supplies a negative base, the renderer rebuilds the draw with 32-bit indices.

</details>

<details>
<summary>Buffer and character settings</summary>

The first four settings belong to `[ClientGraphics]`.

| Setting | Default and effect |
| --- | --- |
| `reuseStreamBuffers` | **On.** Keeps up to 256 spare WebGL object names for dynamic vertex buffers of 64 KiB or less. |
| `characterLayouts` | **On.** Stores the attribute layout for each eligible character part in its own vertex array. |
| `streamRing` | **Off.** Uses [shared ring buffers](../../native/graphics/webgl/draw/Stream.inc). |
| `joinBufferWrites` | **Off.** Combines partial writes. |
| `[Direct3d9] keepVertexLayouts` | **Off.** Enables the [general vertex array cache](../../native/graphics/webgl/draw/VertexLayouts.h). |
| `[ClientSkeletalAnimation] bendOnCard` | **Off.** Moves [character skinning](../../native/graphics/webgl/draw/Bend.inc) to the GPU. |

</details>

### Texture storage and pixel uploads

A distant wall occupies fewer pixels than a nearby one. The renderer can sample a smaller image, called a **mip level**, at that distance. It allocates texture storage once and updates individual regions or levels as needed.

Eligible textures reach the GPU as compressed blocks when the browser supports the format. Otherwise the renderer decodes them before upload.

<details>
<summary>Compression, color channels and floating-point formats</summary>

[Texture creation](../../native/graphics/webgl/draw/Textures.inc#L68-L100) selects the storage format.

| Input | Upload path |
| --- | --- |
| DXT or BC5 blocks | Preserve compression for eligible 2D and cube textures with S3TC support for DXT or RGTC support for BC5. Otherwise [decode to RGBA](../../native/graphics/webgl/draw/Pixels.inc). |
| ARGB or XRGB pixels | With `textureUploadReuse` on by default, swap red and blue in place and reuse temporary storage for locks and conversions. |
| Floating-point pixels | [Match the upload type](../../native/graphics/webgl/draw/TextureUpload.h) to 8-bit, half-float or full-float storage. If 32-bit floats lack linear filtering, prefer a later 16-bit candidate when available. |

Compressed storage requires power-of-two dimensions divisible by four. Render targets and volume textures are ineligible.

[Sampler setup](../../native/graphics/webgl/draw/Shaders.inc#L227-L280) limits anisotropic filtering to the browser’s maximum and reuses the sampler parameters until a setting changes.

When [Direct3D binds no texture](../../native/source/engine/client/application/Direct3d9/src/win32/Direct3d9_StaticShaderData.cpp#L630-L652), [eligible empty stages](../../native/graphics/webgl/draw/NullStage.h) sample opaque black. The Web Client supplies a [cached one-pixel texture](../../native/graphics/webgl/draw/Shaders.inc#L199-L223) of the declared type so WebGL can complete the draw.

</details>

If an allocation fails, the renderer can discard the largest mip levels of unused textures and try again. Those textures may look softer until the renderer restores the lost detail.

<details>
<summary>Memory recovery and optional deferred loading</summary>

The graphics API reports [256 MB](../../native/graphics/webgl/draw/Api.inc#L1-L26) to the game regardless of device capacity. Actual memory availability can be higher or lower. [Memory recovery](../../native/graphics/webgl/draw/Room.inc) responds to allocation failures.

The [deferred loading option](../../native/graphics/webgl/draw/Demand.inc), `[ClientGraphics] demandDds`, is off by default. With this option and [source retention](../../native/source/engine/client/library/clientGraphics/src/shared/TextureSource.cpp) enabled, eligible textures start at reduced resolution. The renderer fills a replacement over several frames before switching to it.

</details>

## Frame presentation

After drawing the world and interface, the renderer resolves any extra antialiasing samples, applies display settings and submits the image.

In [MULTI](../MULTI.md), the page owns the context. Each game submits [ordered commands](multithreading.md#graphics-submission) and draws into a private target. Matching static meshes and textures can use [shared VRAM](shared-vram.md).

### Antialiasing and gamma

A screenshot can differ from the image on the monitor. The desktop client adjusts gamma at the display. The Web Client applies a **256-entry lookup table** to the entire frame, including the interface, then restores the uncorrected image for screenshots and other reads.

The renderer skips correction when brightness, contrast and gamma all equal one. Antialiasing is independent and defaults to off.

<details>
<summary>Multisampling and gamma restoration</summary>

The canvas uses one sample per pixel. Where the [saved antialiasing setting](../../native/source/engine/client/library/clientGraphics/src/shared/PostProcessingEffectsManager.cpp#L327-L340) and device permit, the [multisample renderer](../../native/graphics/webgl/draw/Multisample.inc) draws into a separate surface with two or four samples per pixel. It combines them into an RGB8 image for display. Allocation failure restores single-sample rendering.

The [gamma pass](../../native/graphics/webgl/draw/Gamma.inc) saves the original image. The [restore step](../../native/graphics/webgl/draw/Gamma.inc#L148-L169) reuses a successful framebuffer check until a resize or context reset and retries failed checks. Each corrected frame still requires its own restore.

[Presentation sequence](../../native/graphics/webgl/draw/State.inc#L373-L403)

</details>

### Canvas presentation

The page keeps one canvas for pointer input and transfers another to the game worker. Both paths require cross-origin isolation, `OffscreenCanvas` and shared memory.

![For a single client, direct presentation avoids CPU pixel readback. Copying one full 3840 × 2160 RGBA8 frame reads 31.64 MiB, or about 1.85 GiB/s at 60 copies per second.](../assets/presentation.svg)

**Direct delivery** displays the worker’s canvas in place. The Web Client requests this path by default. It avoids reading back the entire image and sending a message to the page every frame.

**Copy delivery** reads RGBA8 pixels into shared memory. The page reverses the rows and paints them with `putImageData`. The Web Client switches to copying if the worker cannot suspend or if three consecutive waits end with the canvas visible and no refresh since startup.

<details>
<summary>Canvas alignment, skipped copies and transfer cost</summary>

At [startup](../../public/native/boot.mjs#L203-L210) the page keeps `#canvas` for pointer events and transfers `#draw` to the worker. If the worker can suspend and the page can display `#draw`, the [display bridge](../../native/graphics/webgl/draw/PresentBridge.inc#L48-L88) positions it over `#canvas`.

Resizing the window can shift a letterboxed image without changing its dimensions. To keep the picture aligned with pointer input, the bridge watches both the input canvas and its parent. It reads the position and size together, then updates only the CSS values that changed.

On the [copy path](../../native/graphics/webgl/draw/PresentBridge.inc#L218-L255), a shared flag protects the pending image. If the [page painter](../../native/graphics/webgl/draw/PresentBridge.inc#L127-L164) still needs that image, the worker skips the next copy. After a paint failure the next transfer uses a fresh buffer and reads the current frame.

| One full RGBA8 readback | Amount |
| --- | ---: |
| 3840 × 2160 pixels at four bytes each | 33,177,600 bytes |
| Per frame | 31.64 MiB |
| At 60 copied frames per second | 1.85 GiB/s |

These figures count only the readback. Actual frame rates and transfer costs depend on the browser and device.

</details>

### GPU fences

A **fence** marks the end of a frame’s GPU commands. The GPU signals it when the work is complete. The CPU can usually prepare the next frame in the meantime.

Direct presentation allows one unfinished frame by default. Setting `[Direct3d9] directUnfinishedFrames` to `0` makes the CPU wait for the newest fence. Reducing the overlap between CPU and GPU work can lower throughput.

<details>
<summary>Fence checks and resource reuse</summary>

Direct presentation [inserts a fence](../../native/graphics/webgl/draw/State.inc#L18-L47) before flushing WebGL commands. After the browser can display the frame, [FrameGate](../../native/graphics/webgl/draw/FrameGate.h) checks the fences. With `directUnfinishedFrames=1` the worker normally waits only for the older of the two most recent frames.

The worker yields between checks and stops waiting after about one second. If the newest fence has already signaled, the worker deletes it too, saving a check on the next frame.

The [JavaScript bindings](../../native/platform/wasm/webgl/library_swg_webgl_views.js) reuse released fence IDs. [Separate numbering by object type](../../native/app/number-gl-objects.py) keeps frequent fence creation from expanding the tables for other graphics objects.

[Frame pacing, worker suspension and refresh scheduling](frame-pacing.md)

</details>

### WebGL context loss

Losing the WebGL context invalidates the scene’s textures, buffers and programs. Even if the browser restores the context, the game must reload the scene.

If the page reports that the game has stopped, restart and sign in again. A disconnected character can remain in the world for a few minutes.

<details>
<summary>Context loss and restart advice</summary>

The [renderer discards device state](../../native/graphics/webgl/draw/State.inc#L64-L84) and sends a [loss notification](../../native/graphics/webgl/draw/PresentBridge.inc#L122-L126). The page [stops the session](../../public/native/boot.mjs#L2224-L2240) and [records the time](../../public/native/boot.mjs#L1516-L1521) so it can offer more specific advice if the context fails again within five minutes.

</details>

## Renderer tests

### Offline tests

Run these commands from `web-client/` with Node.js 24 or later, Bash and a C++17 compiler. The visibility script calls `g++`.

```sh
node --test test/native-webgl-handoff.test.js
bash native/graphics/webgl/tests/classic_vertex_test.sh
bash native/platform/sdk-replacements/visibility/tests/run.sh
```

<details>
<summary>Display, shader and visibility tests</summary>

- [Display tests](../../test/native-webgl-handoff.test.js) simulate layout changes and a switch to copying. C++ cases check fence retirement and gamma restoration. They skip if neither `g++` nor `clang++` is installed.
- [Vertex tests](../../native/graphics/webgl/tests/classic_vertex_test.cpp) exercise assembly, HLSL, include reuse and error handling. The script validates the generated GLSL with `glslangValidator` when available.
- [Visibility tests](../../native/platform/sdk-replacements/visibility/tests/run.sh) compare occlusion decisions with ray tests. They also introduce deliberate culling errors to check that the tests detect them.

At revision `802b6326` the [visibility test](../../native/platform/sdk-replacements/visibility/tests/gaps.cpp#L57-L70) rejected the test object in 31,008 of 60,000 synthetic scenes. The sampled rays found no visible point in those rejected bounds. The test cannot rule out culling errors in other scenes.

</details>

<details>
<summary>Shader pair count</summary>

```sh
awk -F'"' '/^[{]/ { ++pairs; v[$2]=1; p[$4]=1 }
  END { print pairs, length(v), length(p) }' native/graphics/webgl/draw/AheadPairs.inc
```

The command reports the number of candidate pairs, distinct vertex programs and distinct pixel programs, in that order.

</details>

### Presentation benchmarks

1. [Build and start the Web Client](../NATIVE.md) with your own game files. In the browser console, look for `SWG present: direct` or `SWG present: copy`. A later warning can report a switch to copying.
2. Open `/native/?present=direct` and `/native/?present=copy` in separate runs. Log out between runs. The query overrides `[Direct3d9] directPresent`, subject to browser support.
3. Keep the scene, resolution, zoom and graphics settings fixed. Resize the window horizontally. Check that buttons near both edges respond where they appear. Repeat with a non-default gamma setting.

If the picture stalls, run the following command twice in the page console, a few seconds apart.

```js
globalThis.__swgScreenSnapshot?.()
```

Compare samples only if their `id` values match. A rising `failed` count indicates errors while painting a copy.

<details>
<summary>Display counters</summary>

In direct mode, the [screen snapshot](../../public/native/boot.mjs#L1402-L1446) reports a worker counter that the page samples periodically. In copy mode, it counts successful paints and accumulates the page’s painting time in `displayMs`.

Neither counter measures GPU time or confirms how many frames reached the monitor.

</details>

---

[← Archives](asset-streaming.md) · [Performance](README.md) · [Shared VRAM →](shared-vram.md)
