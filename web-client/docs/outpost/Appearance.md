# Inspect the Ewok snowball pair

Check whether both legacy snowball files match the original replacement and find the resources they would use. The command runs locally with Node.js 24 or later. It only reads your chosen inputs and prints a report. **Every plan stays on hold.** This tool cannot install files, activate a profile, publish a project or establish permission to redistribute artwork.

## Check the legacy files

From the `web-client` directory, supply your own original archive.

```sh
node outpost/studio/appearance.mjs inspect EwokHeadSnowballs.zip
```

You can also point `inspect` at a dedicated unpacked folder containing just these two files under `appearance/`, or at that `appearance/` directory itself. The original enclosing `EwokHeadSnowballs/` folder is recognized. Remove unrelated entries from the selection by choosing a narrower input directory. Keep your game installation separate.

| Ordered member | Legacy replacement |
| --- | --- |
| `props.snowball.first` | `appearance/item_snowball.apt` |
| `props.snowball.second` | `appearance/item_snowball_s02.apt` |

Both files must contain exactly one `APT /0000/NAME` redirect to `appearance/lod/frn_all_trophy_ewok_unmounted.lod`. The inspector checks length and SHA-256 for each member independently. The only ZIP it reads is the exact original 904-byte archive. For a repacked copy, use an unpacked folder.

| Historical input | SHA-256 |
| --- | --- |
| Original ZIP | `1f5d1af56546cd07684da85fbb8950af28f46eae05af7359362a95fbea59e38f` |
| Each 81-byte replacement | `bbda613b6ec5c995b93d07eb36ae632b92f41c62d1ddaf0c63b42b83655e72d4` |

These fingerprints identify the legacy mod only. A match gives no evidence that your original snowballs, trophy or build are compatible.

## Trace the resources

Use `--source` once per loose game-data root or TREE 0004/0005 archive. A loose root contains directories such as `appearance/`, `shader/`, `texture/` and `effect/`. The inspector only looks up referenced loose paths. It does not automatically mount archives inside a directory or read your game configuration.

```sh
node outpost/studio/appearance.mjs plan EwokHeadSnowballs.zip --source "$DATA_ROOT" --source "$TREE_FILE" --json
```

Substitute your own paths. Omit either source if you only have one. Both commands accept repeated sources and `--json`. Add `--silent` before the npm script name when using `npm run --silent outpost:appearance -- inspect` for machine-readable output.

1. Match source numbers to the order of your arguments. For every observed file, compare byte counts and SHA-256 digests of the decoded content. A missing file means it was absent from the readable sources supplied. A deletion marker, differing bytes or a read failure stops traversal at that path. Identical copies share one inspection.
2. Follow the two observed original redirects and the proposed trophy separately. LOD references include their identifiers and near and far distances. Check all distances, including the middle levels. The report traces recognized mesh shader groups, texture bindings and named effects. An observed reference may be conditional on the active graphics implementation.
3. Use `plan` for the previous and proposed visual boxes and LOD flags of each member. A matching box cannot prove that pivot behavior, crossfades, floors, attachments, collision, animations or visibility remain equivalent. The proposed `web.appearance/1` operation would change both `props.snowball.pair` members together, selecting `asset.trophy.ewok.unmounted`. It would leave the destination untouched.

The report lists individual resource holds under `resources[].holds`, incomplete evidence under `blockers` and remaining approval requirements under `requiredReview`. The report is diagnostic evidence only. Actual mount winners, reverse users, trusted baseline hashes, reviewed graph policy, preloading, build support and gameplay behavior remain unverified.

## Reading limits and exit codes

The inspector recognizes DTLA 0007–0008, MESH 0004–0005, SPS 0000–0001, static SSHT 0000–0001, the base of a customizable shader and switch shader alternatives. It reads EXBX 0001 visual boxes, named TXM 0000–0002 textures and supported 2D DDS mip chains up to 2048 × 2048. Effect implementations, runtime texture bindings, TOCs and TREE 0006 archives need separate review. The inspector never executes shader code.

Both supported DTLA versions require a one-byte `PIVT` field after `APPR`. The report gives the raw byte and the low-bit `usePivotPoint` flag. Version 0008 also uses the second bit for `disableLodCrossFade`. That field is `null` for 0007 because the format does not encode it. APPR 0002 and 0003 require `FLOR/DATA` with a floor flag and a terminated name when the flag is set. A named floor requires separate review. Missing or incomplete required fields leave the resource `unresolved`.

Limits include 16 sources, 500,000 archive records in total, 200,000 directory entries, 192 resource paths, 512 references, 10 dependency steps, 16 MiB per resource and 96 MiB of aggregate payload reads. Each read counts the larger of its stored and decoded lengths. Choose regular files and directories without links. A changing source invalidates the inspection.

| Exit | Meaning |
| --- | --- |
| 0 | Help, or an inspection matched the pair and could open the requested sources. Check individual dependency findings separately. |
| 1 | Invalid arguments, unreadable input, a pair mismatch or a source that could not be indexed. |
| 2 | A held plan was produced for a matching pair. Review the remaining evidence before making any decision. |
