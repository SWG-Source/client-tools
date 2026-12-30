# Texture editor

Open **Creator tools → Texture editor** (`#tools/texture`) to turn your artwork into a 2D DDS, inspect an existing texture or replace the image in a painting. Use files you created or have permission to edit. The editor reads files you choose and downloads copies. It never changes the input file, installs anything or uploads artwork.

## Build a texture

1. Choose **Open file** or drop a single PNG, JPEG or DDS onto the preview. **Source** shows the original. For DDS, the mip selector shows the detail levels stored in the file. Level 0 is full size.
2. Enter the target width and height in pixels, or choose a preset under **Resize to**. Each side can be 1–4,096 pixels. The default is the source size, scaled proportionally if either side exceeds 4,096. Check the intended material’s dimensions, format, alpha use and mip requirements before exporting.
3. Choose **Crop** to fill the canvas while preserving proportions. Drag or use **Horizontal**, **Vertical** and **Zoom** to frame the image. **Fit** shows the whole image and leaves space along one axis when the proportions differ. **Stretch** fills both axes independently.
4. Set **Transparency** and **Format**. The checkerboard indicates transparency. **Fill with a color** puts an opaque background under the artwork. **Alpha** shows opacity as grayscale, with black for transparent and white for opaque.
5. Select **Build DDS**. The editor decodes the finished bytes under **Built DDS**. Check the edges and lower mip levels. Switch to **Source** for comparison or **Edit** for the uncompressed composition. **100%** shows native pixels and **400%** magnifies them.
6. Choose **Download DDS** for the finished `-edited.dds` copy. **Save PNG** exports the currently displayed level at native resolution, including the grayscale view when **Alpha** is on. Preview guides and checkerboards are excluded. A change to the composition or output settings requires a new build.

The editor retains the open work while you visit other tools in this tab. Download your files before closing the image, replacing the source or reloading the tab. **Cancel** stops a build and leaves the composition available.

## Replace artwork inside a frame

1. Open your base DDS. Choose **Add artwork** and select a PNG or JPEG. The editor uses the native dimensions of the base texture. The opening initially covers the entire image.
2. Enter **Left**, **Top**, **Width** and **Height** for the opening. Measure whole pixels from the top-left corner of the base. The dashed gold rectangle marks the area being edited. The editor has no built-in frame coordinates or game asset inventory.
3. The default **Keep base alpha** blends the artwork over the original colors while keeping the base opacity. Transparent parts of the artwork reveal the original. **Use artwork alpha** replaces the opening, including any transparent margins. **Fill with a color** makes the opening opaque.
4. To try another painting, choose **Replace artwork** or drop a PNG or JPEG on the active painting. The opening and placement stay in place. **Remove** returns to the full-image composition. **Reset** restores the current mode’s defaults.
5. Build and check the result. With the original BC format selected, the editor copies the top-level 4 × 4 blocks completely outside the opening unchanged. It recompresses blocks that cross the boundary. Align all four edges to the block grid where possible. **Keep base alpha** also copies the top-level BC2 and BC3 alpha bytes. Lower levels are always regenerated when enabled.

## Formats and limits

| Output | Color and alpha | When to choose it |
| --- | --- | --- |
| BC1 · DXT1 | 8 bytes per 4 × 4 block. Alpha below 128 becomes transparent, otherwise opaque. | Opaque or cutout art |
| BC2 · DXT3 | 16 bytes per block. Four explicit alpha bits per pixel. | Stepped opacity and sharp edges |
| BC3 · DXT5 | 16 bytes per block. Interpolated alpha. | Soft edges and translucency |
| BGRA8 | Four bytes per pixel in B, G, R, A order. | Uncompressed 8-bit channels |

PNG and JPEG inputs default to BC3. DDS inputs keep the source format when available for export and default to BGRA8 otherwise. **Rebuild mipmaps to 1 × 1** starts enabled. Clear it for a single level. The size estimate includes the 128-byte header.

