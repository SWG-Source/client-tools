# TRE archives

Open **Tools → TRE archives** at `#tools/tre`. The browser uses files you choose on this device. Archive inspection reads the header, index, names and available checksum table. It never opens member archives automatically, extracts game assets or uploads a file.

## Find a replacement path

1. Choose a `.tre` or `.toc` in **Archive A**. A TREE 0006 member has no index of its own. Select the matching TOC instead.
2. Search for a folder, filename, extension, member archive or a path CRC written as `0x` followed by hexadecimal digits. Slashes and ASCII letter case are normalized.
3. Expand a path to inspect the archive member, byte offset, original size, storage method, stored size and available checksums. A CRC warning means the name and recorded lookup key disagree.
4. For a supported extension, click **Choose my own file for this path**. Select a loose file you are authorized to use. The draft takes the target name from the index and all file contents from your selection.

## Compare two indexes

Open **Archive B** and choose **Shared paths** to find potential conflicts. **Only A** and **Only B** identify names unique to one index. The two positions do not set load priority. The merged listing follows A’s record order, then the names unique to B.

| Observation | Meaning |
| --- | --- |
| Size differs | Both records name the same path with different decoded sizes. |
| Checksum differs | Recorded checksums differ for entries of equal decoded size. Recompression can cause this. |
| Checksum agrees | The recorded MD5, compression method and sizes agree. The explorer has not read either payload. |
| Equal size | The decoded sizes agree without comparable checksum evidence. |
| Marker | A zero-length TREE entry marks a deletion. A TOC entry with zero length or a zero offset is unavailable. The client can continue to a lower-priority mount. |
| Path CRC issues | A stored CRC differs from the normalized path’s CRC. Native lookup may fail. |

**Save matching metadata** downloads the current filtered results as JSON, up to 10,000 paths at once. The report includes virtual filenames, TOC member names and index fields. Review these names before sharing. It omits the selected files’ local names and contents.

## Build a standalone TRE

1. Select **Build a TRE → Add files** to start from your own loose files. Use **Supported files and limits** for the extension list.
2. Edit each **Target game path**. Keep the original extension. Enter a relative game path with ordinary ASCII names, up to 511 characters. A destination that appears in either open index is flagged. A unique path may still require other client data to reference it.
3. Review the normalized targets and the output filename. Duplicate destinations, empty files, drive letters and traversal paths block the build.
4. Confirm permission for all selected files and choose **Download TRE**. Changing the list or a target clears this confirmation.

The writer accepts up to 128 files of at most 32 MiB each, with at most 128 MiB of combined input. It emits an uncompressed TREE 0005 with a sorted index and stored-file MD5 table. It preserves the supplied bytes and does not check an asset’s internal schema or prove that the client will load it. Saving an archive leaves the game installation and JAFFM Outpost profiles unchanged. Drafts are held in this page’s memory. Save your work before navigating away.

## Format notes

The [format module](../../public/outpost/tools/tre-format.mjs) follows the [native archive layouts](../../native/source/engine/shared/library/sharedFile/src/shared/TreeFile_SearchNode.h), [lookup code](../../native/source/engine/shared/library/sharedFile/src/shared/TreeFile_SearchNode.cpp), [builder](../../native/source/engine/shared/application/TreeFileBuilder/src/shared/TreeFileBuilder.cpp) and [path CRC](../../native/source/engine/shared/library/sharedFoundation/src/shared/Crc.cpp).

- TREE 0004 and 0005 use a 36-byte little-endian header and 24-byte records. Each record points into a NUL-terminated name block. The writer sorts by unsigned path CRC, then by path.
- TOC 0001 uses a 36-byte header followed by member names. Its 24-byte records carry a member number and filename length. Offsets refer to the named external archive. Inspecting the TOC cannot establish that the external file exists or contains the requested bytes.
- Stored and zlib-compressed indexes are supported. Zlib requires browser support for `DecompressionStream`. Limits per index are 500,000 records, 64 MiB of table and name blocks in either encoded or decoded form, and a file size below 2 GiB.
- Archive inspection and packaging reject duplicate paths. The [installed folder check](Galaxy-files.md) reports conflicting TOC records for the affected path and continues checking other paths. Unavailable records allow a lower mount to supply the file. A TREE deletion still hides lower mounts.
- The read API exposes `readTreIndex(file)`, `lookupTre(index, path)` and the iterator `compareTre(left, right)`. The writer separates metadata planning through `planTre(items)` from packaging with `createTre(items, { approved: true })`. Each item pairs a browser `File` with a relative target `path`. Only request packaging after confirming permission for those inputs.
