# IFF editor

Open **Creator tools → IFF editor** (`#tools/iff`) to inspect an unpacked SWG resource, compare revisions or edit a chunk in a file you have permission to change. Keep a separate original. The editor works in this tab and never writes to a game directory, installs a resource or uploads a file.

## Find a field

1. Choose **Open IFF file** or drop one file onto the empty editor. The first chunk opens automatically. If the file contains only forms, the first form opens instead.
2. In **Structure**, expand forms with the triangle and choose a chunk. Each path identifies a block by kind, four-byte tag and occurrence within its parent. The first occurrence is numbered 1. The tree displays a space as `␠` and a zero byte as `␀`. The full path uses percent encoding for those bytes.
3. To search the working copy, choose **Tag**, **ASCII** or **Hex**, type a query and choose **Find**. Tag matching ignores case. ASCII matching is literal and case-sensitive. Hex accepts byte pairs with optional whitespace. Results start at the first match in each block. For text and bytes, **Next match in chunk** moves forward from the cursor and wraps to the first occurrence. Choose **Structure** to locate a selected result in the tree.
4. Select a byte or enter a **Chunk offset** in decimal or with a `0x` prefix and choose **Go**. Offsets start at zero in the payload, after the header. The file offset above the byte grid includes the headers. The grid shows 64 bytes per page with hex row offsets. Arrow keys on a byte move one byte or one row. **End** places the cursor immediately after the last byte.
5. Read **Values** at the selected offset. Every displayed type interprets the same starting bytes. The editor cannot infer the correct type for a resource. Check the reader or format specification before changing it.

For a single `FORM DTII`, choose **Open copy in table editor** to work with rows and columns. The table editor validates its own format and size limits before accepting the copy. Its changes stay separate from the IFF draft.

## Edit and recover

Choose the value to edit or use **Edit bytes**. The dialog shows the old and proposed bytes. **Apply edit** updates only the working copy. **Cancel** leaves it unchanged.

| Control | What changes |
| --- | --- |
| UInt8, UInt16, UInt32, Int8, Int16, Int32 | Replace one integer of the selected width. Enter a decimal integer or an unsigned hexadecimal literal with a `0x` prefix. The value must fit the selected type. |
| Float32 | Replace a four-byte little-endian float. Review the rounded stored value before applying. Use hex for exact bit patterns. |
| ASCII + NUL | Replace printable ASCII from the cursor through the first zero byte. The editor writes a new terminator. A cursor in the middle of a string edits only its suffix. |
| Edit bytes | Set **Bytes to replace** and enter hexadecimal byte pairs. Choose **Copy current range to editor** to start from all the existing bytes in that range. Use zero for an insertion or an empty replacement for a deletion. |
| Append bytes | Insert bytes at the end of a chunk, including an empty chunk. |

**Resizing a field can break the resource.** The editor updates the chunk size and all enclosing FORM sizes, then parses the new document. It cannot maintain schema-specific counts, internal offsets, references or checksums. Keep the byte length unchanged unless you understand those fields. Tags and form boundaries are read-only.

Use **Undo** and **Redo** for up to 100 edits. A new edit clears redo history. **Reset file** discards the changes and history and restores the file as opened. **Close file** releases both documents and their history. The working copy survives navigation between tools in the same page. Reloading or closing the tab clears it.

## Compare and export

**Differences** compares the working copy with the original. For another baseline, choose **Compare file** and open a second IFF. The reference is read-only. **Compare with original** removes that reference.

| Status | Meaning relative to the reference |
| --- | --- |
| Added | The block exists only in the working file. |
| Removed | The block exists only in the reference. Select it to inspect the reference bytes. |
| Changed | A matched chunk has different bytes or a different length. |
| Moved | A matched block has a different position among siblings present in both files. A changed chunk can also move. |

Matching uses the parent, kind, tag and occurrence in file order. Inserting a duplicate tag can shift the pairing of later duplicates. Moving a block between parents appears as removal and addition. The comparison reports all descendants of unmatched forms. A matched form's size change alone does not create an extra row.

Choose a changed chunk to jump to the first difference. The two grids align by relative offset and underline differing bytes. After a range insertion or deletion, the following bytes may stay offset. **Inspect reference** or **Inspect original** opens that side for reading. **Inspect working copy** returns to the editable side.