- Still PNG and baseline or progressive JPEG files can be up to 32 MiB, 24 megapixels and 8,192 pixels per side. Browser decoding can apply orientation and color conversion.
- Legacy 2D DDS inputs can be up to 96 MiB and 4,096 pixels per side. The reader accepts the four output formats, 24-bit RGB or BGR, 32-bit RGBA, RGBX or BGRX, and packed A1R5G5B5, A4R4G4B4 or R5G6B5. It honors an explicit top-level row pitch for uncompressed textures and expects tight lower rows. Every declared level must fit exactly. For **Unexpected DDS mip chain size**, check the declared level count, row padding and trailing data.
- Cube maps, volume textures, arrays and DX10 extended headers are outside this editor’s scope. The mip filter assumes color artwork. It does not renormalize normal maps or preserve cutout coverage. Thin details can vanish in BC1 at small sizes.
- These are file authoring tools. A DDS still needs the correct resource path and a compatible target in the consuming project. The editor cannot verify an in-game result, create a new item or activate a texture through a profile.

## Reuse a framing recipe

Choose **Save recipe** to download settings as UTF-8 JSON. Open your next source first. For a painting, open a DDS of the same dimensions and add artwork before choosing **Load recipe**. Review the composition after changing images because alignment is relative to each image’s proportions.

The `outpost.texture-recipe/1` contract accepts up to 8 KiB. All fields below are required. No image data, paths or additional fields are included.

| Field | Value |
| --- | --- |
| `schema` | `outpost.texture-recipe/1` |
| `width`, `height` | Output dimensions as integers from 1 through 4096 |
| `opening` | `null` for full-image editing, or an object with integer `x`, `y`, `width`, `height` inside the base. Offsets are nonnegative and dimensions are positive. |
| `mode` | `crop`, `fit` or `stretch` |
| `x`, `y` | Alignment percentages, integers from 0 to 100. Zero aligns left or top and 50 centers. |
| `zoom` | Integer from 100 through 400, applied only for `crop` |
| `alpha`, `matte` | `keep`, `matte` or painting-only `frame`, plus a fill color in `#RRGGBB` form |
| `format`, `mipmaps` | `BC1`, `BC2`, `BC3` or `BGRA8`, plus a boolean |

## DDS export contract and ES module API v1

The [DDS codec](../../public/outpost/tools/dds.mjs) exports `DDS_API_VERSION = 1`. It works independently of the editor and profile manager in browsers and Node.js 24+. It uses the [Web Client decoder](../../public/dds.js) for block compression and 24/32-bit RGB. The native [DDS definitions](../../native/source/engine/client/library/clientGraphics/src/shared/Dds.h) and [texture reader](../../native/source/engine/client/library/clientGraphics/src/shared/Texture.cpp) define the corresponding FourCC and A8R8G8B8 layouts.

| Export | Result |
| --- | --- |
| `readDDS(bytes)` | Accepts an ArrayBuffer or typed view and returns `{ width, height, format, levels }`. Each level has `width`, `height` and a straight RGBA8 `pixels` array. |
| `ddsLayout(width, height, format, mipmaps = true)` | Returns `{ byteLength, levels }`. Each level gives `width`, `height`, absolute byte `offset` and `byteLength`. |
| `wrapDDS({ width, height, format, mipmaps = true, bytes })` | Adds the 128-byte header to an already encoded Uint8Array and returns a new DDS Uint8Array without recompression. Supply exactly the layout’s `byteLength - 128` bytes, largest level first. Use `readDDS` on the result to inspect headerless painting data. |
| `await encodeDDS(options)` | Returns the complete DDS as a Uint8Array. Supply `width`, `height`, `format` and a `pixels` Uint8Array or Uint8ClampedArray containing exactly four straight RGBA bytes per pixel, top row first. |

The encoder accepts optional `mipmaps` (default true), `onProgress(fraction)` from 0 to 1 and an AbortSignal as `signal`. Keep buffers stable until the promise settles. For a painting with the original BC format and dimensions, pass `preserve: { bytes, opening, alpha }`. Supply the complete source DDS, the opening rectangle above and a boolean to retain BC2/BC3 alpha. The input pixels must already contain the entire edited composition, including the desired alpha, for mip generation. For a mip-only rebuild, use `opening: null` and `alpha: true` to retain every original top-level block.

**outpost.dds/1** names this file contract. The file itself is standard little-endian legacy DDS with the four-byte magic, a 124-byte header and contiguous levels in descending size. Each axis halves by integer division down to a minimum of one. The filter averages color in linear light weighted by alpha, with area weighting for odd sizes. Block-compressed edge pixels repeat to complete each 4 × 4 block. BGRA8 rows are tightly packed. No custom metadata or manager manifest is appended.
