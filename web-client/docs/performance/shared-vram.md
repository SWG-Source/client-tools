# Shared VRAM

[Multiple clients](../MULTI.md) on one page can draw from the same static textures and mesh buffers. The host owns one WebGL 2 context. Each game has its own handles, so two clients can bind the same texture without sharing a camera, character or scene.

The amount shared depends on **which assets are resident at the same time**. Two players on different planets can load the same building. Two players in the same city can have different interiors, texture levels or models in memory.

## Shared memory counter

The **Est. … shared** reading measures duplicate storage avoided for the objects the host tracks. For each object, the first reference pays for one copy. Every additional reference saves another copy of that size.

![Four clients reference the same 12 MiB of static assets. The pool holds 12 MiB in place of 48 MiB, a difference of 36 MiB. Each client keeps its own render targets.](../assets/shared-vram.svg)

For example, suppose a group of buildings uses 12 MiB of matching textures and buffers. Four clients refer to the whole group. If one leaves and releases everything, three references remain and the estimate drops from **36 MiB to 24 MiB**. It falls to zero when only one client still needs the assets.

The [pool counters](../../public/native/shared-gl-pool.mjs#L124-L134) sum the sizes of all current references (`logicalBytes`) and the sizes of the underlying objects (`uniqueBytes`). The [host displays](../../public/native/multi-host.mjs#L237-L268) the difference. The hit count is cumulative. The byte estimate rises and falls with current use.

**The first upload still happens in each client.** WebGL receives the data [before the tracker examines it](../../public/native/shared-gl.mjs#L427-L436). When the tracker finds a match, the host [redirects the handle and deletes the duplicate](../../public/native/shared-gl.mjs#L217-L227). Both copies can exist briefly. The reading excludes driver overhead, CPU comparison data and transient allocations. It cannot tell you how much memory the device has free.

## Asset overlap

Three clients can share different parts of the same scene. In this example, all three use the wall texture. Only A and B use the same mesh. A and C also have a matching door panel.

| Resource | Size | Clients | Duplicate storage avoided |
| --- | ---: | --- | ---: |
| Wall texture | 8 MiB | A, B, C | 16 MiB |
| Mesh buffer | 3 MiB | A, B | 3 MiB |
| Door panel | 1 MiB | A, C | 1 MiB |
| **Total** | **12 MiB** | **7 references** | **20 MiB** |

The seven references account for **32 MiB**. The pool stores **12 MiB**. If B leaves, A keeps the mesh and the two remaining clients still share the wall and panel. The estimate drops to **9 MiB**, even though the pool still holds all three objects.

In the [four-view recording](cpu-and-memory.md#shared-graphics-data), duplicate data accounted for **74.85%** of the pool’s reference bytes in one city and **35.51%** across four planets. The driver reports total graphics memory separately.

## Resource eligibility

| Resource | Sharing rule |
| --- | --- |
| Static mesh | The initial vertex or index upload comes from an eligible `.msh` read and uses `STATIC_DRAW`. |
| Static 2D texture | A game `.dds` supplies all rows of every allocated mip level in a supported format. |
| UI and character images | Font, cursor, HUD, icon and portrait maps, along with generated character textures, stay private. |
| Dynamic data | Changing geometry, render targets and partial or unsupported uploads stay private. |
| Game state | Each session owns its WebAssembly memory, workers, profile, login and network connection. |

[The C++ loader](../../native/graphics/webgl/draw/SharedScene.h#L19-L56) marks eligible data before the upload. A matching filename alone cannot establish equality. The [host](../../public/native/shared-gl.mjs#L266-L294) checks that the mark, upload and bound object agree.

<details>
<summary>Mesh paths, texture formats and mip coverage</summary>

- [Mesh buffers](../../native/graphics/webgl/draw/Buffers.inc#L113-L129) come from a mesh directly under `appearance/` or `appearance/mesh/`. A nested load restores the outer mesh’s eligibility when it returns.
- [Texture uploads](../../native/graphics/webgl/draw/Textures.inc#L104-L119) require a static 2D image. The [path filter](../../native/graphics/webgl/draw/SharedScene.h#L37-L48) accepts files directly under `texture/` and rejects the prefixes `ui_`, `hud_`, `font_`, `icon_`, `portrait_` and `cursor_`.
- The [texture tracker](../../public/native/shared-gl-storage.mjs#L263-L289) starts at `texStorage2D`. A texture created with `texImage2D` and `generateMipmap` stays private even if its base pixels match another texture.
- The [storage tracker](../../public/native/shared-gl-storage.mjs#L33-L78) recognizes RGBA8, RGBA16F, RGBA32F, DXT1 RGBA, DXT3, DXT5 and BC5. For block compression, the base dimensions must be powers of two and multiples of four.
- [Full-width slices](../../public/native/shared-gl-storage.mjs#L109-L167) can arrive out of order. The tracker records covered rows for each mip. Gaps leave the level incomplete. Overlapping writes or incompatible pixel layouts disqualify the upload.

</details>

## Object matching

The host compares textures, vertex buffers and index buffers separately. Two buildings with different shapes can share a wall texture. Two copies of the same building can share geometry even when they use different textures. Each client still submits its own draws.

1. The [upload description](../../public/native/shared-gl-storage.mjs#L245-L291) includes the buffer target or the texture format, dimensions, parameters and component type of each mip.
2. A [sampled fingerprint](../../public/native/shared-gl-pool.mjs#L42-L57) narrows the search. The pool skips objects the same client already owns.
3. The [final comparison](../../public/native/shared-gl-pool.mjs#L266-L289) checks the layout, backing size and [every byte in each ordered region](../../public/native/shared-gl-pool.mjs#L69-L88). Two regions with different boundaries fail even if their concatenated bytes match.

The [host records the planet](../../public/native/shared-gl.mjs#L507-L513) for diagnostics. All clients on that page use the same static resource pool. Opening a second host page creates a new context and pool.

## Copy on write

When a client modifies a shared texture, the host first creates a private object, replays the original data and [updates the writer’s bindings](../../public/native/shared-gl.mjs#L228-L264). The other clients keep the original. The same rule protects a shared texture before a client attaches it to a framebuffer.

A sole owner can [take the object out of the pool](../../public/native/shared-gl-pool.mjs#L185-L245) and modify it in place. Closing a session [releases its references](../../public/native/shared-gl.mjs#L488-L505). After the last release the host discards the stored comparison bytes and deletes the WebGL object.

## Memory limits

The host retains CPU copies of eligible data for exact comparison and private edits. These limits apply to that bookkeeping.

| Scope | Default limits |
| --- | --- |
| [One host](../../public/native/shared-gl-pool.mjs#L104-L132) | 128 MiB of comparison bytes, 8 MiB of tracked metadata, 16,384 indexed objects |
| [One client](../../public/native/shared-gl-storage.mjs#L213-L226) | 64 MiB of pending data, 64 MiB per object, 1,024 pending descriptions |
| [One candidate group](../../public/native/shared-gl-pool.mjs#L265-L290) | Up to eight candidates per fingerprint |

A full index can still match an existing entry. New objects that cannot be indexed remain private. **128 MiB is a CPU comparison budget.** The shared estimate can exceed it because many clients can refer to one retained object.

Resolution affects a different cost. Each client has a [private RGB8 color target and a depth/stencil target](../../public/native/shared-gl.mjs#L60-L81). At 3840 × 2160, seven nominal bytes per pixel amount to **55.37 MiB per client** before padding, canvas storage or additional targets. A higher shared estimate can coexist with rising total memory use.

## Browser tests

The [compiled browser fixture](../../test/shared-pthread/README.md) uses a small, fixed data set to check exact byte counts. Its size sets the expected result for that test alone.

<details>
<summary>Test assets, counters and cleanup</summary>

The [test program](../../test/shared-pthread/commands.cpp#L169-L212) uploads a 96 KiB vertex buffer and a 64 KiB RGBA8 texture. A second buffer has the same bytes but comes from a private source. If the pool admits it, the reference count is wrong.

| Synthetic clients | References | Matching uploads | Duplicate storage avoided |
| ---: | ---: | ---: | ---: |
| 2 | 4 | 2 | 160 KiB |
| 8 | 16 | 14 | 1,120 KiB |

These are the counts after all initial clients attach, before replacement. The [verifier](../../test/shared-pthread/verify.mjs#L27-L131) also checks independent edits, displayed pixels, focus changes, replacement and cleanup. After the last close, live references, unique bytes and saved bytes must all reach zero. The test does not measure gameplay capacity or physical GPU memory.

</details>

---

[← WebGL 2 renderer](rendering.md) · [Performance](README.md) · [Frame pacing →](frame-pacing.md)
