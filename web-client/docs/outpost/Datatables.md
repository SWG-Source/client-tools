# Data tables

Open **Studio → Data tables** at `#tools/table`. Choose **New table**, **Paste source** or **Open .tab or .iff**. The editor works on a copy in the current browser tab. It never uploads a file, reads a path in a column, installs a mod or changes a game profile. Keep a separate copy of the original. Closing the tab discards the draft, comparison and history.

## Edit and review

1. Select a column heading to edit its name and type. New columns start as unnamed strings. Give each column a distinct name. Use **Move left** and **Move right** to change the order.
2. Add at least one row. Enter values directly in the grid. Select a row number to duplicate, move or remove that row. The selected field shows the value that compilation would store, including a default when the field is blank.
3. Use **Find** to filter by a value, or **Go to row** to jump to an absolute row number. The first data row is row 1. Row operations use the original row order and clear the filter. Undo and redo retain up to 12 edits in this tab.
4. **Match rows by** defaults to row position. Choosing a key requires an explicit, unique stored value for every row. The key is a local editing choice. It does not change the file schema.
5. In **Review**, select a reported location to jump to the field. **Compare file** uses a second local table as the baseline and keeps your draft. **Use original** restores the initial comparison. Names match exactly, so renaming a column appears as removal and addition. Comparison uses the source text, including alternate spellings of numbers. A shared key matches by its converted value even after reordering.
6. **Download .tab** keeps the editable source, including comments. **Compile .iff** creates DTII 0001 bytes. A compiled copy discards comments, the distinction between an empty field and its default, and the original text of hash fields. Download the source too when editing a spreadsheet.

Downloads use a sanitized name with `.edited.tab` or `.edited.iff` appended. Check the file in your browser downloads before closing. Local validation covers the supported file format. It cannot establish whether a game system accepts the table, whether an object exists or whether a galaxy uses these values.

## Source format

Line one contains the column names. Line two contains type descriptors. Each remaining line is a row. Tabs separate fields. Short rows gain trailing empty fields. Extra fields are rejected. Both LF and CRLF are accepted. Export uses LF and adds the required final newline.

The byte mapping is Latin-1, consistent with [the web datatable reader](../../lib/datatable.js). Open source as plain text. Do not rely on a spreadsheet application to preserve leading zeroes, quotes or formula-like text. Names are literal. Types and cells follow native quote removal, including paired double quotes for a literal quote. Tabs and newlines cannot be embedded by quoting. An import notice identifies normalized quotes or missing fields.

| Type | Source and stored value |
| --- | --- |
| `i` | Signed 32-bit integer. Decimal, leading-zero octal and `0x` hexadecimal follow base-zero conversion. |
| `f` | Finite decimal value stored as a 32-bit float. Equality and uniqueness use the rounded value. |
| `s` | Single-byte string. |
| `b` | Exactly `0` or `1`, stored as an integer. |
| `e(label=value,…)[label]` | A declared label maps to a signed integer. Use a declared default. |
| `v(flag=position,…)[NONE]` | Comma-separated names combine one-based bits 1–32. A single declared flag or `NONE` can be the default. |
| `h` | Up to 511 ASCII source bytes. The native path normalization and CRC produce a signed integer. Nothing is opened at this path. |
| `p` | Packed object variables. Each group contains a name, an integer type and a value, each followed by a pipe. An optional final dollar sign and pipe terminate the list. |
| `c` | Comment. Compilation omits the entire column. |
| `z(file)` | External enumeration. No referenced file is fetched. Export with this type requires native tools and the referenced table. |

Brackets specify the default for an empty field. Implicit defaults are zero for integers, floats and booleans, and empty text for strings. `[required]` disallows blanks. `[unique]` also disallows duplicate stored values. Use these constraints on `i`, `f`, `s`, `h` and `p`. Booleans take only `[0]` and `[1]`. Prefer lowercase type letters for compatibility with the web reader.

## Compiled tables

