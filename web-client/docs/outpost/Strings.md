# Strings

Open **Creator tools → Strings** (`#tools/stf`) to write a version 1 SWG string table. Files stay in the tab. Download your work before closing or reloading, and check that the download finished. The editor does not install files, modify a game directory or upload anything.

## Make or edit a table

1. Start with the empty table or choose **Open file** for an unpacked `.stf` or a previously exported `.tsv` or `.json`. Give the output a table name without an extension.
2. Choose **New string** or find an existing entry by ID, key or text. New keys start with a lowercase ASCII letter. Continue with lowercase letters, digits, underscores or plus signs. A key must be unique within its table.
3. Type the text and choose **Add string** or **Apply edit**. Ctrl+Enter and Command+Enter also apply the current row. Preserve any substitution tokens, formatting codes and intentional line breaks required by your project. The editor treats those as literal text.
4. Review **Differences** and use **Undo** to step back through up to 12 applied changes. **Discard edit** clears the uncommitted row. Downloading keeps the original comparison available.
5. Choose **Download STF**. Keep a source copy and organize the output under `string/<locale>/<table>.stf` in your project. Reference a named string as `@<table>:<key>`. Updating a key or table name requires updating its consumers too.

For an independent comparison, choose **Compare file**. The selected file becomes a read-only reference. Labels describe the working table relative to this reference. **Added** means the ID exists only in the working table. **Removed** means it exists only in the reference. **Changed** covers a key, text or source CRC difference for the same ID. Review the reference before choosing **Use this entry** or **Restore string**, which copies the entire entry including its source CRC. **End comparison** returns to the original baseline. IDs stay stable even when the order of the keys changes.

## Translate a table

1. Open the source table and expand **Exchange translations with TSV or JSON**. Download either format. An exchange includes every string regardless of the active filter. Only share text you have permission to distribute.
2. Fill in `translation` and preserve `id`, `key`, `sourceCrc` and `text`. An empty translation keeps the source text. To deliberately make a string empty, edit it directly. You can omit whole rows for a partial exchange.
3. With the source still open, choose **Import translations**. Every supplied row must match the open source exactly, including its source CRC. If an entry has changed, compare the files and export a fresh sheet. No part of a rejected import is applied.
4. Accept the count, inspect the changed entries, then download the translated STF into your target locale. **Undo** reverses an entire import in one step. Untouched entries keep their source text and prior metadata.

**Open file** treats a sheet as its own document, including any filled translations. It does not check against another table. **Import translations** is the operation for applying a sheet against an existing source. To review an existing translation, open it as the working file and compare the source STF. For the same ID and key, **Mark as a translation** records the checksum of the reference text. Only mark a translation once you have reviewed it.

### Exchange layout

Both formats use UTF-8 and schema `outpost.stf/1`. JSON has exactly `schema`, `version`, `nextId` and `entries`. The version is the integer 1. Entries contain the five fields below. TSV starts with the schema, version and next ID separated by tabs. The second line contains these column names in order. Keep each row on one line.

| Field | Meaning |
| --- | --- |
| `id` | Unsigned decimal string identifier |
| `key` | String name |
| `sourceCrc` | Unsigned decimal source checksum stored in the original table |
| `text` | Original Unicode text |
| `translation` | Replacement text, initially empty |

Use JSON numbers for both numeric fields and the next ID. In TSV, import all columns as text to avoid automatic date or number conversions. Use `\\` for a literal backslash, `\n` for LF, `\r` for CR, `\t` for a tab and `\uXXXX` for one UTF-16 code unit in hexadecimal. The writer also escapes leading whitespace, quotation marks and spreadsheet formula prefixes. Keep these escapes intact. TSV uses no CSV quoting. A UTF-8 text editor is the simplest way to keep the original fields exact.

## ES module API v1

Import named exports from [stf-format.mjs](../../public/outpost/tools/stf-format.mjs) in a browser or Node.js 24+. The codec has no dependency on the manager. `STF_API_VERSION` is 1. Invalid data throws an error. The functions return new documents for edits and can share unchanged entry objects, so treat input rows as immutable.

A table has exactly `{ version: 1, nextId, entries }`. Each entry has exactly `{ id, key, sourceCrc, text }`. IDs and CRCs are unsigned 32-bit integers. Keys and text are strings. Neither a filename nor a locale is embedded in the binary.

| Export | Result |
| --- | --- |
| `createStf()` | Empty table with next ID 1 |
| `readStf(bytes)` | Table from an ArrayBuffer or a typed view, respecting its byte offset and length |
| `validateStf(table)` | Same table after checking structure, encoding, uniqueness and size |
| `nextStfId(table)` | Next available positive ID, respecting the stored counter and the highest existing ID |
| `editStf(table, { id?, key, text, sourceCrc? })` | New table. Omit ID to allocate a new entry. An existing ID retains its source CRC unless explicitly supplied. New entries default to `0xFFFFFFFF`. |
| `diffStf(before, after)` | `{ nextIdChanged, changes }` with each change carrying `id`, `kind`, `before`, `after` and `fields`. The kinds are `added`, `removed` and `changed`. A missing side is null. |
| `stringCrc(text)` | Source checksum of the exact UTF-16LE text, or `0xFFFFFFFF` for an empty string |
| `writeStf(table)` | Complete v1 STF as a Uint8Array |
| `writeExchange(table, format)` | UTF-8-ready JavaScript string with blank translations. Use `'tsv'` or `'json'`. |
| `readExchange(text, format, base?)` | New table with translations applied. With a base, require exact source matches and retain omitted entries and the base counter. |

### Compatibility and limits

- [LocalizedStringTable](../../native/source/external/ours/library/localization/src/shared/LocalizedStringTable.cpp) defines the signature, versions, key rules and counter handling. [The native writer](../../native/patches/external/ours/library/localization/src/shared/LocalizedStringTableReaderWriter.cpp) writes little-endian `0x0000ABCD`, a single version byte, the next ID and row count. Values follow in ID order as ID, source CRC, UTF-16 unit count and text. The separate name index follows in ASCII key order as ID, byte count and key. Integer fields other than the version are 32 bits. Neither text nor keys carry a terminator. Rewriting an unsorted table normalizes record order.
- [LocalizedString](../../native/patches/external/ours/library/localization/src/shared/LocalizedString.cpp) computes the text CRC in memory. The serialized field refers to the text used to make a translation. The codec preserves it on ordinary edits. A filled translation receives the CRC of the original text. [LocalizedStringPair](../../native/source/external/ours/application/LocalizationTool/src/shared/LocalizedStringPair.h) keeps modified flags in the editor. Those flags never enter the STF.
- Existing printable ASCII keys are preserved, including legacy names outside the new-key rules. ID zero is preserved on input. New entries start at one. Removed IDs are never renumbered. Untouched text keeps its original code units, including carriage returns and typography. Browser text edits use LF line breaks. The native editing tool can normalize certain punctuation on save.
- `STF_LIMITS` caps binary tables at 16 MiB, UTF-8 exchanges at 48 MiB, entries at 100,000, keys at 1,024 bytes and each text at 1,048,576 UTF-16 units. The editor rejects malformed UTF-16, embedded nulls, missing or repeated IDs or keys, trailing binary data and unsupported versions. Legacy v0 stores timestamps in place of source checksums. Convert it with the native localization tool before editing here.