Choose **Export copy** after making a change. The editor parses the exact output again and requests a browser download with `.edited` in the name. Check the download before closing. Common SWG extensions are preserved. Unrecognized extensions become `.iff`. An export verifies the block framing only. It cannot establish whether the intended game reader will accept the resource.

## Supported files

The [native IFF implementation](../../native/source/engine/shared/library/sharedFile/src/shared/Iff.cpp) reads an eight-byte header with a four-byte tag and a big-endian unsigned length. The length excludes the header. For a FORM it includes the four-byte form type, followed by its children. The next block starts immediately after the declared payload, even at an odd offset. Only FORM introduces a container. Multiple root blocks and zero-length chunks are supported.

The editor accepts nonblank printable ASCII tags, including space padding or trailing NUL padding as defined in [Tag.h](../../native/source/engine/shared/library/sharedFoundation/src/shared/Tag.h). Unknown chunk payloads stay opaque until you select an interpretation. Native scalar reads copy bytes directly on little-endian Web Client targets. The ASCII editor covers printable single-byte strings with a NUL terminator. Counted Unicode strings require a schema-aware reader.

The limits below apply to this editor.

- Each file can contain up to 32 MiB and 65,536 blocks. The maximum depth is 64 with top-level blocks at depth zero.
- One hex edit can remove and insert up to 16,384 bytes each. An ASCII string can contain up to 16,384 characters plus its terminator. Queries can contain up to 256 characters.
- Incomplete headers, unsupported tags, malformed forms, trailing fragments and lengths extending beyond the parent stop the import. The error identifies a file offset when available. Check that you opened an unpacked SWG file using unpadded framing. An unsuccessful import leaves the current working file intact.

## ES module API v1

Import [iff-format.mjs](../../public/outpost/tools/iff-format.mjs) directly in a browser or Node.js 24+. It requires no manager, DOM, file service or external package. `IFF_VERSION` is 1. `IFF_LIMITS` exposes `maxBytes`, `maxNodes` and `maxDepth`. The functions are synchronous and throw on invalid inputs.

| Export | Result |
| --- | --- |
| `parseIff(bytes)` | Copies an ArrayBuffer or Uint8Array, including a Node Buffer view, and returns a frozen document. |
| `iffPath(doc, id)` | Returns the full display path for a block. |
| `chunkBytes(doc, id, offset = 0, length)` | Copies a range of a chunk into a new Uint8Array. Omit length to read through the end. |
| `findIff(doc, query, mode = 'tag', scope)` | Returns one `{ id, offset }` per matching block. Modes are `tag`, `text` and `hex`. A tag match has null offset. For text and hex, an optional `{ id, offset }` scope searches one chunk starting at that offset. |
| `readIffField(doc, id, offset, type)` | Returns `{ value, length }`. `IFF_FIELDS` lists `u8`, `i8`, `u16`, `i16`, `u32`, `i32`, `f32` and `ascii`. |
| `encodeIffField(type, value)` | Returns the encoded field as a Uint8Array. ASCII includes the terminating zero. |
| `parseHex(text)` | Converts hexadecimal pairs to a Uint8Array. |
| `replaceIffRange(doc, id, offset, length, replacement)` | Returns a new parsed document after replacing a chunk range. The input document stays intact. Length zero inserts. An empty replacement deletes. |
| `compareIff(before, after)` | Returns rows with `status`, `before`, `after`, `moved` and `firstDifference`. The two IDs belong to their respective documents. Missing IDs and inapplicable offsets are null. |
| `exportIff(doc)` | Returns a fresh Uint8Array containing the complete file. |

A document exposes `version`, `size`, `roots` and `nodes`. Root and child lists contain numeric node IDs. Each ID indexes `nodes` in preorder. A node has `id`, `parent` (null at the top), `children`, `depth`, `kind` (`form` or `chunk`), `tag`, `occurrence`, `offset`, `length`, `dataOffset` and `end`. The tag preserves all four characters, including padding. On disk, `offset` points to the header, `dataOffset` points to the first payload byte or the start of the children, and `end` is exclusive. `length` is the declared big-endian length. IDs are local to a document. Pass the actual document to the module that created it. Use `exportIff` and `parseIff` to transfer bytes between processes.