The decoder accepts one `FORM DTII` with one version form and the three ordered chunks `COLS`, `TYPE` and `ROWS`. Version `0000` is restricted to the native loader's integer, float and string type numbers. Version `0001` uses NUL-terminated type descriptors. IFF lengths are big-endian. Counts, integer fields and 32-bit float fields are little-endian. Strings end in a zero byte. Rows are stored in column order without alignment padding.

The editor reconstructs enum and flag labels from the descriptors. For equivalent aliases it uses the first label. Undeclared bits, unknown enum values, incompatible empty strings and unsupported type descriptors stop import. The editor keeps a compiled hash as a signed number and will not hash the digits again. To export those numbers in a spreadsheet, select **Convert to integer**. This explicitly changes the column type and converts its default. For a compiled external enumeration the same action keeps the numbers and removes the external lookup and its default. Retain the original source if you need the names.

The browser limits a file and its expanded text to 8 MiB, with at most 256 columns, 50,000 rows and 250,000 cells. Names have a 255-byte limit, types 4,096 bytes and cell text 16,382 bytes. Quoted source cells can occupy up to 16,383 bytes. The editor rejects ambiguous integer syntax, overflow, unterminated strings, malformed framing and trailing bytes. Validation and change reports show up to 100 details.

## Reuse the format API

[table-format.mjs](../../public/outpost/tools/table-format.mjs) is a synchronous ES module for browsers and Node. It uses [iff-format.mjs](../../public/outpost/tools/iff-format.mjs) for framing and has no DOM or filesystem dependencies. JSDoc in the module defines the types. All API indices are zero-based.

```ts
type Column = { name: string, type: string, raw?: 'crc' | 'external' }
type Table = {
  columns: Column[], rows: string[][],
  version?: 'tab' | '0000' | '0001', notes?: string[]
}
type Options = { key?: number | null }
type Issue = {
  target: 'both' | 'tab' | 'iff', message: string,
  column?: number, row?: number
}
```

| Export | Result |
| --- | --- |
| `readTab(string or Uint8Array)`, `readDtii(Uint8Array or ArrayBuffer)` | A `Table`. Keep optional `raw` metadata on decoded columns. Each row holds one string per column. |
| `parseType(spec)` | A descriptor with kind, storage, fallback, constraint flags and forward and reverse label maps. |
| `cellValue(descriptor, text, raw?)` | A stored number or string. Supply the column's `raw` value when present. |
| `checkTableBounds(table)`, `TABLE_LIMITS` | Structural and size checks for incomplete drafts, and their limits. |
| `validateTable(table, options?)` | `issues`, `count`, `truncated`, `comments`, `tabReady`, `iffReady`, `tabBytes` and `iffBytes`. Blocked sizes are null. With truncation the issue count is a lower bound. |
| `writeTab(table, options?)`, `writeDtii(table, options?)` | A new `Uint8Array`. Each writer repeats validation for the selected target. |
| `asIntegerColumn(table, index)` | A new table with the selected raw column explicitly converted to `i`. Unchanged rows are shared. |
| `compareTables(before, after, options?)` | Total `count` and a bounded `changes` list with `kind`, `from`, `to` and optional destination `row` and `column`. The key index refers to the second table. |

Malformed structures and invalid conversions throw an error. Use `validateTable` to gather editable field issues. The browser module [table.mjs](../../public/outpost/tools/table.mjs) also exports `offerDtii(bytes, filename)` for an explicit editor handoff. It parses before replacing the current draft and returns false if the user declines replacement.

### Native references

The spreadsheet rules and compilation order come from [DataTableWriter.cpp](../../native/source/engine/shared/library/sharedUtility/src/shared/DataTableWriter.cpp). The [column type implementation](../../native/source/engine/shared/library/sharedUtility/src/shared/DataTableColumnType.cpp) defines storage, defaults, enums and packed fields. [DataTable.cpp](../../native/source/engine/shared/library/sharedUtility/src/shared/DataTable.cpp) defines both loaders. [CrcString.cpp](../../native/source/engine/shared/library/sharedFoundation/src/shared/CrcString.cpp) defines normalization and [Crc.cpp](../../native/source/engine/shared/library/sharedFoundation/src/shared/Crc.cpp) defines the hash.
